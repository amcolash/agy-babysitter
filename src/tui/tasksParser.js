import { stripAnsi, hasRowHighlight } from './ansi.js';
import { classifyScreen, ensureCaptured } from './classifier.js';
import { detectRegions } from './regions.js';

const BOX_BORDER_LINE_RE = /^[╭╮╰╯┌┐└┘├┤┬┴┼─━═│┃\s]+$/;
const CURSOR_RE = /^([>›❯▶»])\s*(.+)$/;
const LEADING_BULLET_OR_SPINNER_RE = /^[●○◉◎✓✔✗✘×•\u2800-\u28FF]/;
const ELAPSED_TIME_RE = /\b(\d+[hms](?:\s*\d+[ms])?)\b/;
const STATUS_KEY_VAL_RE = /^status\s*:\s*(.+)$/i;
const DETAIL_KEY_VAL_RE = /^(?:cmd|command|cwd|dir|status|pid|output|elapsed|started|id|exit)\s*:/i;
const TASKS_HEADER_RE = /^(?:Background Tasks|Running Tasks|Active Tasks|Tasks)\b/i;
const TASKS_FOOTER_RE = /(?:↑\/↓|Navigate|Enter\s+Select|Esc\s+(?:to\s+)?(?:close|dismiss|back|cancel)|Press\s+(?:Esc|K)|\[K\]|\bK\s+(?:to\s+)?[Kk]ill)/i;
const SECTION_BANNER_RE = /^(?:agent\s+backgrounded|backgrounded\s+agents?|subagents?|background\s+shells?)\s*:?$/i;
const EMPTY_TASKS_RE = /^no\s+(?:active|running|background|open)?\s*tasks/i;

const OUTPUT_RANGE_RE = /^\s*\((\d+)[–-](\d+)\s+of\s+(\d+)\s+lines\)\s*$/i;
const OUTPUT_FOOTER_RE = /scroll.*\besc\s*back\b/i;

const STATUS_WORD_MAP = [
  ['stalled', /^(?:stalled|hung|timeout|timed[\s-]+out)$/i],
  ['killed', /^(?:killed|cancelled|canceled|stopped|aborted)$/i],
  ['failed', /^(?:failed|error|exited)$/i],
  ['completed', /^(?:completed|done|finished|succeeded)$/i],
  ['running', /^(?:running|active|in[\s-]+progress)$/i]
];

function stripBoxEdges(line) {
  return stripAnsi(line || '')
    .replace(/^\s*[│┃]\s?/, '')
    .replace(/\s?[│┃]\s*$/, '')
    .trim();
}

function isBoxBorderLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return false;
  return BOX_BORDER_LINE_RE.test(trimmed);
}

function isAgyStatusBarLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return false;
  return (
    /Context:\s*\d+%/i.test(trimmed) ||
    /Quota\s+\d+[hd]\b/i.test(trimmed) ||
    /Daily\s+Left\b/i.test(trimmed)
  );
}

function mapStatusToken(token) {
  if (!token) return 'unknown';
  const cleaned = token.trim().replace(/^[\s[\]()—–\-·:]+|[\s[\]()—–\-·:]+$/g, '');
  if (!cleaned) return 'unknown';
  for (const [status, regex] of STATUS_WORD_MAP) {
    if (regex.test(cleaned)) return status;
  }
  return 'unknown';
}

/**
 * Extracts a dedicated status token (bracketed, parenthesized, dash/dot-delimited
 * trailing suffix, or multi-space column token) from a task line, ignoring arbitrary
 * words inside the task title/command.
 * @param {string} text
 * @returns {'stalled'|'running'|'completed'|'failed'|'killed'|'unknown'}
 */
function extractDedicatedStatusToken(text) {
  const trimmed = text.trim();
  if (!trimmed) return 'unknown';

  // 1. Bare status word (e.g. "running", "completed")
  const bare = mapStatusToken(trimmed);
  if (bare !== 'unknown') return bare;

  // 2. Explicit key-value line like "status: failed"
  const kvMatch = trimmed.match(STATUS_KEY_VAL_RE);
  if (kvMatch) {
    const val = kvMatch[1].trim().split(/\s+/)[0];
    const mapped = mapStatusToken(val);
    if (mapped !== 'unknown') return mapped;
  }

  // 3. Bracketed or parenthesized token anywhere after a title boundary or at end
  //    e.g. "npm test [stalled]", "build (failed) 12s"
  const bracketMatches = [...trimmed.matchAll(/[[(]\s*(stalled|hung|timeout|timed[\s-]+out|killed|cancelled|canceled|stopped|aborted|failed|error|exited|completed|done|finished|succeeded|running|active|in[\s-]+progress)\s*[\])]/gi)];
  if (bracketMatches.length > 0) {
    const last = bracketMatches[bracketMatches.length - 1];
    return mapStatusToken(last[1]);
  }

  // 4. Dash/em-dash/en-dash/middle-dot trailing status suffix
  //    e.g. "npm run build — done", "npm test · failed 4s"
  const dashMatch = trimmed.match(/(?:\s+[—–·]\s+|\s+-\s+)(stalled|hung|timeout|timed[\s-]+out|killed|cancelled|canceled|stopped|aborted|failed|error|exited|completed|done|finished|succeeded|running|active|in[\s-]+progress)(?:\s+\d+[hms](?:\s*\d+[ms])?)?\s*$/i);
  if (dashMatch) {
    return mapStatusToken(dashMatch[1]);
  }

  // 5. Dedicated multi-space trailing column token (optionally followed by elapsed time)
  //    e.g. "⠋ npm run build  running  14s", "✓ git status  completed  2s"
  const colMatch = trimmed.match(/\s{2,}(stalled|hung|timeout|timed[\s-]+out|killed|cancelled|canceled|stopped|aborted|failed|error|exited|completed|done|finished|succeeded|running|active|in[\s-]+progress)(?:\s+\d+[hms](?:\s*\d+[ms])?|\s{2,}\S.*)?$/i);
  if (colMatch) {
    return mapStatusToken(colMatch[1]);
  }

  return 'unknown';
}

/**
 * Classifies task status ONLY from the leading status glyph/spinner or a
 * dedicated trailing/bracketed status token — never from arbitrary words
 * inside the task title or command.
 * @param {string} line
 * @returns {'stalled'|'running'|'completed'|'failed'|'killed'|'unknown'}
 */
export function classifyTaskStatus(line) {
  const plain = stripAnsi(typeof line === 'string' ? line : '').trim();
  if (!plain) return 'unknown';

  const cursorMatch = plain.match(CURSOR_RE);
  const text = cursorMatch ? cursorMatch[2].trim() : plain;

  // Prefer explicit dedicated status token (e.g. [stalled], (failed), "  running  14s", "— done")
  const tokenStatus = extractDedicatedStatusToken(text);
  if (tokenStatus !== 'unknown') return tokenStatus;

  // Otherwise classify from leading status glyph / braille spinner
  if (/^[\u2800-\u28FF]/.test(text)) return 'running';
  if (/^[✓✔]/.test(text)) return 'completed';
  if (/^[✗✘×]/.test(text)) return 'failed';

  return 'unknown';
}

/**
 * Parses /tasks overlay list content from either a captured pane object or raw ANSI string.
 * @param {string|Object} input
 * @returns {{
 *   isOpen: boolean,
 *   tasks: Array<{ index: number, title: string, status: string, elapsed: string, selected: boolean, details: string[] }>,
 *   selectedIndex: number,
 *   emptyMessage: string,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseTasksPane(input) {
  const captured = ensureCaptured(input);
  const { raw, rawLines, plainLines } = captured;
  const classification = classifyScreen(captured);
  const regions = classification.regions || detectRegions(captured);
  const isOpen = classification.state === 'overlay_tasks_list';

  // Prefer overlay box bounds when present so chat history above never leaks in
  let startOffset;
  let endOffset;
  if (regions.overlayBox) {
    startOffset = regions.overlayBox.top + 1;
    endOffset = regions.overlayBox.bottom;
  } else {
    startOffset = Math.max(0, plainLines.length - 45);
    endOffset = regions.statusBar ? regions.statusBar.start : plainLines.length;
  }

  const windowPlain = plainLines.slice(startOffset, endOffset);
  const windowRaw = rawLines.slice(startOffset, endOffset);

  // Locate the Tasks header line so we don't parse text above the overlay list
  let headerIdx = -1;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (TASKS_HEADER_RE.test(cleaned)) {
      headerIdx = i;
      break;
    }
  }

  const sliceStart = headerIdx !== -1 ? headerIdx + 1 : 0;
  const tasks = [];
  let selectedIndex = -1;
  let emptyMessage = '';
  let baseTaskIndent = null;

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    if (isAgyStatusBarLine(plainLine)) {
      if (tasks.length > 0 || emptyMessage) break;
      continue;
    }

    if (/^\s*[╰└]/.test(plainLine) && (tasks.length > 0 || emptyMessage)) {
      break;
    }

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (TASKS_FOOTER_RE.test(cleaned)) {
      if (tasks.length > 0 || emptyMessage) break;
      continue;
    }
    if (/^\/tasks\b/i.test(cleaned)) continue;

    if (EMPTY_TASKS_RE.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(CURSOR_RE);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasRowHighlight(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    if (SECTION_BANNER_RE.test(textWithoutCursor)) {
      continue;
    }

    const status = classifyTaskStatus(textWithoutCursor);
    const hasBulletOrSpinner = LEADING_BULLET_OR_SPINNER_RE.test(textWithoutCursor);
    const hasDedicatedToken = extractDedicatedStatusToken(textWithoutCursor) !== 'unknown';
    const timeMatch = textWithoutCursor.match(ELAPSED_TIME_RE);

    // Calculate indentation relative to box edge
    const leadingSpaces = plainLine.replace(/^[\s│┃]*/, (m) => m.replace(/[│┃]/g, ' ')).search(/\S/);
    const isKeyValDetail = DETAIL_KEY_VAL_RE.test(textWithoutCursor);
    const isMoreIndented = baseTaskIndent !== null && leadingSpaces >= baseTaskIndent + 2;

    // Wrapped continuation lines attach safely to the previous task without spawning
    // phantom tasks when the line happens to contain a duration (e.g. "10s") or word like "error".
    const isContinuationLine =
      tasks.length > 0 &&
      !hasCursor &&
      !hasHighlight &&
      !hasBulletOrSpinner &&
      (isMoreIndented || isKeyValDetail || !hasDedicatedToken);

    if (isContinuationLine) {
      const prev = tasks[tasks.length - 1];
      prev.details.push(textWithoutCursor);
      if (prev.status === 'unknown' && isKeyValDetail && STATUS_KEY_VAL_RE.test(textWithoutCursor)) {
        const inferred = classifyTaskStatus(textWithoutCursor);
        if (inferred !== 'unknown') prev.status = inferred;
      }
      continue;
    }

    // If a line has no cursor, no highlight, no status/bullet/elapsed time, skip as section label
    if (!hasCursor && !hasHighlight && status === 'unknown' && !hasBulletOrSpinner && !timeMatch) {
      continue;
    }

    if (baseTaskIndent === null && leadingSpaces >= 0) {
      baseTaskIndent = leadingSpaces;
    }

    const taskIndex = tasks.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = taskIndex;
    }

    tasks.push({
      index: taskIndex,
      title: textWithoutCursor,
      status,
      elapsed: timeMatch ? timeMatch[1] : '',
      selected: isSelected,
      details: []
    });
  }

  return {
    isOpen,
    tasks,
    selectedIndex,
    emptyMessage,
    plain: windowPlain
      .slice(sliceStart)
      .filter((l) => !isAgyStatusBarLine(l))
      .map(stripBoxEdges)
      .filter(Boolean)
      .join('\n'),
    raw
  };
}

/**
 * Parses /tasks output detail view from either a captured pane object or raw ANSI string.
 * Bounds output using `rangeStart..rangeEnd` and `regions.overlayBox` geometry rather
 * than stopping at horizontal dashed separators inside command output.
 * @param {string|Object} input
 * @returns {{
 *   isOpen: boolean,
 *   lines: string[],
 *   text: string,
 *   rangeStart: number|null,
 *   rangeEnd: number|null,
 *   totalLines: number|null,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseTaskOutputPane(input) {
  const captured = ensureCaptured(input);
  const { raw, plainLines } = captured;
  const classification = classifyScreen(captured);
  const regions = classification.regions || detectRegions(captured);

  // Relaxed open check: classifier OR relaxed footer / range match
  let isOpen = classification.state === 'overlay_task_output';

  // Determine window lines: prefer overlayBox geometry when present
  let windowLines;
  if (regions.overlayBox) {
    windowLines = plainLines
      .slice(regions.overlayBox.top + 1, regions.overlayBox.bottom)
      .map(stripBoxEdges);
  } else {
    let endIdx = regions.statusBar ? regions.statusBar.start : plainLines.length;
    while (endIdx > 0 && (!plainLines[endIdx - 1].trim() || isAgyStatusBarLine(plainLines[endIdx - 1]))) {
      endIdx--;
    }
    windowLines = plainLines.slice(0, endIdx);
  }

  let footerIdx = -1;
  let rangeIdx = -1;
  let rangeStart = null;
  let rangeEnd = null;
  let totalLines = null;

  const scanFloor = Math.max(0, windowLines.length - 15);
  for (let i = windowLines.length - 1; i >= scanFloor; i--) {
    const line = windowLines[i];
    if (footerIdx === -1 && OUTPUT_FOOTER_RE.test(line)) {
      footerIdx = i;
      continue;
    }
    const m = line.match(OUTPUT_RANGE_RE);
    if (rangeIdx === -1 && m) {
      rangeIdx = i;
      rangeStart = Number(m[1]);
      rangeEnd = Number(m[2]);
      totalLines = Number(m[3]);
      break;
    }
  }

  // Fallback relaxation for isOpen when footer dot/separator differs slightly
  if (!isOpen && (footerIdx !== -1 || rangeIdx !== -1)) {
    isOpen = true;
  }

  let contentEnd = rangeIdx !== -1 ? rangeIdx : (footerIdx !== -1 ? footerIdx : windowLines.length);
  while (contentEnd > 0 && !windowLines[contentEnd - 1].trim()) {
    contentEnd--;
  }

  const hasValidRange =
    rangeStart !== null &&
    rangeEnd !== null &&
    rangeEnd >= rangeStart;

  const visibleCount = hasValidRange
    ? Math.max(1, rangeEnd - rangeStart + 1)
    : 30;

  const contentStart = regions.overlayBox && !hasValidRange
    ? 0
    : Math.max(0, contentEnd - visibleCount);

  const lines = windowLines.slice(contentStart, contentEnd);
  while (lines.length > 0 && !lines[0].trim()) {
    lines.shift();
  }
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }

  const text = lines.join('\n');

  return {
    isOpen,
    lines,
    text,
    rangeStart,
    rangeEnd,
    totalLines,
    plain: text,
    raw
  };
}

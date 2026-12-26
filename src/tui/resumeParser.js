import { stripAnsi, hasRowHighlight } from './ansi.js';
import { classifyScreen, ensureCaptured } from './classifier.js';

const BOX_EDGE_LEADING_RE = /^[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+/;
const BOX_EDGE_TRAILING_RE = /[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+$/;
const BOX_BORDER_ONLY_RE = /^[╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═\s]+$/;
const CURSOR_RE = /^([>›❯▶»])\s*(.+)$/;

const HEADER_LINE_RE =
  /^(?:Resume\s+Session|Resume\s+Conversation|Select\s+(?:a\s+)?Session|Recent\s+Sessions|Conversations|Resume|\/resume\b|(?:Search|Filter)[:\s])/i;

const EMPTY_MESSAGE_RE =
  /^no\s+(?:saved|previous|recent|resumable)?\s*(?:sessions|conversations)/i;

const TRAILING_TIMESTAMP_RE =
  /(?:^|(\s+))(\d+\s*[smhdw]\s*ago|just now|yesterday|today|\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?|\d{1,2}:\d{2}(?:\s*[ap]m)?)$/i;

const TRAILING_STEPS_RE = /(?:^|(\s+))(\d+\s+steps?)$/i;

const TRAILING_WORKSPACE_RE = /(?:^|(\s+))(\S+)$/;

const SLUG_LIKE_RE = /[-_/.~]/;

function stripBoxEdges(line) {
  return (line || '')
    .replace(BOX_EDGE_LEADING_RE, '')
    .replace(BOX_EDGE_TRAILING_RE, '')
    .trim();
}

function isBoxBorderLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return true;
  return BOX_BORDER_ONLY_RE.test(trimmed);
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

/**
 * Right-anchored column parser for a /resume session row.
 * Extracts trailing timestamp, then steps, then workspace (when separated by
 * a column gap or slug-like), leaving the entire left portion intact as title
 * so titles containing double spaces never split into workspace.
 *
 * @param {string} textWithoutCursor
 * @returns {{ title: string, workspace: string, steps: string, timestamp: string, matched: boolean }}
 */
function parseResumeRowColumns(textWithoutCursor) {
  let rest = (textWithoutCursor || '').trim();
  let timestamp = '';
  let steps = '';
  let workspace = '';
  let gapAfterRest = '';

  // 1. Trailing timestamp
  const tsMatch = rest.match(TRAILING_TIMESTAMP_RE);
  if (tsMatch) {
    timestamp = tsMatch[2].trim();
    gapAfterRest = tsMatch[1] || '';
    rest = rest.slice(0, tsMatch.index).trimEnd();
  }

  // 2. Trailing steps
  const stepsMatch = rest.match(TRAILING_STEPS_RE);
  if (stepsMatch) {
    steps = stepsMatch[2].trim();
    gapAfterRest = stepsMatch[1] || '';
    rest = rest.slice(0, stepsMatch.index).trimEnd();
  }

  const matched = Boolean(timestamp || steps);

  // 3. Trailing workspace (only when separated from title & right column, or slug-like)
  if (matched && rest) {
    const wsMatch = rest.match(TRAILING_WORKSPACE_RE);
    if (wsMatch) {
      const gapBeforeWs = wsMatch[1] || '';
      const candidate = wsMatch[2];
      const hasMultiSpaceBefore = gapBeforeWs.length >= 2;
      const hasMultiSpaceAfter = gapAfterRest.length >= 2;
      const isSlugLike = SLUG_LIKE_RE.test(candidate);
      const isCurrentMarker = /^(?:current|\*)$/i.test(candidate);
      const titleBefore = rest.slice(0, wsMatch.index).trimEnd();

      if (
        titleBefore &&
        !isCurrentMarker &&
        ((hasMultiSpaceBefore && hasMultiSpaceAfter) || (hasMultiSpaceBefore && isSlugLike) || (!hasMultiSpaceBefore && hasMultiSpaceAfter && isSlugLike))
      ) {
        workspace = candidate;
        rest = titleBefore;
      }
    }
  }

  return {
    title: rest || textWithoutCursor.trim(),
    workspace,
    steps,
    timestamp,
    matched
  };
}

function isResumeRow(cleaned) {
  if (!cleaned) return false;
  if (isBoxBorderLine(cleaned)) return false;
  if (HEADER_LINE_RE.test(cleaned)) return false;
  if (EMPTY_MESSAGE_RE.test(cleaned)) return false;
  const textWithoutCursor = cleaned.replace(CURSOR_RE, '$2').trim();
  const parsed = parseResumeRowColumns(textWithoutCursor);
  return parsed.matched && Boolean(parsed.title);
}

/**
 * Parses /resume overlay content from captured pane output or a raw ANSI string,
 * tracking selection index and pagination.
 * @param {string|{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} input
 * @returns {{
 *   isOpen: boolean,
 *   sessions: Array<{
 *     index: number,
 *     title: string,
 *     workspace: string,
 *     cwd: string,
 *     steps: string,
 *     timestamp: string,
 *     selected: boolean,
 *     isCurrent: boolean,
 *     details: Array<any>
 *   }>,
 *   selectedIndex: number,
 *   pageInfo: { start: number, end: number, total: number } | null,
 *   emptyMessage: string,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseResumePane(input) {
  const captured = ensureCaptured(input);
  const raw = typeof captured.raw === 'string' ? captured.raw : (typeof input === 'string' ? input : '');
  const plain = typeof captured.plain === 'string' ? captured.plain : stripAnsi(raw);
  const plainLines = Array.isArray(captured.plainLines) ? captured.plainLines : plain.split('\n');
  const rawLines = Array.isArray(captured.rawLines) ? captured.rawLines : raw.split('\n');

  const isOpen = Boolean(input) && classifyScreen(captured).state === 'overlay_resume';

  const startOffset = Math.max(0, plainLines.length - 65);
  const windowPlain = plainLines.slice(startOffset);
  const windowRaw = rawLines.slice(startOffset);

  // Locate the bottom footer of the /resume list
  let footerIdx = windowPlain.length;
  let pageInfo = null;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    const pageMatch = cleaned.match(/\[(\d+)\s*[-–—]\s*(\d+)\s+of\s+(\d+)(?:\s+items?)?\]/i);
    if (pageMatch) {
      pageInfo = {
        start: parseInt(pageMatch[1], 10),
        end: parseInt(pageMatch[2], 10),
        total: parseInt(pageMatch[3], 10)
      };
      footerIdx = Math.min(footerIdx, i);
      continue;
    }
    if (/^(?:Keyboard:\s*enter\s+Select|esc\s+Go\s+back)/i.test(cleaned)) {
      footerIdx = Math.min(footerIdx, i);
    }
  }

  // Walk upward from footerIdx allowing wrapped/non-matching lines and single blank lines.
  // Stop only at a header, top border (once rows are seen), or an empty-line gap >= 2.
  let sliceStart = footerIdx;
  let seenRow = false;
  let consecutiveEmpty = 0;

  for (let i = footerIdx - 1; i >= Math.max(0, footerIdx - 45); i--) {
    const plainLine = windowPlain[i];
    if (isAgyStatusBarLine(plainLine)) continue;

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned) {
      consecutiveEmpty++;
      if (seenRow && consecutiveEmpty >= 2) {
        break;
      }
      continue;
    }

    consecutiveEmpty = 0;

    if (HEADER_LINE_RE.test(cleaned)) {
      if (seenRow) break;
      continue;
    }

    if (isBoxBorderLine(plainLine)) {
      if (seenRow) break;
      continue;
    }

    if (EMPTY_MESSAGE_RE.test(cleaned)) {
      sliceStart = i;
      break;
    }

    if (isResumeRow(cleaned)) {
      seenRow = true;
      sliceStart = i;
    }
    // Otherwise it's a wrapped/non-matching line: keep scanning upward
  }

  const sessions = [];
  let selectedIndex = -1;
  let emptyMessage = '';

  for (let i = sliceStart; i < footerIdx; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    if (isAgyStatusBarLine(plainLine)) continue;
    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (HEADER_LINE_RE.test(cleaned)) continue;

    if (EMPTY_MESSAGE_RE.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(CURSOR_RE);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasRowHighlight(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    const parsed = parseResumeRowColumns(textWithoutCursor);
    if (!parsed.matched || !parsed.title) continue;

    const idx = sessions.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
    }

    const isCurrent =
      /(?:\(current\)|\[current\]|\bcurrent\s+session\b|\(active\))/i.test(textWithoutCursor) ||
      /\s+(?:current|\*)$/i.test(textWithoutCursor);

    sessions.push({
      index: idx,
      title: parsed.title,
      workspace: parsed.workspace,
      cwd: parsed.workspace,
      steps: parsed.steps,
      timestamp: parsed.timestamp,
      selected: isSelected,
      isCurrent,
      details: []
    });
  }

  return {
    isOpen,
    sessions,
    selectedIndex,
    pageInfo,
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

function normalizeDirName(value) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/**
 * Finds the best matching session index in a parsed /resume list.
 * Disambiguates truncated (`…`) titles using `(title, workspace/cwd, timestamp)`
 * before falling back to exact title alone or `requestedIndex`.
 *
 * @param {Array<{ title?: string, workspace?: string, cwd?: string, timestamp?: string }>} sessions
 * @param {{ expectedTitle?: string, expectedCwd?: string, expectedTimestamp?: string, requestedIndex?: number }} [criteria]
 * @returns {number}
 */
export function findResumeSessionIndex(
  sessions,
  { expectedTitle, expectedCwd, expectedTimestamp, requestedIndex } = {}
) {
  if (!Array.isArray(sessions) || sessions.length === 0) return -1;

  const titleTarget = typeof expectedTitle === 'string' ? expectedTitle.trim() : '';
  const cwdTarget = normalizeDirName(expectedCwd);
  const tsTarget = typeof expectedTimestamp === 'string' ? expectedTimestamp.trim().toLowerCase() : '';

  if (titleTarget) {
    const titleMatches = [];
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      if (!s) continue;
      if ((s.title || '').trim() === titleTarget) {
        titleMatches.push({ idx: i, s });
      }
    }

    if (titleMatches.length > 0) {
      const matchesCwd = (s) => {
        if (!cwdTarget) return false;
        const ws = normalizeDirName(s.workspace || s.cwd || '');
        return ws === cwdTarget;
      };
      const matchesTs = (s) => {
        if (!tsTarget) return false;
        return (s.timestamp || '').trim().toLowerCase() === tsTarget;
      };

      if (cwdTarget && tsTarget) {
        const fullMatch = titleMatches.find(({ s }) => matchesCwd(s) && matchesTs(s));
        if (fullMatch) return fullMatch.idx;
      }
      if (cwdTarget) {
        const cwdMatch = titleMatches.find(({ s }) => matchesCwd(s));
        if (cwdMatch) return cwdMatch.idx;
      }
      if (tsTarget) {
        const tsMatch = titleMatches.find(({ s }) => matchesTs(s));
        if (tsMatch) return tsMatch.idx;
      }

      return titleMatches[0].idx;
    }
  }

  if (
    typeof requestedIndex === 'number' &&
    Number.isInteger(requestedIndex) &&
    requestedIndex >= 0 &&
    requestedIndex < sessions.length
  ) {
    return requestedIndex;
  }

  return -1;
}

/**
 * Validates that a candidate workspace string extracted from /resume is a safe
 * directory basename suitable for auto-renaming a session.
 * Rejects empty strings, whitespace-containing fragments, ellipsis (`…` or `...`),
 * path separators, and dot-only names.
 *
 * @param {string} dirName
 * @returns {boolean}
 */
export function isValidAutoRenameDir(dirName) {
  if (typeof dirName !== 'string') return false;
  if (!dirName || dirName !== dirName.trim()) return false;
  if (/\s/.test(dirName)) return false;
  if (dirName.includes('…') || dirName.includes('...')) return false;
  if (dirName.includes('/') || dirName.includes('\\')) return false;
  if (dirName === '.' || dirName === '..') return false;
  return /^[A-Za-z0-9._][A-Za-z0-9._@+-]*$/.test(dirName);
}

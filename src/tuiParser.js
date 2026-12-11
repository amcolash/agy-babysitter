import { exec } from 'child_process';
import { AUGMENTED_PATH } from './config.js';
import { sanitizeSessionName } from './tmuxManager.js';
import { stripAnsi } from './sessionMonitor.js';

/**
 * Captures the visible tmux pane for a session, preserving ANSI escape codes.
 * @param {string} sessionName
 * @returns {Promise<{ raw: string, plain: string, rawLines: string[], plainLines: string[] }>}
 */
export function captureSessionPane(sessionName) {
  return new Promise((resolve, reject) => {
    if (!sessionName) {
      return reject(new Error('Session name is required'));
    }
    const sanitized = sanitizeSessionName(sessionName);
    exec(
      `tmux capture-pane -e -S -40 -t "=${sanitized}:" -p`,
      { encoding: 'utf-8', timeout: 2500, env: { ...process.env, PATH: AUGMENTED_PATH } },
      (err, stdout) => {
        if (err) {
          return reject(new Error(err.message || 'Failed to capture tmux pane'));
        }
        const raw = stdout || '';
        const plain = stripAnsi(raw);
        const rawLines = raw.split('\n');
        const plainLines = plain.split('\n');
        resolve({ raw, plain, rawLines, plainLines });
      }
    );
  });
}

function stripBoxEdges(line) {
  return line
    .replace(/^[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+/, '')
    .replace(/[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+$/, '')
    .trim();
}

function isBoxBorderLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return /^[╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═\s]+$/.test(trimmed);
}

function isAgyStatusBarLine(line) {
  const trimmed = line.trim();
  return /Context:\s*\d+%.*Daily Left/i.test(trimmed) ||
    /^Quota\s+\d+[hd]\b/i.test(trimmed) ||
    /Quota\s+5h\b.*Quota\s+7d\b/i.test(trimmed);
}

/**
 * Checks whether extracted input box text is just UI placeholder/hint text rather than user input.
 * @param {string} text
 * @returns {boolean}
 */
function isInputPlaceholderOrTip(text) {
  if (!text) return true;
  const t = text.trim();
  if (!t) return true;

  if (/^[>›❯▶»]$/.test(t)) return true;

  // agy mode tips: "Accept-edits mode: ...", "Plan mode: ...", "Bypass mode: ...", "Auto mode: ...", "Default mode: ..."
  if (/^(accept-edits|plan|bypass|auto|default)\s+mode\b/i.test(t)) {
    return true;
  }

  // Common UI tips, keybinding hints, and help text in prompt placeholders
  if (/\(shift\+tab/i.test(t)) {
    return true;
  }
  if (/file edits (auto-approved|require approval)/i.test(t)) {
    return true;
  }
  if (/^(type (a|your) (prompt|message)|ask anything|press enter to|enter a command|shift\+enter for)/i.test(t)) {
    return true;
  }
  if (/^(\/ to search skills|\? for help|\/ for commands|esc to dismiss|\(tab to (auto-)?complete\))/i.test(t)) {
    return true;
  }

  return false;
}

/**
 * Detects whether the agy input box at the bottom of the pane is currently empty.
 * Looks for the input area bounded by horizontal rule dividers (────).
 * @param {string} plain
 * @returns {boolean}
 */
export function isInputBoxEmpty(plain) {
  if (!plain) return false;
  const lines = plain.split('\n');
  // Trim trailing blank lines
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  const tail = lines.slice(-25);

  const isDivider = (l) => /^[─━═]{10,}$/.test(l.trim());
  const isTaskStatusBar = (l) => /^[●○◉◎✓✗]\s+\[\d{1,2}:\d{2}(?::\d{2})?\]/.test(l.trim());

  const dividerIndices = [];
  for (let i = 0; i < tail.length; i++) {
    if (isDivider(tail[i])) dividerIndices.push(i);
  }

  if (dividerIndices.length < 2) {
    // Fallback: check if last non-empty line is a bare prompt
    const last = (tail[tail.length - 1] || '').trim();
    return /^[>›❯$#%]$/.test(last);
  }

  // Walk pairs of dividers from bottom up, skipping any background-task status box
  for (let k = dividerIndices.length - 1; k >= 1; k--) {
    const topIdx = dividerIndices[k - 1];
    const bottomIdx = dividerIndices[k];
    if (bottomIdx - topIdx > 12) continue;

    const boxLines = tail
      .slice(topIdx + 1, bottomIdx)
      .map((l) => l.trim())
      .filter(Boolean);

    if (boxLines.length > 0 && isTaskStatusBar(boxLines[0])) {
      continue;
    }

    if (boxLines.length === 0) return true;
    const strippedLines = boxLines
      .map((l, idx) => (idx === 0 ? l.replace(/^[>›❯▶»]\s*/, '') : l).trim())
      .filter(Boolean);
    if (strippedLines.length === 0) return true;
    if (isInputPlaceholderOrTip(strippedLines.join(' '))) return true;
    return false;
  }

  return false;
}

/**
 * Checks if the input box currently contains a specific slash command (e.g. "/quota").
 * @param {string} plain
 * @param {string} cmd
 * @returns {boolean}
 */
export function hasCommandInInput(plain, cmd) {
  if (!plain || !cmd) return false;
  const lines = plain.split('\n').slice(-20);
  return lines.some((l) => new RegExp(`^[>›❯]?\\s*${cmd.replace('/', '\\/')}\\b`).test(l.trim()));
}

/**
 * Checks whether a raw ANSI line appears to be highlighted/selected via reverse video
 * or a non-default background color.
 */
function hasHighlightAnsi(rawLine) {
  if (!rawLine) return false;
  // Reverse video (\x1b[7m or ;7m) or explicit 256/RGB/16-color background (\x1b[48;... or \x1b[40-47m / 100-107m)
  return /\x1b\[(?:[0-9;]*;)?7(?:;[0-9;]*)?m/.test(rawLine) ||
    /\x1b\[(?:[0-9;]*;)?48;(?:5;\d+|2;\d+;\d+;\d+)(?:;[0-9;]*)?m/.test(rawLine) ||
    /\x1b\[(?:[0-9;]*;)?(?:4[0-7]|10[0-7])(?:;[0-9;]*)?m/.test(rawLine);
}

/**
 * Slices plain lines after the last prompt/exit line if a normal prompt is visible,
 * or returns the bottom N lines if an overlay has replaced the prompt.
 */
function getActiveTailLines(plain, maxLines = 30) {
  const lines = plain.split('\n');
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  return lines.slice(-maxLines).filter((l) => !isAgyStatusBarLine(l));
}

/**
 * Checks whether the bottom of the pane currently shows an active agy input prompt (>).
 * When an interactive overlay (/quota or /tasks) is open, the normal input prompt is hidden.
 */
export function hasActivePromptAtBottom(plain) {
  const lines = plain.split('\n');
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  const tail = lines.slice(-10).filter((l) => !isAgyStatusBarLine(l));
  const isDivider = (l) => /^[─━═]{10,}$/.test(l.trim());
  let divCount = 0;
  let hasCaret = false;
  for (const l of tail) {
    if (isDivider(l)) divCount++;
    if (/^\s*[>›❯](?:\s|$)/.test(l)) hasCaret = true;
  }
  return divCount >= 2 && hasCaret;
}

/**
 * Detects whether the pane currently displays an agy /quota overlay.
 * Filters out the persistent bottom status bar so it never false-triggers.
 * @param {string} plain
 * @returns {boolean}
 */
export function isQuotaOverlayOpen(plain) {
  if (!plain) return false;
  if (hasActivePromptAtBottom(plain)) return false;
  const tail = getActiveTailLines(plain, 60).join('\n');
  const hasQuotaTitle = /(?:^|\n)[^\n]*(?:Models\s*&\s*Quota|GEMINI\s+MODELS|CLAUDE\s+AND\s+GPT\s+MODELS|Model Quota|Usage & Quota|Quota Usage|Rate Limits?)\b/i.test(tail);
  const hasQuotaMetrics = /(?:\d+(?:\.\d+)?%\s*(?:left|used|remaining)?|Quota\s+available|Refreshes?\s+in)/i.test(tail);
  const hasDismissHint = /(?:Esc|Escape|Enter|Press\s+any\s+key)\s*(?:to\s*)?(?:close|dismiss|cancel|back|exit)/i.test(tail);
  return hasQuotaTitle && (hasQuotaMetrics || hasDismissHint);
}

/**
 * Parses /quota overlay content from captured pane output.
 * Supports both multi-line agy format:
 *   GEMINI MODELS
 *     Models within this group: ...
 *     Weekly Limit Remaining
 *       [████...] 62.60%
 *       Refreshes in 3d 13h 24m
 * and single-line fallback format.
 * @param {{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} captured
 */
export function parseQuotaPane(captured) {
  const { raw, plain, plainLines } = captured;
  const isOpen = isQuotaOverlayOpen(plain);

  let relevantLines = plainLines
    .slice(-60)
    .filter((l) => !isAgyStatusBarLine(l))
    .map(stripBoxEdges)
    .filter(Boolean);

  // If "Models & Quota" is present, slice from its last occurrence so older scrollback isn't re-parsed
  for (let i = relevantLines.length - 1; i >= 0; i--) {
    if (/^Models\s*&\s*Quota\b/i.test(relevantLines[i])) {
      relevantLines = relevantLines.slice(i);
      break;
    }
  }

  const items = [];
  let account = '';
  let currentGroup = '';
  let currentGroupModels = '';
  let pendingLabel = '';

  for (const line of relevantLines) {
    if (isBoxBorderLine(line)) continue;
    if (/^(?:Esc|Press Esc|↑\/↓|Navigate|\/quota\b|Models\s*&\s*Quota|Quota\s+Usage|Model\s+Quota|Rate\s+Limits?)/i.test(line)) {
      continue;
    }

    const accountMatch = line.match(/^Account:\s*(.+)$/i);
    if (accountMatch) {
      account = accountMatch[1].trim();
      continue;
    }

    const modelsMatch = line.match(/^Models\s+within\s+this\s+group:\s*(.+)$/i);
    if (modelsMatch) {
      currentGroupModels = modelsMatch[1].trim();
      continue;
    }

    // Group header (e.g. "GEMINI MODELS", "CLAUDE AND GPT MODELS")
    if (/\bMODELS\b/i.test(line) && !/%/.test(line)) {
      currentGroup = line.replace(/^[─━═•·:\s[\]()]+|[─━═•·:\s[\]()]+$/g, '').trim();
      currentGroupModels = '';
      pendingLabel = '';
      continue;
    }

    // Refresh / availability line following a quota bar
    if (/^(?:Refreshes?\s+in|Resets?\s+in|Quota\s+available)/i.test(line)) {
      if (items.length > 0 && !items[items.length - 1].resetText) {
        items[items.length - 1].resetText = line.trim();
      }
      continue;
    }

    // Percentage / progress bar line
    const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      const pct = parseFloat(pctMatch[1]);
      const isUsed = /\bused\b/i.test(line) && !/\bleft\b|\bremaining\b/i.test(line);
      const resetMatch = line.match(/(?:resets?\s+(?:in\s+)?|refreshes?\s+(?:in\s+)?|⟳\s*)([^•|)\]]+)/i);

      let inlineLabel = line
        .slice(0, line.indexOf(pctMatch[0]))
        .replace(/[█▓▒░■□▪▫━─═:|•·\[\]()]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const label = inlineLabel || pendingLabel || currentGroup || 'Quota';
      pendingLabel = '';

      items.push({
        label,
        group: currentGroup,
        groupModels: currentGroupModels,
        percentage: pct,
        isUsed: isUsed || /\bused\b/i.test(label) && !/\bleft\b|\bremaining\b/i.test(label),
        resetText: resetMatch ? resetMatch[1].trim() : '',
        rawLine: line
      });
      continue;
    }

    // Otherwise treat as the label for the upcoming progress bar (e.g. "Weekly Limit Remaining")
    pendingLabel = line.trim();
  }

  return {
    isOpen,
    account,
    items,
    plain: relevantLines.join('\n'),
    raw
  };
}

/**
 * Detects whether the pane currently displays an agy /tasks output detail view.
 * @param {string} plain
 * @returns {boolean}
 */
export function isTaskOutputOverlayOpen(plain) {
  if (!plain) return false;
  if (hasActivePromptAtBottom(plain)) return false;
  const tail = getActiveTailLines(plain, 15).join('\n');
  const hasOutputFooter = /↑\/↓\s*scroll\s*·\s*pgup\/pgdown\s*page.*esc\s*back/i.test(tail);
  const hasLineRange = /\(\d+[–-]\d+\s+of\s+\d+\s+lines\)/i.test(tail);
  return hasOutputFooter || (hasLineRange && /\besc\s+back\b/i.test(tail));
}

/**
 * Parses /tasks output detail view from captured pane output.
 * @param {{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} captured
 */
export function parseTaskOutputPane(captured) {
  const { raw, plain, plainLines } = captured;
  const isOpen = isTaskOutputOverlayOpen(plain);

  // Strip trailing agy status bar lines
  let endIdx = plainLines.length;
  while (endIdx > 0 && (!plainLines[endIdx - 1].trim() || isAgyStatusBarLine(plainLines[endIdx - 1]))) {
    endIdx--;
  }

  const windowLines = plainLines.slice(0, endIdx);
  let footerIdx = -1;
  let rangeIdx = -1;
  let rangeStart = null;
  let rangeEnd = null;
  let totalLines = null;

  const footerRegex = /↑\/↓\s*scroll\s*·\s*pgup\/pgdown\s*page.*esc\s*back/i;
  const rangeRegex = /^\s*\((\d+)[–-](\d+)\s+of\s+(\d+)\s+lines\)\s*$/i;

  for (let i = windowLines.length - 1; i >= Math.max(0, windowLines.length - 15); i--) {
    const line = windowLines[i];
    if (footerIdx === -1 && footerRegex.test(line)) {
      footerIdx = i;
      continue;
    }
    const m = line.match(rangeRegex);
    if (rangeIdx === -1 && m) {
      rangeIdx = i;
      rangeStart = Number(m[1]);
      rangeEnd = Number(m[2]);
      totalLines = Number(m[3]);
      break;
    }
  }

  let contentEnd = rangeIdx !== -1 ? rangeIdx : (footerIdx !== -1 ? footerIdx : windowLines.length);
  while (contentEnd > 0 && !windowLines[contentEnd - 1].trim()) {
    contentEnd--;
  }

  const visibleCount =
    rangeStart !== null && rangeEnd !== null && rangeEnd >= rangeStart
      ? Math.max(1, rangeEnd - rangeStart + 1)
      : 30;
  let contentStart = Math.max(0, contentEnd - visibleCount);

  // Never include horizontal divider lines from chat/input boxes above the output
  const isDividerLine = (l) => /^[─━═\-]{10,}$/.test(l.trim());
  for (let i = contentEnd - 1; i >= contentStart; i--) {
    if (isDividerLine(windowLines[i])) {
      contentStart = i + 1;
      break;
    }
  }

  let lines = windowLines.slice(contentStart, contentEnd);
  while (lines.length > 0 && (!lines[0].trim() || isDividerLine(lines[0]))) {
    lines.shift();
  }
  while (lines.length > 0 && (!lines[lines.length - 1].trim() || isDividerLine(lines[lines.length - 1]))) {
    lines.pop();
  }

  return {
    isOpen,
    lines,
    text: lines.join('\n'),
    rangeStart,
    rangeEnd,
    totalLines,
    plain: lines.join('\n'),
    raw
  };
}

/**
 * Detects whether the pane currently displays an agy /tasks overlay.
 * @param {string} plain
 * @returns {boolean}
 */
export function isTasksOverlayOpen(plain) {
  if (!plain) return false;
  if (hasActivePromptAtBottom(plain)) return false;
  const tailLines = getActiveTailLines(plain, 30);
  const tail = tailLines.join('\n');
  const hasTasksHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Background Tasks|Running Tasks|Active Tasks|Tasks)\b/i.test(tail);
  const hasTaskHint = /(?:↑\/↓|Esc\s+(?:to\s+)?(?:close|dismiss|back)|Press\s+Esc|\[K\]|\bK\s+(?:to\s+)?[Kk]ill|No (?:active|running|background|open)?\s*tasks)/i.test(tail);
  return hasTasksHeader && hasTaskHint;
}

/**
 * Classifies a task status string from a task line.
 * @param {string} line
 * @returns {'stalled'|'running'|'completed'|'failed'|'killed'|'unknown'}
 */
function classifyTaskStatus(line) {
  if (/\bstalled\b|\bhung\b|\btimeout\b|\btimed out\b/i.test(line)) return 'stalled';
  if (/\bkilled\b|\bcancelled\b|\bcanceled\b|\bstopped\b|\baborted\b/i.test(line)) return 'killed';
  if (/\bfailed\b|\berror\b|\bexited\b/i.test(line)) return 'failed';
  if (/\bcompleted\b|\bdone\b|\bfinished\b|\bsucceeded\b/i.test(line)) return 'completed';
  if (/\brunning\b|\bactive\b|\bin[- ]progress\b|[\u2800-\u28FF]/i.test(line)) return 'running';
  return 'unknown';
}

/**
 * Parses /tasks overlay content from captured pane output, tracking selection index.
 * @param {{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} captured
 */
export function parseTasksPane(captured) {
  const { raw, plain, rawLines, plainLines } = captured;
  const isOpen = isTasksOverlayOpen(plain);

  // Focus on the bottom 45 lines where the overlay lives
  const startOffset = Math.max(0, plainLines.length - 45);
  const windowPlain = plainLines.slice(startOffset);
  const windowRaw = rawLines.slice(startOffset);

  // Locate the Tasks header line so we don't parse chat history above the overlay
  let headerIdx = -1;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (/^(?:Background Tasks|Running Tasks|Active Tasks|Tasks)\b/i.test(cleaned)) {
      headerIdx = i;
      break;
    }
  }

  const sliceStart = headerIdx !== -1 ? headerIdx + 1 : 0;
  const tasks = [];
  let selectedIndex = -1;
  let emptyMessage = '';
  let baseTaskIndent = null;

  const cursorRegex = /^([>›❯▶»])\s*(.+)$/;
  const footerRegex = /(?:↑\/↓|Navigate|Enter\s+Select|Esc\s+(?:to\s+)?(?:close|dismiss|back|cancel)|Press\s+(?:Esc|K)|\[K\]|\bK\s+(?:to\s+)?[Kk]ill)/i;

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    // Stop if we hit the persistent bottom status bar
    if (isAgyStatusBarLine(plainLine)) {
      if (tasks.length > 0 || emptyMessage) break;
      continue;
    }

    // Stop at bottom box border once we've collected tasks
    if (/^\s*[╰└]/.test(plainLine) && (tasks.length > 0 || emptyMessage)) {
      break;
    }

    const cleaned = stripBoxEdges(plainLine);

    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (footerRegex.test(cleaned)) {
      if (tasks.length > 0 || emptyMessage) break;
      continue;
    }
    if (/^\/tasks\b/i.test(cleaned)) continue;

    if (/^no\s+(?:active|running|background|open)?\s*tasks/i.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(cursorRegex);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasHighlightAnsi(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    // Skip non-task section/status banners (e.g. "Agent Backgrounded")
    if (/^(?:agent\s+backgrounded|backgrounded\s+agents?|subagents?|background\s+shells?)\s*:?$/i.test(textWithoutCursor)) {
      continue;
    }

    const status = classifyTaskStatus(textWithoutCursor);
    const hasBulletOrSpinner = /^[●○◉◎✓✔✗✘×•\u2800-\u28FF]/.test(textWithoutCursor);
    const timeMatch = textWithoutCursor.match(/\b(\d+[hms](?:\s*\d+[ms])?)\b/);

    // Calculate indentation relative to box edge
    const leadingSpaces = plainLine.replace(/^[\s│┃]*/, (m) => m.replace(/[│┃]/g, ' ')).search(/\S/);
    const isKeyValDetail = /^(?:cmd|command|cwd|dir|status|pid|output|elapsed|started|id|exit)\s*:/i.test(textWithoutCursor);
    const isMoreIndented = baseTaskIndent !== null && leadingSpaces >= baseTaskIndent + 2;

    const isIndentedDetail =
      tasks.length > 0 &&
      !hasCursor &&
      !hasHighlight &&
      !hasBulletOrSpinner &&
      (isMoreIndented || isKeyValDetail);

    if (isIndentedDetail) {
      const prev = tasks[tasks.length - 1];
      prev.details.push(textWithoutCursor);
      if (prev.status === 'unknown') {
        const inferred = classifyTaskStatus(textWithoutCursor);
        if (inferred !== 'unknown') prev.status = inferred;
      }
      continue;
    }

    // If a line has no cursor, no highlight, no status/bullet/elapsed time, it's likely a section label, not a task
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
 * Extracts the current workspace directory name from agy's bottom status bar:
 * e.g. "Context: 14% │ Daily Left ●●●●●●● 127.96% │ agy-babysitter (main*) │ Gemini 4"
 * @param {string} plain
 * @returns {string}
 */
export function extractStatusBarWorkspace(plain) {
  if (!plain) return '';
  const lines = plain.split('\n').slice(-10);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/Context:\s*\d+%.*Daily Left/i.test(line)) {
      const parts = line.split('│').map((p) => p.trim());
      if (parts.length >= 3 && parts[2]) {
        // Strip optional git branch suffix like " (main*)"
        return parts[2].replace(/\s*\([^)]*\)\s*$/, '').trim();
      }
    }
  }
  return '';
}

/**
 * Detects whether the pane currently displays an agy /resume overlay.
 * @param {string} plain
 * @returns {boolean}
 */
export function isResumeOverlayOpen(plain) {
  if (!plain) return false;
  if (hasActivePromptAtBottom(plain)) return false;
  const tail = getActiveTailLines(plain, 35).join('\n');
  const hasFooterHint = /(?:Keyboard:\s*enter\s+Select|esc\s+Go\s+back|\[\d+-\d+\s+of\s+\d+\s+items\])/i.test(tail);
  const hasResumeHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Resume\s+Session|Resume\s+Conversation|Select\s+(?:a\s+)?Session|Recent\s+Sessions|Conversations|Resume)\b/i.test(tail);
  const hasResumeHint = /(?:↑\/↓|Enter\s+(?:to\s+)?(?:resume|select|open)|Esc\s+(?:to\s+)?(?:close|dismiss|cancel|back)|Press\s+Esc|No\s+(?:saved|previous|recent|resumable)?\s*(?:sessions|conversations))/i.test(tail);
  return hasFooterHint || (hasResumeHeader && hasResumeHint);
}

/**
 * Parses /resume overlay content from captured pane output, tracking selection index and pagination.
 * @param {{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} captured
 */
export function parseResumePane(captured) {
  const { raw, plain, rawLines, plainLines } = captured;
  const isOpen = isResumeOverlayOpen(plain);

  const startOffset = Math.max(0, plainLines.length - 65);
  const windowPlain = plainLines.slice(startOffset);
  const windowRaw = rawLines.slice(startOffset);

  // Locate the bottom footer of the /resume list (e.g. "[1-10 of 410 items]", "Keyboard: enter Select", "esc Go back")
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

  // Walk upward from footerIdx collecting only contiguous /resume rows:
  // e.g. "Smooth Chase Camera Accelerat…      drag-race     781 steps        1d ago"
  const isResumeRow = (cleaned) => {
    if (!cleaned) return false;
    const cols = cleaned.replace(/^[>›❯▶»]\s*/, '').split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    if (cols.length < 2) return false;
    return /\b\d+\s+steps?\b/i.test(cleaned) || /\b(?:\d+\s*[smhdw]\s*ago|just now|yesterday)\b/i.test(cleaned);
  };

  let sliceStart = footerIdx;
  let seenRow = false;
  for (let i = footerIdx - 1; i >= Math.max(0, footerIdx - 35); i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (!cleaned) {
      if (seenRow) break;
      continue;
    }
    if (isResumeRow(cleaned)) {
      seenRow = true;
      sliceStart = i;
    } else if (seenRow) {
      break;
    } else if (/^no\s+(?:saved|previous|recent|resumable)?\s*(?:sessions|conversations)/i.test(cleaned)) {
      sliceStart = i;
      break;
    }
  }

  const sessions = [];
  let selectedIndex = -1;
  let emptyMessage = '';

  const cursorRegex = /^([>›❯▶»])\s*(.+)$/;

  for (let i = sliceStart; i < footerIdx; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    if (isAgyStatusBarLine(plainLine)) continue;
    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (/^\/resume\b/i.test(cleaned)) continue;
    if (/^(?:Search|Filter)[:\s]/i.test(cleaned)) continue;

    if (/^no\s+(?:saved|previous|recent|resumable)?\s*(?:sessions|conversations)/i.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(cursorRegex);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasHighlightAnsi(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    // Parse multi-column row: "Title…      workspace     781 steps        1d ago"
    const cols = textWithoutCursor.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    const title = cols[0] || textWithoutCursor;
    let workspace = '';
    let steps = '';
    let timestamp = '';

    for (let c = 1; c < cols.length; c++) {
      const col = cols[c];
      if (/^\d+\s+steps?$/i.test(col)) {
        steps = col;
      } else if (/\b(?:\d+\s*[smhdw]\s*ago|just now|yesterday|\d{1,2}:\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2})\b/i.test(col)) {
        timestamp = col;
      } else if (!workspace) {
        workspace = col;
      }
    }

    const idx = sessions.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
    }

    const isCurrent =
      /(?:\(current\)|\[current\]|\bcurrent\s+session\b|\(active\))/i.test(textWithoutCursor) ||
      cols.some((c) => /^(?:current|\*)$/i.test(c));

    sessions.push({
      index: idx,
      title,
      workspace,
      cwd: workspace,
      steps,
      timestamp,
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

const THINKING_LEVEL_ORDER = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'max', 'xhigh'];

function normalizeThinkingLevel(raw) {
  if (!raw) return '';
  const lower = raw.trim().toLowerCase();
  if (lower === 'med') return 'Medium';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Extracts the active model & optional thinking level from agy's bottom status bar:
 * e.g. "... │ agy-babysitter (main*) │ Gemini 4 Hydrogen (Medium)"
 * @param {string} plain
 * @returns {{ model: string, thinkingLevel: string }}
 */
export function extractStatusBarModel(plain) {
  if (!plain) return { model: '', thinkingLevel: '' };
  const lines = plain.split('\n').slice(-10);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/Context:\s*\d+%.*Daily Left/i.test(line)) {
      const parts = line.split('│').map((p) => p.trim());
      if (parts.length >= 4 && parts[3]) {
        const rawModel = parts[3];
        const parenMatch = rawModel.match(/^(.*?)\s*\((Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh)\)\s*$/i);
        if (parenMatch) {
          return {
            model: parenMatch[1].trim(),
            thinkingLevel: normalizeThinkingLevel(parenMatch[2])
          };
        }
        return { model: rawModel, thinkingLevel: '' };
      }
    }
  }
  return { model: '', thinkingLevel: '' };
}

/**
 * Detects whether the pane currently displays an agy /model overlay.
 * @param {string} plain
 * @returns {boolean}
 */
export function isModelOverlayOpen(plain) {
  if (!plain) return false;
  if (hasActivePromptAtBottom(plain)) return false;
  const tail = getActiveTailLines(plain, 40).join('\n');
  const hasModelHeader = /(?:^|\n)\s*[╭┌│]?\s*(?:Select\s+Model|Choose\s+(?:a\s+)?Model|Model\s+Selection|Models?\s*(?:&|and)\s*Thinking|Switch\s+Model|Models?)\b/i.test(tail);
  const hasModelHint = /(?:↑\/↓|←\/→|Thinking|Effort|Reasoning|Enter\s+(?:to\s+)?(?:select|confirm)|Esc\s+(?:to\s+)?(?:close|dismiss|cancel|back)|Keyboard:)/i.test(tail);
  return hasModelHeader && hasModelHint;
}

/**
 * Parses /model overlay content from captured pane output.
 * Supports:
 * - Separate rows per model+level (e.g. "Gemini 4 Neon (Low)", "Gemini 4 Neon (Medium)")
 * - One row per model with inline/footer thinking selector (e.g. "Thinking: Low | Medium | High")
 * @param {{ raw: string, plain: string, rawLines: string[], plainLines: string[] }} captured
 */
export function parseModelPane(captured) {
  const { raw, plain, rawLines, plainLines } = captured;
  const isOpen = isModelOverlayOpen(plain);
  const statusBarModel = extractStatusBarModel(plain);

  const startOffset = Math.max(0, plainLines.length - 55);
  const windowPlain = plainLines.slice(startOffset);
  const windowRaw = rawLines.slice(startOffset);

  let headerIdx = -1;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (/^(?:Select\s+Model|Choose\s+(?:a\s+)?Model|Model\s+Selection|Models?\s*(?:&|and)\s*Thinking|Switch\s+Model|Models?)\b/i.test(cleaned)) {
      headerIdx = i;
      break;
    }
  }

  const sliceStart = headerIdx !== -1 ? headerIdx + 1 : 0;
  const models = [];
  let selectedIndex = -1;
  let thinkingOptions = [];
  let activeThinkingLevel = statusBarModel.thinkingLevel || '';
  let effortDescription = '';
  let thinkingControlMode = 'none'; // 'rows' | 'arrows' | 'none'

  const cursorRegex = /^([>›❯▶»])\s*(.+)$/;
  const footerRegex = /(?:↑\/↓|←\/→|Navigate|Keyboard:|Enter\s+(?:to\s+)?(?:select|confirm)|Esc\s+(?:to\s+)?(?:close|dismiss|back|cancel)|Press\s+Esc)/i;
  const levelRegex = /\b(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh)\b/gi;

  let inEffortSection = false;
  let effortDotIndex = -1;

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    if (isAgyStatusBarLine(plainLine)) {
      if (models.length > 0) break;
      continue;
    }
    if (/^\s*[╰└]/.test(plainLine) && models.length > 0) break;

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (/^\/model\b/i.test(cleaned)) continue;
    if (/^Search:/i.test(cleaned)) continue;

    if (footerRegex.test(cleaned)) {
      if (/←\/→|left\/right/i.test(cleaned) && /thinking|effort|level/i.test(cleaned)) {
        if (thinkingOptions.length >= 2) thinkingControlMode = 'arrows';
      }
      if (models.length > 0) break;
      continue;
    }

    if (/^(?:[▸▶>]\s*)?(?:Planner|Executor)\b/i.test(cleaned)) {
      continue;
    }

    // Detect "Effort  ◂  ●━━━◉───○───○  ▸" line
    if (/^Effort\b/i.test(cleaned) && /[●◉○◂▸]/.test(cleaned)) {
      inEffortSection = true;
      const dots = cleaned.match(/[●◉○]/g) || [];
      effortDotIndex = dots.indexOf('◉');
      continue;
    }

    // Parse the effort levels line and optional description line right below "Effort"
    if (inEffortSection) {
      const foundLevels = [];
      let m;
      levelRegex.lastIndex = 0;
      while ((m = levelRegex.exec(cleaned)) !== null) {
        const norm = normalizeThinkingLevel(m[1]);
        if (!foundLevels.includes(norm)) foundLevels.push(norm);
      }
      if (foundLevels.length >= 2 && thinkingOptions.length === 0) {
        thinkingOptions = foundLevels;
        thinkingControlMode = 'arrows';
        if (effortDotIndex >= 0 && effortDotIndex < foundLevels.length) {
          activeThinkingLevel = foundLevels[effortDotIndex];
        }
      } else if (!effortDescription) {
        effortDescription = cleaned;
      }
      continue;
    }

    // Detect single-line "Thinking: [Low] Medium High" format as fallback
    if (/^(?:Thinking|Reasoning|Effort)(?:\s+Level)?\s*[:|]/i.test(cleaned)) {
      const foundLevels = [];
      let m;
      levelRegex.lastIndex = 0;
      while ((m = levelRegex.exec(cleaned)) !== null) {
        const norm = normalizeThinkingLevel(m[1]);
        if (!foundLevels.includes(norm)) foundLevels.push(norm);
      }
      if (foundLevels.length >= 2) {
        thinkingOptions = foundLevels;
        thinkingControlMode = 'arrows';
      }
      const bracketMatch = cleaned.match(/[\[<*]\s*(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh)\s*[\]>*]/i);
      if (bracketMatch) {
        activeThinkingLevel = normalizeThinkingLevel(bracketMatch[1]);
      }
      continue;
    }

    const cursorMatch = cleaned.match(cursorRegex);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasHighlightAnsi(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    // Skip section headers inside model picker (e.g. "GEMINI MODELS", "CLAUDE")
    if (!hasCursor && !hasHighlight && /^(?:GEMINI|CLAUDE|GPT|OPENAI|ANTHROPIC|GOOGLE)(?:\s+MODELS?)?$/i.test(textWithoutCursor)) {
      continue;
    }

    const isCurrent =
      /[✓✔*]|\(current\)|\[current\]|\(active\)/i.test(textWithoutCursor) ||
      (statusBarModel.model && textWithoutCursor.toLowerCase().includes(statusBarModel.model.toLowerCase()) &&
        (!statusBarModel.thinkingLevel || textWithoutCursor.toLowerCase().includes(statusBarModel.thinkingLevel.toLowerCase())));

    const cleanTitle = textWithoutCursor
      .replace(/^[✓✔●○•*]\s*/, '')
      .replace(/\s*(?:\(current\)|\[current\]|\(active\))\s*/gi, ' ')
      .trim();

    // Check for thinking level suffix like "Gemini 4 Neon (Medium)" or "Gemini 4 Neon [High]"
    let baseName = cleanTitle;
    let rowThinkingLevel = '';
    const suffixMatch = cleanTitle.match(/^(.*?)\s*[\(\[]\s*(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh)\s*[\)\]]\s*$/i);
    if (suffixMatch) {
      baseName = suffixMatch[1].trim();
      rowThinkingLevel = normalizeThinkingLevel(suffixMatch[2]);
    }

    const idx = models.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
      if (rowThinkingLevel && !activeThinkingLevel) {
        activeThinkingLevel = rowThinkingLevel;
      }
    }

    models.push({
      index: idx,
      title: cleanTitle,
      baseName,
      thinkingLevel: rowThinkingLevel,
      isCurrent,
      selected: isSelected
    });
  }

  // Sort thinkingOptions into canonical order if extracted
  if (thinkingOptions.length > 1) {
    thinkingOptions.sort(
      (a, b) => THINKING_LEVEL_ORDER.indexOf(a.toLowerCase()) - THINKING_LEVEL_ORDER.indexOf(b.toLowerCase())
    );
  }

  // Check if rows themselves encode multiple thinking levels per base model
  const baseCounts = new Map();
  for (const m of models) {
    if (m.thinkingLevel) {
      if (!baseCounts.has(m.baseName)) baseCounts.set(m.baseName, new Set());
      baseCounts.get(m.baseName).add(m.thinkingLevel);
    }
  }
  const hasRowLevels = Array.from(baseCounts.values()).some((set) => set.size > 1);
  if (hasRowLevels) {
    thinkingControlMode = 'rows';
  }

  return {
    isOpen,
    models,
    selectedIndex,
    thinkingControlMode,
    thinkingOptions,
    activeThinkingLevel,
    effortDescription,
    currentModel: statusBarModel.model,
    plain: windowPlain
      .slice(sliceStart)
      .filter((l) => !isAgyStatusBarLine(l))
      .map(stripBoxEdges)
      .filter(Boolean)
      .join('\n'),
    raw
  };
}

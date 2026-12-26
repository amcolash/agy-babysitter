import { buildCapturedFromRaw } from './tui/capture.js';
import { detectRegions } from './tui/regions.js';
import { classifyScreen, ensureCaptured, hasPromptCaret } from './tui/classifier.js';
import { normalizeThinkingLevel } from './tui/modelParser.js';

export { captureSessionPane } from './tui/capture.js';
export { classifyScreen };
export { parseQuotaPane } from './tui/quotaParser.js';
export { parseTasksPane, parseTaskOutputPane, classifyTaskStatus } from './tui/tasksParser.js';
export { parseResumePane, findResumeSessionIndex, isValidAutoRenameDir } from './tui/resumeParser.js';
export { parseModelPane, normalizeThinkingLevel } from './tui/modelParser.js';
export { parseAgentsPane } from './tui/agentsParser.js';
export { parseArtifactsPane } from './tui/artifactsParser.js';

function isAgyStatusBarLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return false;
  return (
    /Context:\s*\d+%/i.test(trimmed) ||
    /Quota\s+\d+[hd]\b/i.test(trimmed) ||
    /Daily\s+Left\b/i.test(trimmed)
  );
}

const STATUS_CONTEXT_RE = /^Context:\s*\d+%/i;
const STATUS_QUOTA_RE = /^(?:Daily\s+Left|Quota\s+\d+[hd]|Weekly|5-Hour)\b/i;
const STATUS_MODEL_RE = /\b(?:Gemini|Claude|GPT|OpenAI|Anthropic|Llama|Mistral|Qwen|DeepSeek|o[134]-?|Sonnet|Opus|Haiku|Neon|Helium|Carbon|Hydrogen|Argon|Orchestrator)\b/i;
const STATUS_PCT_RE = /^\d+(?:\.\d+)?%\s*(?:left|remaining|used)?$/i;

function splitStatusBarSegments(line) {
  return line
    .split(/[│┃|]/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function getEffectiveMetaWidth(meta) {
  if (!meta) return null;
  if (typeof meta.width === 'number' && meta.width > 0) return meta.width;
  if (meta.pane && typeof meta.pane.width === 'number' && meta.pane.width > 0) {
    return meta.pane.width;
  }
  return null;
}

function isStatusBarTruncated(line, segments, meta) {
  const trimmedEnd = line.trimEnd();
  const width = getEffectiveMetaWidth(meta);
  if (width && trimmedEnd.length >= width - 1) {
    return true;
  }
  const lastSeg = segments[segments.length - 1] || '';
  if (/\([^)]*$/.test(lastSeg)) {
    return true;
  }
  if (!width && /Daily\s+Left/i.test(line) && !segments.some((s) => STATUS_MODEL_RE.test(s))) {
    return true;
  }
  return false;
}

function isQuotaOrContextSegment(seg) {
  return (
    STATUS_CONTEXT_RE.test(seg) ||
    STATUS_QUOTA_RE.test(seg) ||
    STATUS_PCT_RE.test(seg) ||
    /[●○]{3,}/.test(seg) ||
    /⟳/.test(seg)
  );
}

function getStatusBarLinesFromInput(input) {
  const captured = ensureCaptured(input);
  const plainLines = captured.plainLines || [];
  const meta = captured.meta || null;
  return { lines: plainLines.slice(-10), meta };
}

function isInputPlaceholderOrTip(text) {
  if (!text) return true;
  const t = text.trim();
  if (!t) return true;

  if (/^[>›❯▶»]$/.test(t)) return true;

  if (/^(accept-edits|plan|bypass|auto|default)\s+mode\b/i.test(t)) {
    return true;
  }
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
 * Prefers `detectRegions(captured).inputBox` + cell-grid `isAllDim` placeholder
 * styling when ANSI info is available, falling back to English tip regexes.
 * @param {string|Object} input - plain/raw string or captured pane object
 * @returns {boolean}
 */
export function isInputBoxEmpty(input) {
  if (!input) return false;
  const captured = ensureCaptured(input);
  const regions = detectRegions(captured);
  const box = regions.inputBox;

  if (!box) {
    const lines = captured.plainLines || [];
    let last = '';
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i] && lines[i].trim()) {
        last = lines[i].trim();
        break;
      }
    }
    return /^[>›❯$#%]$/.test(last);
  }

  const nonEmptyIndices = [];
  for (let i = 0; i < box.lines.length; i++) {
    if (box.lines[i] && box.lines[i].trim()) {
      nonEmptyIndices.push(i);
    }
  }

  if (nonEmptyIndices.length === 0) return true;

  const strippedLines = nonEmptyIndices
    .map((idx, pos) => {
      const trimmed = box.lines[idx].trim();
      return (pos === 0 ? trimmed.replace(/^[>›❯▶»]\s*/, '') : trimmed).trim();
    })
    .filter(Boolean);

  if (strippedLines.length === 0) return true;

  const parsedLines = box.parsedLines || [];
  if (parsedLines.length > 0) {
    const hasAllDimContent = nonEmptyIndices.every((idx) => {
      const parsed = parsedLines[idx];
      if (!parsed) return false;
      const lineText = (parsed.plain || '').trim().replace(/^[>›❯▶»]\s*/, '').trim();
      if (!lineText) return true;
      return parsed.isAllDim === true;
    });
    if (hasAllDimContent) return true;
  }

  if (isInputPlaceholderOrTip(strippedLines.join(' '))) return true;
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
 * Checks whether the bottom of the pane currently shows an active agy input prompt (>).
 * @param {string|Object} input - plain/raw string or captured pane object
 * @returns {boolean}
 */
export function hasActivePromptAtBottom(input) {
  if (!input) return false;
  const captured = typeof input === 'string' ? buildCapturedFromRaw(input) : input;
  const cls = classifyScreen(captured);
  if (cls.state === 'idle_prompt') return true;
  if (cls.state === 'thinking') {
    return Boolean(!cls.regions.overlayBox && hasPromptCaret(cls.regions.inputBox));
  }
  return false;
}

export function isQuotaOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_quota';
}

export function isTaskOutputOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_task_output';
}

export function isTasksOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_tasks_list';
}

export function isResumeOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_resume';
}

export function isModelOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_model';
}

export function isAgentsOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_agents';
}

export function isArtifactsOverlayOpen(input) {
  if (!input) return false;
  return classifyScreen(input).state === 'overlay_artifacts';
}

/**
 * Extracts the current workspace directory name from agy's bottom status bar.
 * Returns '' if the status bar line appears truncated at a narrow pane width.
 * @param {string|Object} input
 * @returns {string}
 */
export function extractStatusBarWorkspace(input) {
  if (!input) return '';
  const { lines, meta } = getStatusBarLinesFromInput(input);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!isAgyStatusBarLine(line)) continue;
    const segments = splitStatusBarSegments(line);
    if (segments.length < 2) continue;

    if (isStatusBarTruncated(line, segments, meta)) {
      return '';
    }

    for (const seg of segments) {
      if (isQuotaOrContextSegment(seg) || STATUS_MODEL_RE.test(seg)) continue;
      const ws = seg.replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (ws) return ws;
    }
  }
  return '';
}

/**
 * Extracts the active model & optional thinking level from agy's bottom status bar
 * semantically (independent of segment ordering or whether "Daily Left" is shown).
 * @param {string|Object} input
 * @returns {{ model: string, thinkingLevel: string }}
 */
export function extractStatusBarModel(input) {
  if (!input) return { model: '', thinkingLevel: '' };
  const { lines } = getStatusBarLinesFromInput(input);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!isAgyStatusBarLine(line)) continue;
    const segments = splitStatusBarSegments(line);
    for (const seg of segments) {
      if (isQuotaOrContextSegment(seg)) continue;
      if (!STATUS_MODEL_RE.test(seg)) continue;
      const parenMatch = seg.match(/^(.*?)\s*\((Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh)\)\s*$/i);
      if (parenMatch) {
        return {
          model: parenMatch[1].trim(),
          thinkingLevel: normalizeThinkingLevel(parenMatch[2])
        };
      }
      return { model: seg, thinkingLevel: '' };
    }
  }
  return { model: '', thinkingLevel: '' };
}

import { stripAnsi, hasRowHighlight } from './ansi.js';
import { classifyScreen, ensureCaptured } from './classifier.js';

function stripBoxEdges(line) {
  return line
    .replace(/^[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+/, '')
    .replace(/[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+$/, '')
    .trim();
}

function isBoxBorderLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return true;
  return /^[╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═\s]+$/.test(trimmed);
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

const CURSOR_RE = /^([>›❯▶»])\s*(.+)$/;
const HEADER_RE = /^Artifacts(?:\s*\(\d+\)|\s*[:·•\-—].*)?$/i;
const TABLE_HEADER_RE = /^(?:Name|Title|Artifact|File)\s{2,}(?:Path|Status|Updated|Modified|Type)/i;
const TIP_OR_HINT_RE = /^(?:(?:[└╰│]\s*)?(?:Tip|Note|Hint)\s*:|esc\s+(?:Dismiss|Close|Go\s+Back)\b|Keyboard\s*:)/i;
const FOOTER_RE = /(?:Keyboard:.*(?:p\s+preview|open\s+in\s+editor)|ctrl\+g\s+open\s+in\s+editor|esc\s+Dismiss)/i;

/**
 * Parses agy's `/artifact` overlay from captured pane output or raw ANSI string.
 * @param {string|Object} input
 * @returns {{
 *   isOpen: boolean,
 *   artifacts: Array<{ index: number, title: string, path: string, status: string, selected: boolean, rawLine: string }>,
 *   selectedIndex: number,
 *   emptyMessage: string,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseArtifactsPane(input) {
  const captured = ensureCaptured(input);
  const raw = typeof captured.raw === 'string' ? captured.raw : '';
  const rawLines = Array.isArray(captured.rawLines) ? captured.rawLines : raw.split('\n');
  const plainLines = Array.isArray(captured.plainLines) ? captured.plainLines : stripAnsi(raw).split('\n');

  const cls = classifyScreen(captured);
  const isOpen = cls.state === 'overlay_artifacts';

  const statusStart = cls.regions?.statusBar ? cls.regions.statusBar.start : plainLines.length;
  const searchStart = cls.regions?.inputBox ? cls.regions.inputBox.bottomDivider + 1 : Math.max(0, statusStart - 45);
  const windowPlain = plainLines.slice(searchStart, statusStart);
  const windowRaw = rawLines.slice(searchStart, statusStart);

  let headerIdx = -1;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (HEADER_RE.test(cleaned)) {
      headerIdx = i;
      break;
    }
  }

  const sliceStart = headerIdx !== -1 ? headerIdx + 1 : 0;
  const artifacts = [];
  let selectedIndex = -1;
  let emptyMessage = '';

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';
    if (isAgyStatusBarLine(plainLine)) break;

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (FOOTER_RE.test(cleaned)) break;
    if (HEADER_RE.test(cleaned) || TABLE_HEADER_RE.test(cleaned) || TIP_OR_HINT_RE.test(cleaned)) continue;
    if (/^\/artifact\b/i.test(cleaned)) continue;

    if (/^no\s+artifacts\.?$/i.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(CURSOR_RE);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasRowHighlight(rawLine);
    const body = cursorMatch ? cursorMatch[2].trim() : cleaned;

    const cols = body.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    const title = cols[0] || body;
    let artifactPath = '';
    let status = '';
    for (let c = 1; c < cols.length; c++) {
      if (/[/.\\]/.test(cols[c]) && !artifactPath) {
        artifactPath = cols[c];
      } else if (!status) {
        status = cols[c];
      }
    }

    const idx = artifacts.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
    }

    artifacts.push({
      index: idx,
      title,
      path: artifactPath,
      status,
      selected: isSelected,
      rawLine: cleaned
    });
  }

  return {
    isOpen,
    artifacts,
    selectedIndex,
    emptyMessage,
    plain: windowPlain
      .filter((l) => !isAgyStatusBarLine(l))
      .map(stripBoxEdges)
      .filter(Boolean)
      .join('\n'),
    raw
  };
}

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
const FOOTER_RE = /(?:Keyboard:.*(?:Kill\s+Active\s+Subagent|Select\s*\/\s*Toggle|Navigate)|k\s+Kill\s+Active\s+Subagent|↑\/↓\s+Navigate.*esc\s+(?:Go\s+Back|Dismiss|Close))/i;
const TIP_OR_HINT_RE = /^(?:(?:[└╰│]\s*)?(?:Tip|Note|Hint)\s*:|esc\s+(?:Go\s+Back|Dismiss|Close)\b|Keyboard\s*:)/i;

/**
 * Parses agy's `/agents` overlay from captured pane output or raw ANSI string.
 * @param {string|Object} input
 * @returns {{
 *   isOpen: boolean,
 *   agents: Array<{ index: number, name: string, description: string, active: boolean, selected: boolean, rawLine: string }>,
 *   selectedIndex: number,
 *   createPaths: { workspace: string, global: string },
 *   emptyMessage: string,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseAgentsPane(input) {
  const captured = ensureCaptured(input);
  const raw = typeof captured.raw === 'string' ? captured.raw : '';
  const rawLines = Array.isArray(captured.rawLines) ? captured.rawLines : raw.split('\n');
  const plainLines = Array.isArray(captured.plainLines) ? captured.plainLines : stripAnsi(raw).split('\n');

  const cls = classifyScreen(captured);
  const isOpen = cls.state === 'overlay_agents';

  const statusStart = cls.regions?.statusBar ? cls.regions.statusBar.start : plainLines.length;
  const searchStart = cls.regions?.inputBox ? cls.regions.inputBox.bottomDivider + 1 : Math.max(0, statusStart - 45);
  const windowPlain = plainLines.slice(searchStart, statusStart);
  const windowRaw = rawLines.slice(searchStart, statusStart);

  const createPaths = { workspace: '', global: '' };
  let headerIdx = -1;

  for (let i = 0; i < windowPlain.length; i++) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    const wsMatch = cleaned.match(/^Workspace:\s*(.+)$/i);
    if (wsMatch) {
      createPaths.workspace = wsMatch[1].trim();
      continue;
    }
    const globalMatch = cleaned.match(/^Global:\s*(.+)$/i);
    if (globalMatch) {
      createPaths.global = globalMatch[1].trim();
      continue;
    }
    if (/^(?:Available\s+Agents|Active\s+Subagents|Agents)\s*:?$/i.test(cleaned)) {
      headerIdx = i;
    }
  }

  const sliceStart = headerIdx !== -1 ? headerIdx + 1 : 0;
  const agents = [];
  let selectedIndex = -1;
  let emptyMessage = '';

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';
    if (isAgyStatusBarLine(plainLine)) break;

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (FOOTER_RE.test(cleaned)) break;
    if (TIP_OR_HINT_RE.test(cleaned)) continue;
    if (/^\/agents\b/i.test(cleaned)) continue;
    if (/^(?:Create\s+New\s+Agents|Workspace:|Global:)/i.test(cleaned)) continue;

    if (/^no\s+(?:available|active)?\s*(?:agents|subagents)/i.test(cleaned)) {
      emptyMessage = cleaned;
      continue;
    }

    const cursorMatch = cleaned.match(CURSOR_RE);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasRowHighlight(rawLine);
    let body = cursorMatch ? cursorMatch[2].trim() : cleaned;

    // Leading dot / indicator: "● default  Default agent" or "○ research  Read-only"
    let active = false;
    const glyphMatch = body.match(/^([●◉✓✔○◎•])\s*(.+)$/);
    if (glyphMatch) {
      active = /[●◉✓✔]/.test(glyphMatch[1]);
      body = glyphMatch[2].trim();
    }

    const cols = body.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    let name = cols[0] || body;
    let description = cols.length > 1 ? cols.slice(1).join(' ') : '';
    if (!description) {
      const singleSplit = body.match(/^(\S+)\s+(.+)$/);
      if (singleSplit) {
        name = singleSplit[1];
        description = singleSplit[2];
      }
    }

    const idx = agents.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
    }

    agents.push({
      index: idx,
      name,
      description,
      active,
      selected: isSelected,
      rawLine: cleaned
    });
  }

  return {
    isOpen,
    agents,
    selectedIndex,
    createPaths,
    emptyMessage,
    plain: windowPlain
      .filter((l) => !isAgyStatusBarLine(l))
      .map(stripBoxEdges)
      .filter(Boolean)
      .join('\n'),
    raw
  };
}

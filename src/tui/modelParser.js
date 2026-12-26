import { stripAnsi, parseAnsiLine, hasRowHighlight } from './ansi.js';
import { classifyScreen, ensureCaptured } from './classifier.js';
import { detectRegions } from './regions.js';

const STATUS_CONTEXT_RE = /^Context:\s*\d+%/i;
const STATUS_QUOTA_RE = /^(?:Daily\s+Left|Quota\s+\d+[hd]|Weekly|5-Hour)\b/i;
const STATUS_MODEL_RE = /\b(?:Gemini|Claude|GPT|OpenAI|Anthropic|Llama|Mistral|Qwen|DeepSeek|Grok|o[134]-?|Sonnet|Opus|Haiku|Neon|Helium|Carbon|Hydrogen|Argon|Orchestrator)\b/i;
const STATUS_PCT_RE = /^\d+(?:\.\d+)?%\s*(?:left|remaining|used)?$/i;

const MODEL_HEADER_RE = /^(?:Select\s+Model|Choose\s+(?:a\s+)?Model|Model\s+Selection|Models?\s*(?:&|and)\s*Thinking|Switch\s+Model|Models?)\b/i;
const CURSOR_RE = /^([>›❯▶»])\s*(.+)$/;
const FOOTER_RE = /(?:↑\/↓|←\/→|Navigate|Keyboard:|Enter\s+(?:to\s+)?(?:select|confirm)|Esc\s+(?:to\s+)?(?:close|dismiss|back|cancel)|Press\s+Esc|pgup\/pgdown|Tab\s+to\s+)/i;
const KNOWN_LEVEL_RE = /\b(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh|Ultra)\b/gi;
const BRACKET_LEVEL_RE = /[\[<*]\s*(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh|Ultra|[A-Za-z][A-Za-z0-9-]*)\s*[\]>*]/i;
const ROW_THINKING_SUFFIX_RE = /^(.*?)\s*[\(\[]\s*(Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh|Ultra)\s*[\)\]]\s*$/i;
const CURRENT_BADGE_RE = /[✓✔]|\(current\)|\[current\]|\(active\)/i;

const SECTION_HEADER_RE = /^(?:(?:GEMINI|CLAUDE|GPT|OPENAI|ANTHROPIC|GOOGLE|RECOMMENDED|OTHER|AVAILABLE|REASONING|LEGACY|EXPERIMENTAL|DEFAULT)(?:\s+(?:AND|&)\s+(?:GEMINI|CLAUDE|GPT|OPENAI|ANTHROPIC|GOOGLE))?(?:\s+MODELS?)?|MODELS?)$/i;
const WARNING_OR_PROSE_PREFIX_RE = /^(?:[⚠ℹⓘ•※]|Note:|Warning:|Tip:|Info:|Hint:|Deprecated:|Notice:|Disclaimer:)/i;
const MODEL_NAME_PATTERN_RE = /^(?:Gemini|Claude|GPT|OpenAI|Anthropic|Llama|Mistral|Qwen|DeepSeek|Grok|o[134]-?|Sonnet|Opus|Haiku|Orchestrator|Codex|Composer|Auto)\b/i;
const MODEL_SLUG_RE = /^[a-z0-9]+(?:[-_.][a-z0-9]+){2,}$/i;

function stripBoxEdges(line) {
  return (line || '')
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

function isQuotaOrContextSegment(seg) {
  return (
    STATUS_CONTEXT_RE.test(seg) ||
    STATUS_QUOTA_RE.test(seg) ||
    STATUS_PCT_RE.test(seg) ||
    /[●○]{3,}/.test(seg) ||
    /⟳/.test(seg)
  );
}

function normalizeModelName(name) {
  return (name || '')
    .replace(/^[✓✔●○•]\s*/, '')
    .replace(/\s*(?:\(current\)|\[current\]|\(active\))\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Normalizes a thinking/effort level label for consistent display and comparison.
 * Preserves baseline capitalization (e.g. 'med' -> 'Medium', 'XHigh' -> 'Xhigh').
 * @param {string} raw
 * @returns {string}
 */
export function normalizeThinkingLevel(raw) {
  if (!raw) return '';
  const lower = raw.trim().toLowerCase();
  if (lower === 'med') return 'Medium';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function extractStatusBarModelFromRegions(regions, plainLines) {
  const statusLines = regions?.statusBar?.lines || plainLines.slice(-10);
  for (let i = statusLines.length - 1; i >= 0; i--) {
    const line = statusLines[i];
    if (!isAgyStatusBarLine(line)) continue;
    const segments = line.split(/[│┃|]/).map((p) => p.trim()).filter(Boolean);
    for (const seg of segments) {
      if (isQuotaOrContextSegment(seg)) continue;
      if (!STATUS_MODEL_RE.test(seg)) continue;
      const parenMatch = seg.match(/^(.*?)\s*\((Off|None|Minimal|Low|Med(?:ium)?|High|Max|XHigh|Ultra)\)\s*$/i);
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

/**
 * Extracts effort/thinking level options in exact visual left-to-right order
 * along with character positions for ANSI-based active level detection.
 * @param {string} cleaned
 * @returns {Array<{ label: string, rawToken: string, start: number, end: number, bracketed: boolean }>}
 */
function extractEffortTokens(cleaned) {
  const tokens = [];
  const tokenRe = /([\[<*]?)\b([A-Za-z][A-Za-z0-9-]*)\b([\]>*]?)/g;
  let m;
  let hasKnownLevel = false;

  while ((m = tokenRe.exec(cleaned)) !== null) {
    const rawToken = m[2];
    const open = m[1];
    const close = m[3];
    const bracketed = Boolean((open === '[' && close === ']') || (open === '<' && close === '>') || (open === '*' && close === '*'));
    const norm = normalizeThinkingLevel(rawToken);
    if (/^(?:off|none|minimal|low|med(?:ium)?|high|max|xhigh|ultra)$/i.test(rawToken)) {
      hasKnownLevel = true;
    }
    tokens.push({
      label: norm,
      rawToken,
      start: m.index + open.length,
      end: m.index + open.length + rawToken.length,
      bracketed
    });
  }

  // Filter out pure prose lines: require at least one known level token and
  // keep only short, single-word labels (no duplicates).
  if (!hasKnownLevel || tokens.length < 2) {
    // Fallback to known-level regex in case extra words appear (e.g. "Thinking: Low Medium")
    const fallback = [];
    KNOWN_LEVEL_RE.lastIndex = 0;
    while ((m = KNOWN_LEVEL_RE.exec(cleaned)) !== null) {
      const norm = normalizeThinkingLevel(m[1]);
      if (!fallback.some((t) => t.label === norm)) {
        const before = cleaned[m.index - 1] || '';
        const after = cleaned[m.index + m[1].length] || '';
        const bracketed =
          (before === '[' && after === ']') ||
          (before === '<' && after === '>') ||
          (before === '*' && after === '*');
        fallback.push({
          label: norm,
          rawToken: m[1],
          start: m.index,
          end: m.index + m[1].length,
          bracketed
        });
      }
    }
    return fallback;
  }

  // Check if the line looks like a clean effort level bar (only whitespace & brackets between tokens)
  const stripped = cleaned.replace(/[\[\]<>*|/·•\s]/g, '');
  const joined = tokens.map((t) => t.rawToken).join('');
  if (stripped !== joined) {
    // Contains extra prose/punctuation — fall back to known levels only
    const fallback = [];
    KNOWN_LEVEL_RE.lastIndex = 0;
    while ((m = KNOWN_LEVEL_RE.exec(cleaned)) !== null) {
      const norm = normalizeThinkingLevel(m[1]);
      if (!fallback.some((t) => t.label === norm)) {
        const before = cleaned[m.index - 1] || '';
        const after = cleaned[m.index + m[1].length] || '';
        const bracketed =
          (before === '[' && after === ']') ||
          (before === '<' && after === '>') ||
          (before === '*' && after === '*');
        fallback.push({
          label: norm,
          rawToken: m[1],
          start: m.index,
          end: m.index + m[1].length,
          bracketed
        });
      }
    }
    return fallback;
  }

  // Deduplicate preserving exact left-to-right visual order
  const deduped = [];
  for (const tok of tokens) {
    if (!deduped.some((t) => t.label === tok.label)) {
      deduped.push(tok);
    }
  }
  return deduped;
}

/**
 * Detects the active effort level from ANSI styling (bold, inverse, bg highlight,
 * or non-dim token) on the effort levels line when no `◉` dot marker is present.
 * @param {string} rawLine
 * @param {string} cleaned
 * @param {Array<{ label: string, rawToken: string, start: number, end: number, bracketed: boolean }>} tokens
 * @returns {string}
 */
function detectActiveEffortFromAnsi(rawLine, cleaned, tokens) {
  if (!rawLine || tokens.length < 2) return '';
  const parsed = parseAnsiLine(rawLine);
  if (!parsed || !parsed.cells || parsed.cells.length === 0) return '';

  // Find offset of `cleaned` inside `parsed.plain`
  const baseOffset = parsed.plain.indexOf(cleaned);
  if (baseOffset < 0) return '';

  const stats = tokens.map((tok) => {
    const slice = parsed.cells.slice(baseOffset + tok.start, baseOffset + tok.end);
    const nonSpace = slice.filter((c) => !/\s/.test(c.ch));
    if (nonSpace.length === 0) {
      return { label: tok.label, bold: false, highlighted: false, dim: false };
    }
    const bold = nonSpace.every((c) => c.bold);
    const highlighted = nonSpace.every((c) => c.inverse || c.bg !== null);
    const dim = nonSpace.every((c) => c.dim);
    return { label: tok.label, bold, highlighted, dim };
  });

  // Prefer inverse/bg highlight if it marks a strict subset (ideally 1)
  const highlighted = stats.filter((s) => s.highlighted);
  if (highlighted.length === 1) return highlighted[0].label;

  // Next prefer bold if it marks a strict subset (ideally 1)
  const bolded = stats.filter((s) => s.bold);
  if (bolded.length === 1) return bolded[0].label;

  // Next check if all other tokens are dimmed except one
  const nonDim = stats.filter((s) => !s.dim);
  if (nonDim.length === 1 && stats.some((s) => s.dim)) return nonDim[0].label;

  return '';
}

function isLikelyModelRow(textWithoutCursor, hasCursor, hasHighlight, hasCurrentBadge) {
  if (hasCursor || hasHighlight || hasCurrentBadge) return true;
  if (!textWithoutCursor) return false;
  if (SECTION_HEADER_RE.test(textWithoutCursor)) return false;
  if (WARNING_OR_PROSE_PREFIX_RE.test(textWithoutCursor)) return false;
  if (/:$/.test(textWithoutCursor)) return false;
  if (/[.!?]$/.test(textWithoutCursor) && textWithoutCursor.split(/\s+/).length >= 4) return false;

  if (ROW_THINKING_SUFFIX_RE.test(textWithoutCursor)) return true;
  if (MODEL_NAME_PATTERN_RE.test(textWithoutCursor)) return true;
  if (MODEL_SLUG_RE.test(textWithoutCursor)) return true;
  return false;
}

/**
 * Parses /model overlay content from captured pane output or a raw ANSI string.
 * Scoped strictly to the detected overlay region above the status bar.
 * Preserves exact left-to-right visual order of `thinkingOptions`.
 *
 * @param {string|Object} input - Captured pane object or raw ANSI string
 * @returns {{
 *   isOpen: boolean,
 *   models: Array<{ index: number, title: string, baseName: string, thinkingLevel: string, isCurrent: boolean, selected: boolean, isSelectable: boolean }>,
 *   selectedIndex: number,
 *   thinkingControlMode: 'rows'|'arrows'|'none',
 *   thinkingOptions: string[],
 *   activeThinkingLevel: string,
 *   effortDescription: string,
 *   currentModel: string,
 *   plain: string,
 *   raw: string
 * }}
 */
export function parseModelPane(input) {
  const captured = ensureCaptured(input);
  const raw = typeof captured.raw === 'string' ? captured.raw : (captured.rawLines || []).join('\n');
  const plainLines = captured.plainLines || stripAnsi(raw).split('\n');
  const rawLines = captured.rawLines || raw.split('\n');

  const cls = classifyScreen(captured);
  const regions = cls.regions || detectRegions(captured);
  const isOpen = cls.state === 'overlay_model';
  const statusBarModel = extractStatusBarModelFromRegions(regions, plainLines);

  // Scope strictly to the detected overlayBox when present
  let windowPlain;
  let windowRaw;
  if (regions.overlayBox) {
    windowPlain = regions.overlayBox.lines;
    windowRaw =
      regions.overlayBox.rawLines && regions.overlayBox.rawLines.length === windowPlain.length
        ? regions.overlayBox.rawLines
        : rawLines.slice(regions.overlayBox.start, regions.overlayBox.end + 1);
  } else {
    const endIdx = regions.statusBar ? regions.statusBar.start : plainLines.length;
    const startOffset = Math.max(0, endIdx - 55);
    windowPlain = plainLines.slice(startOffset, endIdx);
    windowRaw = rawLines.slice(startOffset, endIdx);
  }

  let headerIdx = -1;
  for (let i = windowPlain.length - 1; i >= 0; i--) {
    const cleaned = stripBoxEdges(windowPlain[i]);
    if (MODEL_HEADER_RE.test(cleaned)) {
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

  let inEffortSection = false;
  let effortDotIndex = -1;

  for (let i = sliceStart; i < windowPlain.length; i++) {
    const plainLine = windowPlain[i];
    const rawLine = windowRaw[i] || '';

    if (isAgyStatusBarLine(plainLine)) {
      if (models.length > 0) break;
      continue;
    }
    if (/^\s*[╰└]/.test(plainLine) && (models.length > 0 || inEffortSection)) {
      break;
    }

    const cleaned = stripBoxEdges(plainLine);
    if (!cleaned || isBoxBorderLine(cleaned)) continue;
    if (/^\/model\b/i.test(cleaned)) continue;
    if (/^(?:Search|Filter):/i.test(cleaned)) continue;

    if (FOOTER_RE.test(cleaned)) {
      if (/←\/→|left\/right/i.test(cleaned) && /thinking|effort|level/i.test(cleaned)) {
        if (thinkingOptions.length >= 2) thinkingControlMode = 'arrows';
      }
      if (models.length > 0 || inEffortSection) break;
      continue;
    }

    if (/^(?:[▸▶>]\s*)?(?:Planner|Executor)\b/i.test(cleaned)) {
      continue;
    }

    // Detect "Effort  ◂  ●━━━◉───○───○  ▸" slider line
    if (/^Effort\b/i.test(cleaned) && /[●◉○◂▸━─]/.test(cleaned)) {
      inEffortSection = true;
      const dots = cleaned.match(/[●◉○]/g) || [];
      effortDotIndex = dots.indexOf('◉');
      continue;
    }

    // Parse the effort levels line and optional description line right below "Effort"
    if (inEffortSection) {
      if (thinkingOptions.length === 0) {
        const tokens = extractEffortTokens(cleaned);
        if (tokens.length >= 2) {
          // Preserve exact visual left-to-right display order (no sorting!)
          thinkingOptions = tokens.map((t) => t.label);
          thinkingControlMode = 'arrows';

          const bracketed = tokens.find((t) => t.bracketed);
          if (bracketed) {
            activeThinkingLevel = bracketed.label;
          } else if (effortDotIndex >= 0 && effortDotIndex < thinkingOptions.length) {
            activeThinkingLevel = thinkingOptions[effortDotIndex];
          } else {
            const ansiActive = detectActiveEffortFromAnsi(rawLine, cleaned, tokens);
            if (ansiActive) {
              activeThinkingLevel = ansiActive;
            }
          }
          continue;
        }
      }
      if (!effortDescription) {
        effortDescription = cleaned;
      }
      continue;
    }

    // Detect single-line "Thinking: [Low] Medium High" format as fallback
    if (/^(?:Thinking|Reasoning|Effort)(?:\s+Level)?\s*[:|]/i.test(cleaned)) {
      const colonIdx = cleaned.search(/[:|]/);
      const afterLabel = colonIdx >= 0 ? cleaned.slice(colonIdx + 1).trim() : cleaned;
      const tokens = extractEffortTokens(afterLabel);
      if (tokens.length >= 2) {
        // Preserve exact visual left-to-right display order (no sorting!)
        thinkingOptions = tokens.map((t) => t.label);
        thinkingControlMode = 'arrows';

        const bracketed = tokens.find((t) => t.bracketed);
        if (bracketed) {
          activeThinkingLevel = bracketed.label;
        } else {
          const ansiActive = detectActiveEffortFromAnsi(rawLine, afterLabel, tokens);
          if (ansiActive) {
            activeThinkingLevel = ansiActive;
          } else {
            const bm = afterLabel.match(BRACKET_LEVEL_RE);
            if (bm) activeThinkingLevel = normalizeThinkingLevel(bm[1]);
          }
        }
      }
      continue;
    }

    const cursorMatch = cleaned.match(CURSOR_RE);
    const hasCursor = Boolean(cursorMatch);
    const hasHighlight = hasRowHighlight(rawLine);
    const textWithoutCursor = cursorMatch ? cursorMatch[2].trim() : cleaned;

    // Skip section headers inside model picker (e.g. "GEMINI MODELS", "CLAUDE")
    if (!hasCursor && !hasHighlight && SECTION_HEADER_RE.test(textWithoutCursor)) {
      continue;
    }

    const hasCurrentBadge = CURRENT_BADGE_RE.test(textWithoutCursor);
    if (!isLikelyModelRow(textWithoutCursor, hasCursor, hasHighlight, hasCurrentBadge)) {
      continue;
    }

    const cleanTitle = textWithoutCursor
      .replace(/^[✓✔●○•]\s*/, '')
      .replace(/\s*(?:\(current\)|\[current\]|\(active\))\s*/gi, ' ')
      .trim();

    // Check for thinking level suffix like "Gemini 4 Neon (Medium)" or "Gemini 4 Neon [High]"
    let baseName = cleanTitle;
    let rowThinkingLevel = '';
    const suffixMatch = cleanTitle.match(ROW_THINKING_SUFFIX_RE);
    if (suffixMatch) {
      baseName = suffixMatch[1].trim();
      rowThinkingLevel = normalizeThinkingLevel(suffixMatch[2]);
    }

    // Exact/normalized name matching prevents short names from falsely matching longer siblings
    const normStatusModel = normalizeModelName(statusBarModel.model);
    const normBaseName = normalizeModelName(baseName);
    const normTitle = normalizeModelName(cleanTitle);
    const exactModelMatch = Boolean(
      normStatusModel && (normTitle === normStatusModel || normBaseName === normStatusModel)
    );
    const thinkingMatches =
      !statusBarModel.thinkingLevel ||
      !rowThinkingLevel ||
      rowThinkingLevel.toLowerCase() === statusBarModel.thinkingLevel.toLowerCase();
    const isCurrent = hasCurrentBadge || (exactModelMatch && thinkingMatches);

    const idx = models.length;
    const isSelected = hasCursor || hasHighlight;
    if (isSelected && selectedIndex === -1) {
      selectedIndex = idx;
      if (rowThinkingLevel && !activeThinkingLevel) {
        activeThinkingLevel = rowThinkingLevel;
      }
    }

    const isSelectable = !/^orchestrator\b/i.test(cleanTitle);

    models.push({
      index: idx,
      title: cleanTitle,
      baseName,
      thinkingLevel: rowThinkingLevel,
      isCurrent,
      selected: isSelected,
      isSelectable
    });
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

import { stripAnsi } from './ansi.js';
import { classifyScreen } from './classifier.js';
import { detectRegions } from './regions.js';

function stripBoxEdges(line) {
  return line
    .replace(/^[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+/, '')
    .replace(/[\s╭╮╰╯┌┐└┘│┃├┤┬┴┼─━═]+$/, '')
    .trim();
}

function getInnerIndent(line) {
  const withoutLeftBorder = line.replace(/^\s*[│┃]/, '');
  const m = withoutLeftBorder.match(/^\s*/);
  return m ? m[0].length : 0;
}

function isBoxBorderLine(line) {
  const trimmed = line.trim();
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

function normalizeInput(input) {
  if (input && typeof input === 'object' && Array.isArray(input.plainLines)) {
    const raw = typeof input.raw === 'string' ? input.raw : input.plainLines.join('\n');
    const plain = typeof input.plain === 'string' ? input.plain : stripAnsi(raw);
    return {
      ...input,
      raw,
      plain,
      plainLines: input.plainLines
    };
  }
  const raw = typeof input === 'string' ? input : '';
  const plain = stripAnsi(raw);
  const plainLines = plain.split('\n');
  return {
    raw,
    plain,
    rawLines: raw.split('\n'),
    plainLines,
    parsedLines: [],
    meta: null
  };
}

/**
 * Restricts group headers to uppercase/section-formatted header lines ending with `MODELS`,
 * e.g. `GEMINI MODELS`, `CLAUDE AND GPT MODELS`, `3P MODELS`, rather than prose sentences.
 */
function isGroupHeader(line) {
  if (!line || /%/.test(line)) return false;
  const candidate = line.replace(/^[─━═•·:\s[\]()]+|[─━═•·:\s[\]()]+$/g, '').trim();
  if (!candidate || candidate.length > 60) return false;
  if (/[.!?]$/.test(candidate)) return false;
  if (/^models\s+within\s+this\s+group\b/i.test(candidate)) return false;
  if (/^models\s*&\s*quota\b/i.test(candidate)) return false;

  // Require an uppercase MODELS token at the end preceded by at least one word
  if (!/\s+MODELS$/.test(candidate)) return false;

  const words = candidate.split(/\s+/);
  if (words.length < 2 || words.length > 8) return false;

  const letters = candidate.replace(/[^A-Za-z]/g, '');
  if (!letters) return false;
  const upperCount = (letters.match(/[A-Z]/g) || []).length;
  return upperCount / letters.length >= 0.8;
}

const LIMIT_LABEL_RE = /\b(?:limit|quota|remaining|available|used|consumed|left|5-hour|hourly|daily|weekly|monthly)\b/i;

function isNoiseOrNoteLine(line) {
  if (!line) return true;
  if (/^(?:Esc|Press Esc|↑\/↓|←\/→|Navigate|Keyboard:|Enter\s+|q\s+to\s+quit|\/quota\b|Models\s*&\s*Quota|Quota\s+Usage|Model\s+Quota|Usage\s*&\s*Quota|Rate\s+Limits?)/i.test(line)) {
    return true;
  }
  // Notes, disclaimers, warnings, tips, footnotes
  if (/^(?:Note|Disclaimer|Warning|Important|Tip|Info|Notice|Hint)\s*[:—-]/i.test(line)) {
    return true;
  }
  if (/^[*※†‡•·]\s*\S/.test(line)) {
    return true;
  }
  if (/^(?:These models share|Quota\s+(?:is\s+shared|resets?|may\s+vary|limits?\s+apply|usage\s+is)|Usage\s+limits?\s+(?:apply|may|are)|For\s+more\s+(?:info|information|details)|Learn\s+more\b)/i.test(line)) {
    return true;
  }
  // Lines containing URLs
  if (/https?:\/\/\S+/i.test(line)) {
    return true;
  }
  return false;
}

function detectIsUsed(text) {
  const hasUsed = /\b(?:used|consumed)\b/i.test(text);
  const hasRemaining = /\b(?:available|remaining|left)\b/i.test(text);
  if (hasUsed && !hasRemaining) return true;
  if (hasRemaining && !hasUsed) return false;
  return null;
}

function formatPoolGroup(pool) {
  if (!pool) return 'QUOTA';
  const lower = String(pool).toLowerCase();
  if (lower === '3p') return '3P MODELS';
  if (lower === 'gemini-argon') return 'GEMINI ARGON MODELS';
  if (lower === 'gemini-flash') return 'GEMINI MODELS';
  return String(pool).toUpperCase();
}

function buildFallbackWindowItem(win, windowLabel, fallbackQuota) {
  if (!win || typeof win !== 'object') return null;

  let percentage = null;
  let isUsed = false;

  if (typeof win.remainingFraction === 'number' && Number.isFinite(win.remainingFraction)) {
    percentage = parseFloat((win.remainingFraction * 100).toFixed(2));
    isUsed = false;
  } else if (typeof win.usedPercentage === 'number' && Number.isFinite(win.usedPercentage)) {
    percentage = parseFloat(win.usedPercentage.toFixed(2));
    isUsed = true;
  } else {
    return null;
  }

  const label = isUsed ? `${windowLabel} Used` : `${windowLabel} Remaining`;
  const resetText = win.resetRelative
    ? `Refreshes ${win.resetRelative}`
    : (typeof win.resetTime === 'string' ? win.resetTime : '');

  return {
    label,
    group: formatPoolGroup(fallbackQuota?.pool),
    groupModels: typeof fallbackQuota?.model === 'string' ? fallbackQuota.model : '',
    percentage,
    isUsed,
    resetText,
    rawLine: ''
  };
}

function synthesizeFallbackItems(fallbackQuota) {
  if (!fallbackQuota || typeof fallbackQuota !== 'object') return [];
  const items = [];
  const weekly = buildFallbackWindowItem(fallbackQuota.quota7d, 'Weekly Limit', fallbackQuota);
  if (weekly) items.push(weekly);
  const fiveHour = buildFallbackWindowItem(fallbackQuota.quota5h, '5-Hour Limit', fallbackQuota);
  if (fiveHour) items.push(fiveHour);
  return items;
}

/**
 * Parses /quota overlay content from captured pane output or a raw ANSI string.
 * Reuses `stripAnsi`, `classifyScreen`, and `detectRegions`.
 *
 * @param {string|Object} input - Raw ANSI string or captured pane object
 * @param {{ fallbackQuota?: Object|null }} [options]
 * @returns {{ isOpen: boolean, account: string, items: Array, plain: string, raw: string, usedFallback?: boolean }}
 */
export function parseQuotaPane(input, { fallbackQuota = null } = {}) {
  const captured = normalizeInput(input);
  const { raw, plainLines } = captured;
  const isOpen = classifyScreen(captured).state === 'overlay_quota';
  const regions = detectRegions(captured);

  const sourceLines = regions.overlayBox
    ? regions.overlayBox.lines
    : plainLines.slice(-60).filter((l) => !isAgyStatusBarLine(l));

  // Preserve original raw lines (with inner indent) alongside cleaned text
  let entries = [];
  for (const rawLine of sourceLines) {
    if (isAgyStatusBarLine(rawLine)) continue;
    const cleaned = stripBoxEdges(rawLine);
    entries.push({
      rawLine,
      cleaned,
      indent: getInnerIndent(rawLine)
    });
  }

  // If "Models & Quota" is present, slice from its last occurrence so older scrollback isn't re-parsed
  for (let i = entries.length - 1; i >= 0; i--) {
    if (/^Models\s*&\s*Quota\b/i.test(entries[i].cleaned)) {
      entries = entries.slice(i);
      break;
    }
  }

  const items = [];
  let account = '';
  let currentGroup = '';
  let currentGroupModels = '';
  let pendingLabel = '';
  let inGroupModels = false;
  let modelsLineIndent = 0;

  for (const entry of entries) {
    const line = entry.cleaned;

    if (!line || isBoxBorderLine(line)) {
      inGroupModels = false;
      continue;
    }

    const accountMatch = line.match(/^Account:\s*(.+)$/i);
    if (accountMatch) {
      account = accountMatch[1].trim();
      inGroupModels = false;
      continue;
    }

    const modelsMatch = line.match(/^Models\s+within\s+this\s+group:\s*(.+)$/i);
    if (modelsMatch) {
      currentGroupModels = modelsMatch[1].trim();
      inGroupModels = true;
      modelsLineIndent = entry.indent;
      continue;
    }

    // Check group header before continuation so a new section always resets state
    if (isGroupHeader(line)) {
      currentGroup = line.replace(/^[─━═•·:\s[\]()]+|[─━═•·:\s[\]()]+$/g, '').trim();
      currentGroupModels = '';
      pendingLabel = '';
      inGroupModels = false;
      continue;
    }

    // Refresh / availability line following a quota bar
    if (/^(?:Refreshes?\s+in|Resets?\s+in|Quota\s+available)/i.test(line)) {
      inGroupModels = false;
      if (items.length > 0 && !items[items.length - 1].resetText) {
        items[items.length - 1].resetText = line.trim();
      }
      continue;
    }

    // Percentage / progress bar line (allow trailing '%' clipped off on narrow mobile widths)
    const pctMatch =
      line.match(/(\d+(?:\.\d+)?)\s*%/) ||
      line.match(/\[[█▓▒░]{8,}\]\s*(\d+(?:\.\d+)?)\s*$/);
    if (pctMatch) {
      inGroupModels = false;
      const pct = parseFloat(pctMatch[1]);
      const resetMatch = line.match(/(?:resets?\s+(?:in\s+)?|refreshes?\s+(?:in\s+)?|⟳\s*)([^•|)\]]+)/i);

      const inlineLabel = line
        .slice(0, line.indexOf(pctMatch[0]))
        .replace(/[█▓▒░■□▪▫━─═:|•·[\]()]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const label = inlineLabel || pendingLabel || currentGroup || 'Quota';
      pendingLabel = '';

      const lineUsed = detectIsUsed(line);
      const labelUsed = detectIsUsed(label);
      const isUsed = lineUsed !== null ? lineUsed : (labelUsed !== null ? labelUsed : false);

      items.push({
        label,
        group: currentGroup,
        groupModels: currentGroupModels,
        percentage: pct,
        isUsed,
        resetText: resetMatch ? resetMatch[1].trim() : '',
        rawLine: line
      });
      continue;
    }

    // Skip notes, disclaimers, warnings, URLs, and navigation hints without touching pendingLabel
    if (isNoiseOrNoteLine(line)) {
      inGroupModels = false;
      continue;
    }

    // Wrapped continuation of "Models within this group: ..."
    if (inGroupModels) {
      const prevEndsWithComma = /,\s*$/.test(currentGroupModels);
      const isMoreIndented = entry.indent > modelsLineIndent;
      if (prevEndsWithComma || (isMoreIndented && !LIMIT_LABEL_RE.test(line))) {
        currentGroupModels = `${currentGroupModels} ${line}`.replace(/\s+/g, ' ').trim();
        continue;
      }
      inGroupModels = false;
    }

    // Otherwise treat as the label for the upcoming progress bar (e.g. "Weekly Limit Remaining")
    pendingLabel = line;
  }

  const relevantPlain = entries
    .map((e) => e.cleaned)
    .filter(Boolean)
    .join('\n');

  const result = {
    isOpen,
    account,
    items,
    plain: relevantPlain,
    raw
  };

  if (result.items.length === 0 && fallbackQuota) {
    const fallbackItems = synthesizeFallbackItems(fallbackQuota);
    if (fallbackItems.length > 0) {
      result.items = fallbackItems;
      result.usedFallback = true;
    }
  }

  return result;
}

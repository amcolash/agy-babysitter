// Matches ANSI CSI, OSC, DCS/APC/PM/SOS, charset, and 2-byte ESC sequences.
const STRIP_ANSI_RE =
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_X^][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;:?<>!=]*[ -/]*[@-~]|\x1b[()*+-./][@-~]|\x1b[@-Z\\-_78=>]|[\r\b]/g;

// Tokenizes raw ANSI text into escape sequences vs literal text chunks.
const ANSI_TOKEN_RE =
  /(\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_X^][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;:?<>!=]*)([ -/]*)([@-~])|\x1b[()*+-./][@-~]|\x1b[@-Z\\-_78=>]|[\r\b])/g;

const BOX_EDGE_RE = /[│┃]/;
const DIM_IGNORE_RE = /^[\s>›❯▶»│┃]$/;

/**
 * Strips ANSI escape sequences, OSC/DCS/APC/PM/SOS strings, 2-byte ESC
 * sequences, and raw carriage return / backspace control characters.
 * @param {string} str
 * @returns {string}
 */
export function stripAnsi(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(STRIP_ANSI_RE, '');
}

/**
 * Applies a single ECMA-48 SGR parameter list (supporting both ';' and ':'
 * sub-parameter formats) to the mutable style state object.
 * @param {string} paramsStr
 * @param {{ fg: string|null, bg: string|null, bold: boolean, dim: boolean, italic: boolean, underline: boolean, inverse: boolean }} state
 */
function applySgrParams(paramsStr, state) {
  if (!paramsStr) {
    resetState(state);
    return;
  }

  const tokens = paramsStr.split(';');
  for (let i = 0; i < tokens.length; i++) {
    const rawToken = tokens[i];
    if (rawToken === '') {
      resetState(state);
      continue;
    }

    // Colon-separated sub-parameters (e.g. 38:2::r:g:b, 48:5:n, 4:3)
    if (rawToken.includes(':')) {
      const parts = rawToken.split(':');
      const code = parseInt(parts[0], 10);
      if (code === 38 || code === 48) {
        const isFg = code === 38;
        const mode = parseInt(parts[1], 10);
        if (mode === 5 && parts[2] !== undefined) {
          const val = `256:${parseInt(parts[2], 10)}`;
          if (isFg) state.fg = val;
          else state.bg = val;
        } else if (mode === 2) {
          // 38:2::r:g:b (colorspace id omitted) or 38:2:r:g:b
          let r, g, b;
          if (parts.length >= 6) {
            r = parseInt(parts[3], 10);
            g = parseInt(parts[4], 10);
            b = parseInt(parts[5], 10);
          } else if (parts.length >= 5) {
            r = parseInt(parts[2], 10);
            g = parseInt(parts[3], 10);
            b = parseInt(parts[4], 10);
          }
          if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
            const val = `rgb(${r},${g},${b})`;
            if (isFg) state.fg = val;
            else state.bg = val;
          }
        }
      } else if (code === 4) {
        const style = parseInt(parts[1], 10);
        state.underline = style !== 0 && !Number.isNaN(style);
      }
      continue;
    }

    const code = parseInt(rawToken, 10);
    if (Number.isNaN(code)) continue;

    if (code === 0) {
      resetState(state);
    } else if (code === 1) {
      state.bold = true;
    } else if (code === 2) {
      state.dim = true;
    } else if (code === 3) {
      state.italic = true;
    } else if (code === 4) {
      state.underline = true;
    } else if (code === 7) {
      state.inverse = true;
    } else if (code === 22) {
      state.bold = false;
      state.dim = false;
    } else if (code === 23) {
      state.italic = false;
    } else if (code === 24) {
      state.underline = false;
    } else if (code === 27) {
      state.inverse = false;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      state.fg = String(code);
    } else if (code === 39) {
      state.fg = null;
    } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) {
      state.bg = String(code);
    } else if (code === 49) {
      state.bg = null;
    } else if (code === 38 || code === 48) {
      const isFg = code === 38;
      const mode = parseInt(tokens[i + 1], 10);
      if (mode === 5 && i + 2 < tokens.length) {
        const n = parseInt(tokens[i + 2], 10);
        if (Number.isFinite(n)) {
          const val = `256:${n}`;
          if (isFg) state.fg = val;
          else state.bg = val;
        }
        i += 2;
      } else if (mode === 2 && i + 4 < tokens.length) {
        const r = parseInt(tokens[i + 2], 10);
        const g = parseInt(tokens[i + 3], 10);
        const b = parseInt(tokens[i + 4], 10);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
          const val = `rgb(${r},${g},${b})`;
          if (isFg) state.fg = val;
          else state.bg = val;
        }
        i += 4;
      }
    }
  }
}

function resetState(state) {
  state.fg = null;
  state.bg = null;
  state.bold = false;
  state.dim = false;
  state.italic = false;
  state.underline = false;
  state.inverse = false;
}

/**
 * Parses a single raw ANSI line into a cell grid with SGR styling attributes
 * and row-level semantic flags (`isRowHighlighted`, `isAllDim`).
 * @param {string} rawLine
 * @returns {{
 *   raw: string,
 *   plain: string,
 *   cells: Array<{ ch: string, fg: string|null, bg: string|null, bold: boolean, dim: boolean, inverse: boolean }>,
 *   rowHighlightScore: number,
 *   isRowHighlighted: boolean,
 *   isAllDim: boolean
 * }}
 */
export function parseAnsiLine(rawLine) {
  const safeRaw = typeof rawLine === 'string' ? rawLine : '';
  const state = {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false
  };

  const cells = [];
  let lastIndex = 0;
  ANSI_TOKEN_RE.lastIndex = 0;

  let match;
  while ((match = ANSI_TOKEN_RE.exec(safeRaw)) !== null) {
    if (match.index > lastIndex) {
      const chunk = safeRaw.slice(lastIndex, match.index);
      for (const ch of chunk) {
        cells.push({
          ch,
          fg: state.fg,
          bg: state.bg,
          bold: state.bold,
          dim: state.dim,
          inverse: state.inverse
        });
      }
    }

    const params = match[2];
    const intermediates = match[3];
    const finalByte = match[4];
    if (finalByte === 'm' && !intermediates && !/^[?<>!=]/.test(params || '')) {
      applySgrParams(params, state);
    }

    lastIndex = ANSI_TOKEN_RE.lastIndex;
  }

  if (lastIndex < safeRaw.length) {
    const chunk = safeRaw.slice(lastIndex);
    for (const ch of chunk) {
      cells.push({
        ch,
        fg: state.fg,
        bg: state.bg,
        bold: state.bold,
        dim: state.dim,
        inverse: state.inverse
      });
    }
  }

  const plain = cells.map((c) => c.ch).join('');

  // Exclude box border characters when computing highlight/dim metrics
  const contentCells = cells.filter((c) => !BOX_EDGE_RE.test(c.ch));
  let firstNonWs = -1;
  let lastNonWs = -1;
  for (let i = 0; i < contentCells.length; i++) {
    if (!/\s/.test(contentCells[i].ch)) {
      if (firstNonWs === -1) firstNonWs = i;
      lastNonWs = i;
    }
  }

  if (firstNonWs === -1) {
    return {
      raw: safeRaw,
      plain,
      cells,
      rowHighlightScore: 0,
      isRowHighlighted: false,
      isAllDim: false
    };
  }

  const trimmedCells = contentCells.slice(firstNonWs, lastNonWs + 1);
  let nonSpaceCount = 0;
  let hlNonSpaceCount = 0;
  let hlSpanCount = 0;
  let dimCandidateCount = 0;
  let dimCount = 0;

  for (const c of trimmedCells) {
    const isHighlighted = c.bg !== null || c.inverse;
    if (isHighlighted) hlSpanCount++;

    if (!/\s/.test(c.ch)) {
      nonSpaceCount++;
      if (isHighlighted) hlNonSpaceCount++;
    }

    if (!DIM_IGNORE_RE.test(c.ch)) {
      dimCandidateCount++;
      if (c.dim) dimCount++;
    }
  }

  const nonSpaceRatio = nonSpaceCount > 0 ? hlNonSpaceCount / nonSpaceCount : 0;
  const spanRatio = trimmedCells.length > 0 ? hlSpanCount / trimmedCells.length : 0;
  const rowHighlightScore = Math.max(nonSpaceRatio, spanRatio);
  const isRowHighlighted = nonSpaceCount > 0 && (nonSpaceRatio >= 0.6 || spanRatio >= 0.5);
  const isAllDim = dimCandidateCount > 0 && dimCount === dimCandidateCount;

  return {
    raw: safeRaw,
    plain,
    cells,
    rowHighlightScore,
    isRowHighlighted,
    isAllDim
  };
}

/**
 * Convenience boolean wrapper checking whether a raw ANSI line represents
 * a highlighted/selected row rather than an inline badge or pill.
 * @param {string} rawLine
 * @returns {boolean}
 */
export function hasRowHighlight(rawLine) {
  return parseAnsiLine(rawLine).isRowHighlighted;
}

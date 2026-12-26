const MAX_INPUT_BOX_HEIGHT = 30;

function isStatusBarToken(line) {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return (
    /Context:\s*\d+%/i.test(trimmed) ||
    /Quota\s+\d+[hd]\b/i.test(trimmed) ||
    /Daily\s+Left\b/i.test(trimmed)
  );
}

function isHorizontalRule(line, minRuleLen) {
  const trimmed = line.trim();
  if (trimmed.length < minRuleLen) return false;
  return /^[─━═]+$/.test(trimmed);
}

function isTaskStatusBar(line) {
  return /^[●○◉◎✓✗]\s+\[\d{1,2}:\d{2}(?::\d{2})?\]/.test(line.trim());
}

function isTopBoxBorder(line) {
  return /^\s*[╭┌][─━═]+[╮┐]\s*$/.test(line);
}

function isBottomBoxBorder(line) {
  return /^\s*[╰└][─━═]+[╯┘]\s*$/.test(line);
}

/**
 * Resolves effective pane width from metadata (supporting either flat
 * `meta.width` or fixture-style `meta.pane.width`).
 */
function getPaneWidth(meta) {
  if (!meta) return 40;
  if (typeof meta.width === 'number' && meta.width > 0) return meta.width;
  if (meta.pane && typeof meta.pane.width === 'number' && meta.pane.width > 0) {
    return meta.pane.width;
  }
  return 40;
}

/**
 * Segments a captured tmux pane into structural regions:
 * `statusBar`, `inputBox`, `overlayBox`, and `body`.
 * @param {{
 *   plainLines: string[],
 *   rawLines?: string[],
 *   parsedLines?: Array,
 *   meta?: Object|null
 * }} captured
 */
export function detectRegions(captured) {
  const plainLines = captured?.plainLines || [];
  const rawLines = captured?.rawLines || plainLines;
  const parsedLines = captured?.parsedLines || [];
  const paneWidth = getPaneWidth(captured?.meta);
  const minRuleLen = Math.max(10, Math.floor(paneWidth * 0.7));

  // Trim trailing empty lines for bottom-up anchor detection
  let lastNonEmpty = plainLines.length - 1;
  while (lastNonEmpty >= 0 && !plainLines[lastNonEmpty].trim()) {
    lastNonEmpty--;
  }

  if (lastNonEmpty < 0) {
    return {
      statusBar: null,
      inputBox: null,
      overlayBox: null,
      body: { start: 0, end: -1, lines: [] }
    };
  }

  // 1. Detect statusBar in the bottom-most 1-3 non-empty lines
  let statusBar = null;
  const statusStartFloor = Math.max(0, lastNonEmpty - 2);
  let statusStart = -1;
  for (let i = lastNonEmpty; i >= statusStartFloor; i--) {
    if (isStatusBarToken(plainLines[i])) {
      statusStart = i;
    } else if (statusStart !== -1) {
      break;
    }
  }
  if (statusStart !== -1) {
    const end = lastNonEmpty;
    statusBar = {
      start: statusStart,
      end,
      lines: plainLines.slice(statusStart, end + 1),
      rawLines: rawLines.slice(statusStart, end + 1),
      parsedLines: parsedLines.slice(statusStart, end + 1)
    };
  }

  const contentEnd = statusBar ? statusBar.start - 1 : lastNonEmpty;

  // 2. Detect overlayBox (╭...╮ / ┌...┐ down to ╰...╯ / └...┘) above statusBar
  let overlayBox = null;
  let bottomBoxIdx = -1;
  for (let i = contentEnd; i >= 0; i--) {
    const trimmed = plainLines[i].trim();
    if (!trimmed) continue;
    if (isBottomBoxBorder(plainLines[i])) {
      bottomBoxIdx = i;
      break;
    }
    // Only stop searching quickly if we've hit an input box horizontal rule below
    if (isHorizontalRule(plainLines[i], minRuleLen)) {
      break;
    }
    // Keep scanning upward a few lines in case of dismiss hint below the box
    if (contentEnd - i > 3) break;
  }

  if (bottomBoxIdx !== -1) {
    for (let i = bottomBoxIdx - 1; i >= 0; i--) {
      if (isTopBoxBorder(plainLines[i])) {
        const start = i;
        const end = bottomBoxIdx;
        overlayBox = {
          top: start,
          bottom: end,
          start,
          end,
          lines: plainLines.slice(start, end + 1),
          rawLines: rawLines.slice(start, end + 1),
          parsedLines: parsedLines.slice(start, end + 1)
        };
        break;
      }
    }
  }

  // 3. Detect inputBox (pair of horizontal rules above statusBar, skipping task status boxes)
  let inputBox = null;
  const searchEnd = overlayBox ? overlayBox.start - 1 : contentEnd;
  const ruleIndices = [];
  for (let i = Math.max(0, searchEnd - (MAX_INPUT_BOX_HEIGHT + 15)); i <= searchEnd; i++) {
    if (isHorizontalRule(plainLines[i], minRuleLen)) {
      ruleIndices.push(i);
    }
  }

  for (let k = ruleIndices.length - 1; k >= 1; k--) {
    const topDivider = ruleIndices[k - 1];
    const bottomDivider = ruleIndices[k];
    const innerLineCount = bottomDivider - topDivider - 1;
    if (innerLineCount < 0 || innerLineCount > MAX_INPUT_BOX_HEIGHT) continue;

    const innerLines = plainLines.slice(topDivider + 1, bottomDivider);
    const nonEmptyInner = innerLines.map((l) => l.trim()).filter(Boolean);

    if (nonEmptyInner.length > 0 && isTaskStatusBar(nonEmptyInner[0])) {
      continue;
    }

    const start = topDivider + 1;
    const end = bottomDivider - 1;
    inputBox = {
      topDivider,
      bottomDivider,
      start,
      end,
      lines: innerLines,
      rawLines: rawLines.slice(start, end + 1),
      parsedLines: parsedLines.slice(start, end + 1)
    };
    break;
  }

  // 4. Compute body region
  let bodyEnd = contentEnd;
  if (inputBox) {
    bodyEnd = inputBox.topDivider - 1;
  } else if (overlayBox) {
    bodyEnd = overlayBox.start - 1;
  }

  const bodyLines = bodyEnd >= 0 ? plainLines.slice(0, bodyEnd + 1) : [];

  return {
    statusBar,
    inputBox,
    overlayBox,
    body: {
      start: 0,
      end: bodyEnd,
      lines: bodyLines
    }
  };
}

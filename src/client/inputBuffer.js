/**
 * Short-lived input buffer for safe keystrokes typed while the WebSocket is
 * temporarily disconnected/reconnecting (e.g. during a deploy/restart).
 *
 * Only printable characters are accepted; Enter, Tab, Ctrl, and ANSI escape
 * sequences are ignored. Backspace edits the buffer directly. The buffer is
 * persisted in sessionStorage so it survives the automatic reload on deploy,
 * and expires quickly so stale text never replays.
 */

const STORAGE_KEY = 'agy_pending_input_buffer';
export const MAX_BUFFER_LENGTH = 512;
export const BUFFER_TTL_MS = 30000;

// Match ANSI escape sequences (CSI, OSC, or ESC + single char) so they are
// dropped cleanly instead of leaking trailing characters like "[A".
const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[\s\S]?)/g;

/**
 * Pure helper: apply raw terminal input to an existing safe buffer string.
 * @param {string} currentBuffer
 * @param {string} data
 * @param {number} [maxLength]
 * @returns {string}
 */
export function applyInputToBuffer(currentBuffer, data, maxLength = MAX_BUFFER_LENGTH) {
  if (!data || typeof data !== 'string') {
    return typeof currentBuffer === 'string' ? currentBuffer : '';
  }

  const chars = Array.from(typeof currentBuffer === 'string' ? currentBuffer : '');
  const sanitized = data.replace(ANSI_ESCAPE_RE, '');

  for (const ch of sanitized) {
    if (ch === '\x7f' || ch === '\x08') {
      if (chars.length > 0) chars.pop();
      continue;
    }

    const code = ch.codePointAt(0);
    // Reject Enter (\r, \n), Tab (\t), Ctrl sequences (0x00-0x1f), DEL (0x7f), and C1 controls (0x80-0x9f)
    if (code === undefined || code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }

    if (chars.length < maxLength) {
      chars.push(ch);
    }
  }

  return chars.join('');
}

function readEntry(now = Date.now()) {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.session !== 'string' || typeof parsed.text !== 'string') {
      sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    if (typeof parsed.updatedAt !== 'number' || now - parsed.updatedAt > BUFFER_TTL_MS) {
      sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

function writeEntry(sessionName, text, now = Date.now()) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!sessionName || !text) {
      sessionStorage.removeItem(STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
      session: sessionName,
      text,
      updatedAt: now
    }));
  } catch (e) {}
}

export function clearInputBuffer() {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch (e) {}
}

export function getInputBuffer(sessionName, now = Date.now()) {
  if (!sessionName) return '';
  const entry = readEntry(now);
  if (!entry || entry.session !== sessionName) return '';
  return entry.text;
}

export function appendToInputBuffer(sessionName, data, now = Date.now()) {
  if (!sessionName) return '';
  const current = getInputBuffer(sessionName, now);
  const next = applyInputToBuffer(current, data);
  writeEntry(sessionName, next, now);
  return next;
}

export function consumeInputBuffer(sessionName, now = Date.now()) {
  const entry = readEntry(now);
  clearInputBuffer();
  if (!entry || !sessionName || entry.session !== sessionName || !entry.text) {
    return '';
  }
  return entry.text;
}

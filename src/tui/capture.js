import { execFile } from 'child_process';
import { AUGMENTED_PATH } from '../config.js';
import { sanitizeSessionName } from '../tmuxManager.js';
import { stripAnsi, parseAnsiLine } from './ansi.js';

function tmuxExec(args, timeout = 2500) {
  return new Promise((resolve, reject) => {
    execFile(
      'tmux',
      args,
      {
        encoding: 'utf-8',
        timeout,
        env: { ...process.env, PATH: AUGMENTED_PATH }
      },
      (err, stdout) => {
        if (err) {
          return reject(new Error(err.message || 'tmux command failed'));
        }
        resolve(stdout || '');
      }
    );
  });
}

/**
 * Builds the standardized captured pane object from raw ANSI output.
 * @param {string} raw
 * @param {Object|null} [meta]
 * @returns {{
 *   raw: string,
 *   plain: string,
 *   rawLines: string[],
 *   plainLines: string[],
 *   parsedLines: Array,
 *   meta: Object|null,
 *   scrollback: Object|null
 * }}
 */
export function buildCapturedFromRaw(raw, meta = null) {
  const safeRaw = typeof raw === 'string' ? raw : '';
  const plain = stripAnsi(safeRaw);
  const rawLines = safeRaw.split('\n');
  const plainLines = plain.split('\n');
  const parsedLines = rawLines.map(parseAnsiLine);
  return {
    raw: safeRaw,
    plain,
    rawLines,
    plainLines,
    parsedLines,
    meta: meta ?? null,
    scrollback: null
  };
}

/**
 * Queries live metadata for a tmux session's active pane.
 * Fails gracefully with null values if display-message fails.
 * @param {string} sessionName
 * @returns {Promise<{
 *   width: number|null,
 *   height: number|null,
 *   cursorX: number|null,
 *   cursorY: number|null,
 *   inMode: boolean,
 *   alternateOn: boolean,
 *   command: string
 * }>}
 */
export async function capturePaneMetadata(sessionName) {
  const emptyMeta = {
    width: null,
    height: null,
    cursorX: null,
    cursorY: null,
    inMode: false,
    alternateOn: false,
    command: ''
  };
  if (!sessionName) return emptyMeta;

  try {
    const sanitized = sanitizeSessionName(sessionName);
    const out = await tmuxExec([
      'display-message',
      '-p',
      '-t',
      `=${sanitized}:`,
      '#{pane_width}|#{pane_height}|#{cursor_x}|#{cursor_y}|#{pane_in_mode}|#{alternate_on}|#{pane_current_command}'
    ]);
    const parts = out.trim().split('|');
    if (parts.length < 7) return emptyMeta;
    const toInt = (v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? n : null;
    };
    return {
      width: toInt(parts[0]),
      height: toInt(parts[1]),
      cursorX: toInt(parts[2]),
      cursorY: toInt(parts[3]),
      inMode: parts[4] === '1',
      alternateOn: parts[5] === '1',
      command: parts.slice(6).join('|')
    };
  } catch {
    return emptyMeta;
  }
}

/**
 * Captures the visible tmux viewport for a session separately from optional
 * scrollback so scrollback history never contaminates overlay detection.
 * @param {string} sessionName
 * @param {{ includeScrollback?: boolean, scrollbackLines?: number, joinWrapped?: boolean }} [options]
 * @returns {Promise<{
 *   raw: string,
 *   plain: string,
 *   rawLines: string[],
 *   plainLines: string[],
 *   parsedLines: Array,
 *   meta: Object,
 *   scrollback: { raw: string, plain: string, rawLines: string[], plainLines: string[] } | null
 * }>}
 */
export async function captureSessionPane(sessionName, options = {}) {
  if (!sessionName) {
    throw new Error('Session name is required');
  }
  const {
    includeScrollback = false,
    scrollbackLines = 40,
    joinWrapped = false
  } = options;

  const sanitized = sanitizeSessionName(sessionName);
  const captureArgs = ['capture-pane', '-e'];
  if (joinWrapped) captureArgs.push('-J');
  captureArgs.push('-t', `=${sanitized}:`, '-p');

  const [raw, meta] = await Promise.all([
    tmuxExec(captureArgs),
    capturePaneMetadata(sanitized)
  ]);

  const captured = buildCapturedFromRaw(raw, meta);

  if (includeScrollback && scrollbackLines > 0) {
    try {
      const sbArgs = ['capture-pane', '-e'];
      if (joinWrapped) sbArgs.push('-J');
      sbArgs.push('-S', `-${Math.floor(scrollbackLines)}`, '-E', '-1', '-t', `=${sanitized}:`, '-p');
      const sbRaw = await tmuxExec(sbArgs);
      const sbPlain = stripAnsi(sbRaw);
      captured.scrollback = {
        raw: sbRaw,
        plain: sbPlain,
        rawLines: sbRaw.split('\n'),
        plainLines: sbPlain.split('\n')
      };
    } catch {
      captured.scrollback = null;
    }
  }

  return captured;
}

import { sanitizeSessionName } from '../tmuxManager.js';

const DEFAULT_TIMEOUT_MS = 10000;
const sessionLocks = new Map();

function getLockKey(sessionName) {
  try {
    return sanitizeSessionName(sessionName) || String(sessionName || 'default');
  } catch {
    return String(sessionName || 'default');
  }
}

/**
 * Serializes async operations targeting the same tmux session so concurrent
 * requests cannot interleave keystrokes on the same pane.
 *
 * @template T
 * @param {string} sessionName
 * @param {() => Promise<T> | T} fn
 * @param {{ timeoutMs?: number } | number} [options]
 * @returns {Promise<T>}
 */
export async function withSessionLock(sessionName, fn, options = {}) {
  const key = getLockKey(sessionName);
  const timeoutMs =
    typeof options === 'number'
      ? options
      : (options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  const previous = sessionLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  sessionLocks.set(key, tail);

  try {
    await previous;

    let timer = null;
    try {
      const work = Promise.resolve().then(() => fn());
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        // Prevent unhandled rejection if work rejects after the timeout has already won the race
        work.catch(() => {});
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`Session lock timed out for '${key}' after ${timeoutMs}ms`);
            err.code = 'SESSION_LOCK_TIMEOUT';
            reject(err);
          }, timeoutMs);
          if (typeof timer.unref === 'function') {
            timer.unref();
          }
        });
        return await Promise.race([work, timeoutPromise]);
      }
      return await work;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  } finally {
    release();
    if (sessionLocks.get(key) === tail) {
      sessionLocks.delete(key);
    }
  }
}

/**
 * Returns the number of sessions currently holding or awaiting a lock.
 * Useful for diagnostics and tests.
 */
export function getActiveSessionLockCount() {
  return sessionLocks.size;
}

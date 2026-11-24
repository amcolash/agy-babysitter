/**
 * Active Server Target Manager
 * Allows the PWA to act as a client connecting to any reachable agy-babysitter server
 * (current origin by default, or a discovered/custom server URL).
 */

const STORAGE_KEY_ACTIVE_SERVER = 'agy_active_server_url';

/**
 * Normalize a server target into an origin URL (e.g. "http://192.168.1.50:8080").
 * Returns "" for empty or same-origin targets.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeServerUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';

  if (!/^https?:\/\//i.test(trimmed)) {
    const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const isLocalHostOrIp =
      trimmed.startsWith('localhost') ||
      trimmed.startsWith('127.') ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(trimmed) ||
      trimmed.includes('.local');
    const scheme = isLocalHostOrIp || !isHttpsOrigin ? 'http://' : 'https://';
    trimmed = `${scheme}${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (typeof window !== 'undefined' && parsed.origin === window.location.origin) {
      return '';
    }
    return parsed.origin;
  } catch (e) {
    return '';
  }
}

/**
 * Get the currently active server base URL, or "" if using same-origin.
 * @returns {string}
 */
export function getActiveServerUrl() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_ACTIVE_SERVER) || '';
    return normalizeServerUrl(stored);
  } catch (e) {
    return '';
  }
}

/**
 * Set the active server base URL (pass "" to reset to current origin).
 * @param {string} url
 */
export function setActiveServerUrl(url) {
  try {
    const normalized = normalizeServerUrl(url);
    if (normalized) {
      localStorage.setItem(STORAGE_KEY_ACTIVE_SERVER, normalized);
    } else {
      localStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
    }
  } catch (e) {}
}

/**
 * Returns true if the client is currently pointed at a custom/remote server
 * rather than the page's own origin.
 * @returns {boolean}
 */
export function isUsingCustomServer() {
  return Boolean(getActiveServerUrl());
}

/**
 * Build an HTTP API URL against the active server target.
 * @param {string} path e.g. "/api/sessions"
 * @returns {string}
 */
export function apiUrl(path) {
  const base = getActiveServerUrl();
  if (!base) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}${normalizedPath}`;
}

/**
 * Build a WebSocket URL against the active server target.
 * @param {string} pathAndQuery e.g. "/ws?session=foo"
 * @returns {string}
 */
export function wsUrl(pathAndQuery) {
  const base = getActiveServerUrl();
  const normalizedPath = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
  if (base) {
    const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}${normalizedPath}`;
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}${normalizedPath}`;
}

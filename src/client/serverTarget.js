/**
 * Active Server Target Manager
 * Allows the PWA to act as a client connecting to any reachable agy-babysitter server
 * (current origin by default, or a discovered/custom server URL).
 */

const STORAGE_KEY_ACTIVE_SERVER = 'agy_active_server_url';
const STORAGE_KEY_PREFERRED_LOCAL = 'agy_preferred_local_server';
const STORAGE_KEY_SKIP_AUTO_LOCAL = 'agy_skip_auto_local';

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
    const hasHttpsPort = /:(443|8081)$/.test(trimmed);
    const isLocalHostOrIp =
      trimmed.startsWith('localhost') ||
      trimmed.startsWith('127.') ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(trimmed) ||
      trimmed.includes('.local');
    const scheme = hasHttpsPort ? 'https://' : (isLocalHostOrIp || !isHttpsOrigin ? 'http://' : 'https://');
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

function isLocalhostHostname(hostname) {
  if (!hostname) return false;
  return (
    hostname === 'localhost' ||
    hostname.startsWith('127.') ||
    hostname === '::1' ||
    hostname === '[::1]'
  );
}

function isLocalhostUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return isLocalhostHostname(u.hostname);
  } catch (e) {
    return false;
  }
}

/**
 * Returns true if the active server target (or the current page origin when
 * using same-origin) points to localhost / loopback.
 * @returns {boolean}
 */
export function isLocalhostTarget() {
  const active = getActiveServerUrl();
  if (active) {
    return isLocalhostUrl(active);
  }
  if (typeof window !== 'undefined' && window.location) {
    return isLocalhostHostname(window.location.hostname);
  }
  return false;
}

/**
 * Get the currently active server base URL, or "" if using same-origin.
 * Checks sessionStorage (temporary fallback) before localStorage (manual selection).
 * @returns {string}
 */
export function getActiveServerUrl() {
  try {
    const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
    const sessionStored = typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(STORAGE_KEY_ACTIVE_SERVER) || '') : '';
    const localStored = localStorage.getItem(STORAGE_KEY_ACTIVE_SERVER) || '';

    // Clear stale localStorage HTTP targets on HTTPS origins so the tunnel is always tried first
    if (localStored) {
      const normalizedLocal = normalizeServerUrl(localStored);
      if (!normalizedLocal || (isHttpsOrigin && normalizedLocal.startsWith('http://'))) {
        localStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
      }
    }

    const active = normalizeServerUrl(sessionStored || localStorage.getItem(STORAGE_KEY_ACTIVE_SERVER) || '');
    if (!active) return '';

    // Never allow insecure non-localhost HTTP targets from an HTTPS page (prevents Mixed Content)
    if (isHttpsOrigin && active.startsWith('http://') && !isLocalhostUrl(active)) {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
      localStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
      return '';
    }

    return active;
  } catch (e) {
    return '';
  }
}

/**
 * Set the active server base URL (pass "" to reset to current origin).
 * @param {string} url
 * @param {{ sessionOnly?: boolean }} [options]
 */
export function setActiveServerUrl(url, options = {}) {
  try {
    const normalized = normalizeServerUrl(url);
    if (normalized) {
      if (options.sessionOnly && typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(STORAGE_KEY_ACTIVE_SERVER, normalized);
        localStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
      } else {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
        }
        localStorage.setItem(STORAGE_KEY_ACTIVE_SERVER, normalized);
      }
    } else {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
      }
      localStorage.removeItem(STORAGE_KEY_ACTIVE_SERVER);
    }
  } catch (e) {}
}

/**
 * Remember a preferred local server URL (persisted in localStorage) so future
 * visits automatically switch to it whenever it is reachable, while falling back
 * to the online origin when away from home.
 * Only allows safe in-place targets (https:// or localhost on HTTPS origins).
 * Pass "" to clear the saved preference.
 * @param {string} url
 */
export function setPreferredLocalServer(url) {
  try {
    const normalized = normalizeServerUrl(url);
    if (!normalized) {
      localStorage.removeItem(STORAGE_KEY_PREFERRED_LOCAL);
      return;
    }
    const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (isHttpsOrigin && normalized.startsWith('http://') && !isLocalhostUrl(normalized)) {
      return;
    }
    localStorage.setItem(STORAGE_KEY_PREFERRED_LOCAL, normalized);
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(STORAGE_KEY_SKIP_AUTO_LOCAL);
    }
  } catch (e) {}
}

/**
 * Retrieve the remembered preferred local server URL, or "" if none is set.
 * @returns {string}
 */
export function getPreferredLocalServer() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PREFERRED_LOCAL) || '';
    const normalized = normalizeServerUrl(raw);
    if (!normalized) return '';
    const isHttpsOrigin = typeof window !== 'undefined' && window.location.protocol === 'https:';
    if (isHttpsOrigin && normalized.startsWith('http://') && !isLocalhostUrl(normalized)) {
      localStorage.removeItem(STORAGE_KEY_PREFERRED_LOCAL);
      return '';
    }
    return normalized;
  } catch (e) {
    return '';
  }
}

/**
 * Temporarily skip auto-switching to local for the current browser session
 * (e.g. when clicking "Switch back to Tunnel / Origin" while disconnected)
 * without forgetting the saved preferred local server for future sessions.
 * @param {boolean} skip
 */
export function setSkipAutoLocalForSession(skip) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (skip) {
      sessionStorage.setItem(STORAGE_KEY_SKIP_AUTO_LOCAL, '1');
    } else {
      sessionStorage.removeItem(STORAGE_KEY_SKIP_AUTO_LOCAL);
    }
  } catch (e) {}
}

/**
 * Returns true if auto-switching to local is suppressed for this session.
 * @returns {boolean}
 */
export function isAutoLocalSkippedForSession() {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(STORAGE_KEY_SKIP_AUTO_LOCAL) === '1';
  } catch (e) {
    return false;
  }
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

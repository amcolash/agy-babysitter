/**
 * Pure URL/target helpers for local server discovery (DOM-free for unit testing).
 */

export const SCAN_PORT = 8080;
export const HTTPS_SCAN_PORT = 8081;

// Default local server addresses probed before full subnet scans
export const DEFAULT_LOCAL_HOSTS = [
  'cachyos-x8664.local',
  '192.168.1.106',
  'cachyos.local'
];

/**
 * Normalize a saved server string while preserving explicit http:// or https:// scheme.
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSavedServer(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).origin;
    } catch (e) {
      return trimmed;
    }
  }
  return trimmed;
}

/**
 * Build ordered candidate origin URLs for a target (HTTPS first, then HTTP fallback).
 * @param {string} target e.g. "192.168.1.106", "cachyos-x8664.local", "https://192.168.1.106:8081", "192.168.1.106:8080"
 * @returns {string[]}
 */
export function buildProbeCandidates(target) {
  if (!target || typeof target !== 'string') return [];
  const trimmed = target.trim().replace(/\/+$/, '');
  if (!trimmed) return [];

  // Explicit scheme: honor it directly
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return [new URL(trimmed).origin];
    } catch (e) {
      return [];
    }
  }

  let parsed;
  try {
    parsed = new URL(`http://${trimmed}`);
  } catch (e) {
    return [];
  }

  const hostOnly = parsed.hostname;
  const port = parsed.port;

  if (!port) {
    return [
      `https://${hostOnly}:${HTTPS_SCAN_PORT}`,
      `http://${hostOnly}:${SCAN_PORT}`
    ];
  }

  if (port === String(SCAN_PORT)) {
    // Upgrade legacy schemeless :8080 entries to try HTTPS :8081 first, then HTTP :8080
    return [
      `https://${hostOnly}:${HTTPS_SCAN_PORT}`,
      `http://${hostOnly}:${SCAN_PORT}`
    ];
  }

  if (port === String(HTTPS_SCAN_PORT) || port === '443') {
    const httpsOrigin = port === '443' ? `https://${hostOnly}` : `https://${hostOnly}:${port}`;
    return [httpsOrigin, `http://${hostOnly}:${port}`];
  }

  return [
    `https://${hostOnly}:${port}`,
    `http://${hostOnly}:${port}`
  ];
}

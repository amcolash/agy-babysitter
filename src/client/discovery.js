/**
 * Local Server Discovery Module for agy-babysitter
 * Scans saved servers, mDNS hostnames, and common/custom subnets to find local servers
 * when switching to local mode or when the remote cloud tunnel is unreachable.
 *
 * Probing upgrades to HTTPS (port 8081) first so the PWA stays in-scope without leaving
 * the origin, then falls back to HTTP (port 8080) if HTTPS is unavailable.
 */

import {
  SCAN_PORT,
  HTTPS_SCAN_PORT,
  DEFAULT_LOCAL_HOSTS,
  normalizeSavedServer,
  buildProbeCandidates
} from './discoveryTargets.js';

export {
  SCAN_PORT,
  HTTPS_SCAN_PORT,
  DEFAULT_LOCAL_HOSTS,
  normalizeSavedServer,
  buildProbeCandidates
};

/**
 * Resolve as soon as the first promise in the iterable produces a truthy value,
 * or resolve to null once all promises settle without a truthy value.
 * @template T
 * @param {Array<Promise<T>>} promises
 * @returns {Promise<T | null>}
 */
function firstTruthy(promises) {
  if (!promises || promises.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let remaining = promises.length;
    let settled = false;
    for (const p of promises) {
      Promise.resolve(p)
        .then((val) => {
          if (!settled && val) {
            settled = true;
            resolve(val);
            return;
          }
          remaining -= 1;
          if (!settled && remaining === 0) {
            settled = true;
            resolve(null);
          }
        })
        .catch(() => {
          remaining -= 1;
          if (!settled && remaining === 0) {
            settled = true;
            resolve(null);
          }
        });
    }
  });
}

const STORAGE_KEY_KNOWN_SERVERS = 'agy_known_local_servers';
const STORAGE_KEY_CUSTOM_SUBNET = 'agy_custom_subnet';

// Common subnets across home routers, Airbnbs, coffee shops, and mobile hotspots
const DEFAULT_SUBNETS = [
  '192.168.1',   // Common default (Asus, Netgear, Linksys, etc.)
  '192.168.0',   // Common default (TP-Link, D-Link, etc.)
  '192.168.86',  // Google Nest / Google Wifi
  '192.168.4',   // Eero mesh
  '10.0.0',      // Xfinity / Comcast gateway
  '172.20.10'    // iOS personal hotspot
];

const PING_TIMEOUT_MS = 1400;
const BATCH_SIZE = 25;

let isScanningActive = false;
let abortScanController = null;

/**
 * Get previously saved local servers from localStorage.
 * Returns an array of strings like ["https://cachyos-x8664.local:8081", "https://192.168.1.106:8081"]
 * @returns {string[]}
 */
export function getSavedServers() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_KNOWN_SERVERS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

/**
 * Remember a discovered local server in localStorage (preserving http:// / https:// scheme).
 * @param {string} targetUrl e.g. "https://192.168.1.106:8081" or "http://192.168.1.106:8080"
 */
export function saveDiscoveredServer(targetUrl) {
  const normalized = normalizeSavedServer(targetUrl);
  if (!normalized) return;

  const withoutScheme = normalized.replace(/^https?:\/\//i, '');
  const servers = getSavedServers().filter((s) => {
    const existing = normalizeSavedServer(s);
    if (existing === normalized) return false;
    // Replace legacy schemeless entry matching the same host:port
    if (!/^https?:\/\//i.test(existing) && existing === withoutScheme) return false;
    return true;
  });

  servers.unshift(normalized); // Most recent first
  try {
    localStorage.setItem(STORAGE_KEY_KNOWN_SERVERS, JSON.stringify(servers.slice(0, 10)));
  } catch (e) {}
}

/**
 * Get user-saved custom subnet if any.
 * @returns {string}
 */
export function getCustomSubnet() {
  try {
    return localStorage.getItem(STORAGE_KEY_CUSTOM_SUBNET) || '';
  } catch (e) {
    return '';
  }
}

/**
 * Save user custom subnet.
 * @param {string} subnet
 */
export function saveCustomSubnet(subnet) {
  try {
    if (subnet) {
      localStorage.setItem(STORAGE_KEY_CUSTOM_SUBNET, subnet.trim());
    } else {
      localStorage.removeItem(STORAGE_KEY_CUSTOM_SUBNET);
    }
  } catch (e) {}
}

/**
 * Probe a single explicit origin URL (http://... or https://...).
 * Uses fetch JSON first; for HTTP origins, falls back to an Image probe across mixed-content boundaries.
 * @param {string} originUrl
 * @param {number} [timeoutMs]
 * @param {{ signal?: AbortSignal, skipSave?: boolean }} [options]
 * @returns {Promise<{ hostPort: string, baseUrl: string, protocol: string, hostname?: string|null, httpsPort?: number|null, app: string, viaFetch: boolean } | null>}
 */
export async function probeOrigin(originUrl, timeoutMs = PING_TIMEOUT_MS, options = {}) {
  let parsed;
  try {
    parsed = new URL(originUrl);
  } catch (e) {
    return null;
  }

  const baseUrl = parsed.origin;
  const hostPort = parsed.host;
  const isHttps = parsed.protocol === 'https:';

  if (options.signal?.aborted) return null;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  if (options.signal) {
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Method 1: Try fetch JSON with CORS / Private Network Access headers
  // /api/discovery is unauthenticated, so keep the request simple for fast LAN probing.
  try {
    const res = await fetch(`${baseUrl}/api/discovery`, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onParentAbort);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.app === 'agy-babysitter') {
        if (!options.skipSave) {
          saveDiscoveredServer(baseUrl);
        }
        return {
          hostPort,
          baseUrl,
          protocol: isHttps ? 'https' : 'http',
          hostname: data.hostname || null,
          httpsPort: data.httpsPort ?? null,
          app: data.app,
          viaFetch: true
        };
      }
    }
  } catch (e) {
    clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener('abort', onParentAbort);
  }

  // For HTTPS origins, fetch already crosses HTTPS origins without mixed-content blocking.
  // If fetch failed, either the port isn't serving HTTPS or the cert isn't trusted.
  if (isHttps || options.signal?.aborted || typeof Image === 'undefined') {
    return null;
  }

  // Method 2 (HTTP only): Image probe fallback (can succeed across mixed-content boundaries)
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (val) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(imgTimer);
      if (options.signal) options.signal.removeEventListener('abort', onAbort);
      resolve(val);
    };

    const onAbort = () => finish(null);
    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const imgTimer = setTimeout(() => finish(null), timeoutMs);
    const img = new Image();
    img.onload = () => {
      if (!options.skipSave) {
        saveDiscoveredServer(baseUrl);
      }
      finish({
        hostPort,
        baseUrl,
        protocol: 'http',
        hostname: null,
        httpsPort: null,
        app: 'agy-babysitter',
        viaFetch: false
      });
    };
    img.onerror = () => finish(null);
    img.src = `${baseUrl}/api/discovery.png?_t=${Date.now()}`;
  });
}

/**
 * Probes an address (URL, host, or host:port) to verify if it is an agy-babysitter server.
 * Tries HTTPS (port 8081) first, then falls back to HTTP (port 8080).
 * @param {string} target
 * @param {number} [timeoutMs]
 * @param {{ signal?: AbortSignal, skipSave?: boolean }} [options]
 * @returns {Promise<{ hostPort: string, baseUrl: string, protocol: string, hostname?: string|null, app: string, viaFetch: boolean } | null>}
 */
export async function probeServer(target, timeoutMs = PING_TIMEOUT_MS, options = {}) {
  const candidates = buildProbeCandidates(target);
  for (const candidate of candidates) {
    if (options.signal?.aborted) return null;
    const res = await probeOrigin(candidate, timeoutMs, options);
    if (res) {
      return res;
    }
  }
  return null;
}

/**
 * Probe a list of candidate origins concurrently and return the first one that responds.
 * Cancels remaining in-flight probes as soon as a server is found.
 * @param {string[]} origins
 * @param {number} [timeoutMs]
 * @param {{ signal?: AbortSignal, skipSave?: boolean }} [options]
 * @returns {Promise<{ hostPort: string, baseUrl: string, protocol: string, hostname?: string|null, app: string, viaFetch: boolean } | null>}
 */
export async function probeFirstAvailable(origins, timeoutMs = PING_TIMEOUT_MS, options = {}) {
  const unique = [...new Set((origins || []).filter(Boolean))];
  if (unique.length === 0) return null;

  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  if (options.signal) {
    if (options.signal.aborted) return null;
    options.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const found = await firstTruthy(
      unique.map((origin) => probeOrigin(origin, timeoutMs, {
        signal: localController.signal,
        skipSave: options.skipSave
      }))
    );
    localController.abort();
    return found;
  } finally {
    if (options.signal) {
      options.signal.removeEventListener('abort', onParentAbort);
    }
  }
}

/**
 * Stop any currently running background scan.
 */
export function cancelScan() {
  if (abortScanController) {
    abortScanController.abort();
    abortScanController = null;
  }
  isScanningActive = false;
}

/**
 * Scans a range of IPs or addresses with progress callbacks.
 * Always probes HTTPS (port 8081) first, falling back to HTTP (port 8080).
 *
 * @param {Object} options
 * @param {string[]} [options.subnets] Subnet prefixes, e.g. ['192.168.1']
 * @param {string[]} [options.directTargets] Specific hosts, URLs, or IPs to probe first
 * @param {(statusText: string, currentTarget?: string) => void} [options.onProgress]
 * @returns {Promise<{ hostPort: string, baseUrl: string, protocol: string, hostname?: string|null } | null>}
 */
export async function runLocalScan(options = {}) {
  if (isScanningActive) {
    cancelScan();
  }

  isScanningActive = true;
  abortScanController = new AbortController();
  const { signal } = abortScanController;

  const onProgress = options.onProgress || (() => {});

  try {
    // Phase 1: Check known servers from localStorage, loopback, and default local hosts.
    // Probe all HTTPS candidates first (in parallel), then fall back to HTTP candidates.
    const rawDirectTargets = [
      ...(options.directTargets || []),
      'localhost',
      ...getSavedServers(),
      ...DEFAULT_LOCAL_HOSTS
    ];

    const httpsCandidates = [];
    const httpCandidates = [];
    const seenHttps = new Set();
    const seenHttp = new Set();

    for (const target of rawDirectTargets) {
      for (const candidate of buildProbeCandidates(target)) {
        if (candidate.startsWith('https://')) {
          if (!seenHttps.has(candidate)) {
            seenHttps.add(candidate);
            httpsCandidates.push(candidate);
          }
        } else if (candidate.startsWith('http://')) {
          if (!seenHttp.has(candidate)) {
            seenHttp.add(candidate);
            httpCandidates.push(candidate);
          }
        }
      }
    }

    if (httpsCandidates.length > 0) {
      if (signal.aborted) return null;
      onProgress('Checking known servers (HTTPS)...', httpsCandidates[0]);
      const httpsFound = await probeFirstAvailable(httpsCandidates, 1800, { signal });
      if (httpsFound) {
        isScanningActive = false;
        return httpsFound;
      }
    }

    if (httpCandidates.length > 0) {
      if (signal.aborted) return null;
      onProgress('Checking known servers (HTTP fallback)...', httpCandidates[0]);
      const httpFound = await probeFirstAvailable(httpCandidates, 1000, { signal });
      if (httpFound) {
        isScanningActive = false;
        return httpFound;
      }
    }

    // Phase 2: Determine subnets to scan
    let subnetsToScan = options.subnets && options.subnets.length > 0 ? options.subnets : [];
    if (subnetsToScan.length === 0) {
      const custom = getCustomSubnet();
      if (custom) {
        subnetsToScan = [custom, ...DEFAULT_SUBNETS.filter((s) => s !== custom)];
      } else {
        subnetsToScan = DEFAULT_SUBNETS;
      }
    }

    // Phase 3: Scan each subnet over HTTPS (8081) first, then fall back to HTTP (8080)
    const scanPasses = [
      { scheme: 'https', port: HTTPS_SCAN_PORT, label: 'HTTPS' },
      { scheme: 'http', port: SCAN_PORT, label: 'HTTP' }
    ];

    for (const subnet of subnetsToScan) {
      for (const pass of scanPasses) {
        if (signal.aborted) return null;
        onProgress(`Scanning ${subnet}.* (${pass.label})...`, `${subnet}.*`);

        const originList = [];
        for (let i = 1; i <= 254; i++) {
          originList.push(`${pass.scheme}://${subnet}.${i}:${pass.port}`);
        }

        for (let i = 0; i < originList.length; i += BATCH_SIZE) {
          if (signal.aborted) return null;
          const batch = originList.slice(i, i + BATCH_SIZE);
          onProgress(`Scanning ${subnet}.${i + 1}-${Math.min(i + BATCH_SIZE, 254)} (${pass.label})...`);

          const results = await Promise.all(
            batch.map((origin) => probeOrigin(origin, PING_TIMEOUT_MS, { signal }))
          );

          const found = results.find(Boolean);
          if (found) {
            isScanningActive = false;
            return found;
          }
        }
      }
    }

    isScanningActive = false;
    return null;
  } catch (err) {
    isScanningActive = false;
    return null;
  }
}

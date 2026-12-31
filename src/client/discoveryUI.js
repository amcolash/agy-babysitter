import {
  SCAN_PORT,
  HTTPS_SCAN_PORT,
  DEFAULT_LOCAL_HOSTS,
  buildProbeCandidates,
  getSavedServers,
  saveDiscoveredServer,
  getCustomSubnet,
  saveCustomSubnet,
  probeOrigin,
  probeFirstAvailable,
  probeServer,
  runLocalScan,
  cancelScan
} from './discovery.js';
import { showToast } from './toast.js';
import {
  getActiveServerUrl,
  setActiveServerUrl,
  getPreferredLocalServer,
  setPreferredLocalServer,
  isAutoLocalSkippedForSession,
  isUsingCustomServer
} from './serverTarget.js';
import { isMobileDevice } from './terminal.js';

// Elements on the Disconnected Overlay
const localScanStatusBox = document.getElementById('local-scan-status-box');
const localScanStatusTitle = document.getElementById('local-scan-status-title');
const localScanStatusSubtitle = document.getElementById('local-scan-status-subtitle');
const localServerFoundBox = document.getElementById('local-server-found-box');
const localServerFoundTitle = document.getElementById('local-server-found-title');
const localServerFoundDesc = document.getElementById('local-server-found-desc');
const btnConnectLocalServer = document.getElementById('btn-connect-local-server');
const btnOpenScanModal = document.getElementById('btn-open-scan-modal');

// Elements in the Scan Network Modal
const scanModalOverlay = document.getElementById('scan-modal-overlay');
const btnCloseScanModal = document.getElementById('btn-close-scan-modal');
const btnDoneScanModal = document.getElementById('btn-done-scan-modal');
const inputDirectIp = document.getElementById('input-direct-ip');
const btnDirectConnect = document.getElementById('btn-direct-connect');
const inputCustomSubnet = document.getElementById('input-custom-subnet');
const btnStartManualScan = document.getElementById('btn-start-manual-scan');
const knownServersList = document.getElementById('known-servers-list');
const btnClearKnownServers = document.getElementById('btn-clear-known-servers');
const modalScanStatusBox = document.getElementById('modal-scan-status-box');
const modalScanStatusText = document.getElementById('modal-scan-status-text');
const modalServerFoundBox = document.getElementById('modal-server-found-box');
const modalServerFoundTitle = document.getElementById('modal-server-found-title');
const modalServerFoundDesc = document.getElementById('modal-server-found-desc');
const btnModalConnectLocal = document.getElementById('btn-modal-connect-local');
const btnCancelScan = document.getElementById('btn-cancel-scan');
const btnScanAllCommon = document.getElementById('btn-scan-all-common');

let autoScanTimeout = null;
let currentFoundTarget = null;
let modalOpenedAt = 0;
let preferSessionOnly = false;

export function openScanModal(options = {}) {
  modalOpenedAt = Date.now();
  preferSessionOnly = Boolean(options.sessionOnly);
  if (scanModalOverlay) {
    scanModalOverlay.classList.remove('hidden');
    if (modalServerFoundBox) {
      modalServerFoundBox.classList.toggle('hidden', !currentFoundTarget);
    }
    renderKnownServers();
    if (inputCustomSubnet) {
      inputCustomSubnet.value = getCustomSubnet();
    }
  }
}

export function closeScanModal() {
  if (scanModalOverlay) {
    scanModalOverlay.classList.add('hidden');
  }
}

function isLocalhostAddress(value) {
  if (!value) return false;
  const hostPort = String(value).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return (
    hostPort === 'localhost' ||
    hostPort.startsWith('localhost:') ||
    hostPort.startsWith('127.') ||
    hostPort === '[::1]' ||
    hostPort.startsWith('[::1]:')
  );
}

function renderKnownServers() {
  if (!knownServersList) return;
  const servers = getSavedServers();
  if (servers.length === 0) {
    knownServersList.innerHTML = `<div class="p-2.5 rounded-lg bg-doom-bg-dark border border-doom-border text-center text-doom-fg-dark">No known local servers yet</div>`;
    return;
  }

  knownServersList.innerHTML = servers
    .map((srv) => {
      const isHttps = /^https:\/\//i.test(srv);
      const displayHost = srv.replace(/^https?:\/\//i, '');
      const badgeClass = isHttps
        ? 'bg-doom-green/15 text-doom-green border-doom-green/40'
        : 'bg-doom-bg-alt text-doom-fg-dark border-doom-border';
      const badgeLabel = isHttps ? 'HTTPS' : 'HTTP';
      return `
    <div class="flex items-center justify-between p-2 rounded-lg bg-doom-bg-dark border border-doom-border hover:border-doom-blue/50 transition">
      <div class="flex items-center gap-2 min-w-0">
        <span class="w-2 h-2 rounded-full ${isHttps ? 'bg-doom-green' : 'bg-doom-blue'} shrink-0"></span>
        <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border ${badgeClass} shrink-0">${badgeLabel}</span>
        <span class="font-mono text-xs text-doom-fg-light truncate">${displayHost}</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          data-host="${srv}"
          class="btn-probe-server px-2.5 py-1 rounded bg-doom-bg-alt hover:bg-doom-blue hover:text-doom-bg-dark text-doom-fg-light text-[11px] font-bold border border-doom-border transition cursor-pointer"
        >
          Connect
        </button>
      </div>
    </div>
  `;
    })
    .join('');

  knownServersList.querySelectorAll('.btn-probe-server').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.host;
      btn.textContent = 'Probing...';
      btn.disabled = true;
      const res = await probeServer(target, 2000);
      if (res) {
        connectToLocalTarget(res.baseUrl || res.hostPort, { viaFetch: res.viaFetch, sessionOnly: preferSessionOnly });
      } else {
        const isExplicitHttps = /^https:\/\//i.test(target);
        if (!isExplicitHttps && window.location.protocol === 'https:' && (target.includes('.') || target.includes('localhost'))) {
          showToast(`Direct probe blocked by browser HTTPS. Opening ${target}...`, 'info');
          connectToLocalTarget(target, { viaFetch: false, sessionOnly: preferSessionOnly });
          return;
        }
        btn.textContent = 'Failed';
        showToast(`Could not reach ${target}`, 'error');
        setTimeout(() => {
          btn.textContent = 'Connect';
          btn.disabled = false;
        }, 1500);
      }
    });
  });
}

/**
 * Connect to the local/custom server target.
 * Uses in-place client-first connection when CORS/mixed-content allows it (HTTPS targets or localhost),
 * or falls back to top-level HTTP navigation if blocked by HTTPS mixed-content.
 * @param {string} hostPortOrUrl e.g. "https://cachyos-x8664.local:8081" or "http://192.168.1.106:8080"
 * @param {{ viaFetch?: boolean, sessionOnly?: boolean }} [options]
 */
export function connectToLocalTarget(hostPortOrUrl, options = {}) {
  if (!hostPortOrUrl) return;
  const trimmed = hostPortOrUrl.trim().replace(/\/+$/, '');
  const hasScheme = /^https?:\/\//i.test(trimmed);
  const hostPort = trimmed.replace(/^https?:\/\//i, '');
  const defaultScheme = /:(443|8081)$/.test(hostPort) ? 'https://' : 'http://';
  const baseUrl = hasScheme ? trimmed : `${defaultScheme}${hostPort}`;
  saveDiscoveredServer(baseUrl);

  const isHttpsPage = window.location.protocol === 'https:';
  const isLocalhost = isLocalhostAddress(hostPort);
  const isHttpsTarget = baseUrl.startsWith('https://');
  const canConnectInPlace = !isHttpsPage || isLocalhost || isHttpsTarget;

  if (canConnectInPlace) {
    setPreferredLocalServer(baseUrl);
    setActiveServerUrl(baseUrl, { sessionOnly: true });
    showToast(`Connecting PWA client to ${hostPort}...`, 'info');
    setTimeout(() => {
      window.location.reload();
    }, 250);
    return;
  }

  const search = window.location.search || '';
  const hash = window.location.hash || '';
  const targetUrl = `${baseUrl}/${search}${hash}`;
  showToast(`Opening ${hostPort}...`, 'info');
  setTimeout(() => {
    window.location.href = targetUrl;
  }, 300);
}

/**
 * Update UI when a server is discovered.
 * If the server is localhost, automatically reconnects.
 * For mDNS, subnets, or other LAN targets, prompts the user to confirm.
 */
function handleServerFound(server) {
  currentFoundTarget = server;
  if (localScanStatusBox) localScanStatusBox.classList.add('hidden');
  if (modalScanStatusBox) modalScanStatusBox.classList.add('hidden');

  const isLocalhost = isLocalhostAddress(server.baseUrl || server.hostPort);

  // Automatically reconnect if localhost is found
  if (isLocalhost) {
    showToast(`Found server on localhost, reconnecting automatically...`, 'success');
    renderKnownServers();
    connectToLocalTarget(server.baseUrl || server.hostPort, {
      viaFetch: server.viaFetch,
      sessionOnly: Boolean(server.sessionOnly)
    });
    return;
  }

  // Non-localhost targets (mDNS, LAN subnets, etc.) should not be automatic
  const isHttps = server.protocol === 'https' || /^https:\/\//i.test(server.baseUrl || '');
  const foundTitle = server.hostname
    ? `Found ${server.hostname} (${server.hostPort})`
    : `Found Local Server (${server.hostPort})`;
  const foundDesc = isHttps
    ? 'agy-babysitter detected via HTTPS (connects in-app)!'
    : 'agy-babysitter detected on local network (HTTP)!';

  if (localServerFoundBox) {
    localServerFoundBox.classList.remove('hidden');
    if (localServerFoundTitle) localServerFoundTitle.textContent = foundTitle;
    if (localServerFoundDesc) localServerFoundDesc.textContent = foundDesc;
  }

  if (modalServerFoundBox) {
    modalServerFoundBox.classList.remove('hidden');
    if (modalServerFoundTitle) modalServerFoundTitle.textContent = foundTitle;
    if (modalServerFoundDesc) modalServerFoundDesc.textContent = foundDesc;
  }

  showToast(`Found local server at ${server.hostPort}!`, 'success');
  renderKnownServers();
}

/**
 * Trigger an automated scan for local agy-babysitter instances.
 */
export async function triggerAutoScan(options = {}) {
  // If already found, don't re-run
  if (currentFoundTarget) return;

  if (localScanStatusBox) {
    localScanStatusBox.classList.remove('hidden');
    if (localScanStatusTitle) localScanStatusTitle.textContent = 'Scanning local network...';
    if (localScanStatusSubtitle) localScanStatusSubtitle.textContent = 'Checking known & common subnets';
  }
  if (modalScanStatusBox) {
    modalScanStatusBox.classList.remove('hidden');
    if (modalScanStatusText) modalScanStatusText.textContent = 'Scanning local network...';
  }

  const result = await runLocalScan({
    ...options,
    onProgress: (statusText) => {
      if (localScanStatusSubtitle) localScanStatusSubtitle.textContent = statusText;
      if (modalScanStatusText) modalScanStatusText.textContent = statusText;
    }
  });

  if (result) {
    handleServerFound(result);
  } else {
    if (localScanStatusBox) localScanStatusBox.classList.add('hidden');
    if (modalScanStatusBox) modalScanStatusBox.classList.add('hidden');
    if (options.showToastOnFail) {
      showToast('No local agy-babysitter server found', 'error');
    }
  }
}

let isCheckingLocalhost = false;
let isRedirectingToLocalhost = false;

/**
 * Rapid probe via WebSocket as a fallback if mixed content or PNA restricts HTTP fetch.
 */
function probeLocalhostWebSocket(wsUrl, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    let ws = null;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        if (ws) {
          try { ws.close(); } catch (e) {}
        }
        resolve(false);
      }
    }, timeoutMs);

    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          try { ws.close(); } catch (e) {}
          resolve(true);
        }
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      };
      ws.onclose = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(false);
        }
      };
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(false);
      }
    }
  });
}

/**
 * Probe localhost via HTTPS (8081) first, then HTTP (8080), with WebSocket fallback.
 * @param {number} [timeoutMs]
 * @returns {Promise<{ hostPort: string, baseUrl?: string, protocol?: string, hostname?: string|null, app: string, viaFetch?: boolean } | null>}
 */
export async function probeLocalhost(timeoutMs = 800) {
  // Probe 1: HTTPS (8081) then HTTP (8080) API probe with CORS & Private Network Access
  const res = await probeServer('localhost', timeoutMs);
  if (res && isLocalhostAddress(res.baseUrl || res.hostPort)) {
    return res;
  }

  // Probe 2: WebSocket fallback (WSS 8081 first, then WS 8080)
  const wssAlive = await probeLocalhostWebSocket(`wss://localhost:${HTTPS_SCAN_PORT}/ws`, timeoutMs);
  if (wssAlive) {
    return {
      hostPort: `localhost:${HTTPS_SCAN_PORT}`,
      baseUrl: `https://localhost:${HTTPS_SCAN_PORT}`,
      protocol: 'https',
      hostname: null,
      app: 'agy-babysitter'
    };
  }

  const wsAlive = await probeLocalhostWebSocket(`ws://localhost:${SCAN_PORT}/ws`, timeoutMs);
  if (wsAlive) {
    return {
      hostPort: `localhost:${SCAN_PORT}`,
      baseUrl: `http://localhost:${SCAN_PORT}`,
      protocol: 'http',
      hostname: null,
      app: 'agy-babysitter'
    };
  }

  return null;
}

/**
 * Quickly probe known/preferred local HTTPS servers (plus localhost on desktop)
 * so tapping "Local" in Settings switches in one click when available.
 * @param {number} [timeoutMs]
 * @returns {Promise<{ hostPort: string, baseUrl: string, protocol: string, hostname?: string|null } | null>}
 */
export async function probeQuickLocalServer(timeoutMs = 1200) {
  const preferred = getPreferredLocalServer();
  const isHttpsPage = typeof window !== 'undefined' && window.location.protocol === 'https:';
  const rawTargets = [
    preferred,
    ...(!isMobileDevice() ? ['localhost'] : []),
    ...getSavedServers(),
    ...DEFAULT_LOCAL_HOSTS
  ].filter(Boolean);

  const httpsOrigins = [];
  const httpOrigins = [];
  for (const target of rawTargets) {
    for (const candidate of buildProbeCandidates(target)) {
      if (candidate.startsWith('https://')) {
        httpsOrigins.push(candidate);
      } else if (!isHttpsPage || isLocalhostAddress(candidate)) {
        httpOrigins.push(candidate);
      }
    }
  }

  const httpsHit = await probeFirstAvailable(httpsOrigins, timeoutMs);
  if (httpsHit) return httpsHit;

  if (!isMobileDevice()) {
    const localHit = await probeLocalhost(Math.min(timeoutMs, 900));
    if (localHit) return localHit;
  }

  if (httpOrigins.length > 0) {
    return probeFirstAvailable(httpOrigins, Math.min(timeoutMs, 900));
  }
  return null;
}

/**
 * Called during app boot before opening API/WebSocket connections.
 * If the user previously selected a local server, quickly checks whether it is
 * reachable and switches to it automatically without a reload — falling back
 * cleanly to the online origin when away from home.
 * @param {number} [timeoutMs]
 * @returns {Promise<{ hostPort: string, baseUrl: string } | null>}
 */
export async function resolvePreferredLocalServer(timeoutMs = 1000) {
  if (typeof window === 'undefined') return null;
  if (isLocalhostAddress(window.location.host)) return null;
  if (isAutoLocalSkippedForSession()) return null;

  const activeUrl = getActiveServerUrl();
  const preferred = getPreferredLocalServer();

  // If a session active server is already set, verify it's still reachable on reload;
  // if we left home, automatically fall back to the online origin.
  if (activeUrl) {
    if (!preferred) return null;
    const stillUp = await probeOrigin(activeUrl, Math.max(timeoutMs, 1400), { skipSave: true });
    if (stillUp) {
      return stillUp;
    }
    setActiveServerUrl('');
    showToast('Local server unreachable — falling back to Online', 'info');
    return null;
  }

  if (!preferred) return null;

  const isHttpsPage = window.location.protocol === 'https:';
  const savedHttps = getSavedServers()
    .flatMap((s) => buildProbeCandidates(s))
    .filter((u) => u.startsWith('https://') || (!isHttpsPage && u.startsWith('http://')) || isLocalhostAddress(u));

  const candidates = [preferred, ...savedHttps];
  const found = await probeFirstAvailable(candidates, timeoutMs, { skipSave: true });
  if (found) {
    setActiveServerUrl(found.baseUrl, { sessionOnly: true });
    showToast(`Switched to local server (${found.hostPort})`, 'success');
    return found;
  }

  return null;
}

/**
 * Checks localhost as a fallback on desktop and auto-reconnects if available.
 * Only called after the active tunnel/origin has failed.
 */
export async function checkAndAutoConnectLocalhost() {
  if (typeof window === 'undefined') return false;
  if (window.location.hostname === 'localhost') return false;
  if (isUsingCustomServer()) return false;
  if (isMobileDevice()) return false;
  if (isCheckingLocalhost || isRedirectingToLocalhost) return false;

  isCheckingLocalhost = true;
  try {
    const res = await probeLocalhost(800);
    if (res) {
      isRedirectingToLocalhost = true;
      handleServerFound({ ...res, sessionOnly: true });
      return true;
    }
  } catch (err) {
  } finally {
    isCheckingLocalhost = false;
  }
  return false;
}

/**
 * Fallback discovery after the tunnel/origin has failed.
 * On desktop, probes localhost as a fallback; mDNS/subnet scans are only run manually via Scan Network.
 * @param {boolean} immediate
 */
export function scheduleAutoScan(immediate = false) {
  clearAutoScanTimer();
  if (immediate) {
    triggerAutoScan();
  } else if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && !isUsingCustomServer() && !isMobileDevice()) {
    checkAndAutoConnectLocalhost();
  }
}

export function clearAutoScanTimer() {
  if (autoScanTimeout) {
    clearTimeout(autoScanTimeout);
    autoScanTimeout = null;
  }
  cancelScan();
  if (localScanStatusBox) localScanStatusBox.classList.add('hidden');
  if (modalScanStatusBox) modalScanStatusBox.classList.add('hidden');
}

export function resetDiscoveryState() {
  clearAutoScanTimer();
  currentFoundTarget = null;
  if (localServerFoundBox) localServerFoundBox.classList.add('hidden');
  if (modalServerFoundBox) modalServerFoundBox.classList.add('hidden');
  if (localScanStatusBox) localScanStatusBox.classList.add('hidden');
  if (modalScanStatusBox) modalScanStatusBox.classList.add('hidden');
}

export function initDiscoveryUI() {
  if (btnOpenScanModal) {
    btnOpenScanModal.addEventListener('click', () => {
      openScanModal();
    });
  }

  if (btnCloseScanModal) {
    btnCloseScanModal.addEventListener('click', closeScanModal);
  }

  if (btnDoneScanModal) {
    btnDoneScanModal.addEventListener('click', closeScanModal);
  }

  if (scanModalOverlay) {
    scanModalOverlay.addEventListener('click', (e) => {
      if (e.target === scanModalOverlay && Date.now() - modalOpenedAt > 350) {
        closeScanModal();
      }
    });
  }

  const connectCurrentFound = () => {
    if (currentFoundTarget) {
      const target = typeof currentFoundTarget === 'string'
        ? currentFoundTarget
        : (currentFoundTarget.baseUrl || currentFoundTarget.hostPort);
      const viaFetch = typeof currentFoundTarget === 'object' ? Boolean(currentFoundTarget.viaFetch) : false;
      connectToLocalTarget(target, { viaFetch, sessionOnly: preferSessionOnly });
    }
  };

  if (btnConnectLocalServer) {
    btnConnectLocalServer.addEventListener('click', connectCurrentFound);
  }

  if (btnModalConnectLocal) {
    btnModalConnectLocal.addEventListener('click', connectCurrentFound);
  }

  if (btnDirectConnect && inputDirectIp) {
    btnDirectConnect.addEventListener('click', async () => {
      const val = inputDirectIp.value.trim();
      if (!val) {
        showToast('Please enter an IP address or hostname', 'error');
        return;
      }
      btnDirectConnect.textContent = 'Probing...';
      btnDirectConnect.disabled = true;
      const res = await probeServer(val, 2500);
      btnDirectConnect.textContent = 'Connect';
      btnDirectConnect.disabled = false;
      if (res) {
        connectToLocalTarget(res.baseUrl || res.hostPort, { viaFetch: res.viaFetch, sessionOnly: preferSessionOnly });
      } else {
        // If on HTTPS and user did not explicitly request https://, HTTP probes may have been
        // blocked by mixed-content rules; fall back to top-level navigation to http://.
        const isExplicitHttps = /^https:\/\//i.test(val);
        if (!isExplicitHttps && window.location.protocol === 'https:' && (val.includes('.') || val.includes('localhost'))) {
          const target = val.includes(':') || /^https?:\/\//i.test(val) ? val : `${val}:${SCAN_PORT}`;
          showToast(`HTTPS probe failed; opening HTTP ${target}...`, 'info');
          connectToLocalTarget(target, { viaFetch: false, sessionOnly: preferSessionOnly });
          return;
        }
        showToast(`Could not reach agy-babysitter at ${val}`, 'error');
      }
    });

    inputDirectIp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        btnDirectConnect.click();
      }
    });
  }

  if (btnStartManualScan && inputCustomSubnet) {
    btnStartManualScan.addEventListener('click', () => {
      const val = inputCustomSubnet.value.trim().replace(/\.\*$/, '').replace(/\.$/, '');
      if (!val) {
        showToast('Please enter a subnet prefix (e.g. 192.168.1)', 'error');
        return;
      }
      saveCustomSubnet(val);
      triggerAutoScan({ subnets: [val], showToastOnFail: true });
    });
  }

  if (btnScanAllCommon) {
    btnScanAllCommon.addEventListener('click', () => {
      triggerAutoScan({ showToastOnFail: true });
    });
  }

  if (btnCancelScan) {
    btnCancelScan.addEventListener('click', () => {
      cancelScan();
      if (modalScanStatusBox) modalScanStatusBox.classList.add('hidden');
      if (localScanStatusBox) localScanStatusBox.classList.add('hidden');
      showToast('Scan cancelled', 'info');
    });
  }

  if (btnClearKnownServers) {
    btnClearKnownServers.addEventListener('click', () => {
      try {
        localStorage.removeItem('agy_known_local_servers');
      } catch (e) {}
      renderKnownServers();
      showToast('History cleared', 'info');
    });
  }
}

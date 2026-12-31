import { term, fitAddon, writeTerminal, handleTerminalResize, isMobileDevice, setTerminalInputEnabled, renderInlineInputPreview, clearInlineInputPreview } from './terminal.js';
import { onTerminalDataReceived, clearSessionNotification, handleUserInteraction, markTurnStarted, onSessionConnected, onTerminalResized, handleServerSessionNotification, handleServerSessionNotificationsSync } from './notifications.js';
import { handleServerSessionsChanged, handleServerSessionLabels, handleServerSessionRenamed, loadSessions } from './sessions.js';
import { handleServerQuota } from './quota.js';
import { setFabDisabled, scheduleFabCommandRefresh } from './actions.js';
import { setInputModalEnabled } from './inputModal.js';
import { clearAppCacheAndReload } from './settings.js';
import { scheduleAutoScan, clearAutoScanTimer, resetDiscoveryState } from './discoveryUI.js';
import { apiUrl, wsUrl as buildWsUrl, isLocalhostTarget, isUsingCustomServer, setActiveServerUrl, setSkipAutoLocalForSession } from './serverTarget.js';
import { authFetch, getAuthToken, clearAuthToken, promptForAuth } from './auth.js';
import { appendToInputBuffer, clearInputBuffer, consumeInputBuffer, getInputBuffer } from './inputBuffer.js';

// Full-screen Disconnected / Updating State Overlay
const disconnectedOverlay = document.getElementById('server-disconnected-state');
const disconnectTitle = document.getElementById('disconnect-title');
const disconnectSubtitle = document.getElementById('disconnect-subtitle');
const btnRetryConnection = document.getElementById('btn-retry-connection');
const btnClearCacheReauth = document.getElementById('btn-clear-cache-reauth');
const btnResetOriginServer = document.getElementById('btn-reset-origin-server');
const inputBufferPreview = document.getElementById('input-buffer-preview');
const inputBufferPreviewText = document.getElementById('input-buffer-preview-text');

function renderInputBufferPreview(text) {
  if (!text) {
    clearInlineInputPreview();
    if (inputBufferPreview && inputBufferPreviewText) {
      inputBufferPreviewText.textContent = '';
      inputBufferPreview.classList.add('hidden');
    }
    return;
  }

  const renderedInline = renderInlineInputPreview(text);
  if (!inputBufferPreview || !inputBufferPreviewText) return;
  if (renderedInline) {
    inputBufferPreviewText.textContent = '';
    inputBufferPreview.classList.add('hidden');
  } else {
    inputBufferPreviewText.textContent = text;
    inputBufferPreview.classList.remove('hidden');
  }
}

let ws = null;
let currentSession = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let isServerUpdating = false;
let isPollingForOnline = false;
let lastServerBootTime = null;
const RECONNECT_DELAY_MS = 2500;
const CLIENT_HEARTBEAT_INTERVAL_MS = 25000;

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch (e) {}
    }
  }, CLIENT_HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// Attach click listeners to all reload buttons (Shift+Click triggers SW & cache wipe)
document.querySelectorAll('.btn-status-reload, #btn-status-reload').forEach((btn) => {
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (e.shiftKey) {
      await clearAppCacheAndReload();
    } else {
      window.location.reload();
    }
  });
});

if (btnRetryConnection) {
  btnRetryConnection.addEventListener('click', (e) => {
    e.preventDefault();
    window.location.reload();
  });
}

if (btnClearCacheReauth) {
  btnClearCacheReauth.addEventListener('click', async (e) => {
    e.preventDefault();
    await clearAppCacheAndReload();
  });
}

if (btnResetOriginServer) {
  btnResetOriginServer.addEventListener('click', (e) => {
    e.preventDefault();
    setSkipAutoLocalForSession(true);
    setActiveServerUrl('');
    window.location.reload();
  });
}

export function isSocketConnected() {
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

let overlayTimer = null;
const DISCONNECT_OVERLAY_DELAY_MS = 5000; // 5-second grace period before showing full-screen overlay
const DISCONNECT_OVERLAY_DELAY_LOCALHOST_MS = 30000; // 30-second grace period on localhost

function getDisconnectOverlayDelayMs() {
  return isLocalhostTarget() ? DISCONNECT_OVERLAY_DELAY_LOCALHOST_MS : DISCONNECT_OVERLAY_DELAY_MS;
}

export function isServerUpdatingState() {
  return isServerUpdating;
}

export function showDisconnectedOverlay(title, subtitle, options = {}) {
  if (!disconnectedOverlay) return;

  if (disconnectTitle && title) disconnectTitle.textContent = title;
  if (disconnectSubtitle && subtitle) disconnectSubtitle.textContent = subtitle;

  if (btnClearCacheReauth) {
    btnClearCacheReauth.classList.toggle('hidden', !options.showAuthAction);
  }
  if (btnResetOriginServer) {
    btnResetOriginServer.classList.toggle('hidden', !isUsingCustomServer());
  }

  disconnectedOverlay.classList.remove('hidden');
  updateStatus('disconnected', title || 'Connecting to Server...');

  // Start localhost fallback check only after tunnel disconnect overlay is shown (and not for auth/update/rate-limit)
  if (!isServerUpdating && !options.showAuthAction && !options.isRateLimited) {
    scheduleAutoScan(false);
  }

  setFabDisabled(true);
  setTerminalInputEnabled(false);
  setInputModalEnabled(false);

  // On mobile, ensure session badge/list and drawer are hidden when disconnected overlay is shown
  const mobileHeader = document.getElementById('mobile-session-header');
  const headerSessionBadge = document.getElementById('header-session-badge');
  if (mobileHeader) {
    mobileHeader.classList.add('hidden');
    mobileHeader.classList.remove('flex');
  }
  if (headerSessionBadge) {
    headerSessionBadge.classList.add('hidden');
  }
  const sessionsDrawer = document.getElementById('sessions-drawer');
  const drawerBackdrop = document.getElementById('drawer-backdrop');
  if (sessionsDrawer) {
    sessionsDrawer.classList.remove('open');
  }
  if (drawerBackdrop) {
    drawerBackdrop.classList.remove('open');
  }
}

export function scheduleDisconnectedOverlay(title, subtitle, delayMs = getDisconnectOverlayDelayMs()) {
  if (overlayTimer) return;
  overlayTimer = setTimeout(() => {
    overlayTimer = null;
    showDisconnectedOverlay(title, subtitle);
  }, delayMs);
}

export function clearDisconnectedOverlayTimer() {
  if (overlayTimer) {
    clearTimeout(overlayTimer);
    overlayTimer = null;
  }
}

let rateLimitTimer = null;
let rateLimitUntil = 0;

export function clearRateLimitCooldown() {
  if (rateLimitTimer) {
    clearInterval(rateLimitTimer);
    rateLimitTimer = null;
  }
  rateLimitUntil = 0;
}

export function showRateLimitCooldown(retryAfterSeconds = 15, reason = '') {
  const seconds = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 15));
  const targetUntil = Date.now() + seconds * 1000;
  if (targetUntil > rateLimitUntil) {
    rateLimitUntil = targetUntil;
  }

  clearDisconnectedOverlayTimer();
  clearReconnectTimer();
  isPollingForOnline = false;

  const baseReason = (reason || 'Too many failed authentication attempts from this IP.')
    .replace(/\s*Try again in \d+s\.?$/i, '')
    .trim();

  const updateCountdown = () => {
    const remaining = Math.max(0, Math.ceil((rateLimitUntil - Date.now()) / 1000));
    if (remaining <= 0) {
      clearRateLimitCooldown();
      window.location.reload();
      return;
    }
    showDisconnectedOverlay(
      'Rate Limited (429)',
      `${baseReason} Retrying automatically in ${remaining}s...`,
      { isRateLimited: true }
    );
  };

  updateCountdown();
  if (!rateLimitTimer) {
    rateLimitTimer = setInterval(updateCountdown, 1000);
  }
}

export function hideDisconnectedOverlay() {
  clearDisconnectedOverlayTimer();
  clearRateLimitCooldown();
  resetDiscoveryState();
  if (disconnectedOverlay) {
    disconnectedOverlay.classList.add('hidden');
  }
  const mobileHeader = document.getElementById('mobile-session-header');
  const headerSessionBadge = document.getElementById('header-session-badge');
  if (currentSession) {
    if (mobileHeader) {
      mobileHeader.classList.remove('hidden');
      mobileHeader.classList.add('flex');
    }
    if (headerSessionBadge) {
      headerSessionBadge.classList.remove('hidden');
    }
  }
}

export function updateStatus(state, message) {
  const isConnected = state === 'connected';
  const isOverlayVisible = Boolean(disconnectedOverlay && !disconnectedOverlay.classList.contains('hidden'));
  const allowBufferedTyping = Boolean(currentSession && state === 'connecting' && !isOverlayVisible);

  const dots = document.querySelectorAll('.status-dot');
  dots.forEach((dot) => {
    dot.className = `dot ${state} status-dot`;
  });

  const texts = document.querySelectorAll('.status-text');
  texts.forEach((text) => {
    text.textContent = message;
  });

  const boxes = document.querySelectorAll('.connection-status-box');
  boxes.forEach((box) => {
    box.title = message;
  });

  setFabDisabled(!isConnected);
  setTerminalInputEnabled(isConnected || allowBufferedTyping);
  setInputModalEnabled(isConnected);

  if (isConnected) {
    renderInputBufferPreview('');
  } else {
    renderInputBufferPreview(getInputBuffer(currentSession));
  }
}

export function getCurrentSession() {
  return currentSession;
}

export function setCurrentSession(name) {
  currentSession = name;
}

export function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

export function disconnectTerminal() {
  clearReconnectTimer();
  clearDisconnectedOverlayTimer();
  clearInputBuffer();
  renderInputBufferPreview('');
  stopHeartbeat();
  currentSession = null;
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify({ type: 'detach' }));
    } catch (e) {}
  }
  updateStatus('disconnected', 'No active sessions');
  hideDisconnectedOverlay();
}

let consecutiveDisconnectCount = 0;
let isProbingAuth = false;

/**
 * Actively probes HTTP API to detect Cloudflare Access session expiration,
 * auth challenges, or server online status while WebSocket is down.
 */
async function checkAuthOrServerStatus() {
  if (isProbingAuth) return;
  isProbingAuth = true;
  try {
    const res = await authFetch(apiUrl('/api/sessions'), { cache: 'no-store' });
    const contentType = res.headers.get('content-type') || '';
    if (res.redirected && (
      res.url.includes('cloudflareaccess.com') ||
      res.url.includes('/cdn-cgi/access/') ||
      res.url.includes('login') ||
      res.url.includes('auth') ||
      res.url.includes('sso')
    )) {
      console.log('[Auth] Detected auth redirect during reconnection, showing auth/local options...');
      showDisconnectedOverlay(
        'Authentication Required',
        'Remote tunnel session expired. Click "Clear Cache & Re-auth" when online, or scan for a local server.',
        { showAuthAction: true }
      );
      return;
    }
    if (res.status === 429) {
      const errBody = await res.clone().json().catch(() => null);
      const retryAfter = errBody?.retryAfterSeconds || Number(res.headers.get('Retry-After')) || 15;
      showRateLimitCooldown(retryAfter, errBody?.error);
      return;
    }
    if (res.status === 401 || res.status === 403) {
      const errBody = await res.clone().json().catch(() => null);
      if (res.status === 401 && errBody?.authRequired) {
        clearAuthToken();
        clearReconnectTimer();
        await promptForAuth();
        connectTerminal(currentSession);
        return;
      }
      console.warn(`[Auth] HTTP ${res.status} received during reconnection. Preserving PWA cache.`);
      showDisconnectedOverlay(
        'Authentication Required',
        'Remote tunnel returned unauthorized. Click "Clear Cache & Re-auth" when online, or scan for a local server.',
        { showAuthAction: !isUsingCustomServer() }
      );
      return;
    }
    if (contentType.includes('text/html')) {
      console.warn('[Auth] Received HTML from API during reconnection (tunnel down or auth challenge). Preserving PWA cache.');
      showDisconnectedOverlay(
        isUsingCustomServer() ? 'Server Returned HTML' : 'Tunnel / Auth Unavailable',
        'The server returned an HTML page instead of API data. Scan for a local server or re-auth.',
        { showAuthAction: !isUsingCustomServer() }
      );
      return;
    }
  } catch (err) {
    // Network offline or server unreachable; handled by standard retry timer
  } finally {
    isProbingAuth = false;
  }
}

export function startPollingServerOnline() {
  if (isPollingForOnline) return;
  isPollingForOnline = true;
  let delay = 1000;

  const checkOnline = async () => {
    try {
      const res = await authFetch(apiUrl('/api/sessions'), { cache: 'no-store' });
      // If redirected to an auth login page (e.g. Cloudflare Access), show auth option without wiping cache
      if (res.redirected && (
        res.url.includes('cloudflareaccess.com') ||
        res.url.includes('/cdn-cgi/access/') ||
        res.url.includes('login') ||
        res.url.includes('auth') ||
        res.url.includes('sso')
      )) {
        showDisconnectedOverlay(
          'Authentication Required',
          'Remote tunnel session expired. Click "Clear Cache & Re-auth" when online, or scan for a local server.',
          { showAuthAction: true }
        );
        return;
      }
      if (res.status === 429) {
        const errBody = await res.clone().json().catch(() => null);
        const retryAfter = errBody?.retryAfterSeconds || Number(res.headers.get('Retry-After')) || 15;
        showRateLimitCooldown(retryAfter, errBody?.error);
        return;
      }
      if (res.status === 401 || res.status === 403) {
        const errBody = await res.clone().json().catch(() => null);
        if (res.status === 401 && errBody?.authRequired) {
          clearAuthToken();
          await promptForAuth();
          window.location.reload();
          return;
        }
        console.warn(`[Recovery] Auth required (${res.status}), preserving PWA cache.`);
        showDisconnectedOverlay(
          'Authentication Required',
          'Remote tunnel returned unauthorized. Click "Clear Cache & Re-auth" when online, or scan for a local server.',
          { showAuthAction: !isUsingCustomServer() }
        );
        return;
      }
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        console.warn('[Recovery] Received HTML from API (tunnel down or auth challenge), preserving PWA cache.');
        showDisconnectedOverlay(
          isUsingCustomServer() ? 'Server Returned HTML' : 'Tunnel / Auth Unavailable',
          'The server returned an HTML page instead of API data. Scan for a local server or re-auth.',
          { showAuthAction: !isUsingCustomServer() }
        );
        return;
      }
      if (res.ok && contentType.includes('application/json')) {
        console.log('[Recovery] Server is back online, reloading page...');
        window.location.reload();
        return;
      }
    } catch (e) {}
    delay = Math.min(delay * 1.5, 5000);
    setTimeout(checkOnline, delay);
  };

  setTimeout(checkOnline, 800);
}

// Window online / offline listeners
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    if (isLocalhostTarget()) return;
    updateStatus('disconnected', 'Network offline');
    scheduleDisconnectedOverlay('Network Offline', 'Your device appears to be offline. Reconnecting once connection is restored...', 5000);
  });

  window.addEventListener('online', () => {
    updateStatus('connecting', 'Network restored - connecting...');
    connectTerminal(currentSession);
  });

  // Reconnect if connection was dropped while tab was in background
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (!isSocketConnected()) {
        connectTerminal(currentSession);
      }
    }
  });
}

export function scheduleReconnect(sessionName) {
  if (reconnectTimer) return;
  const targetSession = sessionName || currentSession;

  consecutiveDisconnectCount++;
  // If disconnected for multiple attempts, actively check if Cloudflare Access session expired
  if (consecutiveDisconnectCount >= 2) {
    checkAuthOrServerStatus();
  }

  if (isServerUpdating) {
    updateStatus('connecting', 'Reconnecting...');
    scheduleDisconnectedOverlay('Server Updating...', 'The server is applying updates and restarting. Reconnecting automatically...');
    startPollingServerOnline();
    return;
  }

  updateStatus('connecting', targetSession ? `Reconnecting (${targetSession})...` : 'Reconnecting...');
  // Delay full screen overlay so brief server restarts happen seamlessly without flashing
  scheduleDisconnectedOverlay('Connecting to Server...', 'Looks like you are disconnected from the server. Attempting to reconnect...');

  // If disconnected for more than 5 attempts, also start background polling for online/auth recovery
  if (consecutiveDisconnectCount >= 5) {
    startPollingServerOnline();
  }

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectTerminal(currentSession);
  }, 1200);
}

export function connectTerminal(sessionName) {
  clearReconnectTimer();

  currentSession = sessionName || null;
  if (sessionName) {
    onSessionConnected(sessionName);
    updateStatus('connecting', `Connecting (${sessionName})...`);
  } else {
    updateStatus('disconnected', 'No active sessions');
  }

  try {
    fitAddon.fit();
  } catch (e) {}
  const cols = term.cols || 80;
  const rows = term.rows || 24;

  // If existing WebSocket connection is already open, reuse it dynamically!
  if (ws && ws.readyState === WebSocket.OPEN) {
    if (sessionName) {
      ws.send(JSON.stringify({ type: 'attach', session: sessionName, cols, rows }));
      updateStatus('connected', `Connected (${sessionName})`);
      if (!isMobileDevice()) term.focus();
      setTimeout(handleTerminalResize, 100);
    } else {
      ws.send(JSON.stringify({ type: 'detach' }));
    }
    return;
  }

  if (ws) {
    const oldWs = ws;
    ws = null;
    oldWs.onclose = null;
    oldWs.onerror = null;
    try {
      oldWs.close();
    } catch (e) {}
  }

  const params = new URLSearchParams();
  if (sessionName) {
    params.set('session', sessionName);
    params.set('cols', String(cols));
    params.set('rows', String(rows));
  }
  const authToken = getAuthToken();
  if (authToken) {
    params.set('token', authToken);
  }
  const qs = params.toString();
  const query = qs ? `?${qs}` : '';
  const targetWsUrl = buildWsUrl(`/ws${query}`);

  const socket = new WebSocket(targetWsUrl);
  ws = socket;

  socket.onopen = () => {
    if (ws !== socket) return;
    consecutiveDisconnectCount = 0;
    clearReconnectTimer();
    startHeartbeat();
    sendClientVisibility();

    if (isServerUpdating) {
      console.log('[Upgrade] Connected during server upgrade, refreshing page with latest bundle...');
      window.location.reload();
      return;
    }

    hideDisconnectedOverlay();
    if (currentSession) {
      updateStatus('connected', `Connected (${currentSession})`);
      if (!isMobileDevice()) term.focus();
      setTimeout(handleTerminalResize, 100);
    } else {
      updateStatus('disconnected', 'No active sessions');
    }
  };

  socket.onmessage = (event) => {
    if (ws !== socket) return;

    if (typeof event.data === 'string' && event.data.startsWith('{"type":')) {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'server_version' && payload.bootTime) {
          if (lastServerBootTime !== null && lastServerBootTime !== payload.bootTime) {
            console.log('[Version] Server restarted/updated with newer build, reloading page...');
            window.location.reload();
            return;
          }
          lastServerBootTime = payload.bootTime;
          return;
        } else if (payload.type === 'reload') {
          console.log('[Auto-Refresh] UI change detected, reloading page...');
          window.location.reload();
          return;
        } else if (payload.type === 'restarting') {
          console.log('[Server Notice] Server is updating, entering upgrade state...');
          isServerUpdating = true;
          showDisconnectedOverlay('Server Updating...', 'The server is applying updates and restarting. Reconnecting automatically...');
          startPollingServerOnline();
          return;
        } else if (payload.type === 'session_attached') {
          hideDisconnectedOverlay();
          updateStatus('connected', `Connected (${payload.session})`);
          const bufferedInput = consumeInputBuffer(payload.session);
          if (bufferedInput) {
            markTurnStarted();
            ws.send(JSON.stringify({ type: 'input', data: bufferedInput, session: payload.session }));
          }
          if (!isMobileDevice()) term.focus();
          setTimeout(handleTerminalResize, 100);
          scheduleFabCommandRefresh(150);
          return;
        } else if (payload.type === 'session_detached') {
          // Handled gracefully via sessions_changed broadcast
          return;
        } else if (payload.type === 'session_attach_error') {
          console.warn(`[Socket] Attach error: ${payload.error}`);
          loadSessions();
          return;
        } else if (payload.type === 'session_resized') {
          onTerminalResized();
          return;
        } else if (payload.type === 'sessions_changed' || payload.type === 'sessions_sync') {
          handleServerSessionsChanged(payload.sessions);
          return;
        } else if (payload.type === 'session_renamed') {
          handleServerSessionRenamed(payload.oldName, payload.newName);
          return;
        } else if (payload.type === 'session_labels_changed' || payload.type === 'session_labels_sync') {
          handleServerSessionLabels(payload.labels);
          return;
        } else if (payload.type === 'session_notification') {
          handleServerSessionNotification(payload.session, payload.state, payload.targetClientId || null, payload.prompt || null);
          return;
        } else if (payload.type === 'session_notifications_sync') {
          handleServerSessionNotificationsSync(payload.states, payload.prompts || {});
          return;
        } else if (payload.type === 'quota_changed' || payload.type === 'quota_sync') {
          handleServerQuota(payload.quota);
          return;
        } else if (payload.type === 'pong') {
          return;
        }
      } catch (e) {}
    }

    writeTerminal(event.data);
    onTerminalDataReceived(event.data);
    scheduleFabCommandRefresh(350);
  };

  socket.onclose = (event) => {
    if (ws !== socket) return;
    stopHeartbeat();
    scheduleReconnect(currentSession);
  };

  socket.onerror = () => {
    if (ws !== socket) return;
    stopHeartbeat();
    scheduleReconnect(currentSession);
  };
}

export function sendClearNotification(sessionName) {
  if (ws && ws.readyState === WebSocket.OPEN && sessionName) {
    ws.send(JSON.stringify({ type: 'clear_notification', session: sessionName }));
  }
}

export function sendPermissionResponse({ session, option, key, text } = {}) {
  const targetSession = session || currentSession;
  if (ws && ws.readyState === WebSocket.OPEN && targetSession) {
    ws.send(JSON.stringify({
      type: 'permission_response',
      session: targetSession,
      option,
      key,
      text
    }));
    return true;
  }
  return false;
}

export function getClientId() {
  try {
    let id = localStorage.getItem('agy_client_id');
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : `client-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem('agy_client_id', id);
    }
    return id;
  } catch (e) {
    return 'client-default';
  }
}

let cachedPushEndpoint = null;
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window) {
  navigator.serviceWorker.ready.then((reg) => {
    reg.pushManager.getSubscription().then((sub) => {
      cachedPushEndpoint = sub?.endpoint || null;
      if (sub) {
        // Re-sync existing subscription with server so push.json cannot drift out of sync
        authFetch(apiUrl('/api/push/subscribe'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: sub })
        }).catch(() => {});
      }
      sendClientVisibility();
    }).catch(() => {});
  }).catch(() => {});
}

export function setCachedPushEndpoint(endpoint) {
  cachedPushEndpoint = endpoint || null;
  sendClientVisibility();
}

export function sendClientVisibility() {
  if (ws && ws.readyState === WebSocket.OPEN && typeof document !== 'undefined') {
    ws.send(JSON.stringify({
      type: 'client_visibility',
      visible: document.visibilityState === 'visible',
      clientId: getClientId(),
      pushEndpoint: cachedPushEndpoint
    }));
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    sendClientVisibility();
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    sendClientVisibility();
  });
}

export function sendInput(data) {
  if (!currentSession) return;
  if (ws && ws.readyState === WebSocket.OPEN) {
    markTurnStarted();
    ws.send(JSON.stringify({ type: 'input', data, session: currentSession }));
    scheduleFabCommandRefresh(350);
    return;
  }
  const previous = getInputBuffer(currentSession);
  const next = appendToInputBuffer(currentSession, data);
  renderInputBufferPreview(next);
  if (next !== previous) {
    const label = next.length > 0
      ? `Reconnecting (${Array.from(next).length} buffered)...`
      : `Reconnecting (${currentSession})...`;
    updateStatus('connecting', label);
  }
}

export function sendResize(cols, rows) {
  if (ws && ws.readyState === WebSocket.OPEN && cols && rows) {
    ws.send(JSON.stringify({ type: 'resize', cols, rows, session: currentSession }));
  }
}

export function sendAction(action) {
  if (ws && ws.readyState === WebSocket.OPEN && currentSession) {
    handleUserInteraction();
    markTurnStarted();
    ws.send(JSON.stringify({ type: 'action', action, session: currentSession }));
    scheduleFabCommandRefresh(350);
  }
}

export function sendSetSessionLabel(sessionName, label) {
  if (ws && ws.readyState === WebSocket.OPEN && sessionName) {
    ws.send(JSON.stringify({ type: 'set_session_label', session: sessionName, label: label || '' }));
  }
}

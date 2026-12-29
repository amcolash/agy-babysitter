import { showDisconnectedOverlay, showRateLimitCooldown, isServerUpdatingState, startPollingServerOnline, updateStatus } from './socket.js';
import { apiUrl, isLocalhostTarget, isUsingCustomServer } from './serverTarget.js';
import { authFetch, clearAuthToken, promptForAuth } from './auth.js';

/**
 * Robust JSON fetch wrapper that gracefully handles network errors, offline states,
 * auth/proxy challenges (e.g. Cloudflare Access), and server restart HTML responses.
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<any>}
 */
export async function safeFetchJson(url, options = {}) {
  const { silent = false, _retriedAuth = false, ...fetchInit } = options;
  const targetUrl = apiUrl(url);
  try {
    const res = await authFetch(targetUrl, fetchInit);

    // If redirected to an auth login page (e.g. Cloudflare Access, SSO, or proxy login)
    if (res.redirected && (
      res.url.includes('cloudflareaccess.com') ||
      res.url.includes('/cdn-cgi/access/') ||
      res.url.includes('login') ||
      res.url.includes('auth') ||
      res.url.includes('sso')
    )) {
      showDisconnectedOverlay(
        'Authentication Required',
        'Your remote tunnel session expired. Re-authenticate below, or scan for a local server.',
        { showAuthAction: true }
      );
      throw new Error('Auth redirect detected');
    }

    // Handle 429 Too Many Requests with a visible cooldown overlay
    if (res.status === 429) {
      const errBody = await res.clone().json().catch(() => null);
      const retryAfter = errBody?.retryAfterSeconds || Number(res.headers.get('Retry-After')) || 15;
      showRateLimitCooldown(retryAfter, errBody?.error);
      throw new Error(errBody?.error || `Too many requests (retry in ${retryAfter}s)`);
    }

    // Handle 401 Unauthorized or 403 Forbidden (app auth vs proxy/Cloudflare Access)
    if (res.status === 401 || res.status === 403) {
      const errBody = await res.clone().json().catch(() => null);
      if (res.status === 401 && errBody?.authRequired && !_retriedAuth) {
        clearAuthToken();
        await promptForAuth();
        return safeFetchJson(url, { ...options, _retriedAuth: true });
      }
      console.warn(`[Auth] Received HTTP ${res.status} on ${targetUrl}, showing auth/fallback options without wiping PWA cache.`);
      showDisconnectedOverlay(
        'Authentication Required',
        'Remote tunnel returned unauthorized. Click "Clear Cache & Re-auth" when online, or connect to a local server.',
        { showAuthAction: true }
      );
      throw new Error(`Unauthorized (${res.status})`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (res.url && (res.url.includes('cloudflareaccess.com') || res.url.includes('/cdn-cgi/access/'))) {
        showDisconnectedOverlay(
          'Authentication Required',
          'Cloudflare Access login required. Click "Clear Cache & Re-auth" when online, or connect to a local server.',
          { showAuthAction: true }
        );
        throw new Error('Cloudflare Access challenge');
      }

      // If an API endpoint returns HTML, it is almost certainly a Cloudflare challenge/error page or auth login page
      if (contentType.includes('text/html')) {
        console.warn(`[Auth] API endpoint ${targetUrl} returned HTML (tunnel down or auth challenge). Preserving PWA cache.`);
        showDisconnectedOverlay(
          isUsingCustomServer() ? 'Server Returned HTML' : 'Tunnel / Auth Unavailable',
          'The server returned an HTML page instead of API data (tunnel may be down or auth expired). Scan for a local server or re-auth.',
          { showAuthAction: !isUsingCustomServer() }
        );
        startPollingServerOnline();
        throw new Error(`Server returned HTML instead of JSON (${res.status})`);
      }

      if (isServerUpdatingState()) {
        showDisconnectedOverlay('Server Updating...', 'The server is applying updates and restarting. Reconnecting automatically...');
      } else {
        showDisconnectedOverlay('Connecting to Server...', 'Looks like you are disconnected from the server. Attempting to reconnect...');
      }
      startPollingServerOnline();
      throw new Error(`Server returned non-JSON response (${res.status})`);
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      const httpErr = new Error(errData.error || `HTTP error ${res.status}`);
      httpErr.isHttpError = true;
      throw httpErr;
    }

    return await res.json();
  } catch (err) {
    if (err?.isHttpError || silent) {
      throw err;
    }
    if (!navigator.onLine && !isLocalhostTarget()) {
      updateStatus('disconnected', 'Network offline');
      showDisconnectedOverlay('Network Offline', 'Your device appears to be offline. Reconnecting once connection is restored...');
    } else {
      if (isServerUpdatingState()) {
        showDisconnectedOverlay('Server Updating...', 'The server is applying updates and restarting. Reconnecting automatically...');
      } else if (!document.getElementById('server-disconnected-state') || document.getElementById('server-disconnected-state').classList.contains('hidden')) {
        showDisconnectedOverlay('Connecting to Server...', 'Looks like you are disconnected from the server. Attempting to reconnect...');
      }
      startPollingServerOnline();
    }
    throw err;
  }
}

export default { safeFetchJson };

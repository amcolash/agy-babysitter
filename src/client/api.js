import { showDisconnectedOverlay, isServerUpdatingState, startPollingServerOnline, updateStatus } from './socket.js';
import { clearAppCacheAndReload } from './settings.js';

/**
 * Robust JSON fetch wrapper that gracefully handles network errors, offline states,
 * auth/proxy challenges (e.g. Cloudflare Access), and server restart HTML responses.
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<any>}
 */
export async function safeFetchJson(url, options = {}) {
  try {
    const fetchOptions = {
      credentials: 'include',
      ...options,
    };
    const res = await fetch(url, fetchOptions);

    // If redirected to an auth login page (e.g. Cloudflare Access, SSO, or proxy login), navigate immediately
    if (res.redirected && (
      res.url.includes('cloudflareaccess.com') ||
      res.url.includes('/cdn-cgi/access/') ||
      res.url.includes('login') ||
      res.url.includes('auth') ||
      res.url.includes('sso')
    )) {
      window.location.href = res.url;
      return {};
    }

    // Handle 401 Unauthorized or 403 Forbidden from auth proxies (e.g. expired Cloudflare Access cookie)
    if (res.status === 401 || res.status === 403) {
      console.warn(`[Auth] Received HTTP ${res.status} on ${url}, session expired. Clearing cache and re-authenticating...`);
      await clearAppCacheAndReload();
      return {};
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      if (res.url && (res.url.includes('cloudflareaccess.com') || res.url.includes('/cdn-cgi/access/'))) {
        window.location.href = res.url;
        return {};
      }

      // If an API endpoint returns HTML, it is almost certainly a Cloudflare challenge or auth login page
      if (contentType.includes('text/html')) {
        console.warn(`[Auth] API endpoint ${url} returned HTML, likely an auth challenge. Clearing cache and redirecting...`);
        await clearAppCacheAndReload();
        return {};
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
      throw new Error(errData.error || `HTTP error ${res.status}`);
    }

    return await res.json();
  } catch (err) {
    if (!navigator.onLine) {
      updateStatus('disconnected', 'Network offline');
      showDisconnectedOverlay('Network Offline', 'Your device appears to be offline. Reconnecting once connection is restored...');
    } else {
      if (isServerUpdatingState()) {
        showDisconnectedOverlay('Server Updating...', 'The server is applying updates and restarting. Reconnecting automatically...');
      } else {
        showDisconnectedOverlay('Connecting to Server...', 'Looks like you are disconnected from the server. Attempting to reconnect...');
      }
      startPollingServerOnline();
    }
    throw err;
  }
}

export default { safeFetchJson };

import { apiUrl } from './serverTarget.js';
import { showRateLimitCooldown } from './socket.js';

const STORAGE_KEY_AUTH_TOKEN = 'agy_auth_token';
const STORAGE_KEY_AUTH_EXPIRES = 'agy_auth_expires_at';

let activeAuthPrompt = null;

/**
 * Retrieve the stored auth token from localStorage, clearing it if expired.
 * @returns {string | null}
 */
export function getAuthToken() {
  try {
    const token = localStorage.getItem(STORAGE_KEY_AUTH_TOKEN);
    if (!token) return null;
    const expiresRaw = localStorage.getItem(STORAGE_KEY_AUTH_EXPIRES);
    if (expiresRaw) {
      const expiresAt = Number(expiresRaw);
      if (Number.isFinite(expiresAt) && Date.now() > expiresAt) {
        clearAuthToken();
        return null;
      }
    }
    return token;
  } catch (e) {
    return null;
  }
}

/**
 * Save auth token and expiration timestamp to localStorage.
 * @param {string} token
 * @param {number} [expiresAt]
 */
export function setAuthToken(token, expiresAt) {
  try {
    if (token) {
      localStorage.setItem(STORAGE_KEY_AUTH_TOKEN, token);
      if (expiresAt) {
        localStorage.setItem(STORAGE_KEY_AUTH_EXPIRES, String(expiresAt));
      } else {
        localStorage.removeItem(STORAGE_KEY_AUTH_EXPIRES);
      }
    } else {
      clearAuthToken();
    }
  } catch (e) {}
}

/**
 * Remove stored auth token from localStorage.
 */
export function clearAuthToken() {
  try {
    localStorage.removeItem(STORAGE_KEY_AUTH_TOKEN);
    localStorage.removeItem(STORAGE_KEY_AUTH_EXPIRES);
  } catch (e) {}
}

/**
 * Build Authorization header object if a token is stored.
 * @returns {Record<string, string>}
 */
export function getAuthHeaders() {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Fetch wrapper that automatically includes credentials and Authorization header.
 * @param {string} url
 * @param {RequestInit} [options]
 * @returns {Promise<Response>}
 */
export function authFetch(url, options = {}) {
  const headers = {
    ...getAuthHeaders(),
    ...(options.headers || {})
  };
  return fetch(url, {
    credentials: 'include',
    ...options,
    headers
  });
}

/**
 * Prompt the user for the password via the auth overlay modal.
 * Deduplicates concurrent calls so only one modal is shown at a time.
 * @param {string} [errorMessage]
 * @returns {Promise<string | null>}
 */
export function promptForAuth(errorMessage = '') {
  if (activeAuthPrompt) {
    return activeAuthPrompt;
  }

  const overlay = document.getElementById('auth-login-overlay');
  const form = document.getElementById('auth-login-form');
  const passwordInput = document.getElementById('auth-password-input');
  const errorBox = document.getElementById('auth-login-error');
  const submitBtn = document.getElementById('auth-login-submit');

  if (!overlay || !form || !passwordInput || !submitBtn) {
    return Promise.resolve(null);
  }

  activeAuthPrompt = new Promise((resolve) => {
    const showError = (msg) => {
      if (!errorBox) return;
      if (msg) {
        errorBox.textContent = msg;
        errorBox.classList.remove('hidden');
      } else {
        errorBox.textContent = '';
        errorBox.classList.add('hidden');
      }
    };

    showError(errorMessage);
    passwordInput.value = '';
    overlay.classList.remove('hidden');
    setTimeout(() => passwordInput.focus(), 50);

    const onSubmit = async (e) => {
      e.preventDefault();
      const password = passwordInput.value;
      if (!password) {
        showError('Please enter the password.');
        passwordInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = 'Verifying...';
      showError('');

      try {
        const res = await fetch(apiUrl('/api/auth/login'), {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password })
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          showError(data.error || 'Invalid password');
          passwordInput.select();
          passwordInput.focus();
          return;
        }

        if (data.token) {
          setAuthToken(data.token, data.expiresAt);
        }

        form.removeEventListener('submit', onSubmit);
        overlay.classList.add('hidden');
        activeAuthPrompt = null;
        resolve(data.token || null);
      } catch (err) {
        showError('Unable to reach server. Check your connection and try again.');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Unlock';
      }
    };

    form.addEventListener('submit', onSubmit);
  });

  return activeAuthPrompt;
}

/**
 * Check auth status with the server on boot; if auth is required and missing/invalid,
 * prompt the user for the password before continuing.
 * @returns {Promise<boolean>}
 */
export async function ensureAuthenticated() {
  try {
    const res = await authFetch(apiUrl('/api/auth/status'), { cache: 'no-store' });
    if (res.status === 429) {
      const errBody = await res.clone().json().catch(() => null);
      const retryAfter = errBody?.retryAfterSeconds || Number(res.headers.get('Retry-After')) || 15;
      showRateLimitCooldown(retryAfter, errBody?.error);
      return false;
    }
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return false;
    }
    const data = await res.json();
    if (data.authEnabled && !data.authenticated) {
      clearAuthToken();
      await promptForAuth();
    }
    return true;
  } catch (e) {
    return false;
  }
}

export default {
  getAuthToken,
  setAuthToken,
  clearAuthToken,
  getAuthHeaders,
  authFetch,
  promptForAuth,
  ensureAuthenticated
};

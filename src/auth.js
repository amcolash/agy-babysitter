import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import config from './config.js';

const CONFIG_DIR = process.env.XDG_CONFIG_HOME
  ? path.join(process.env.XDG_CONFIG_HOME, 'agy-babysitter')
  : path.join(os.homedir(), '.config', 'agy-babysitter');
export const AUTH_TOKENS_FILE = path.join(CONFIG_DIR, 'auth-tokens.json');
export const AUTH_COOKIE_NAME = 'agy_auth_token';
export const AUTH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const FAILURE_RESET_MS = 60 * 60 * 1000; // Reset failure counter after 1 hour
const BACKOFF_STEPS_MS = [0, 15_000, 60_000, 300_000, 900_000, 3_600_000]; // 0s, 15s, 1m, 5m, 15m, 1h
const ipFailures = new Map();

/**
 * Extract normalized client IP address from an HTTP/WS request.
 * @param {import('http').IncomingMessage} req
 * @returns {string}
 */
export function getClientIp(req) {
  if (!req) return 'unknown';
  const cfIp = req.headers?.['cf-connecting-ip'];
  const xff = req.headers?.['x-forwarded-for'];
  let raw = '';
  if (typeof cfIp === 'string' && cfIp.trim()) {
    raw = cfIp.trim();
  } else if (typeof xff === 'string' && xff.trim()) {
    raw = xff.split(',')[0].trim();
  } else {
    raw = req.ip || req.socket?.remoteAddress || 'unknown';
  }
  return raw.replace(/^::ffff:/, '');
}

function getActiveFailureEntry(ip, now = Date.now()) {
  const entry = ipFailures.get(ip);
  if (!entry) return null;
  if (now - entry.lastFailAt >= FAILURE_RESET_MS) {
    ipFailures.delete(ip);
    return null;
  }
  return entry;
}

/**
 * Check if an IP is currently in an auth backoff window.
 * @param {import('http').IncomingMessage} req
 * @returns {{ blocked: boolean, retryAfterSeconds: number }}
 */
export function getAuthBlockStatus(req) {
  if (!isAuthEnabled()) return { blocked: false, retryAfterSeconds: 0 };
  const ip = getClientIp(req);
  const now = Date.now();
  const entry = getActiveFailureEntry(ip, now);
  if (!entry || now >= entry.blockedUntil) {
    return { blocked: false, retryAfterSeconds: 0 };
  }
  return {
    blocked: true,
    retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000))
  };
}

/**
 * Record an auth failure for an IP and apply exponential backoff after 5 fails.
 * @param {import('http').IncomingMessage} req
 * @returns {{ fails: number, blocked: boolean, retryAfterSeconds: number }}
 */
export function recordAuthFailure(req) {
  if (!isAuthEnabled()) return { fails: 0, blocked: false, retryAfterSeconds: 0 };
  const ip = getClientIp(req);
  const now = Date.now();
  const entry = getActiveFailureEntry(ip, now) || { fails: 0, lastFailAt: now, blockedUntil: 0 };
  entry.fails += 1;
  entry.lastFailAt = now;

  const tier = Math.min(Math.floor((entry.fails - 1) / 5), BACKOFF_STEPS_MS.length - 1);
  const delayMs = BACKOFF_STEPS_MS[tier];
  entry.blockedUntil = delayMs > 0 ? now + delayMs : 0;
  ipFailures.set(ip, entry);

  const retryAfterSeconds = delayMs > 0 ? Math.ceil(delayMs / 1000) : 0;
  return {
    fails: entry.fails,
    blocked: delayMs > 0,
    retryAfterSeconds
  };
}

/**
 * Clear recorded auth failures for an IP after a successful login.
 * @param {import('http').IncomingMessage} req
 */
export function clearAuthFailures(req) {
  const ip = getClientIp(req);
  ipFailures.delete(ip);
}

/**
 * Returns true if AUTH_PASSWORD is configured and non-empty.
 * @returns {boolean}
 */
export function isAuthEnabled() {
  return typeof config.AUTH_PASSWORD === 'string' && config.AUTH_PASSWORD.length > 0;
}

/**
 * Constant-time string equality check.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) {
    // Perform a dummy comparison to avoid leaking length via timing
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Compute a SHA-256 hash of the configured AUTH_PASSWORD.
 * @returns {string | null}
 */
function getPasswordHash() {
  if (!isAuthEnabled()) return null;
  return crypto.createHash('sha256').update(config.AUTH_PASSWORD, 'utf-8').digest('hex');
}

/**
 * Verify stored password hash against current AUTH_PASSWORD at startup (or on load)
 * and dump all tokens if the password has changed.
 */
export function syncPasswordHash() {
  const currentHash = getPasswordHash();
  try {
    if (!fs.existsSync(AUTH_TOKENS_FILE)) {
      if (currentHash) {
        saveAuthTokens([]);
      }
      return;
    }
    const raw = fs.readFileSync(AUTH_TOKENS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    const storedHash = parsed && !Array.isArray(parsed) ? parsed.passwordHash : null;
    if (!currentHash || !storedHash || !safeEqual(storedHash, currentHash)) {
      console.log('[Auth] Password changed or uninitialized; revoking all existing auth tokens.');
      saveAuthTokens([]);
    }
  } catch (err) {
    console.warn('[Auth] Failed to check password hash, resetting auth tokens:', err.message);
    saveAuthTokens([]);
  }
}

/**
 * Load non-expired auth tokens from disk. Prunes expired entries and dumps all
 * tokens if the configured AUTH_PASSWORD hash does not match.
 * @returns {Array<{ token: string, createdAt: number, expiresAt: number }>}
 */
export function loadAuthTokens() {
  const currentHash = getPasswordHash();
  if (!currentHash) return [];
  try {
    if (!fs.existsSync(AUTH_TOKENS_FILE)) return [];
    const raw = fs.readFileSync(AUTH_TOKENS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || Array.isArray(parsed) || !safeEqual(parsed.passwordHash || '', currentHash)) {
      saveAuthTokens([]);
      return [];
    }
    const list = Array.isArray(parsed.tokens) ? parsed.tokens : [];
    const now = Date.now();
    const valid = list.filter(
      (entry) =>
        entry &&
        typeof entry.token === 'string' &&
        entry.token.length > 0 &&
        typeof entry.expiresAt === 'number' &&
        entry.expiresAt > now
    );
    if (valid.length !== list.length) {
      saveAuthTokens(valid);
    }
    return valid;
  } catch (err) {
    console.warn('[Auth] Failed to load auth tokens file:', err.message);
    return [];
  }
}

/**
 * Persist password hash and auth tokens list to disk.
 * @param {Array<{ token: string, createdAt: number, expiresAt: number }>} tokens
 */
export function saveAuthTokens(tokens) {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
    }
    const payload = {
      passwordHash: getPasswordHash(),
      tokens: Array.isArray(tokens) ? tokens : []
    };
    fs.writeFileSync(AUTH_TOKENS_FILE, JSON.stringify(payload, null, 2), {
      encoding: 'utf-8',
      mode: 0o600
    });
  } catch (err) {
    console.warn('[Auth] Failed to save auth tokens file:', err.message);
  }
}

/**
 * Verify password against configured AUTH_PASSWORD.
 * @param {string} password
 * @returns {boolean}
 */
export function verifyPassword(password) {
  if (!isAuthEnabled()) return true;
  if (typeof password !== 'string' || password.length === 0) return false;
  return safeEqual(password, config.AUTH_PASSWORD);
}

/**
 * Create and persist a new auth token (UUID) valid for 30 days.
 * @returns {{ token: string, createdAt: number, expiresAt: number }}
 */
export function issueAuthToken() {
  const tokens = loadAuthTokens();
  const createdAt = Date.now();
  const entry = {
    token: crypto.randomUUID(),
    createdAt,
    expiresAt: createdAt + AUTH_TTL_MS
  };
  tokens.push(entry);
  saveAuthTokens(tokens);
  return entry;
}

/**
 * Revoke a specific auth token if present.
 * @param {string} token
 */
export function revokeAuthToken(token) {
  if (!token) return;
  const tokens = loadAuthTokens();
  const filtered = tokens.filter((entry) => !safeEqual(entry.token, token));
  if (filtered.length !== tokens.length) {
    saveAuthTokens(filtered);
  }
}

/**
 * Verify whether a token is valid and not expired.
 * @param {string} token
 * @returns {boolean}
 */
export function isValidAuthToken(token) {
  if (!isAuthEnabled()) return true;
  if (typeof token !== 'string' || token.length === 0) return false;
  const tokens = loadAuthTokens();
  return tokens.some((entry) => safeEqual(entry.token, token));
}

/**
 * Parse cookies from a Cookie header string.
 * @param {string} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch (e) {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

/**
 * Extract auth token from an HTTP/WS request (Authorization header, X-Auth-Token header, cookie, or ?token= query).
 * @param {import('http').IncomingMessage} req
 * @returns {string | null}
 */
export function extractTokenFromRequest(req) {
  if (!req) return null;

  const authHeader = req.headers?.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }

  const xAuthToken = req.headers?.['x-auth-token'];
  if (typeof xAuthToken === 'string' && xAuthToken.trim()) {
    return xAuthToken.trim();
  }

  const cookies = parseCookies(req.headers?.cookie);
  if (cookies[AUTH_COOKIE_NAME]) {
    return cookies[AUTH_COOKIE_NAME];
  }

  if (req.url && req.url.includes('?')) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const queryToken = parsed.searchParams.get('token');
      if (queryToken) return queryToken.trim();
    } catch (e) {}
  }

  return null;
}

/**
 * Check if an incoming HTTP or WebSocket request is authenticated.
 * @param {import('http').IncomingMessage} req
 * @returns {boolean}
 */
export function isRequestAuthenticated(req) {
  if (!isAuthEnabled()) return true;
  const token = extractTokenFromRequest(req);
  return isValidAuthToken(token);
}

/**
 * Express middleware that requires valid auth for all API routes.
 */
export function requireAuthMiddleware(req, res, next) {
  const blockStatus = getAuthBlockStatus(req);
  if (blockStatus.blocked) {
    res.setHeader('Retry-After', String(blockStatus.retryAfterSeconds));
    return res.status(429).json({
      error: `Too many failed attempts. Try again in ${blockStatus.retryAfterSeconds}s.`,
      retryAfterSeconds: blockStatus.retryAfterSeconds,
      authRequired: true
    });
  }
  if (isRequestAuthenticated(req)) {
    return next();
  }
  const failInfo = recordAuthFailure(req);
  if (failInfo.blocked) {
    res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
    return res.status(429).json({
      error: `Too many failed attempts. Try again in ${failInfo.retryAfterSeconds}s.`,
      retryAfterSeconds: failInfo.retryAfterSeconds,
      authRequired: true
    });
  }
  return res.status(401).json({
    error: 'Unauthorized',
    authRequired: true
  });
}

export default {
  AUTH_TOKENS_FILE,
  AUTH_COOKIE_NAME,
  AUTH_TTL_MS,
  isAuthEnabled,
  syncPasswordHash,
  loadAuthTokens,
  saveAuthTokens,
  verifyPassword,
  issueAuthToken,
  revokeAuthToken,
  isValidAuthToken,
  extractTokenFromRequest,
  isRequestAuthenticated,
  getClientIp,
  getAuthBlockStatus,
  recordAuthFailure,
  clearAuthFailures,
  requireAuthMiddleware
};

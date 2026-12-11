import express from 'express';
import {
  AUTH_COOKIE_NAME,
  AUTH_TTL_MS,
  isAuthEnabled,
  isRequestAuthenticated,
  verifyPassword,
  issueAuthToken,
  revokeAuthToken,
  extractTokenFromRequest,
  getAuthBlockStatus,
  recordAuthFailure,
  clearAuthFailures
} from '../auth.js';

const router = express.Router();

function isHttpsRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function buildAuthCookie(req, value, maxAgeSeconds) {
  const parts = [
    `${AUTH_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

/**
 * GET /api/auth/status
 * Reports whether auth is enabled and whether the current request is authenticated.
 */
router.get('/auth/status', (req, res) => {
  res.json({
    authEnabled: isAuthEnabled(),
    authenticated: isRequestAuthenticated(req)
  });
});

/**
 * POST /api/auth/login
 * Verifies password against AUTH_PASSWORD, issues a 6-month UUID token, and sets cookie.
 */
router.post('/auth/login', (req, res) => {
  if (!isAuthEnabled()) {
    return res.json({ ok: true, authEnabled: false, token: null, expiresAt: null });
  }

  const blockStatus = getAuthBlockStatus(req);
  if (blockStatus.blocked) {
    res.setHeader('Retry-After', String(blockStatus.retryAfterSeconds));
    return res.status(429).json({
      error: `Too many failed attempts. Try again in ${blockStatus.retryAfterSeconds}s.`,
      retryAfterSeconds: blockStatus.retryAfterSeconds
    });
  }

  const password = req.body?.password;
  if (!verifyPassword(password)) {
    const failInfo = recordAuthFailure(req);
    if (failInfo.blocked) {
      res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many failed attempts. Try again in ${failInfo.retryAfterSeconds}s.`,
        retryAfterSeconds: failInfo.retryAfterSeconds
      });
    }
    return res.status(401).json({ error: 'Invalid password' });
  }

  clearAuthFailures(req);
  const { token, expiresAt } = issueAuthToken();
  const maxAgeSeconds = Math.floor(AUTH_TTL_MS / 1000);
  res.setHeader('Set-Cookie', buildAuthCookie(req, token, maxAgeSeconds));
  return res.json({
    ok: true,
    authEnabled: true,
    token,
    expiresAt
  });
});

/**
 * POST /api/auth/logout
 * Revokes the current token and clears the auth cookie.
 */
router.post('/auth/logout', (req, res) => {
  const token = extractTokenFromRequest(req);
  if (token) {
    revokeAuthToken(token);
  }
  res.setHeader('Set-Cookie', buildAuthCookie(req, '', 0));
  res.json({ ok: true });
});

export default router;

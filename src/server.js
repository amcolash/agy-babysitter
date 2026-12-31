import express from 'express';
import http from 'http';
import https from 'https';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import config from './config.js';
import directoriesRouter, { formatDisplayPath } from './routes/directories.js';
import sessionsRouter from './routes/sessions.js';
import hooksRouter from './routes/hooks.js';
import quotaRouter from './routes/quota.js';
import discoveryRouter from './routes/discovery.js';
import pushRouter from './routes/push.js';
import tuiRouter from './routes/tui.js';
import authRouter from './routes/auth.js';
import { requireAuthMiddleware, isAuthEnabled, syncPasswordHash } from './auth.js';
import { setupWebSocketServer, setupAssetWatcher, broadcastServerRestart } from './websocket.js';
import { stopAllWakelocks } from './wakelock.js';
import { initSessionMonitor, stopSessionMonitor } from './sessionMonitor.js';

// Clean up any stale or duplicate wakelocks from previous runs
stopAllWakelocks();

// Revoke all persisted auth tokens if AUTH_PASSWORD has changed since last run
syncPasswordHash();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);

let httpsServer = null;
if (config.HTTPS_ENABLED) {
  if (fs.existsSync(config.TLS_CERT_PATH) && fs.existsSync(config.TLS_KEY_PATH)) {
    try {
      const tlsOptions = {
        cert: fs.readFileSync(config.TLS_CERT_PATH),
        key: fs.readFileSync(config.TLS_KEY_PATH)
      };
      httpsServer = https.createServer(tlsOptions, app);
    } catch (err) {
      console.warn(`[HTTPS] Failed to load TLS certs (${config.TLS_CERT_PATH}):`, err.message);
    }
  } else {
    console.log(`[HTTPS] TLS certs not found at ${config.TLS_CERT_PATH}; run 'npm run certs:regen' to enable HTTPS on port ${config.HTTPS_PORT}.`);
  }
}

// Resolve client build directory (whether running from src/ or dist/server/)
function findClientDir() {
  const candidates = [
    path.resolve(__dirname, '..', 'client'),         // from dist/server/ -> dist/client
    path.resolve(__dirname, '..', 'dist', 'client'), // from src/ -> dist/client
    path.resolve(process.cwd(), 'dist', 'client'),
    path.resolve(__dirname, '..', 'dist'),
    path.resolve(process.cwd(), 'dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return path.resolve(process.cwd(), 'public');
}

const clientDir = findClientDir();
const publicDir = path.resolve(process.cwd(), 'public');

// Middlewares & static files
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type, Authorization, X-Auth-Token');
  }
  // Allow Chrome Private Network Access (PNA) preflights from local/tunnel clients
  if (req.headers['access-control-request-private-network']) {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json({ limit: '1mb' }));
if (fs.existsSync(clientDir)) {
  app.use(express.static(clientDir));
}
if (fs.existsSync(publicDir) && publicDir !== clientDir) {
  app.use(express.static(publicDir));
}

// Auth & Discovery Routes (unauthenticated)
app.use('/api', authRouter);
app.use('/api', discoveryRouter);

// Require authentication for all remaining API endpoints
app.use('/api', requireAuthMiddleware);

// Protected API Routes
app.use('/api', directoriesRouter);
app.use('/api', sessionsRouter);
app.use('/api', hooksRouter);
app.use('/api', quotaRouter);
app.use('/api', pushRouter);
app.use('/api', tuiRouter);

// SPA fallback route
app.get('{*path}', (req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) {
    return next();
  }
  const distIndex = path.join(clientDir, 'index.html');
  const rootIndex = path.resolve(process.cwd(), 'index.html');
  if (fs.existsSync(distIndex)) {
    res.sendFile(distIndex);
  } else if (fs.existsSync(rootIndex)) {
    res.sendFile(rootIndex);
  } else {
    res.status(404).send('Not Found');
  }
});

// WebSocket, Live-reload Asset Watcher, and Session Background Monitor
const wss = setupWebSocketServer([server, httpsServer]);
setupAssetWatcher(wss, clientDir);
initSessionMonitor(wss);

// Ensure this Node process isn't starved in SCHED_IDLE by daemons like ananicy-cpp (node.rules -> BG_CPUIO)
function ensureNormalSchedulingPolicy() {
  if (process.platform !== 'linux') return;
  const reset = () => {
    exec(`chrt -a -o -p 0 ${process.pid} 2>/dev/null || true`, () => {});
  };
  reset();
  setTimeout(reset, 2000);
}
ensureNormalSchedulingPolicy();

server.listen(config.PORT, config.HOST, () => {
  console.log(`agy babysitter running at http://${config.HOST}:${config.PORT}`);
  console.log(`Default session: ${config.DEFAULT_SESSION}, default directory: ${config.DEFAULT_CWD}`);
  console.log(`Allowed directories: ${config.ALLOWED_DIRECTORIES.map(formatDisplayPath).join(', ')}`);
  console.log(`Authentication: ${isAuthEnabled() ? 'enabled' : 'disabled (set AUTH_PASSWORD in .env to enable)'}`);
});

if (httpsServer) {
  httpsServer.listen(config.HTTPS_PORT, config.HOST, () => {
    console.log(`agy babysitter HTTPS running at https://${config.HOST}:${config.HTTPS_PORT}`);
  });
}

// Graceful shutdown notification
let isShuttingDown = false;
function handleGracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Server] Received ${signal}, notifying connected clients of update...`);
  stopSessionMonitor();
  stopAllWakelocks();
  broadcastServerRestart(wss);
  setTimeout(() => {
    const closers = [server, httpsServer].filter(Boolean);
    let remaining = closers.length;
    const done = () => {
      remaining -= 1;
      if (remaining <= 0) process.exit(0);
    };
    for (const s of closers) {
      try {
        s.close(done);
      } catch (e) {
        done();
      }
    }
    setTimeout(() => process.exit(0), 400);
  }, 100);
}

process.on('SIGTERM', () => handleGracefulShutdown('SIGTERM'));
process.on('SIGINT', () => handleGracefulShutdown('SIGINT'));

export { app, server, httpsServer, wss };

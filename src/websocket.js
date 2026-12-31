import url from 'url';
import fs from 'fs';
import { WebSocketServer, WebSocket } from 'ws';
import config from './config.js';
import { getQuota } from './quotaManager.js';
import { attachPtySession, listSessions, hasSession, sendTmuxKeys } from './tmuxManager.js';
import {
  markTurnStarted,
  clearNotification,
  getAllNotificationStates,
  getAllSessionPrompts,
  broadcastSessionsList,
  setLastActiveClient
} from './sessionMonitor.js';
import { getSessionLabels, setSessionLabel } from './sessionLabels.js';
import { isRequestAuthenticated, getAuthBlockStatus } from './auth.js';

const SERVER_BOOT_TIME = Date.now();

/**
 * Sets up WebSocket server for terminal streaming and control actions
 * Accepts a single HTTP/HTTPS server or an array of servers so both HTTP and HTTPS share one WSS instance.
 * @param {import('http').Server | import('https').Server | Array<import('http').Server | import('https').Server>} servers
 * @returns {WebSocketServer}
 */
export function setupWebSocketServer(servers) {
  const serverList = (Array.isArray(servers) ? servers : [servers]).filter(Boolean);
  const wss = new WebSocketServer({ noServer: true });

  for (const httpOrHttpsServer of serverList) {
    httpOrHttpsServer.on('upgrade', (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url, 'http://localhost').pathname;
      } catch (e) {
        socket.destroy();
        return;
      }
      if (pathname !== '/ws') {
        socket.destroy();
        return;
      }

      if (!isRequestAuthenticated(req)) {
        const blockStatus = getAuthBlockStatus(req);
        if (blockStatus.blocked) {
          socket.write(
            `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${blockStatus.retryAfterSeconds}\r\nConnection: close\r\n\r\n`
          );
        } else {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        }
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
  }

  // Periodic heartbeat interval to keep intermediate proxies (Cloudflare, Nginx, Caddy, mobile NAT) alive
  const HEARTBEAT_INTERVAL_MS = 25000;
  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        try {
          client.terminate();
        } catch (e) {}
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch (e) {}
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', async (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    const parsedUrl = url.parse(req.url, true);
    const initialSession = parsedUrl.query.session ? parsedUrl.query.session.trim() : null;
    let cols = parseInt(parsedUrl.query.cols, 10) || 100;
    let rows = parseInt(parsedUrl.query.rows, 10) || 30;

    let ptyProcess = null;
    let currentAttachedSession = null;
    let isClosed = false;

    function safePtyWrite(data) {
      if (!ptyProcess || isClosed) return false;
      try {
        ptyProcess.write(data);
        return true;
      } catch (e) {
        return false;
      }
    }

    function cleanupPty() {
      if (ptyProcess) {
        const proc = ptyProcess;
        ptyProcess = null;
        try {
          proc.kill();
        } catch (e) {}
      }
      currentAttachedSession = null;
      ws.sessionName = null;
    }

    function attachToSession(sessionName, newCols, newRows) {
      if (newCols) cols = newCols;
      if (newRows) rows = newRows;

      if (!sessionName) {
        cleanupPty();
        return false;
      }

      if (!hasSession(sessionName)) {
        cleanupPty();
        if (!isClosed && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'session_attach_error',
            session: sessionName,
            error: `Session '${sessionName}' not found`
          }));
        }
        return false;
      }

      // If already attached to this session, simply resize if requested and visible
      if (ptyProcess && currentAttachedSession === sessionName) {
        if (ws.isVisible !== false) {
          try {
            ptyProcess.resize(Math.max(20, cols), Math.max(5, rows));
          } catch (e) {}
        }
        return true;
      }

      cleanupPty();

      try {
        const proc = attachPtySession({
          sessionName,
          cols,
          rows
        });

        ptyProcess = proc;
        currentAttachedSession = sessionName;
        ws.sessionName = sessionName;

        // Guard against async EBADF/EIO socket errors if the pty closes mid-write
        if (proc._socket && typeof proc._socket.on === 'function') {
          proc._socket.on('error', () => {});
        }

        proc.onData((data) => {
          if (!isClosed && ws.readyState === WebSocket.OPEN) {
            ws.send(data);
          }
        });

        proc.onExit(({ exitCode }) => {
          if (ptyProcess === proc) {
            ptyProcess = null;
            currentAttachedSession = null;
          }
          if (!isClosed && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'session_detached',
              session: sessionName,
              exitCode
            }));
          }
          setTimeout(() => {
            broadcastSessionsList();
          }, 50);
        });

        if (!isClosed && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'session_attached',
            session: sessionName
          }));
        }

        return true;
      } catch (err) {
        console.error(`Failed to attach to tmux session '${sessionName}':`, err.message);
        if (!isClosed && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'session_attach_error',
            session: sessionName,
            error: err.message
          }));
        }
        return false;
      }
    }

    // Attach to initial session if requested and exists
    if (initialSession && hasSession(initialSession)) {
      attachToSession(initialSession, cols, rows);
    }

    // Always send server version/boot timestamp, active sessions list, notification states, labels, and quota to newly connected client
    try {
      ws.send(JSON.stringify({ type: 'server_version', bootTime: SERVER_BOOT_TIME }));

      const currentSessions = listSessions();
      ws.send(JSON.stringify({ type: 'sessions_changed', sessions: currentSessions }));

      const initialStates = getAllNotificationStates();
      const initialPrompts = getAllSessionPrompts();
      if (initialStates && Object.keys(initialStates).length > 0) {
        ws.send(JSON.stringify({
          type: 'session_notifications_sync',
          states: initialStates,
          prompts: initialPrompts
        }));
      }

      const initialLabels = getSessionLabels();
      if (initialLabels && Object.keys(initialLabels).length > 0) {
        ws.send(JSON.stringify({ type: 'session_labels_sync', labels: initialLabels }));
      }

      const initialQuota = getQuota();
      if (initialQuota) {
        ws.send(JSON.stringify({ type: 'quota_sync', quota: initialQuota }));
      }
    } catch (e) {}

    // Handle messages/actions coming from the browser
    ws.on('message', (message) => {
      const raw = message.toString();

      // Check if message is JSON-structured command
      if (raw.startsWith('{') && raw.endsWith('}')) {
        try {
          const payload = JSON.parse(raw);
          if (payload.type === 'attach' && payload.session) {
            attachToSession(payload.session, payload.cols, payload.rows);
            return;
          } else if (payload.type === 'detach') {
            cleanupPty();
            return;
          } else if (payload.type === 'set_session_label' && payload.session) {
            setSessionLabel(payload.session, payload.label || '');
            return;
          } else if (payload.type === 'resize' && payload.cols && payload.rows) {
            cols = Math.max(20, payload.cols);
            rows = Math.max(5, payload.rows);
            if (ptyProcess && ws.isVisible !== false) {
              try {
                ptyProcess.resize(cols, rows);
              } catch (e) {}
            }
            return;
          } else if (payload.type === 'input' && payload.data !== undefined) {
            if (ws.clientId) {
              setLastActiveClient(ws.clientId, ws.pushEndpoint || null);
            }
            const activeSes = payload.session || currentAttachedSession || ws.sessionName;
            if (activeSes) {
              const isEnter = payload.data.includes('\r') || payload.data.includes('\n');
              const currentState = getAllNotificationStates()[activeSes];
              if (currentState !== 'input' || isEnter) {
                markTurnStarted(activeSes);
              }
            }
            if (payload.data === '\x1b') {
              if (activeSes && sendTmuxKeys(activeSes, 'Escape')) {
                return;
              }
            }
            safePtyWrite(payload.data);
            return;
          } else if (payload.type === 'action') {
            if (ws.clientId) {
              setLastActiveClient(ws.clientId, ws.pushEndpoint || null);
            }
            const activeSes = payload.session || currentAttachedSession || ws.sessionName;
            if (activeSes) {
              markTurnStarted(activeSes);
            }
            if (payload.action === 'escape') {
              if (activeSes && sendTmuxKeys(activeSes, 'Escape')) {
                return;
              }
              safePtyWrite('\x1b');
              return;
            }
            if (payload.action === 'interrupt') {
              if (activeSes && sendTmuxKeys(activeSes, 'C-c')) {
                return;
              }
              safePtyWrite('\x03');
              return;
            }
            if (ptyProcess) {
              if (payload.action === 'approve') safePtyWrite('y\n');
              else if (payload.action === 'deny') safePtyWrite('n\n');
              else if (payload.action === 'enter') safePtyWrite('\r');
            }
            return;
          } else if (payload.type === 'permission_response') {
            if (ws.clientId) {
              setLastActiveClient(ws.clientId, ws.pushEndpoint || null);
            }
            const activeSes = payload.session || currentAttachedSession || ws.sessionName;
            if (activeSes) {
              markTurnStarted(activeSes);
            }
            const writeTarget = (str) => {
              if (ptyProcess && (!activeSes || activeSes === currentAttachedSession)) {
                safePtyWrite(str);
              } else if (activeSes) {
                if (str === '\r') {
                  sendTmuxKeys(activeSes, 'Enter');
                } else {
                  sendTmuxKeys(activeSes, `-l ${JSON.stringify(str)}`);
                }
              }
            };
            const optionKey = payload.key !== undefined ? String(payload.key) : String(payload.option || '');
            const customText = typeof payload.text === 'string' ? payload.text.replace(/[\r\n]+/g, ' ').trim() : '';
            if (customText) {
              if (optionKey) {
                writeTarget(optionKey);
              }
              setTimeout(() => {
                if (isClosed) return;
                writeTarget(customText);
                setTimeout(() => {
                  if (!isClosed) writeTarget('\r');
                }, 40);
              }, 120);
            } else if (optionKey) {
              writeTarget(optionKey);
            }
            return;
          } else if (payload.type === 'ping') {
            ws.isAlive = true;
            if (!isClosed && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong' }));
            }
            return;
          } else if (payload.type === 'clear_notification') {
            if (ws.clientId) {
              setLastActiveClient(ws.clientId, ws.pushEndpoint || null);
            }
            clearNotification(payload.session || currentAttachedSession);
            return;
          } else if (payload.type === 'client_visibility') {
            const wasHidden = ws.isVisible === false;
            ws.isVisible = Boolean(payload.visible);
            if (payload.clientId) {
              ws.clientId = payload.clientId;
              ws.pushEndpoint = payload.pushEndpoint || null;
            }
            if (ws.isVisible && ws.clientId) {
              setLastActiveClient(ws.clientId, ws.pushEndpoint);
              if (wasHidden && ptyProcess) {
                try {
                  ptyProcess.resize(Math.max(20, cols), Math.max(5, rows));
                } catch (e) {}
              }
            }
            return;
          }
        } catch (e) {
          // Fallback to raw writing
        }
      }

      safePtyWrite(raw);
    });

    const cleanup = () => {
      if (isClosed) return;
      isClosed = true;
      cleanupPty();
    };

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  return wss;
}

/**
 * Watch target directory for UI changes and notify connected clients to reload
 * @param {WebSocketServer} wss 
 * @param {string} targetDir 
 */
export function setupAssetWatcher(wss, targetDir) {
  let reloadDebounceTimer = null;

  try {
    if (fs.existsSync(targetDir)) {
      fs.watch(targetDir, { recursive: true }, (eventType, filename) => {
        if (!filename) return;
        if (filename.startsWith('.') || filename.endsWith('~') || filename.includes('.tmp')) return;

        clearTimeout(reloadDebounceTimer);
        reloadDebounceTimer = setTimeout(() => {
          console.log(`[Auto-Refresh] Detected UI change in ${filename}, broadcasting reload...`);
          const reloadMsg = JSON.stringify({ type: 'reload' });
          for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) {
              client.send(reloadMsg);
            }
          }
        }, 2000);
      });
    }
  } catch (err) {
    console.warn('[Auto-Refresh] Failed to watch directory for changes:', err.message);
  }
}

/**
 * Broadcasts an upgrade/restarting notification to all connected clients
 * @param {WebSocketServer} wss 
 * @param {string} [message] 
 */
export function broadcastServerRestart(wss, message = 'Server is restarting with updates...') {
  const payload = JSON.stringify({ type: 'restarting', message });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(payload);
      } catch (e) {}
    }
  }
}

export default {
  setupWebSocketServer,
  setupAssetWatcher,
  broadcastServerRestart
};

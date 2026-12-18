import express from 'express';
import os from 'os';
import pty from 'node-pty';
import config, { resolveTilde } from '../config.js';
import { listSessions, createSession, terminateSession, renameSession, getUniqueSessionName, hasSession } from '../tmuxManager.js';
import { isExistingDirectory, isInsideHome } from './directories.js';
import { getWakelockStatus } from '../wakelock.js';
import { getRecentSessions } from '../recentSessions.js';
import { broadcastSessionsList, broadcastSessionRenamed, renameSessionTracking } from '../sessionMonitor.js';
import { getSessionLabels, getSessionLabel, setSessionLabel, removeSessionLabel } from '../sessionLabels.js';

const router = express.Router();

// API: Get wakelock status
router.get('/wakelock', (req, res) => {
  res.json(getWakelockStatus());
});

// API: Get recent sessions history
router.get('/sessions/recent', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 5;
    const recent = getRecentSessions(limit);
    res.json({ recent });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: List active sessions
router.get('/sessions', async (req, res) => {
  try {
    const sessions = listSessions();
    res.json({ sessions, labels: getSessionLabels() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Get all session labels
router.get('/sessions/labels', async (req, res) => {
  try {
    res.json({ labels: getSessionLabels() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Set or clear label for a session
router.put('/sessions/:name/label', async (req, res) => {
  try {
    const { label } = req.body || {};
    const labels = setSessionLabel(req.params.name, label || '');
    res.json({
      success: true,
      name: req.params.name,
      label: getSessionLabel(req.params.name),
      labels
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sessions/:name/label', async (req, res) => {
  try {
    const { label } = req.body || {};
    const labels = setSessionLabel(req.params.name, label || '');
    res.json({
      success: true,
      name: req.params.name,
      label: getSessionLabel(req.params.name),
      labels
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Delete label for a session
router.delete('/sessions/:name/label', async (req, res) => {
  try {
    removeSessionLabel(req.params.name);
    res.json({ success: true, name: req.params.name, labels: getSessionLabels() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Verify the current Linux user's password via PAM (`su -c true <user>`) in a PTY
 * without running the target session with elevated privileges.
 * @param {string} password
 * @returns {Promise<boolean>}
 */
function verifyUserPassword(password) {
  return new Promise((resolve) => {
    if (!password || typeof password !== 'string') {
      resolve(false);
      return;
    }

    const username = os.userInfo().username;
    let settled = false;
    let sentPassword = false;
    let buffer = '';

    let proc;
    try {
      proc = pty.spawn('su', ['-c', 'true', username], {
        name: 'xterm-256color',
        cols: 80,
        rows: 24,
        env: { ...process.env, LC_ALL: 'C' }
      });
    } catch {
      resolve(false);
      return;
    }

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc.kill();
      } catch {}
      resolve(result);
    };

    const timer = setTimeout(() => finish(false), 10000);

    proc.onData((data) => {
      buffer += data;
      if (!sentPassword && /password:/i.test(buffer)) {
        sentPassword = true;
        proc.write(password + '\r');
      }
    });

    proc.onExit(({ exitCode }) => {
      finish(exitCode === 0);
    });
  });
}

// API: Create a new session
router.post('/sessions', async (req, res) => {
  try {
    const { name, command, cwd, label, password } = req.body;
    const sessionCwd = cwd ? resolveTilde(cwd.trim()) : config.DEFAULT_CWD;

    if (!isExistingDirectory(sessionCwd)) {
      return res.status(400).json({
        error: `Starting directory '${sessionCwd}' does not exist or is not a directory`
      });
    }

    if (!isInsideHome(sessionCwd)) {
      if (!password || typeof password !== 'string') {
        return res.status(400).json({
          error: 'User password is required to open a session outside your home directory',
          requiresPassword: true
        });
      }
      const valid = await verifyUserPassword(password);
      if (!valid) {
        return res.status(400).json({
          error: 'Invalid user password',
          requiresPassword: true
        });
      }
    }

    const sessionName = name && name.trim() ? name.trim() : getUniqueSessionName(sessionCwd);
    const session = createSession({ name: sessionName, command, cwd: sessionCwd });
    if (label && typeof label === 'string') {
      setSessionLabel(session.name, label);
    }
    broadcastSessionsList();
    res.json({ name: session.name, created: session.created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Kill a session
router.delete('/sessions/:name', async (req, res) => {
  try {
    removeSessionLabel(req.params.name);
    const success = terminateSession(req.params.name);
    broadcastSessionsList();
    res.json({ success });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Rename a session
const handleRenameSession = async (req, res) => {
  try {
    const oldName = req.params.name;
    const newName = (req.body && (req.body.newName || req.body.name)) || '';
    if (!newName || typeof newName !== 'string' || !newName.trim()) {
      return res.status(400).json({ error: 'New session name is required' });
    }
    const result = renameSession(oldName, newName.trim());
    if (result.renamed) {
      renameSessionTracking(result.oldName, result.name);
      broadcastSessionRenamed(result.oldName, result.name);
      broadcastSessionsList();
    }
    res.json({ success: true, oldName: result.oldName, name: result.name });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

router.post('/sessions/:name/rename', handleRenameSession);
router.patch('/sessions/:name/rename', handleRenameSession);
router.patch('/sessions/:name', handleRenameSession);

// API: Suggest a unique session name for a directory path
router.get('/suggest-session-name', async (req, res) => {
  try {
    const targetCwd = req.query.cwd ? resolveTilde(req.query.cwd.toString()) : config.DEFAULT_CWD;
    const name = getUniqueSessionName(targetCwd);
    res.json({ name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

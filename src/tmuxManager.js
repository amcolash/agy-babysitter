import { exec, execSync, spawn } from 'child_process';
import pty from 'node-pty';
import path from 'path';
import fs from 'fs';
import config, { resolveTilde, AUGMENTED_PATH } from './config.js';
import { addRecentSession, renameRecentSession } from './recentSessions.js';
import { getSessionLabel, removeSessionLabel, renameSessionLabel } from './sessionLabels.js';

export function sanitizeSessionName(name) {
  if (!name) return 'session';
  return name.trim().replace(/[^a-zA-Z0-9_\-\.]+/g, '-').replace(/^-+|-+$/g, '') || 'session';
}

function parseSessionsOutput(output) {
  const list = output
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, cwd, attached, createdAt] = line.split('\t');
      return {
        name,
        cwd: cwd || config.DEFAULT_CWD,
        attached: parseInt(attached, 10) || 0,
        createdAt: (parseInt(createdAt, 10) || 0) * 1000,
        label: getSessionLabel(name) || ''
      };
    });

  // Populate recent sessions cache with any untracked active sessions
  for (const s of list) {
    if (s.name && s.cwd) {
      addRecentSession({ name: s.name, cwd: s.cwd }, null, null, false);
    }
  }

  return list;
}

/**
 * List all active tmux sessions
 * @returns {Array<{ name: string, cwd: string, attached: number, createdAt: number }>}
 */
export function listSessions() {
  try {
    const output = execSync(
      'tmux list-sessions -F "#{session_name}\t#{session_path}\t#{session_attached}\t#{session_created}" 2>/dev/null',
      { encoding: 'utf-8', env: { ...process.env, PATH: AUGMENTED_PATH } }
    );
    return parseSessionsOutput(output);
  } catch (e) {
    return [];
  }
}

/**
 * List all active tmux sessions asynchronously without blocking the event loop
 * @returns {Promise<Array<{ name: string, cwd: string, attached: number, createdAt: number }>>}
 */
export function listSessionsAsync() {
  return new Promise((resolve) => {
    exec(
      'tmux list-sessions -F "#{session_name}\t#{session_path}\t#{session_attached}\t#{session_created}" 2>/dev/null',
      { encoding: 'utf-8', timeout: 2500, env: { ...process.env, PATH: AUGMENTED_PATH } },
      (err, stdout) => {
        if (err || !stdout) {
          return resolve([]);
        }
        resolve(parseSessionsOutput(stdout));
      }
    );
  });
}

/**
 * Check if a tmux session exists
 * @param {string} name
 * @returns {boolean}
 */
export function hasSession(name) {
  if (!name) return false;
  try {
    execSync(`tmux has-session -t ${JSON.stringify('=' + sanitizeSessionName(name))} 2>/dev/null`, {
      env: { ...process.env, PATH: AUGMENTED_PATH }
    });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Get session details by name
 * @param {string} name 
 */
export function getSession(name) {
  const sessions = listSessions();
  const target = sanitizeSessionName(name);
  return sessions.find((s) => s.name === target) || null;
}

/**
 * Generate a unique session name
 * @param {string} cwdOrName 
 */
export function getUniqueSessionName(cwdOrName) {
  const raw = sanitizeSessionName(path.basename(cwdOrName || config.DEFAULT_CWD));
  if (!hasSession(raw)) {
    return raw;
  }
  const match = raw.match(/^(.*?)-(\d+)$/);
  const base = match ? match[1] : raw;
  let counter = match ? parseInt(match[2], 10) + 1 : 2;
  while (hasSession(`${base}-${counter}`)) {
    counter++;
  }
  return `${base}-${counter}`;
}

/**
 * Apply global and session-specific tmux options (including disabling right-click popup menus)
 * @param {string} [sessionName] 
 */
export function applyTmuxGlobalOptions(sessionName) {
  try {
    const opts = { env: { ...process.env, PATH: AUGMENTED_PATH } };
    execSync('tmux set-option -s escape-time 0 2>/dev/null || true', opts);
    execSync('tmux set-option -g remain-on-exit on 2>/dev/null || true', opts);
    execSync(`tmux set-environment -g PATH ${JSON.stringify(AUGMENTED_PATH)} 2>/dev/null || true`, opts);
    // Prevent tmux from emitting \033[?12l (cnorm) which disables cursor blinking in xterm
    execSync('tmux set-option -s -a terminal-overrides ",xterm*:cnorm=\\E[?25h" 2>/dev/null || true', opts);
    // Disable right-click menus so the terminal emulator's native context menu works cleanly
    execSync('tmux unbind-key -n MouseDown3Pane 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n M-MouseDown3Pane 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n MouseDown3Status 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n M-MouseDown3Status 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n MouseDown3StatusLeft 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n M-MouseDown3StatusLeft 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n MouseDown3StatusRight 2>/dev/null || true', opts);
    execSync('tmux unbind-key -n M-MouseDown3StatusRight 2>/dev/null || true', opts);
    execSync('tmux unbind-key -T copy-mode MouseDown3Pane 2>/dev/null || true', opts);
    execSync('tmux unbind-key -T copy-mode-vi MouseDown3Pane 2>/dev/null || true', opts);

    if (sessionName) {
      const sanitized = sanitizeSessionName(sessionName);
      const targetWindow = JSON.stringify('=' + sanitized + ':');
      const targetSession = JSON.stringify('=' + sanitized);
      execSync(`tmux set-option -t ${targetWindow} history-limit 50000 2>/dev/null || true`, opts);
      execSync(`tmux set-option -t ${targetWindow} mouse on 2>/dev/null || true`, opts);
      execSync(`tmux set-option -t ${targetWindow} window-size latest 2>/dev/null || true`, opts);
      execSync(`tmux set-option -t ${targetWindow} status off 2>/dev/null || true`, opts);
      execSync(`tmux set-option -t ${targetWindow} remain-on-exit on 2>/dev/null || true`, opts);
      execSync(`tmux set-environment -t ${targetSession} AGY_SESSION_NAME ${JSON.stringify(sanitized)} 2>/dev/null || true`, opts);
      execSync(`tmux set-environment -t ${targetSession} PATH ${JSON.stringify(AUGMENTED_PATH)} 2>/dev/null || true`, opts);
    }
  } catch (e) {}
}

/**
 * Create a new background tmux session if it does not already exist
 * @param {Object} options
 * @param {string} [options.name]
 * @param {string} [options.cwd]
 * @param {string} [options.command]
 * @returns {{ name: string, cwd: string, created: boolean }}
 */
export function createSession({ name = config.DEFAULT_SESSION, cwd, command } = {}) {
  const sessionName = sanitizeSessionName(name);
  const targetCwd = resolveTilde(cwd || config.DEFAULT_CWD);
  const targetCommand = (command || config.DEFAULT_COMMAND || 'agy').trim();

  if (!fs.existsSync(targetCwd)) {
    fs.mkdirSync(targetCwd, { recursive: true });
  }

  if (hasSession(sessionName)) {
    addRecentSession({ name: sessionName, cwd: targetCwd, command: targetCommand });
    applyTmuxGlobalOptions(sessionName);
    return { name: sessionName, cwd: targetCwd, created: false };
  }

  // Ensure global tmux PATH is configured
  applyTmuxGlobalOptions();

  // Create detached tmux session running the target command.
  // Run via systemd-run so the tmux server lives outside agy-babysitter.service's cgroup
  // and stopping/restarting the web server cannot affect active sessions.
  const tmuxCmd = `tmux new-session -d -s ${JSON.stringify(sessionName)} -c ${JSON.stringify(targetCwd)} -e AGY_SESSION_NAME=${JSON.stringify(sessionName)} ${JSON.stringify(targetCommand)}`;
  const execOpts = {
    env: {
      ...process.env,
      PATH: AUGMENTED_PATH,
      AGY_SESSION_NAME: sessionName
    }
  };

  let startedIsolated = false;
  try {
    execSync(
      `systemd-run --user --wait --collect --quiet --property=KillMode=process --setenv=PATH=${JSON.stringify(AUGMENTED_PATH)} --setenv=AGY_SESSION_NAME=${JSON.stringify(sessionName)} sh -c ${JSON.stringify(tmuxCmd)}`,
      execOpts
    );
    startedIsolated = true;
  } catch (e) {}

  if (!startedIsolated) {
    execSync(tmuxCmd, execOpts);
  }

  applyTmuxGlobalOptions(sessionName);

  if (!hasSession(sessionName)) {
    throw new Error(`Failed to create session '${sessionName}': tmux session terminated immediately.`);
  }

  addRecentSession({ name: sessionName, cwd: targetCwd, command: targetCommand });

  return { name: sessionName, cwd: targetCwd, created: true };
}

/**
 * Terminate a tmux session
 * @param {string} name 
 * @returns {boolean}
 */
export function terminateSession(name) {
  const sessionName = sanitizeSessionName(name);
  if (!hasSession(sessionName)) {
    return false;
  }
  try {
    execSync(`tmux kill-session -t ${JSON.stringify('=' + sessionName)} 2>/dev/null`, {
      env: { ...process.env, PATH: AUGMENTED_PATH }
    });
    removeSessionLabel(sessionName);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Rename a tmux session
 * @param {string} oldName
 * @param {string} newName
 * @returns {{ oldName: string, name: string, renamed: boolean }}
 */
export function renameSession(oldName, newName) {
  const oldSanitized = sanitizeSessionName(oldName);
  const newSanitized = sanitizeSessionName(newName);

  if (!oldSanitized || !newSanitized) {
    throw new Error('Session name cannot be empty');
  }

  if (!hasSession(oldSanitized)) {
    throw new Error(`Session '${oldSanitized}' not found`);
  }

  if (oldSanitized === newSanitized) {
    return { oldName: oldSanitized, name: newSanitized, renamed: false };
  }

  if (hasSession(newSanitized)) {
    throw new Error(`Session '${newSanitized}' already exists`);
  }

  execSync(
    `tmux rename-session -t ${JSON.stringify('=' + oldSanitized)} ${JSON.stringify(newSanitized)}`,
    { env: { ...process.env, PATH: AUGMENTED_PATH } }
  );

  applyTmuxGlobalOptions(newSanitized);
  renameSessionLabel(oldSanitized, newSanitized);
  renameRecentSession(oldSanitized, newSanitized);

  return { oldName: oldSanitized, name: newSanitized, renamed: true };
}

/**
 * Attach to a tmux session via node-pty for Web UI streaming
 * @param {Object} options
 * @param {string} options.sessionName
 * @param {number} [options.cols]
 * @param {number} [options.rows]
 */
export function attachPtySession({ sessionName, cols = 100, rows = 30 }) {
  const name = sanitizeSessionName(sessionName);

  if (!hasSession(name)) {
    throw new Error(`Session '${name}' not found`);
  }

  const session = getSession(name);
  if (session && session.cwd) {
    addRecentSession({ name: session.name, cwd: session.cwd });
  }

  applyTmuxGlobalOptions(name);

  const ptyProcess = pty.spawn('tmux', ['attach-session', '-t', `=${name}`], {
    name: 'xterm-256color',
    cols: Math.max(20, cols || 100),
    rows: Math.max(5, rows || 30),
    env: {
      ...process.env,
      PATH: AUGMENTED_PATH,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      AGY_SESSION_NAME: name
    }
  });

  if (process.platform === 'linux' && ptyProcess.pid) {
    exec(`chrt -a -o -p 0 ${ptyProcess.pid} 2>/dev/null || true`, () => {});
  }

  return ptyProcess;
}

/**
 * Send keys directly into a tmux session pane via tmux send-keys, bypassing pty stream buffering.
 * Automatically exits tmux copy-mode if the pane was in copy/scroll mode.
 * @param {string} sessionName
 * @param {string} keys
 * @returns {boolean}
 */
export function sendTmuxKeys(sessionName, keys) {
  if (!sessionName || !keys) return false;
  try {
    const sanitized = sanitizeSessionName(sessionName);
    const target = sanitized + ':';
    const opts = { env: { ...process.env, PATH: AUGMENTED_PATH } };
    execSync(`tmux copy-mode -q -t ${JSON.stringify(target)} 2>/dev/null || true`, opts);
    execSync(`tmux send-keys -t ${JSON.stringify(target)} ${keys} 2>/dev/null`, opts);
    return true;
  } catch (e) {
    console.error(`[TmuxManager] sendTmuxKeys error for session='${sessionName}':`, e.message);
    return false;
  }
}

export default {
  listSessions,
  hasSession,
  getSession,
  getUniqueSessionName,
  createSession,
  terminateSession,
  renameSession,
  attachPtySession,
  sendTmuxKeys,
  sanitizeSessionName
};

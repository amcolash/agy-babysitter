import fs from 'fs';
import path from 'path';
import os from 'os';
import { resolveTilde, formatDisplayPath } from './config.js';

const CONFIG_DIR = process.env.XDG_CONFIG_HOME
  ? path.join(process.env.XDG_CONFIG_HOME, 'agy-babysitter')
  : path.join(os.homedir(), '.config', 'agy-babysitter');
const RECENT_FILE = path.join(CONFIG_DIR, 'recent-sessions.json');

/**
 * Load recent sessions from JSON file
 * @returns {Array<{name: string, cwd: string, command: string, lastUsed: number}>}
 */
export function loadRecentSessions() {
  try {
    if (fs.existsSync(RECENT_FILE)) {
      const raw = fs.readFileSync(RECENT_FILE, 'utf-8');
      const data = JSON.parse(raw);
      if (Array.isArray(data)) {
        return data.filter(
          (item) => item && typeof item.name === 'string' && typeof item.cwd === 'string'
        );
      }
    }
  } catch (err) {
    console.warn('Failed to load recent sessions file:', err.message);
  }
  return [];
}

/**
 * Save recent sessions list to JSON file
 * @param {Array<Object>} sessions
 */
export function saveRecentSessions(sessions) {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(RECENT_FILE, JSON.stringify(sessions, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Failed to save recent sessions file:', err.message);
  }
}

/**
 * Add or bump a session in the recent sessions history
 * @param {Object} entry
 * @param {string} entry.name
 * @param {string} entry.cwd
 * @param {string} [entry.command]
 * @returns {Array<Object>}
 */
export function addRecentSession(entryOrName, maybeCwd, maybeCommand, bump = true) {
  let name, cwd, command;
  if (typeof entryOrName === 'object' && entryOrName !== null) {
    name = entryOrName.name;
    cwd = entryOrName.cwd;
    command = entryOrName.command;
  } else {
    name = entryOrName;
    cwd = maybeCwd;
    command = maybeCommand;
  }

  if (!name || !cwd) return loadRecentSessions();

  const resolvedCwd = resolveTilde(cwd);
  const currentList = loadRecentSessions();

  if (!bump) {
    const exists = currentList.some((item) => item.cwd === resolvedCwd);
    if (exists) {
      return currentList;
    }
  }

  // Deduplicate by cwd (only track the most recent session/entry per folder)
  const filtered = currentList.filter(
    (item) => item.cwd !== resolvedCwd
  );

  const newEntry = {
    name: name.trim(),
    cwd: resolvedCwd,
    command: (command || 'agy').trim(),
    lastUsed: Date.now()
  };

  if (!bump) {
    filtered.push(newEntry);
  } else {
    filtered.unshift(newEntry);
  }

  saveRecentSessions(filtered);
  return filtered;
}

/**
 * Get formatted recent sessions list
 * @param {number} [limit=5]
 * @returns {Array<{name: string, cwd: string, command: string, displayPath: string, lastUsed: number}>}
 */
export function getRecentSessions(limit = 5) {
  const list = loadRecentSessions();

  // Only keep sessions whose directories still exist and deduplicate by cwd
  const seenCwds = new Set();
  const validList = [];
  for (const item of list) {
    if (!item.cwd || seenCwds.has(item.cwd)) continue;
    try {
      if (fs.existsSync(item.cwd)) {
        seenCwds.add(item.cwd);
        validList.push(item);
      }
    } catch {
      // Ignore filesystem access errors
    }
  }

  return validList.slice(0, limit).map((s) => ({
    ...s,
    displayPath: formatDisplayPath(s.cwd)
  }));
}

/**
 * Get all long-term tracked folders that still exist on disk
 * @returns {Array<{name: string, path: string, displayPath: string, parentDisplayPath: string, lastUsed: number, command: string}>}
 */
export function getTrackedFolders() {
  const list = loadRecentSessions();
  const seenCwds = new Set();
  const folders = [];

  for (const item of list) {
    if (!item.cwd || seenCwds.has(item.cwd)) continue;
    try {
      if (fs.statSync(item.cwd).isDirectory()) {
        seenCwds.add(item.cwd);
        const parentDir = path.dirname(item.cwd);
        folders.push({
          name: path.basename(item.cwd) || '/',
          path: item.cwd,
          displayPath: formatDisplayPath(item.cwd),
          parentDisplayPath: parentDir !== item.cwd ? formatDisplayPath(parentDir) : '',
          lastUsed: item.lastUsed || 0,
          command: item.command || ''
        });
      }
    } catch {
      // Ignore missing or inaccessible directories
    }
  }

  return folders;
}

/**
 * Rename a session in recent sessions history
 * @param {string} oldName
 * @param {string} newName
 * @returns {Array<Object>}
 */
export function renameRecentSession(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return loadRecentSessions();
  const currentList = loadRecentSessions();
  let changed = false;
  for (const item of currentList) {
    if (item.name === oldName) {
      item.name = newName;
      changed = true;
    }
  }
  if (changed) {
    saveRecentSessions(currentList);
  }
  return currentList;
}

export default {
  loadRecentSessions,
  saveRecentSessions,
  addRecentSession,
  getRecentSessions,
  getTrackedFolders,
  renameRecentSession
};

import express from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import config, { resolveTilde, formatDisplayPath } from '../config.js';
import { getTrackedFolders } from '../recentSessions.js';

const router = express.Router();

export { formatDisplayPath };

/**
 * Validate that a target CWD is a direct 1-level child of an allowed root
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isAllowedDirectory(targetPath) {
  if (!targetPath) return false;
  const resolved = resolveTilde(targetPath);

  // Don't allow hidden folders
  const baseName = path.basename(resolved);
  if (baseName.startsWith('.')) {
    return false;
  }

  for (const allowedRoot of config.ALLOWED_DIRECTORIES) {
    const resolvedRoot = resolveTilde(allowedRoot);
    if (resolved === resolvedRoot) {
      return true;
    }
    const parent = path.dirname(resolved);
    if (parent === resolvedRoot) {
      return true;
    }
  }

  return false;
}

/**
 * Validate that a target CWD is an existing directory
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isExistingDirectory(targetPath) {
  if (!targetPath) return false;
  try {
    const resolved = resolveTilde(targetPath);
    return fs.statSync(resolved).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Validate that a target path is inside the current user's home directory
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isInsideHome(targetPath) {
  if (!targetPath) return false;
  try {
    const home = fs.realpathSync(os.homedir());
    const resolved = fs.realpathSync(resolveTilde(targetPath));
    return resolved === home || resolved.startsWith(home + path.sep);
  } catch {
    return false;
  }
}

/**
 * List immediate subdirectories of a directory
 * @param {string} dirPath
 * @param {{ showHidden?: boolean }} [options]
 * @returns {Promise<Array<{ name: string, path: string, displayPath: string }>>}
 */
async function listSubdirectories(dirPath, { showHidden = false } = {}) {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  const folders = [];

  for (const entry of entries) {
    if (!showHidden && entry.name.startsWith('.')) continue;
    if (!showHidden && entry.name === 'node_modules') continue;

    const fullPath = path.join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        const targetStat = await fs.promises.stat(fullPath);
        isDir = targetStat.isDirectory();
      } catch (e) {
        // Ignore broken symlinks
      }
    }

    if (isDir) {
      folders.push({
        name: entry.name,
        path: fullPath,
        displayPath: formatDisplayPath(fullPath)
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return folders;
}

/**
 * Build clickable breadcrumb segments for a directory path
 * @param {string} targetPath
 * @returns {Array<{ name: string, path: string }>}
 */
function buildBreadcrumbs(targetPath) {
  const home = os.homedir();
  const breadcrumbs = [];

  if (targetPath === home || targetPath.startsWith(home + path.sep)) {
    breadcrumbs.push({ name: '~', path: home });
    const rel = path.relative(home, targetPath);
    if (rel) {
      let current = home;
      for (const seg of rel.split(path.sep).filter(Boolean)) {
        current = path.join(current, seg);
        breadcrumbs.push({ name: seg, path: current });
      }
    }
  } else {
    breadcrumbs.push({ name: '/', path: '/' });
    let current = '/';
    for (const seg of targetPath.split(path.sep).filter(Boolean)) {
      current = path.join(current, seg);
      breadcrumbs.push({ name: seg, path: current });
    }
  }

  return breadcrumbs;
}

// API: Get server & environment defaults
router.get('/info', (req, res) => {
  res.json({
    defaultSession: config.DEFAULT_SESSION,
    defaultCommand: config.DEFAULT_COMMAND,
    defaultCwd: config.DEFAULT_CWD,
    allowedDirectories: config.ALLOWED_DIRECTORIES.map(formatDisplayPath),
    homeDir: os.homedir()
  });
});

// API: List allowed root directories and their 1-level non-hidden children
router.get('/directories', async (req, res) => {
  try {
    const roots = [];

    for (const rootPath of config.ALLOWED_DIRECTORIES) {
      const resolvedRoot = resolveTilde(rootPath);
      const displayRoot = formatDisplayPath(resolvedRoot);

      try {
        const stats = await fs.promises.stat(resolvedRoot);
        if (!stats.isDirectory()) continue;

        const folders = await listSubdirectories(resolvedRoot);

        roots.push({
          name: displayRoot,
          path: resolvedRoot,
          folders
        });
      } catch (err) {
        roots.push({
          name: displayRoot,
          path: resolvedRoot,
          folders: [],
          error: 'Directory not found or inaccessible'
        });
      }
    }

    res.json({
      roots,
      trackedFolders: getTrackedFolders(),
      defaultCwd: config.DEFAULT_CWD
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API: Browse any directory on the filesystem
router.get('/directories/browse', async (req, res) => {
  try {
    const rawPath = req.query.path ? req.query.path.toString() : os.homedir();
    const targetPath = resolveTilde(rawPath);
    const showHidden = req.query.showHidden === 'true' || req.query.showHidden === '1';

    let stats;
    try {
      stats = await fs.promises.stat(targetPath);
    } catch (err) {
      return res.status(400).json({ error: `Directory not found or inaccessible: ${formatDisplayPath(targetPath)}` });
    }

    if (!stats.isDirectory()) {
      return res.status(400).json({ error: `Not a directory: ${formatDisplayPath(targetPath)}` });
    }

    const folders = await listSubdirectories(targetPath, { showHidden });
    const parentDir = path.dirname(targetPath);

    res.json({
      path: targetPath,
      displayPath: formatDisplayPath(targetPath),
      parent: parentDir !== targetPath ? parentDir : null,
      breadcrumbs: buildBreadcrumbs(targetPath),
      folders
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { stripAnsi } from '../../src/sessionMonitor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const FIXTURES_ROOT = path.resolve(__dirname, '..', 'fixtures', 'tui');

/**
 * Builds the standard captured-pane object consumed by tuiParser functions.
 * @param {string} raw
 * @param {Object|null} [meta]
 */
export function makeCaptured(raw, meta = null) {
  const safeRaw = raw || '';
  const plain = stripAnsi(safeRaw);
  return {
    raw: safeRaw,
    plain,
    rawLines: safeRaw.split('\n'),
    plainLines: plain.split('\n'),
    meta
  };
}

/**
 * Loads a golden TUI fixture by relative path (without extension),
 * e.g. 'prompts/live-run-command'.
 * @param {string} relPath
 */
export function loadFixture(relPath) {
  const normalized = relPath.replace(/\.ansi$/, '');
  const basePath = path.join(FIXTURES_ROOT, normalized);
  const ansiPath = `${basePath}.ansi`;
  const scrollbackPath = `${basePath}.scrollback.ansi`;
  const metaPath = `${basePath}.meta.json`;
  const expectedPath = `${basePath}.expected.json`;

  if (!fs.existsSync(ansiPath)) {
    throw new Error(`Fixture not found: ${ansiPath}`);
  }

  const raw = fs.readFileSync(ansiPath, 'utf-8');
  const scrollbackRaw = fs.existsSync(scrollbackPath)
    ? fs.readFileSync(scrollbackPath, 'utf-8')
    : null;
  const meta = fs.existsSync(metaPath)
    ? JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
    : null;
  const expected = fs.existsSync(expectedPath)
    ? JSON.parse(fs.readFileSync(expectedPath, 'utf-8'))
    : null;

  return {
    id: normalized,
    ansiPath,
    captured: makeCaptured(raw, meta),
    scrollbackCaptured: scrollbackRaw !== null ? makeCaptured(scrollbackRaw, meta) : null,
    meta,
    expected
  };
}

/**
 * Recursively lists fixture IDs (relative paths without `.ansi`) under test/fixtures/tui.
 * @param {string} [category]
 * @returns {string[]}
 */
export function listFixtures(category = '') {
  const startDir = category ? path.join(FIXTURES_ROOT, category) : FIXTURES_ROOT;
  if (!fs.existsSync(startDir)) return [];

  const results = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.ansi') &&
        !entry.name.endsWith('.scrollback.ansi')
      ) {
        const rel = path.relative(FIXTURES_ROOT, fullPath).replace(/\.ansi$/, '');
        results.push(rel.split(path.sep).join('/'));
      }
    }
  }
  walk(startDir);
  return results.sort();
}

/**
 * Asserts that `actual` matches all keys/values present in `expected` (subset match).
 * Allows parsers to add new metadata fields without breaking existing golden fixtures.
 */
export function assertSubset(actual, expected, pathLabel = 'root') {
  if (expected === null || typeof expected !== 'object') {
    assert.deepStrictEqual(actual, expected, `Mismatch at ${pathLabel}`);
    return;
  }

  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `Expected array at ${pathLabel}, got ${typeof actual}`);
    assert.equal(
      actual.length,
      expected.length,
      `Array length mismatch at ${pathLabel} (expected ${expected.length}, got ${actual.length})`
    );
    for (let i = 0; i < expected.length; i++) {
      assertSubset(actual[i], expected[i], `${pathLabel}[${i}]`);
    }
    return;
  }

  assert.ok(actual && typeof actual === 'object', `Expected object at ${pathLabel}, got ${actual}`);
  for (const [key, expVal] of Object.entries(expected)) {
    if (key.startsWith('_')) continue;
    assertSubset(actual[key], expVal, `${pathLabel}.${key}`);
  }
}

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInputToBuffer,
  appendToInputBuffer,
  clearInputBuffer,
  consumeInputBuffer,
  getInputBuffer,
  BUFFER_TTL_MS,
  MAX_BUFFER_LENGTH
} from '../src/client/inputBuffer.js';

const originalSessionStorage = globalThis.sessionStorage;

function createStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

afterEach(() => {
  if (originalSessionStorage === undefined) delete globalThis.sessionStorage;
  else globalThis.sessionStorage = originalSessionStorage;
});

describe('applyInputToBuffer', () => {
  it('keeps printable characters and applies backspace edits', () => {
    let buf = '';
    buf = applyInputToBuffer(buf, 'helo');
    buf = applyInputToBuffer(buf, '\x7f');
    buf = applyInputToBuffer(buf, 'lo world');
    assert.equal(buf, 'hello world');

    buf = applyInputToBuffer(buf, '\x08\x08');
    assert.equal(buf, 'hello wor');
  });

  it('drops Enter, Tab, Ctrl sequences, and ANSI escapes without leaking trailing chars', () => {
    let buf = 'abc';
    buf = applyInputToBuffer(buf, '\r');
    buf = applyInputToBuffer(buf, '\n');
    buf = applyInputToBuffer(buf, '\t');
    buf = applyInputToBuffer(buf, '\x03'); // Ctrl+C
    buf = applyInputToBuffer(buf, '\x04'); // Ctrl+D
    buf = applyInputToBuffer(buf, '\x1b[A'); // Up arrow
    buf = applyInputToBuffer(buf, '\x1b[27;2;13~'); // Shift+Enter
    buf = applyInputToBuffer(buf, '\x1bx'); // Alt+x
    buf = applyInputToBuffer(buf, 'd');
    assert.equal(buf, 'abcd');
  });

  it('handles unicode code points on backspace and enforces max length', () => {
    assert.equal(applyInputToBuffer('hi 🙂', '\x7f'), 'hi ');
    const long = 'a'.repeat(MAX_BUFFER_LENGTH + 20);
    assert.equal(applyInputToBuffer('', long).length, MAX_BUFFER_LENGTH);
  });
});

describe('sessionStorage input buffer lifecycle', () => {
  it('persists per session, consumes once, and clears after read', () => {
    globalThis.sessionStorage = createStorage();
    appendToInputBuffer('dev', 'hello', 1000);
    appendToInputBuffer('dev', '\x7f!', 1100);
    assert.equal(getInputBuffer('dev', 1200), 'hell!');
    assert.equal(getInputBuffer('other', 1200), '');

    assert.equal(consumeInputBuffer('dev', 1300), 'hell!');
    assert.equal(consumeInputBuffer('dev', 1400), '');
  });

  it('drops expired buffers and mismatched sessions', () => {
    globalThis.sessionStorage = createStorage();
    appendToInputBuffer('dev', 'stale', 1000);
    assert.equal(consumeInputBuffer('dev', 1000 + BUFFER_TTL_MS + 1), '');

    appendToInputBuffer('dev', 'wrong-session', 2000);
    assert.equal(consumeInputBuffer('other', 2100), '');
    assert.equal(getInputBuffer('dev', 2200), '');

    appendToInputBuffer('dev', 'clear-me', 3000);
    clearInputBuffer();
    assert.equal(getInputBuffer('dev', 3100), '');
  });
});

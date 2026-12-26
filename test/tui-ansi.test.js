import test from 'node:test';
import assert from 'node:assert/strict';
import { stripAnsi, parseAnsiLine, hasRowHighlight } from '../src/tui/ansi.js';

test('stripAnsi handles falsy and non-string inputs', () => {
  assert.equal(stripAnsi(''), '');
  assert.equal(stripAnsi(null), '');
  assert.equal(stripAnsi(undefined), '');
  assert.equal(stripAnsi(123), '');
});

test('stripAnsi removes standard CSI, colon SGR, 256/truecolor, OSC, DCS, ESC, CR, BS', () => {
  // Standard CSI + 256 + truecolor
  assert.equal(stripAnsi('\x1b[1;38;5;196;48;2;10;20;30mhello\x1b[0m'), 'hello');
  // Colon-separated SGR (RGB, 256, curly underline)
  assert.equal(stripAnsi('\x1b[38:2::255:128:0;4:3;48:5:236mworld\x1b[m'), 'world');
  // OSC with BEL and ST terminators
  assert.equal(stripAnsi('\x1b]0;Window Title\x07text\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\'), 'textlink');
  // DCS / APC / PM / SOS
  assert.equal(stripAnsi('\x1bPqdata\x1b\\A\x1b_apc\x07B\x1b^pm\x1b\\C\x1bXsos\x07D'), 'ABCD');
  // 2-byte ESC and charset designation
  assert.equal(stripAnsi('\x1b(Bplain\x1b7\x1b8\x1b=ok'), 'plainok');
  // Raw CR and BS
  assert.equal(stripAnsi('foo\rbar\bbaz'), 'foobarbaz');
});

test('parseAnsiLine tracks SGR colors, bold, dim, inverse, and resets', () => {
  const line = '\x1b[1;38;2;255;0;128;48:2::10:20:30mA\x1b[22;2;39;49mB\x1b[7mC\x1b[27m\x1b[mD';
  const parsed = parseAnsiLine(line);
  assert.equal(parsed.plain, 'ABCD');
  assert.equal(parsed.cells.length, 4);

  assert.deepEqual(parsed.cells[0], {
    ch: 'A',
    fg: 'rgb(255,0,128)',
    bg: 'rgb(10,20,30)',
    bold: true,
    dim: false,
    inverse: false
  });
  assert.deepEqual(parsed.cells[1], {
    ch: 'B',
    fg: null,
    bg: null,
    bold: false,
    dim: true,
    inverse: false
  });
  assert.deepEqual(parsed.cells[2], {
    ch: 'C',
    fg: null,
    bg: null,
    bold: false,
    dim: true,
    inverse: true
  });
  assert.deepEqual(parsed.cells[3], {
    ch: 'D',
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    inverse: false
  });
});

test('parseAnsiLine handles colon-separated 256-color and underline reset', () => {
  const parsed = parseAnsiLine('\x1b[38:5:42;48:5:238;4:3mX\x1b[4:0;0mY');
  assert.equal(parsed.plain, 'XY');
  assert.equal(parsed.cells[0].fg, '256:42');
  assert.equal(parsed.cells[0].bg, '256:238');
  assert.equal(parsed.cells[1].fg, null);
  assert.equal(parsed.cells[1].bg, null);
});

test('isRowHighlighted is true for full-row reverse video and full-row background', () => {
  const reverseLine = '\x1b[7m> Gemini Neon (High)    Current\x1b[0m';
  const parsedRev = parseAnsiLine(reverseLine);
  assert.equal(parsedRev.isRowHighlighted, true);
  assert.equal(parsedRev.rowHighlightScore, 1);
  assert.equal(hasRowHighlight(reverseLine), true);

  const bgRow = '\x1b[48;5;236m  Option 1: Run command                         \x1b[0m';
  assert.equal(parseAnsiLine(bgRow).isRowHighlighted, true);
  assert.equal(hasRowHighlight(bgRow), true);

  const colonBgRow = '\x1b[48:2::40:44:52m> Selected item description here\x1b[0m';
  assert.equal(parseAnsiLine(colonBgRow).isRowHighlighted, true);
});

test('isRowHighlighted is false for small inline badges/pills and blank lines', () => {
  const badgeLine = '  ● Build project   \x1b[41;97mFAILED\x1b[0m   exited with status 1 in src/server.js';
  const parsedBadge = parseAnsiLine(badgeLine);
  assert.equal(parsedBadge.isRowHighlighted, false);
  assert.ok(parsedBadge.rowHighlightScore < 0.3, `Expected low score, got ${parsedBadge.rowHighlightScore}`);
  assert.equal(hasRowHighlight(badgeLine), false);

  assert.equal(parseAnsiLine('').isRowHighlighted, false);
  assert.equal(parseAnsiLine('   \x1b[48;5;236m   \x1b[0m  ').isRowHighlighted, false);
});

test('isRowHighlighted and isAllDim ignore box edge characters', () => {
  const boxedHighlight = '│ \x1b[48;5;236m● Task 1   running   2s\x1b[0m │';
  const parsedBoxHl = parseAnsiLine(boxedHighlight);
  assert.equal(parsedBoxHl.isRowHighlighted, true);

  const boxedDimPlaceholder = '│ > \x1b[2mType a message...\x1b[0m │';
  const parsedBoxDim = parseAnsiLine(boxedDimPlaceholder);
  assert.equal(parsedBoxDim.isAllDim, true);
});

test('isAllDim detects dim placeholder text and rejects mixed/normal text', () => {
  assert.equal(parseAnsiLine('> \x1b[2mAccept-edits mode: file edits auto-approved\x1b[0m').isAllDim, true);
  assert.equal(parseAnsiLine('> \x1b[2mHello\x1b[0m world').isAllDim, false);
  assert.equal(parseAnsiLine('> Hello world').isAllDim, false);
  assert.equal(parseAnsiLine('   ').isAllDim, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './helpers/fixtures.js';
import { buildCapturedFromRaw } from '../src/tui/capture.js';
import { detectRegions } from '../src/tui/regions.js';

test('detectRegions segments idle empty-prompt fixture', () => {
  const { captured } = loadFixture('idle/empty-prompt');
  const regions = detectRegions(captured);

  assert.ok(regions.statusBar, 'Expected statusBar');
  assert.equal(regions.statusBar.lines.length, 2);
  assert.match(regions.statusBar.lines[0], /Context:\s*18%/);
  assert.match(regions.statusBar.lines[1], /Quota\s+5h/);

  assert.ok(regions.inputBox, 'Expected inputBox');
  assert.equal(regions.inputBox.topDivider, 0);
  assert.equal(regions.inputBox.bottomDivider, 2);
  assert.equal(regions.inputBox.lines.length, 1);
  assert.match(regions.inputBox.lines[0], /Accept-edits mode/);

  assert.equal(regions.overlayBox, null);
});

test('detectRegions supports tall 15-line draft prompt', () => {
  const width = 60;
  const rule = '─'.repeat(width);
  const draftLines = Array.from({ length: 15 }, (_, i) =>
    i === 0 ? `> Draft line ${i + 1}` : `  Draft line ${i + 1}`
  );
  const raw = [
    '● Previous assistant message',
    rule,
    ...draftLines,
    rule,
    'Context: 22% │ Daily Left ●●●●●●●  400.00% │ repo (main)'
  ].join('\n');

  const captured = buildCapturedFromRaw(raw, { width, height: 24 });
  const regions = detectRegions(captured);

  assert.ok(regions.statusBar, 'Expected statusBar');
  assert.equal(regions.statusBar.lines.length, 1);

  assert.ok(regions.inputBox, 'Expected inputBox for 15-line draft');
  assert.equal(regions.inputBox.lines.length, 15);
  assert.equal(regions.inputBox.topDivider, 1);
  assert.equal(regions.inputBox.bottomDivider, 17);
  assert.equal(regions.overlayBox, null);
  assert.deepEqual(regions.body.lines, ['● Previous assistant message']);
});

test('detectRegions identifies boxed overlays (/quota, /model, /tasks)', () => {
  for (const id of ['quota/desktop-standard', 'model/desktop-effort-slider', 'tasks/desktop-list']) {
    const { captured } = loadFixture(id);
    const regions = detectRegions(captured);

    assert.ok(regions.overlayBox, `Expected overlayBox for ${id}`);
    assert.ok(regions.overlayBox.top < regions.overlayBox.bottom, `Valid box bounds for ${id}`);
    assert.match(regions.overlayBox.lines[0], /^\s*[╭┌]/);
    assert.match(regions.overlayBox.lines[regions.overlayBox.lines.length - 1], /^\s*[╰└]/);
    assert.equal(regions.inputBox, null, `Expected inputBox to be null when overlay open in ${id}`);
  }
});

test('detectRegions segments live 57-col narrow pane fixture', () => {
  const { captured } = loadFixture('live/agy-1.6.4-narrow-57col-thinking');
  const regions = detectRegions(captured);

  assert.ok(regions.statusBar, 'Expected statusBar on narrow 57-col pane');
  assert.equal(regions.statusBar.lines.length, 2);
  assert.match(regions.statusBar.lines[0], /Context:\s*36%/);
  assert.match(regions.statusBar.lines[1], /Quota\s+5h/);

  assert.ok(regions.inputBox, 'Expected inputBox on narrow 57-col pane');
  assert.equal(regions.inputBox.lines.length, 1);
  assert.match(regions.inputBox.lines[0], />/);

  assert.equal(regions.overlayBox, null);
  assert.ok(regions.body.lines.length > 30, 'Expected body lines above inputBox');
});

test('detectRegions handles empty pane gracefully', () => {
  const captured = buildCapturedFromRaw('\n\n  \n', { width: 80, height: 24 });
  const regions = detectRegions(captured);

  assert.equal(regions.statusBar, null);
  assert.equal(regions.inputBox, null);
  assert.equal(regions.overlayBox, null);
  assert.deepEqual(regions.body.lines, []);
});

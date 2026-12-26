import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture, assertSubset } from './helpers/fixtures.js';
import { parseModelPane, normalizeThinkingLevel } from '../src/tui/modelParser.js';

test('normalizeThinkingLevel matches baseline normalization', () => {
  assert.equal(normalizeThinkingLevel(''), '');
  assert.equal(normalizeThinkingLevel('med'), 'Medium');
  assert.equal(normalizeThinkingLevel('MEDIUM'), 'Medium');
  assert.equal(normalizeThinkingLevel('low'), 'Low');
  assert.equal(normalizeThinkingLevel('XHigh'), 'Xhigh');
  assert.equal(normalizeThinkingLevel('ultra'), 'Ultra');
});

test('parseModelPane passes golden fixture model/desktop-effort-slider', () => {
  const fixture = loadFixture('model/desktop-effort-slider');
  const parsed = parseModelPane(fixture.captured);

  assert.equal(parsed.isOpen, true);
  assertSubset(parsed, fixture.expected.model, 'model/desktop-effort-slider');
  assert.equal(parsed.currentModel, 'Gemini Neon');
  assert.equal(parsed.effortDescription, 'Balanced speed and reasoning depth');
  assert.equal(parsed.models[0].isSelectable, true);
  assert.equal(parsed.models[1].isSelectable, true);

  // Also verify raw ANSI string input produces the same result
  const parsedFromRaw = parseModelPane(fixture.captured.raw);
  assertSubset(parsedFromRaw, fixture.expected.model, 'model/desktop-effort-slider (raw)');
});

test('parseModelPane ignores descriptive prose, warnings, and section headers inside overlay', () => {
  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│                                                                              │',
    '│ Warning: Some experimental models may consume more quota.                    │',
    '│ Note: Switch models at any time during a session.                            │',
    '│                                                                              │',
    '│ GEMINI MODELS                                                                │',
    '│ > ✓ Gemini Neon                                                              │',
    '│     Gemini Helium                                                            │',
    '│                                                                              │',
    '│ OTHER MODELS                                                                 │',
    '│     Claude Sonnet 4                                                          │',
    '│                                                                              │',
    '│ Changes take effect on your next message.                                    │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · Esc Close                                      │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 12% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsed = parseModelPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.deepEqual(
    parsed.models.map((m) => m.title),
    ['Gemini Neon', 'Gemini Helium', 'Claude Sonnet 4']
  );
  assert.equal(parsed.selectedIndex, 0);
});

test('parseModelPane preserves non-canonical visual left-to-right effort order and custom levels', () => {
  const rawReversed = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│ > Gemini Neon                                                                │',
    '│                                                                              │',
    '│ Effort  ◂  ●━━━◉───○  ▸                                                      │',
    '│         High   Medium   Low                                                  │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · ←/→ Effort · Enter Select · Esc Close                         │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 10% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsedReversed = parseModelPane(rawReversed);
  assert.deepEqual(parsedReversed.thinkingOptions, ['High', 'Medium', 'Low']);
  assert.equal(parsedReversed.activeThinkingLevel, 'Medium');
  assert.equal(parsedReversed.thinkingControlMode, 'arrows');

  const rawCustom = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│ > Gemini Neon                                                                │',
    '│                                                                              │',
    '│ Effort  ◂  ●━━━○━━━◉  ▸                                                      │',
    '│         Low   Medium   Ultra                                                 │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · ←/→ Effort · Enter Select · Esc Close                         │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 10% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsedCustom = parseModelPane(rawCustom);
  assert.deepEqual(parsedCustom.thinkingOptions, ['Low', 'Medium', 'Ultra']);
  assert.equal(parsedCustom.activeThinkingLevel, 'Ultra');
});

test('parseModelPane avoids prefix collision when matching isCurrent against status bar model', () => {
  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│     Gemini Neon                                                              │',
    '│ >   Gemini Neon Pro                                                          │',
    '│     Gemini Neon Lite                                                         │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · Esc Close                                      │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 22% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsed = parseModelPane(raw);
  assert.equal(parsed.currentModel, 'Gemini Neon');
  assert.equal(parsed.models.length, 3);
  assert.equal(parsed.models[0].title, 'Gemini Neon');
  assert.equal(parsed.models[0].isCurrent, true);
  assert.equal(parsed.models[1].title, 'Gemini Neon Pro');
  assert.equal(parsed.models[1].isCurrent, false);
  assert.equal(parsed.models[2].title, 'Gemini Neon Lite');
  assert.equal(parsed.models[2].isCurrent, false);
});

test('parseModelPane detects active effort via ANSI bold/inverse or brackets without ◉ dot', () => {
  const rawBold = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│ > Gemini Neon                                                                │',
    '│                                                                              │',
    '│ Effort  ◂  ●───●───●───●  ▸                                                  │',
    '│         Low   \x1b[1mHigh\x1b[0m   Medium   Ultra                                         │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · ←/→ Effort · Enter Select · Esc Close                         │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 15% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsedBold = parseModelPane(rawBold);
  assert.deepEqual(parsedBold.thinkingOptions, ['Low', 'High', 'Medium', 'Ultra']);
  assert.equal(parsedBold.activeThinkingLevel, 'High');

  const rawBracket = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│ > Gemini Neon                                                                │',
    '│                                                                              │',
    '│ Effort  ◂  ○───○───○  ▸                                                      │',
    '│         Low   [Ultra]   High                                                 │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · ←/→ Effort · Enter Select · Esc Close                         │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 15% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsedBracket = parseModelPane(rawBracket);
  assert.deepEqual(parsedBracket.thinkingOptions, ['Low', 'Ultra', 'High']);
  assert.equal(parsedBracket.activeThinkingLevel, 'Ultra');
});

test('parseModelPane tags Orchestrator rows with isSelectable: false without dropping indices', () => {
  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Select Model                                                                 │',
    '│     Orchestrator (Neon)                                                      │',
    '│ >   Gemini Neon                                                              │',
    '│     Gemini Helium                                                            │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · Esc Close                                      │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 15% │ agy-babysitter (main) │ Gemini Neon'
  ].join('\n');

  const parsed = parseModelPane(raw);
  assert.equal(parsed.models.length, 3);
  assert.equal(parsed.models[0].index, 0);
  assert.equal(parsed.models[0].isSelectable, false);
  assert.equal(parsed.models[1].index, 1);
  assert.equal(parsed.models[1].isSelectable, true);
  assert.equal(parsed.models[1].selected, true);
  assert.equal(parsed.selectedIndex, 1);
});

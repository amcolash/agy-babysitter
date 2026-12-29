import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './helpers/fixtures.js';
import {
  isPaneThinking,
  isPaneAwaitingConfirmation,
  parsePanePrompt,
  classifyPromptOption
} from '../src/sessionMonitor.js';

const DIVIDER = '─────────────────────────────────────────────────────────';
const STATUS_BAR = 'Context: 42% │ Daily Left ●●●●●●● 98.5% │ agy-babysitter';

test('isPaneThinking returns true on live narrow 57col thinking fixture (TUI-29)', () => {
  const fixture = loadFixture('live/agy-1.6.4-narrow-57col-thinking');
  assert.equal(isPaneThinking(fixture.captured.raw), true);
});

test('isPaneThinking returns false when braille only appears in status bar (TUI-21)', () => {
  const pane = [
    '● Done running tests.',
    'All checks passed cleanly.',
    DIVIDER,
    '> ',
    DIVIDER,
    'Context: 22% │ Daily Left ●●●●●●● ⣿ 88.1% │ agy-babysitter',
    'Quota 5h ○○○○○○○ 12.0% ⟳ in 2h 10m'
  ].join('\n');
  assert.equal(isPaneThinking(pane), false);
});

test('isPaneAwaitingConfirmation rejects idle_prompt chat ending in numbered list 1. Yes / 2. No (TUI-17)', () => {
  const idleChat = [
    'Here are the two options you can consider:',
    '',
    '1. Yes — enable strict mode',
    '2. No — keep permissive mode',
    '',
    'Do you want to proceed with option 1?',
    DIVIDER,
    '> ',
    DIVIDER,
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(idleChat), false);
});

test('isPaneAwaitingConfirmation ignores /clear slash-command dropdown below chat with numbered list', () => {
  const clearDropdownPane = [
    'Here is what I updated:',
    '  1. Fixed the parser bug in foo.js',
    '  2. Added a regression test',
    '',
    DIVIDER,
    '> /clear',
    DIVIDER,
    '> /clear  Clear conversation and start a new one',
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(clearDropdownPane), false);
  assert.equal(parsePanePrompt(clearDropdownPane), null);
});

test('isPaneAwaitingConfirmation rejects all TUI overlays (TUI-17)', () => {
  const quotaOverlay = [
    '╭────────────────────────────────────────╮',
    '│ Models & Quota                         │',
    '│ GEMINI MODELS                          │',
    '│ 85.4% remaining                        │',
    '│ Esc to close                           │',
    '╰────────────────────────────────────────╯',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(quotaOverlay), false);

  const tasksOverlay = [
    '╭────────────────────────────────────────╮',
    '│ Background Tasks                       │',
    '│ 1. npm run dev                         │',
    '│ 2. npm test                            │',
    '│ ↑/↓ Navigate · K Kill · Esc to close   │',
    '╰────────────────────────────────────────╯',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(tasksOverlay), false);

  const taskOutputOverlay = [
    'Server listening on port 3000',
    'Ready for connections',
    '↑/↓ scroll · pgup/pgdown page · esc back (1-20 of 120 lines)',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(taskOutputOverlay), false);

  const resumeOverlay = [
    '╭────────────────────────────────────────╮',
    '│ Resume Conversation                    │',
    '│ 1. Fix parser                          │',
    '│ 2. Add tests                           │',
    '│ Keyboard: enter Select · esc Go back   │',
    '╰────────────────────────────────────────╯',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(resumeOverlay), false);

  const modelOverlay = [
    '╭────────────────────────────────────────╮',
    '│ Select Model                           │',
    '│ 1. Gemini 2.5 Pro                      │',
    '│ 2. Gemini 2.5 Flash                    │',
    '│ ↑/↓ Navigate · Enter Select · Esc back │',
    '╰────────────────────────────────────────╯',
    STATUS_BAR
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(modelOverlay), false);
});

test('isPaneAwaitingConfirmation detects boxed │ > 1. Yes permission prompt across >15 lines (TUI-17)', () => {
  const diffLines = Array.from({ length: 18 }, (_, i) => `│  line ${i + 1} of context`).join('\n');
  const boxedPrompt = [
    '╭──────────────────────────────────────────────────────╮',
    '│ Requesting permission to edit file                   │',
    '│ ──────────────────────────────────────────────────── │',
    diffLines,
    '│ Accept this file edit?                               │',
    '│ > 1. Yes, allow once                                 │',
    '│   2. No, cancel                                      │',
    '│   3. Always allow edits                              │',
    '│ ↑/↓ Navigate · Enter Select · Esc Cancel             │',
    '╰──────────────────────────────────────────────────────╯'
  ].join('\n');
  assert.equal(isPaneAwaitingConfirmation(boxedPrompt), true);

  const parsed = parsePanePrompt(boxedPrompt);
  assert.ok(parsed);
  assert.equal(parsed.options.length, 3);
  assert.equal(parsed.options[0].selected, true);
  assert.equal(parsed.options[0].variant, 'approve');
  assert.equal(parsed.options[1].variant, 'deny');
  assert.equal(parsed.options[2].variant, 'always');
});

test('classifyPromptOption does not mark normal 4th option as custom input (TUI-18)', () => {
  const fourthNormal = classifyPromptOption(4, 'Use PostgreSQL');
  assert.equal(fourthNormal.isCustomInput, false);
  assert.equal(fourthNormal.variant, 'default');

  const customByText = classifyPromptOption(4, 'Tell Antigravity what to do instead');
  assert.equal(customByText.isCustomInput, true);
  assert.equal(customByText.variant, 'custom');

  const customOther = classifyPromptOption(5, 'Other (type a custom response)');
  assert.equal(customOther.isCustomInput, true);
  assert.equal(customOther.variant, 'custom');

  const promptWithFourChoices = [
    '╭──────────────────────────────────────────────────────╮',
    '│ Which database should we configure?                  │',
    '│ > 1. SQLite                                          │',
    '│   2. MySQL                                           │',
    '│   3. MongoDB                                         │',
    '│   4. Use PostgreSQL                                  │',
    '│ ↑/↓ Navigate · Enter Select · Esc Cancel             │',
    '╰──────────────────────────────────────────────────────╯'
  ].join('\n');
  const parsed = parsePanePrompt(promptWithFourChoices);
  assert.ok(parsed);
  assert.equal(parsed.options.length, 4);
  assert.equal(parsed.options[3].label, 'Use PostgreSQL');
  assert.equal(parsed.options[3].isCustomInput, false);
});

test('parsePanePrompt preserves diff context containing ---, double blank lines, and ● (TUI-19)', () => {
  const diffPrompt = [
    '╭──────────────────────────────────────────────────────╮',
    '│ Edit src/example.js                                  │',
    '│ ──────────────────────────────────────────────────── │',
    '│ --- a/src/example.js                                 │',
    '│ +++ b/src/example.js                                 │',
    '│ @@ -1,8 +1,9 @@                                      │',
    '│  const title = "header";                             │',
    '│                                                      │',
    '│                                                      │',
    '│  // ● keep this comment in diff context              │',
    '│ -const oldFlag = false;                              │',
    '│ +const oldFlag = true;                               │',
    '│ ---                                                  │',
    '│                                                      │',
    '│ Accept this file edit?                               │',
    '│ > 1. Yes                                             │',
    '│   2. No                                              │',
    '│   3. Always allow edits                              │',
    '│ ↑/↓ Navigate · Enter Select · Esc Cancel             │',
    '╰──────────────────────────────────────────────────────╯'
  ].join('\n');

  const parsed = parsePanePrompt(diffPrompt);
  assert.ok(parsed);
  assert.equal(parsed.title, 'Accept this file edit?');
  assert.ok(parsed.context.includes('--- a/src/example.js'), 'should preserve --- a/ header');
  assert.ok(parsed.context.includes('+++ b/src/example.js'), 'should preserve +++ b/ header');
  assert.ok(parsed.context.includes('@@ -1,8 +1,9 @@'), 'should preserve hunk header');
  assert.ok(parsed.context.includes('\n\n\n'), 'should preserve double blank line inside diff');
  assert.ok(parsed.context.includes('// ● keep this comment in diff context'), 'should preserve ● inside diff');
  assert.ok(parsed.context.includes('\n---\n') || parsed.context.endsWith('\n---'), 'should preserve standalone --- inside diff');
});

test('parsePanePrompt isolates only the active question when multiple questions are rendered at once', () => {
  const multiQ1Active = [
    '? Best pizza topping for coding late at night?',
    '> 1. (Recommended) Pineapple',
    '  2. Mushrooms',
    '  3. Anchovies',
    '? Tabs or spaces?',
    '  1. (Recommended) Spaces',
    '  2. Tabs',
    '? Preferred debugging beverage?',
    '  1. (Recommended) Coffee',
    '  2. Tea',
    '',
    '  ↑/↓ Navigate · Enter Select · Esc Cancel',
    STATUS_BAR
  ].join('\n');

  const p1 = parsePanePrompt(multiQ1Active);
  assert.ok(p1);
  assert.equal(p1.title, 'Best pizza topping for coding late at night?');
  assert.equal(p1.context, '');
  assert.deepEqual(
    p1.options.map((o) => o.label),
    ['(Recommended) Pineapple', 'Mushrooms', 'Anchovies']
  );

  const multiQ2Active = [
    '? Best pizza topping for coding late at night?',
    '> (Recommended) Pineapple',
    '? Tabs or spaces?',
    '> 1. (Recommended) Spaces',
    '  2. Tabs',
    '? Preferred debugging beverage?',
    '  1. (Recommended) Coffee',
    '  2. Tea',
    '',
    '  ↑/↓ Navigate · Enter Select · Esc Cancel',
    STATUS_BAR
  ].join('\n');

  const p2 = parsePanePrompt(multiQ2Active);
  assert.ok(p2);
  assert.equal(p2.title, 'Tabs or spaces?');
  assert.equal(p2.context, '');
  assert.deepEqual(
    p2.options.map((o) => o.label),
    ['(Recommended) Spaces', 'Tabs']
  );

  const wrappedQuestion = [
    '? Previous question here?',
    '> First answer',
    '? What is the best pizza topping',
    '  for coding late at night?',
    '> 1. (Recommended) Pineapple',
    '  2. Mushrooms',
    '',
    '  ↑/↓ Navigate · Enter Select · Esc Cancel',
    STATUS_BAR
  ].join('\n');

  const pw = parsePanePrompt(wrappedQuestion);
  assert.ok(pw);
  assert.equal(pw.title, 'What is the best pizza topping for coding late at night?');
  assert.equal(pw.context, '');
  assert.equal(pw.options.length, 2);
});

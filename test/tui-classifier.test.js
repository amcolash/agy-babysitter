import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './helpers/fixtures.js';
import { buildCapturedFromRaw } from '../src/tui/capture.js';
import { classifyScreen, hasActiveSpinner } from '../src/tui/classifier.js';
import {
  isInputBoxEmpty,
  hasActivePromptAtBottom,
  isQuotaOverlayOpen,
  isModelOverlayOpen,
  isTasksOverlayOpen,
  isTaskOutputOverlayOpen,
  isResumeOverlayOpen,
  extractStatusBarWorkspace,
  extractStatusBarModel
} from '../src/tuiParser.js';

const RULE_80 = '─'.repeat(80);
const STATUS_WIDE = 'Context: 18% │ Daily Left ●●●●●●●  127.96% │ agy-babysitter (main*) │ Gemini Neon (High)';

test('classifyScreen: copy_mode takes highest precedence', () => {
  const captured = buildCapturedFromRaw(
    `${RULE_80}\n> hello\n${RULE_80}\n${STATUS_WIDE}`,
    { inMode: true, command: 'agy', width: 80, height: 24 }
  );
  const res = classifyScreen(captured);
  assert.equal(res.state, 'copy_mode');
  assert.equal(res.confidence, 1);
  assert.ok(res.reasons.length > 0);
});

test('classifyScreen: non_agy detects shell/editor commands', () => {
  for (const cmd of ['bash', 'zsh', 'vim', 'python3', 'less']) {
    const captured = buildCapturedFromRaw(
      `$ ls -la\n`,
      { inMode: false, command: cmd, width: 80, height: 24 }
    );
    const res = classifyScreen(captured);
    assert.equal(res.state, 'non_agy', `Expected non_agy for command=${cmd}`);
  }

  for (const cmd of ['agy', 'node', 'antigravity', '/usr/local/bin/agy']) {
    const captured = buildCapturedFromRaw(
      `${RULE_80}\n>\n${RULE_80}\n${STATUS_WIDE}`,
      { inMode: false, command: cmd, width: 80, height: 24 }
    );
    const res = classifyScreen(captured);
    assert.equal(res.state, 'idle_prompt', `Expected idle_prompt for command=${cmd}`);
  }
});

test('TUI-15 & TUI-30: /quota and /model overlays are strictly mutually exclusive', () => {
  const quotaFixture = loadFixture('quota/desktop-standard');
  const modelFixture = loadFixture('model/desktop-effort-slider');

  const qRes = classifyScreen(quotaFixture.captured);
  assert.equal(qRes.state, 'overlay_quota');
  assert.equal(isQuotaOverlayOpen(quotaFixture.captured), true);
  assert.equal(isModelOverlayOpen(quotaFixture.captured), false);
  assert.equal(isTasksOverlayOpen(quotaFixture.captured), false);
  assert.equal(isTaskOutputOverlayOpen(quotaFixture.captured), false);
  assert.equal(isResumeOverlayOpen(quotaFixture.captured), false);

  const mRes = classifyScreen(modelFixture.captured);
  assert.equal(mRes.state, 'overlay_model');
  assert.equal(isModelOverlayOpen(modelFixture.captured), true);
  assert.equal(isQuotaOverlayOpen(modelFixture.captured), false);
  assert.equal(isTasksOverlayOpen(modelFixture.captured), false);
  assert.equal(isTaskOutputOverlayOpen(modelFixture.captured), false);
  assert.equal(isResumeOverlayOpen(modelFixture.captured), false);
});

test('TUI-13: isInputBoxEmpty prefers ANSI dim placeholder styling even for unknown tip text', () => {
  const dimTipRaw = [
    RULE_80,
    '\x1b[94m>\x1b[0m \x1b[2mCompletely unknown futuristic placeholder hint\x1b[0m',
    RULE_80,
    STATUS_WIDE
  ].join('\n');
  const dimCaptured = buildCapturedFromRaw(dimTipRaw, { width: 80, height: 24 });
  assert.equal(isInputBoxEmpty(dimCaptured), true);
  assert.equal(isInputBoxEmpty(dimTipRaw), true);

  const userTextRaw = [
    RULE_80,
    '\x1b[94m>\x1b[0m Completely unknown futuristic placeholder hint',
    RULE_80,
    STATUS_WIDE
  ].join('\n');
  const userCaptured = buildCapturedFromRaw(userTextRaw, { width: 80, height: 24 });
  assert.equal(isInputBoxEmpty(userCaptured), false);
  assert.equal(isInputBoxEmpty(userTextRaw), false);

  // Plain string fallback still recognizes known English tips
  const plainTip = [
    RULE_80,
    '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)',
    RULE_80,
    STATUS_WIDE
  ].join('\n');
  assert.equal(isInputBoxEmpty(plainTip), true);
});

test('TUI-13 & TUI-14: tall 15-line draft prompt is detected as active and non-empty', () => {
  const draftLines = Array.from({ length: 15 }, (_, i) =>
    i === 0 ? '> Line 1 of a tall user draft prompt' : `  Line ${i + 1} of draft`
  );
  const raw = [RULE_80, ...draftLines, RULE_80, STATUS_WIDE].join('\n');
  const captured = buildCapturedFromRaw(raw, { width: 100, height: 40 });

  assert.equal(hasActivePromptAtBottom(captured), true);
  assert.equal(isInputBoxEmpty(captured), false);
  assert.equal(classifyScreen(captured).state, 'idle_prompt');
});

test('TUI-29 & TUI-31: narrow 57-col live fixture reports thinking and drops clipped workspace', () => {
  const fixture = loadFixture('live/agy-1.6.4-narrow-57col-thinking');
  const cls = classifyScreen(fixture.captured);

  assert.equal(cls.state, 'thinking');
  assert.equal(hasActiveSpinner(fixture.captured, cls.regions), true);
  assert.equal(hasActivePromptAtBottom(fixture.captured), true);
  assert.equal(extractStatusBarWorkspace(fixture.captured), '');
  assert.equal(extractStatusBarWorkspace(fixture.captured.plain), '');
});

test('TUI-12: status bar semantic extraction works without Daily Left and when reordered', () => {
  const noDailyLeft = 'Context: 42% │ my-awesome-app (feature/x) │ Claude Sonnet 4 (Medium)';
  assert.equal(extractStatusBarWorkspace(noDailyLeft), 'my-awesome-app');
  assert.deepEqual(extractStatusBarModel(noDailyLeft), {
    model: 'Claude Sonnet 4',
    thinkingLevel: 'Medium'
  });

  const reordered = 'Gemini Neon (High) │ agy-babysitter (main) │ Context: 12%';
  assert.equal(extractStatusBarWorkspace(reordered), 'agy-babysitter');
  assert.deepEqual(extractStatusBarModel(reordered), {
    model: 'Gemini Neon',
    thinkingLevel: 'High'
  });

  const capturedWide = buildCapturedFromRaw(noDailyLeft, { width: 100, height: 24 });
  assert.equal(extractStatusBarWorkspace(capturedWide), 'my-awesome-app');
});

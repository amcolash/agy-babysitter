import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildCapturedFromRaw } from '../src/tui/capture.js';
import { detectRegions } from '../src/tui/regions.js';
import {
  classifyScreen,
  isInputBoxEmpty,
  hasCommandInInput,
  hasActivePromptAtBottom,
  isQuotaOverlayOpen,
  isModelOverlayOpen,
  isResumeOverlayOpen,
  isTasksOverlayOpen,
  isTaskOutputOverlayOpen,
  isAgentsOverlayOpen,
  isArtifactsOverlayOpen
} from '../src/tuiParser.js';
import { isPaneAwaitingConfirmation, parsePanePrompt } from '../src/sessionMonitor.js';

const DESKTOP_DIV = '─'.repeat(100);
const MOBILE_DIV = '─'.repeat(46);
const DESKTOP_STATUS = 'Context: 18% │ Daily Left ●●●●●●●  91.20% │ agy-babysitter (main) │ Gemini Helium (Medium)';
const MOBILE_STATUS = 'Context: 18% │ Daily Left ●●●●●●●  91.20% │ ag';

const SLASH_COMMANDS = [
  { cmd: '/clear', desc: 'Clear conversation and start a new one' },
  { cmd: '/compact', desc: 'Compact conversation history to save context' },
  { cmd: '/agents', desc: 'List and manage available agents and subagents' },
  { cmd: '/artifact', desc: 'Browse and review conversation artifacts' },
  { cmd: '/model', desc: 'Switch active model and thinking effort' },
  { cmd: '/resume', desc: 'Resume a previous conversation session' },
  { cmd: '/quota', desc: 'View account model usage and quota limits' },
  { cmd: '/tasks', desc: 'View and manage background tasks' }
];

const OVERLAY_CHECKERS = {
  overlay_quota: isQuotaOverlayOpen,
  overlay_model: isModelOverlayOpen,
  overlay_resume: isResumeOverlayOpen,
  overlay_tasks_list: isTasksOverlayOpen,
  overlay_task_output: isTaskOutputOverlayOpen,
  overlay_agents: isAgentsOverlayOpen,
  overlay_artifacts: isArtifactsOverlayOpen
};

function loadLive(id) {
  const raw = fs.readFileSync(`test/fixtures/tui/${id}.ansi`, 'utf-8');
  const meta = JSON.parse(fs.readFileSync(`test/fixtures/tui/${id}.meta.json`, 'utf-8')).pane;
  return buildCapturedFromRaw(raw, meta);
}

function buildDropdownPane({ cmd, desc, width, chatLines = [] }) {
  const div = width < 70 ? MOBILE_DIV : DESKTOP_DIV;
  const status = width < 70 ? MOBILE_STATUS : DESKTOP_STATUS;
  const dropdownLine = `> ${cmd}  ${desc}`;
  const wrappedDropdown =
    width < 70 && dropdownLine.length > width
      ? [dropdownLine.slice(0, width), dropdownLine.slice(width)]
      : [dropdownLine];

  const lines = [
    ...chatLines,
    '',
    div,
    `> ${cmd}`,
    div,
    ...wrappedDropdown,
    '',
    '  ↑/↓ Navigate · enter Select · tab Complete',
    status
  ];
  return buildCapturedFromRaw(lines.join('\n'), { width, height: 36, command: 'agy', inMode: false });
}

test('all slash-command autocomplete dropdowns never trigger overlays or permission prompts (desktop & mobile)', () => {
  const pollutedChat = [
    'Summary of changes:',
    '  1. Yes — updated Models & Quota parser',
    '  2. No — skipped Background Tasks rewrite',
    'Do you want to proceed with Select Model or Resume Conversation?',
    'Available Agents and Artifacts are ready. [y/n]'
  ];

  for (const { cmd, desc } of SLASH_COMMANDS) {
    for (const width of [120, 46]) {
      const captured = buildDropdownPane({ cmd, desc, width, chatLines: pollutedChat });
      const cls = classifyScreen(captured);

      assert.equal(
        cls.state.startsWith('overlay_'),
        false,
        `${cmd} dropdown at ${width}col must not classify as overlay (got ${cls.state}: ${cls.reasons.join(', ')})`
      );
      assert.notEqual(
        cls.state,
        'permission_prompt',
        `${cmd} dropdown at ${width}col must not classify as permission_prompt`
      );
      assert.equal(
        isPaneAwaitingConfirmation(captured.raw),
        false,
        `${cmd} dropdown at ${width}col must not trigger awaitingConfirmation`
      );
      assert.equal(
        parsePanePrompt(captured.raw),
        null,
        `${cmd} dropdown at ${width}col must not produce a parsed permission prompt`
      );

      for (const [state, checker] of Object.entries(OVERLAY_CHECKERS)) {
        assert.equal(checker(captured), false, `${cmd} dropdown at ${width}col must return false for ${state}`);
      }

      assert.equal(isInputBoxEmpty(captured), false, `${cmd} typed in input box must not be empty`);

      const regions = detectRegions(captured);
      assert.ok(regions.inputBox, `${cmd} dropdown at ${width}col should detect inputBox`);
      const boxText = regions.inputBox.lines.join('\n');
      assert.equal(hasCommandInInput(boxText, cmd), true, `expected ${cmd} in inputBox`);
      assert.equal(hasCommandInInput(boxText, `${cmd}extra`), false, `should not match ${cmd}extra in inputBox`);
    }
  }
});

test('hasCommandInInput respects word boundaries and slash escaping', () => {
  assert.equal(hasCommandInInput('> /clear', '/clear'), true);
  assert.equal(hasCommandInInput('> /clearall', '/clear'), false);
  assert.equal(hasCommandInInput('> /compact', '/compact'), true);
  assert.equal(hasCommandInInput('> /compacting', '/compact'), false);
  assert.equal(hasCommandInInput('> /artifact', '/artifact'), true);
  assert.equal(hasCommandInInput('> /artifacts', '/artifact'), false);
  assert.equal(hasCommandInInput('  Ran /clear earlier\n> ', '/clear'), false);
});

test('idle prompt stays idle even when chat history contains verbatim overlay and permission text', () => {
  const noisyIdleScreens = [
    [
      'Models & Quota',
      'GEMINI MODELS',
      '85.4% remaining',
      'Esc to close'
    ],
    [
      'Select Model',
      '1. Gemini 2.5 Pro',
      '2. Gemini 2.5 Flash',
      '↑/↓ Navigate · Enter Select · Esc back'
    ],
    [
      'Background Tasks',
      '1. npm run dev',
      '2. npm test',
      '↑/↓ Navigate · K Kill · Esc to close'
    ],
    [
      'Available Agents',
      '1. research',
      '2. coder',
      'enter Select / Toggle · esc Go Back'
    ],
    [
      'Artifacts',
      'plan.md',
      'p preview · ctrl+g open in editor'
    ],
    [
      'Requesting permission to run command',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
      '↑/↓ Navigate · Enter Select'
    ]
  ];

  for (const chatLines of noisyIdleScreens) {
    const pane = [...chatLines, '', DESKTOP_DIV, '> ', DESKTOP_DIV, DESKTOP_STATUS].join('\n');
    const captured = buildCapturedFromRaw(pane, { width: 120, height: 36, command: 'agy', inMode: false });
    assert.equal(classifyScreen(captured).state, 'idle_prompt');
    assert.equal(hasActivePromptAtBottom(captured), true);
    assert.equal(isPaneAwaitingConfirmation(captured.raw), false);
    assert.equal(parsePanePrompt(captured.raw), null);
  }
});

test('real permission prompt rendered below input box is still detected and parsed', () => {
  const pane = [
    'I will run the tests now.',
    '',
    DESKTOP_DIV,
    '> ',
    DESKTOP_DIV,
    'Requesting permission to run command:',
    'Run this command?',
    '  npm test',
    '> 1. Yes, allow once',
    '  2. No, cancel',
    '  3. Always allow npm test',
    '↑/↓ Navigate · Enter Select · Esc Cancel',
    DESKTOP_STATUS
  ].join('\n');

  const captured = buildCapturedFromRaw(pane, { width: 120, height: 36, command: 'agy', inMode: false });
  assert.equal(isPaneAwaitingConfirmation(captured.raw), true);
  const parsed = parsePanePrompt(captured.raw);
  assert.ok(parsed);
  assert.equal(parsed.options.length, 3);
  assert.equal(parsed.options[0].selected, true);
  assert.equal(parsed.options[0].variant, 'approve');
  assert.equal(parsed.options[1].variant, 'deny');
  assert.equal(parsed.options[2].variant, 'always');
});

test('cross-overlay mutual exclusivity matrix across live 1.6.4 fixtures and all command screens', () => {
  const cases = [
    { name: 'idle desktop', expected: 'idle_prompt', cap: loadLive('idle/live-1.6.4-desktop-120x36') },
    { name: 'idle mobile', expected: 'idle_prompt', cap: loadLive('idle/live-1.6.4-mobile-46x28') },
    { name: 'quota desktop', expected: 'overlay_quota', cap: loadLive('quota/live-1.6.4-desktop-120x36') },
    { name: 'quota mobile', expected: 'overlay_quota', cap: loadLive('quota/live-1.6.4-mobile-46x28') },
    { name: 'model desktop', expected: 'overlay_model', cap: loadLive('model/live-1.6.4-desktop-120x36') },
    { name: 'model mobile', expected: 'overlay_model', cap: loadLive('model/live-1.6.4-mobile-46x28') },
    { name: 'resume desktop', expected: 'overlay_resume', cap: loadLive('resume/live-1.6.4-desktop-120x36') },
    { name: 'resume mobile', expected: 'overlay_resume', cap: loadLive('resume/live-1.6.4-mobile-46x28') },
    { name: 'tasks desktop', expected: 'overlay_tasks_list', cap: loadLive('tasks/live-1.6.4-desktop-120x36') },
    { name: 'tasks mobile', expected: 'overlay_tasks_list', cap: loadLive('tasks/live-1.6.4-mobile-46x28') },
    { name: 'agents desktop (live)', expected: 'overlay_agents', cap: loadLive('agents/live-1.6.4-desktop-120x36') },
    { name: 'agents mobile (live)', expected: 'overlay_agents', cap: loadLive('agents/live-1.6.4-mobile-46x28') },
    { name: 'artifacts desktop (live)', expected: 'overlay_artifacts', cap: loadLive('artifacts/live-1.6.4-desktop-120x36') },
    { name: 'artifacts mobile (live)', expected: 'overlay_artifacts', cap: loadLive('artifacts/live-1.6.4-mobile-46x28') },
    {
      name: 'agents below input',
      expected: 'overlay_agents',
      cap: buildCapturedFromRaw(
        [
          DESKTOP_DIV,
          '> ',
          DESKTOP_DIV,
          'Available Agents',
          '  research    Read-only codebase explorer',
          '  enter Select / Toggle · esc Go Back',
          DESKTOP_STATUS
        ].join('\n'),
        { width: 120, height: 36, command: 'agy', inMode: false }
      )
    },
    {
      name: 'artifacts below input',
      expected: 'overlay_artifacts',
      cap: buildCapturedFromRaw(
        [
          DESKTOP_DIV,
          '> ',
          DESKTOP_DIV,
          'Artifacts (1)',
          '  plan.md',
          '  p preview · ctrl+g open in editor · esc Go Back',
          DESKTOP_STATUS
        ].join('\n'),
        { width: 120, height: 36, command: 'agy', inMode: false }
      )
    },
    {
      name: 'task output below input',
      expected: 'overlay_task_output',
      cap: buildCapturedFromRaw(
        [
          DESKTOP_DIV,
          '> ',
          DESKTOP_DIV,
          'Server ready on :3000',
          '↑/↓ scroll · pgup/pgdown page · esc back (1-10 of 42 lines)',
          DESKTOP_STATUS
        ].join('\n'),
        { width: 120, height: 36, command: 'agy', inMode: false }
      )
    }
  ];

  for (const { name, expected, cap } of cases) {
    assert.equal(classifyScreen(cap).state, expected, `${name}: classifier mismatch`);
    assert.equal(isPaneAwaitingConfirmation(cap.raw), false, `${name}: must not trigger permission prompt`);
    for (const [state, checker] of Object.entries(OVERLAY_CHECKERS)) {
      assert.equal(
        checker(cap),
        state === expected,
        `${name}: ${state} checker returned unexpected ${!checker(cap) ? 'false' : 'true'}`
      );
    }
  }
});

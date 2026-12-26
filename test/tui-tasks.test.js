import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './helpers/fixtures.js';
import { buildCapturedFromRaw } from '../src/tui/capture.js';
import {
  parseTasksPane,
  parseTaskOutputPane,
  classifyTaskStatus
} from '../src/tui/tasksParser.js';

test('parseTasksPane matches existing tasks/desktop-list fixture', () => {
  const { captured, expected } = loadFixture('tasks/desktop-list');
  const result = parseTasksPane(captured);

  assert.equal(result.isOpen, true);
  assert.equal(result.selectedIndex, expected.tasks.selectedIndex);
  assert.equal(result.emptyMessage, expected.tasks.emptyMessage);
  assert.equal(result.tasks.length, expected.tasks.tasks.length);

  for (let i = 0; i < expected.tasks.tasks.length; i++) {
    const exp = expected.tasks.tasks[i];
    const got = result.tasks[i];
    assert.equal(got.index, exp.index);
    assert.equal(got.status, exp.status);
    assert.equal(got.elapsed, exp.elapsed);
    assert.equal(got.selected, exp.selected);
  }
});

test('parseTaskOutputPane matches existing task-output/desktop-output fixture', () => {
  const { captured, expected } = loadFixture('task-output/desktop-output');
  const result = parseTaskOutputPane(captured);

  assert.equal(result.isOpen, true);
  assert.equal(result.rangeStart, expected.taskOutput.rangeStart);
  assert.equal(result.rangeEnd, expected.taskOutput.rangeEnd);
  assert.equal(result.totalLines, expected.taskOutput.totalLines);
  assert.equal(result.lines.length, expected.taskOutput.lineCount);
});

test('TUI-22: running task titled "Fix failed tests with error timeout" stays running', () => {
  assert.equal(classifyTaskStatus('⠋ Fix failed tests with error timeout'), 'running');
  assert.equal(classifyTaskStatus('• Fix failed tests with error timeout'), 'unknown');
  assert.equal(classifyTaskStatus('Fix failed tests with error timeout'), 'unknown');
  assert.equal(classifyTaskStatus('✓ Fix failed tests with error timeout'), 'completed');
  assert.equal(classifyTaskStatus('✗ Build succeeded in 5s'), 'failed');

  // Dedicated trailing/bracketed/parenthesized/dash status tokens
  assert.equal(classifyTaskStatus('npm run test  [stalled]'), 'stalled');
  assert.equal(classifyTaskStatus('npm run build (failed)'), 'failed');
  assert.equal(classifyTaskStatus('npm run lint — done'), 'completed');
  assert.equal(classifyTaskStatus('⠋ long running task  stalled  2m'), 'stalled');
  assert.equal(classifyTaskStatus('npm run dev  running  14s'), 'running');

  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Background Tasks                                                             │',
    '│                                                                              │',
    '│ > ⠋ Fix failed tests with error timeout                                      │',
    '│   ✓ Deploy pipeline without error                                            │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · K to kill · Esc to close                       │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 18% │ agy-babysitter (main)'
  ].join('\n');

  // Accepts raw string directly as well as captured object
  const parsed = parseTasksPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].status, 'running');
  assert.equal(parsed.tasks[0].selected, true);
  assert.equal(parsed.tasks[1].status, 'completed');
  assert.equal(parsed.tasks[1].selected, false);
});

test('TUI-22: wrapped continuation line containing "10s" and "error" attaches to previous task details', () => {
  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Background Tasks                                                             │',
    '│                                                                              │',
    '│ > ⠋ npm run test --watch  running  14s                                       │',
    '│     retrying after 10s due to transient error in worker                      │',
    '│   still waiting 10s after error response                                     │',
    '│   ✓ git status  completed  2s                                                │',
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · K to kill · Esc to close                       │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 18% │ agy-babysitter (main)'
  ].join('\n');

  const parsed = parseTasksPane(buildCapturedFromRaw(raw, { width: 80, height: 24 }));
  assert.equal(parsed.tasks.length, 2, 'Should not spawn phantom tasks for continuation lines');
  assert.equal(parsed.tasks[0].status, 'running');
  assert.deepEqual(parsed.tasks[0].details, [
    'retrying after 10s due to transient error in worker',
    'still waiting 10s after error response'
  ]);
  assert.equal(parsed.tasks[1].status, 'completed');
  assert.equal(parsed.tasks[1].elapsed, '2s');
});

test('TUI-22: inline colored badge on an unselected row does not steal selectedIndex', () => {
  // First row has only a short inline colored badge [RUN] (unselected).
  // Second row has a full-row inverse highlight (selected).
  const row0 = '│   \x1b[44m[RUN]\x1b[0m ⠋ npm run dev --port 3000  running  12s                          │';
  const row1 = '│ \x1b[7m  ✓ npm run build  completed  3s                                             \x1b[0m │';

  const raw = [
    '╭──────────────────────────────────────────────────────────────────────────────╮',
    '│ Background Tasks                                                             │',
    '│                                                                              │',
    row0,
    row1,
    '│                                                                              │',
    '│ ↑/↓ Navigate · Enter Select · K to kill · Esc to close                       │',
    '╰──────────────────────────────────────────────────────────────────────────────╯',
    'Context: 18% │ agy-babysitter (main)'
  ].join('\n');

  const parsed = parseTasksPane(buildCapturedFromRaw(raw, { width: 80, height: 24 }));
  assert.equal(parsed.tasks.length, 2);
  assert.equal(parsed.tasks[0].selected, false, 'Inline colored badge must not mark row as selected');
  assert.equal(parsed.tasks[1].selected, true, 'Full-row highlight must mark row as selected');
  assert.equal(parsed.selectedIndex, 1);
});

test('TUI-23: output containing dashed and equals separators is not truncated', () => {
  const outputLines = [
    '============================= test session starts ==============================',
    'collected 2 items',
    '--------------------------------------------------------------------------------',
    'test_alpha PASSED',
    'test_beta PASSED',
    '================================ 2 passed in 0.12s =============================',
    '----------------',
    '================',
    'done'
  ];
  const raw = [
    ...outputLines,
    '',
    `(1–${outputLines.length} of ${outputLines.length} lines)`,
    '↑/↓ scroll | pgup/pgdown page | esc back',
    'Context: 20% │ agy-babysitter (main)'
  ].join('\n');

  const parsed = parseTaskOutputPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.rangeStart, 1);
  assert.equal(parsed.rangeEnd, outputLines.length);
  assert.equal(parsed.totalLines, outputLines.length);
  assert.deepEqual(parsed.lines, outputLines);
});

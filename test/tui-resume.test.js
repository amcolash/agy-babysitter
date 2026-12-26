import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture, assertSubset } from './helpers/fixtures.js';
import {
  parseResumePane,
  findResumeSessionIndex,
  isValidAutoRenameDir
} from '../src/tui/resumeParser.js';

test('parseResumePane parses desktop-paginated fixture accurately', () => {
  const { captured, expected } = loadFixture('resume/desktop-paginated');
  const parsed = parseResumePane(captured);

  assert.equal(parsed.isOpen, true);
  assertSubset(parsed, expected.resume, 'resume/desktop-paginated');
  assert.equal(typeof parsed.plain, 'string');
  assert.equal(typeof parsed.raw, 'string');

  // Also accepts a raw string directly
  const parsedFromRaw = parseResumePane(captured.raw);
  assert.equal(parsedFromRaw.isOpen, true);
  assertSubset(parsedFromRaw, expected.resume, 'resume/desktop-paginated (raw string)');
});

test('parseResumePane preserves double spaces in title without polluting workspace', () => {
  const raw = [
    'Resume Conversation',
    '',
    '  Fix  double space bug      agy-babysitter     18 steps        3m ago',
    '  Fix  double space bug      12 steps        9m ago',
    '',
    '[1-2 of 2 items]',
    'Keyboard: enter Select · esc Go back',
    'Context: 12% │ agy-babysitter (main) │ Gemini Neon (High)'
  ].join('\n');

  const parsed = parseResumePane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.sessions.length, 2);

  assert.equal(parsed.sessions[0].title, 'Fix  double space bug');
  assert.equal(parsed.sessions[0].workspace, 'agy-babysitter');
  assert.equal(parsed.sessions[0].cwd, 'agy-babysitter');
  assert.equal(parsed.sessions[0].steps, '18 steps');
  assert.equal(parsed.sessions[0].timestamp, '3m ago');

  assert.equal(parsed.sessions[1].title, 'Fix  double space bug');
  assert.equal(parsed.sessions[1].workspace, '');
  assert.equal(parsed.sessions[1].steps, '12 steps');
  assert.equal(parsed.sessions[1].timestamp, '9m ago');
});

test('parseResumePane parses absolute dates and does not abort upward scan on wrapped/blank lines', () => {
  const raw = [
    'Resume Conversation',
    '',
    '  Earlier ISO date row      core-api     55 steps        2026-12-20',
    '    wrapped continuation detail that should not abort scan',
    '',
    '  Recent short date row      agy-babysitter     7 steps        Dec 20',
    '  Current relative row      drag-race     10 steps        5m ago',
    '',
    '[1-3 of 3 items]',
    'Keyboard: enter Select · esc Go back',
    'Context: 10% │ agy-babysitter (main) │ Gemini Neon (High)'
  ].join('\n');

  const parsed = parseResumePane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.sessions.length, 3);

  assert.equal(parsed.sessions[0].title, 'Earlier ISO date row');
  assert.equal(parsed.sessions[0].workspace, 'core-api');
  assert.equal(parsed.sessions[0].steps, '55 steps');
  assert.equal(parsed.sessions[0].timestamp, '2026-12-20');

  assert.equal(parsed.sessions[1].title, 'Recent short date row');
  assert.equal(parsed.sessions[1].workspace, 'agy-babysitter');
  assert.equal(parsed.sessions[1].steps, '7 steps');
  assert.equal(parsed.sessions[1].timestamp, 'Dec 20');

  assert.equal(parsed.sessions[2].title, 'Current relative row');
  assert.equal(parsed.sessions[2].workspace, 'drag-race');
  assert.equal(parsed.sessions[2].steps, '10 steps');
  assert.equal(parsed.sessions[2].timestamp, '5m ago');
});

test('parseResumePane handles narrow single-space separated row', () => {
  const raw = [
    'Resume Conversation',
    '> Fix login 4 steps 14:30',
    '[1-1 of 1 items]',
    'Keyboard: enter Select · esc Go back'
  ].join('\n');

  const parsed = parseResumePane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.sessions.length, 1);
  assert.equal(parsed.selectedIndex, 0);
  assert.equal(parsed.sessions[0].title, 'Fix login');
  assert.equal(parsed.sessions[0].steps, '4 steps');
  assert.equal(parsed.sessions[0].timestamp, '14:30');
});

test('findResumeSessionIndex disambiguates identical truncated titles using workspace and timestamp', () => {
  const sessions = [
    {
      index: 0,
      title: 'Harden TUI parsing…',
      workspace: 'agy-babysitter',
      cwd: 'agy-babysitter',
      timestamp: '5m ago'
    },
    {
      index: 1,
      title: 'Harden TUI parsing…',
      workspace: 'other-repo',
      cwd: 'other-repo',
      timestamp: '2d ago'
    },
    {
      index: 2,
      title: 'Harden TUI parsing…',
      workspace: 'other-repo',
      cwd: 'other-repo',
      timestamp: '10m ago'
    }
  ];

  assert.equal(
    findResumeSessionIndex(sessions, {
      expectedTitle: 'Harden TUI parsing…',
      expectedCwd: '/home/amcolash/Github/other-repo',
      expectedTimestamp: '10m ago',
      requestedIndex: 0
    }),
    2
  );

  assert.equal(
    findResumeSessionIndex(sessions, {
      expectedTitle: 'Harden TUI parsing…',
      expectedCwd: 'other-repo',
      requestedIndex: 0
    }),
    1
  );

  assert.equal(
    findResumeSessionIndex(sessions, {
      expectedTitle: 'Nonexistent title',
      requestedIndex: 1
    }),
    1
  );

  assert.equal(
    findResumeSessionIndex(sessions, {
      expectedTitle: 'Nonexistent title',
      requestedIndex: 99
    }),
    -1
  );
});

test('isValidAutoRenameDir accepts valid basenames and rejects invalid fragments', () => {
  assert.equal(isValidAutoRenameDir('agy-babysitter'), true);
  assert.equal(isValidAutoRenameDir('Fix bug'), false);
  assert.equal(isValidAutoRenameDir('agy-babysitt…'), false);
  assert.equal(isValidAutoRenameDir('agy-babysitt...'), false);
  assert.equal(isValidAutoRenameDir(''), false);
  assert.equal(isValidAutoRenameDir('a/b'), false);
  assert.equal(isValidAutoRenameDir('..'), false);
  assert.equal(isValidAutoRenameDir(null), false);
});

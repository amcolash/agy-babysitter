import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFixture } from './helpers/fixtures.js';
import { parseQuotaPane } from '../src/tui/quotaParser.js';

test('parseQuotaPane matches quota/desktop-standard fixture', () => {
  const { captured, expected } = loadFixture('quota/desktop-standard');
  const result = parseQuotaPane(captured);

  assert.equal(result.isOpen, true);
  assert.equal(result.account, expected.quota.account);
  assert.equal(result.usedFallback, undefined);
  assert.equal(result.items.length, expected.quota.items.length);

  for (let i = 0; i < expected.quota.items.length; i++) {
    const actual = result.items[i];
    const exp = expected.quota.items[i];
    assert.equal(actual.label, exp.label);
    assert.equal(actual.group, exp.group);
    assert.equal(actual.groupModels, exp.groupModels);
    assert.equal(actual.percentage, exp.percentage);
    assert.equal(actual.isUsed, exp.isUsed);
    assert.equal(actual.resetText, exp.resetText);
  }
});

test('parseQuotaPane accepts a raw ANSI string directly', () => {
  const { captured, expected } = loadFixture('quota/desktop-standard');
  const result = parseQuotaPane(captured.raw);

  assert.equal(result.isOpen, true);
  assert.equal(result.account, expected.quota.account);
  assert.equal(result.items.length, expected.quota.items.length);
  assert.equal(result.items[0].percentage, expected.quota.items[0].percentage);
});

test('parseQuotaPane ignores prose sentences containing "models" as group headers', () => {
  const raw = [
    '╭────────────────────────────────────────────────────────────────╮',
    '│ Models & Quota                                                 │',
    '│ GEMINI MODELS                                                  │',
    '│   These models share a weekly quota.                           │',
    '│   Weekly Limit Remaining                                       │',
    '│     [██████████░░░░░░░░░░] 50.00%                              │',
    '│     Refreshes in 2d 4h                                         │',
    '│                                                                │',
    '│ Esc to close                                                   │',
    '╰────────────────────────────────────────────────────────────────╯'
  ].join('\n');

  const result = parseQuotaPane(raw);

  assert.equal(result.isOpen, true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].group, 'GEMINI MODELS');
  assert.equal(result.items[0].label, 'Weekly Limit Remaining');
  assert.equal(result.items[0].percentage, 50);
  assert.equal(result.items[0].isUsed, false);
});

test('parseQuotaPane joins wrapped multi-line "Models within this group:" without corrupting pendingLabel', () => {
  const raw = [
    '╭────────────────────────────────────────────────────────────────╮',
    '│ Models & Quota                                                 │',
    '│ CLAUDE AND GPT MODELS                                          │',
    '│   Models within this group: Claude Sonnet, Claude Opus,        │',
    '│     GPT-4o, GPT-4.1                                            │',
    '│   Weekly Limit Remaining                                       │',
    '│     [██████████████░░░░░░] 70.50%                              │',
    '│     Refreshes in 5d 1h                                         │',
    '│                                                                │',
    '│ Esc to close                                                   │',
    '╰────────────────────────────────────────────────────────────────╯'
  ].join('\n');

  const result = parseQuotaPane(raw);

  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].group, 'CLAUDE AND GPT MODELS');
  assert.equal(
    result.items[0].groupModels,
    'Claude Sonnet, Claude Opus, GPT-4o, GPT-4.1'
  );
  assert.equal(result.items[0].label, 'Weekly Limit Remaining');
  assert.equal(result.items[0].percentage, 70.5);
});

test('parseQuotaPane does not let notes, warnings, disclaimers, or URLs overwrite pendingLabel', () => {
  const raw = [
    '╭────────────────────────────────────────────────────────────────╮',
    '│ Models & Quota                                                 │',
    '│ 3P MODELS                                                      │',
    '│   Weekly Limit Remaining                                       │',
    '│   Note: Shared across workspace members.                       │',
    '│   Warning: Subject to rate limits.                             │',
    '│   See https://example.com/quota for details                    │',
    '│     [████████░░░░░░░░░░░░] 40.00%                              │',
    '│                                                                │',
    '│ Esc to close                                                   │',
    '╰────────────────────────────────────────────────────────────────╯'
  ].join('\n');

  const result = parseQuotaPane(raw);

  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].group, '3P MODELS');
  assert.equal(result.items[0].label, 'Weekly Limit Remaining');
  assert.equal(result.items[0].percentage, 40);
});

test('parseQuotaPane classifies used/consumed as isUsed: true and available/remaining/left as isUsed: false', () => {
  const raw = [
    '╭────────────────────────────────────────────────────────────────╮',
    '│ Models & Quota                                                 │',
    '│ GEMINI MODELS                                                  │',
    '│   Weekly Quota Used                                            │',
    '│     [████░░░░░░░░░░░░░░░░] 20%                                 │',
    '│   Monthly Quota Consumed                                       │',
    '│     [██████░░░░░░░░░░░░░░] 30% consumed                        │',
    '│   Daily Quota Available                                        │',
    '│     [████████████████░░░░] 80% available                       │',
    '│   5-Hour Limit Remaining                                       │',
    '│     [██████████████░░░░░░] 70% remaining                       │',
    '│   Burst Quota Left                                             │',
    '│     [██████████░░░░░░░░░░] 50% left                            │',
    '│                                                                │',
    '│ Esc to close                                                   │',
    '╰────────────────────────────────────────────────────────────────╯'
  ].join('\n');

  const result = parseQuotaPane(raw);

  assert.equal(result.items.length, 5);
  assert.equal(result.items[0].isUsed, true);
  assert.equal(result.items[1].isUsed, true);
  assert.equal(result.items[2].isUsed, false);
  assert.equal(result.items[3].isUsed, false);
  assert.equal(result.items[4].isUsed, false);
});

test('parseQuotaPane synthesizes fallback items with usedFallback: true when pane has 0 parseable bars', () => {
  const raw = [
    '╭────────────────────────────────────────────────────────────────╮',
    '│ Models & Quota                                                 │',
    '│ Loading quota information...                                   │',
    '│ Esc to close                                                   │',
    '╰────────────────────────────────────────────────────────────────╯'
  ].join('\n');

  const fallbackQuota = {
    model: 'Gemini Neon',
    pool: 'gemini-flash',
    quota5h: {
      usedPercentage: 10.22,
      remainingFraction: 0.8978,
      resetTime: '2026-12-27T00:00:00.000Z',
      resetRelative: 'in 2h 30m'
    },
    quota7d: {
      usedPercentage: 37.4,
      remainingFraction: 0.626,
      resetTime: '2026-12-30T00:00:00.000Z',
      resetRelative: 'in 3d 2h'
    }
  };

  const result = parseQuotaPane(raw, { fallbackQuota });

  assert.equal(result.isOpen, true);
  assert.equal(result.usedFallback, true);
  assert.equal(result.items.length, 2);

  assert.equal(result.items[0].label, 'Weekly Limit Remaining');
  assert.equal(result.items[0].group, 'GEMINI MODELS');
  assert.equal(result.items[0].groupModels, 'Gemini Neon');
  assert.equal(result.items[0].percentage, 62.6);
  assert.equal(result.items[0].isUsed, false);
  assert.equal(result.items[0].resetText, 'Refreshes in 3d 2h');

  assert.equal(result.items[1].label, '5-Hour Limit Remaining');
  assert.equal(result.items[1].group, 'GEMINI MODELS');
  assert.equal(result.items[1].percentage, 89.78);
  assert.equal(result.items[1].isUsed, false);
  assert.equal(result.items[1].resetText, 'Refreshes in 2h 30m');
});

test('parseQuotaPane does not set usedFallback when fallbackQuota is null', () => {
  const raw = '╭────────────────────╮\n│ Models & Quota     │\n│ Esc to close       │\n╰────────────────────╯';
  const result = parseQuotaPane(raw, { fallbackQuota: null });

  assert.equal(result.items.length, 0);
  assert.equal(result.usedFallback, undefined);
});

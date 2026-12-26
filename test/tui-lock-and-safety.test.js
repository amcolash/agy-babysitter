import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { withSessionLock, getActiveSessionLockCount } from '../src/tui/sessionLock.js';
import {
  recordTuiDrift,
  getRecentTuiDriftEvents,
  clearTuiDriftEvents
} from '../src/tui/drift.js';
import {
  isCommandPendingInInput,
  getResumePageSignature,
  shouldFallbackResumePage
} from '../src/routes/tui.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('withSessionLock', () => {
  it('serializes concurrent operations on the same session', async () => {
    const events = [];

    const p1 = withSessionLock('my-session', async () => {
      events.push('1:start');
      await sleep(40);
      events.push('1:end');
      return 'first';
    });

    const p2 = withSessionLock('my-session', async () => {
      events.push('2:start');
      await sleep(10);
      events.push('2:end');
      return 'second';
    });

    const results = await Promise.all([p1, p2]);
    assert.deepEqual(results, ['first', 'second']);
    assert.deepEqual(events, ['1:start', '1:end', '2:start', '2:end']);
    assert.equal(getActiveSessionLockCount(), 0);
  });

  it('runs operations for different sessions concurrently', async () => {
    let active = 0;
    let maxActive = 0;

    const run = (session) =>
      withSessionLock(session, async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await sleep(30);
        active--;
        return session;
      });

    const results = await Promise.all([run('alpha'), run('beta')]);
    assert.deepEqual(results, ['alpha', 'beta']);
    assert.equal(maxActive, 2);
    assert.equal(getActiveSessionLockCount(), 0);
  });

  it('releases the lock when the callback throws or rejects', async () => {
    await assert.rejects(
      () =>
        withSessionLock('err-session', async () => {
          throw new Error('boom');
        }),
      /boom/
    );

    const next = await withSessionLock('err-session', async () => 'recovered');
    assert.equal(next, 'recovered');
    assert.equal(getActiveSessionLockCount(), 0);
  });

  it('times out a stuck operation and releases the lock for subsequent callers', async () => {
    const stuck = withSessionLock(
      'timeout-session',
      async () => {
        await sleep(200);
        return 'late';
      },
      { timeoutMs: 30 }
    );

    const queued = withSessionLock('timeout-session', async () => 'after-timeout', {
      timeoutMs: 500
    });

    await assert.rejects(() => stuck, (err) => {
      assert.equal(err.code, 'SESSION_LOCK_TIMEOUT');
      return true;
    });

    assert.equal(await queued, 'after-timeout');
    assert.equal(getActiveSessionLockCount(), 0);
  });

  it('supports numeric timeoutMs shorthand', async () => {
    await assert.rejects(
      () =>
        withSessionLock(
          'numeric-timeout',
          async () => {
            await sleep(150);
          },
          25
        ),
      (err) => err.code === 'SESSION_LOCK_TIMEOUT'
    );
    assert.equal(getActiveSessionLockCount(), 0);
  });
});

describe('recordTuiDrift', () => {
  beforeEach(() => {
    clearTuiDriftEvents();
  });

  it('throttles duplicate (session, kind, reason) events within cooldown', () => {
    const base = 1_700_000_000_000;
    const first = recordTuiDrift(
      'tasks',
      'selection_alignment_failed',
      { session: 's1', targetIndex: 2 },
      { now: base, cooldownMs: 30_000 }
    );
    const second = recordTuiDrift(
      'tasks',
      'selection_alignment_failed',
      { session: 's1', targetIndex: 3 },
      { now: base + 10_000, cooldownMs: 30_000 }
    );
    const third = recordTuiDrift(
      'tasks',
      'selection_alignment_failed',
      { session: 's1', targetIndex: 4 },
      { now: base + 31_000, cooldownMs: 30_000 }
    );

    assert.equal(first, true);
    assert.equal(second, false);
    assert.equal(third, true);

    const events = getRecentTuiDriftEvents('s1');
    assert.equal(events.length, 2);
    assert.equal(events[0].targetIndex, 2);
    assert.equal(events[1].targetIndex, 4);
  });

  it('filters events by session name', () => {
    recordTuiDrift('quota', 'empty_overlay_items', { session: 's1' }, { now: 1000 });
    recordTuiDrift('model', 'empty_overlay_items', { session: 's2' }, { now: 1000 });

    assert.equal(getRecentTuiDriftEvents().length, 2);
    assert.equal(getRecentTuiDriftEvents('s1').length, 1);
    assert.equal(getRecentTuiDriftEvents('s1')[0].kind, 'quota');
    assert.equal(getRecentTuiDriftEvents('s2').length, 1);
    assert.equal(getRecentTuiDriftEvents('s2')[0].kind, 'model');
    assert.equal(getRecentTuiDriftEvents('s3').length, 0);
  });

  it('keeps a bounded ring buffer of the last 50 events', () => {
    for (let i = 0; i < 65; i++) {
      recordTuiDrift('resume', `reason_${i}`, { session: 'ring' }, { now: 1000 + i });
    }
    const events = getRecentTuiDriftEvents('ring');
    assert.equal(events.length, 50);
    assert.equal(events[0].reason, 'reason_15');
    assert.equal(events[49].reason, 'reason_64');
  });
});

describe('isCommandPendingInInput', () => {
  const rule = '─'.repeat(60);

  it('ignores slash commands in scrollback when inputBox region is present and empty', () => {
    const plainLines = [
      'User asked earlier:',
      '> /quota',
      'Assistant showed quota info.',
      rule,
      '> ',
      rule,
      'Context: 12% | Quota 5h: 88% left'
    ];
    const captured = {
      plainLines,
      plain: plainLines.join('\n'),
      meta: { width: 60 }
    };

    assert.equal(isCommandPendingInInput(captured, '/quota'), false);
  });

  it('detects slash command inside the inputBox region', () => {
    const plainLines = [
      'Assistant ready.',
      rule,
      '> /tasks',
      rule,
      'Context: 12% | Quota 5h: 88% left'
    ];
    const captured = {
      plainLines,
      plain: plainLines.join('\n'),
      meta: { width: 60 }
    };

    assert.equal(isCommandPendingInInput(captured, '/tasks'), true);
    assert.equal(isCommandPendingInInput(captured, '/quota'), false);
  });

  it('falls back to trailing pane check when no inputBox region exists', () => {
    const plainLines = ['Some output', '> /model'];
    const captured = {
      plainLines,
      plain: plainLines.join('\n'),
      meta: { width: 60 }
    };

    assert.equal(isCommandPendingInInput(captured, '/model'), true);
  });
});

describe('shouldFallbackResumePage', () => {
  it('returns null signature when pageInfo bounds are missing', () => {
    assert.equal(getResumePageSignature({}), null);
    assert.equal(getResumePageSignature({ pageInfo: { start: undefined, end: undefined } }), null);
    assert.equal(getResumePageSignature({ pageInfo: { start: 1, end: 10 } }), '1-10');
  });

  it('does not treat missing pageInfo ("undefined-undefined") as unchanged when no rows exist', () => {
    assert.equal(shouldFallbackResumePage({ sessions: [] }, { sessions: [] }), false);
    assert.equal(shouldFallbackResumePage({}, {}), false);
  });

  it('triggers fallback when pageInfo is present and unchanged', () => {
    const before = { pageInfo: { start: 1, end: 10 }, sessions: [{ title: 'A' }] };
    const after = { pageInfo: { start: 1, end: 10 }, sessions: [{ title: 'A' }] };
    assert.equal(shouldFallbackResumePage(before, after), true);
  });

  it('does not trigger fallback when pageInfo changed', () => {
    const before = { pageInfo: { start: 1, end: 10 }, sessions: [{ title: 'A' }] };
    const after = { pageInfo: { start: 11, end: 20 }, sessions: [{ title: 'B' }] };
    assert.equal(shouldFallbackResumePage(before, after), false);
  });

  it('falls back using row titles signature when pageInfo is missing', () => {
    const sameBefore = { sessions: [{ title: 'Alpha' }, { title: 'Beta' }] };
    const sameAfter = { sessions: [{ title: 'Alpha' }, { title: 'Beta' }] };
    const diffAfter = { sessions: [{ title: 'Gamma' }, { title: 'Delta' }] };

    assert.equal(shouldFallbackResumePage(sameBefore, sameAfter), true);
    assert.equal(shouldFallbackResumePage(sameBefore, diffAfter), false);
  });
});

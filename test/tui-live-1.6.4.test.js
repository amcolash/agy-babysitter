import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildCapturedFromRaw } from '../src/tui/capture.js';
import { classifyScreen } from '../src/tui/classifier.js';
import {
  parseQuotaPane,
  parseModelPane,
  parseResumePane,
  parseTasksPane,
  parseAgentsPane,
  parseArtifactsPane
} from '../src/tuiParser.js';

function loadLive(id) {
  const raw = fs.readFileSync(`test/fixtures/tui/${id}.ansi`, 'utf-8');
  const meta = JSON.parse(fs.readFileSync(`test/fixtures/tui/${id}.meta.json`, 'utf-8')).pane;
  return buildCapturedFromRaw(raw, meta);
}

test('live agy 1.6.4 captures: idle prompt (desktop & mobile)', () => {
  assert.equal(classifyScreen(loadLive('idle/live-1.6.4-desktop-120x36')).state, 'idle_prompt');
  assert.equal(classifyScreen(loadLive('idle/live-1.6.4-mobile-46x28')).state, 'idle_prompt');
});

test('live agy 1.6.4 captures: /quota (desktop & mobile 46-col)', () => {
  const desk = loadLive('quota/live-1.6.4-desktop-120x36');
  assert.equal(classifyScreen(desk).state, 'overlay_quota');
  assert.equal(parseQuotaPane(desk).items.length, 4);

  const mob = loadLive('quota/live-1.6.4-mobile-46x28');
  assert.equal(classifyScreen(mob).state, 'overlay_quota');
  const mobParsed = parseQuotaPane(mob);
  assert.equal(mobParsed.items.length, 2);
  assert.equal(mobParsed.items[0].percentage, 93.43);
  assert.equal(mobParsed.items[1].percentage, 76.37);
});

test('live agy 1.6.4 captures: /model (desktop & mobile 46-col)', () => {
  for (const id of ['model/live-1.6.4-desktop-120x36', 'model/live-1.6.4-mobile-46x28']) {
    const cap = loadLive(id);
    assert.equal(classifyScreen(cap).state, 'overlay_model');
    const parsed = parseModelPane(cap);
    assert.equal(parsed.models.length, 7);
    assert.equal(parsed.activeThinkingLevel, 'Medium');
  }
});

test('live agy 1.6.4 captures: /resume (desktop & mobile 46-col)', () => {
  for (const id of ['resume/live-1.6.4-desktop-120x36', 'resume/live-1.6.4-mobile-46x28']) {
    const cap = loadLive(id);
    assert.equal(classifyScreen(cap).state, 'overlay_resume');
    const parsed = parseResumePane(cap);
    assert.equal(parsed.sessions.length, 10);
    assert.deepEqual(parsed.pageInfo, { start: 1, end: 10, total: 481 });
  }
});

test('live agy 1.6.4 captures: /tasks empty list (desktop & mobile 46-col)', () => {
  for (const id of ['tasks/live-1.6.4-desktop-120x36', 'tasks/live-1.6.4-mobile-46x28']) {
    const cap = loadLive(id);
    assert.equal(classifyScreen(cap).state, 'overlay_tasks_list');
    const parsed = parseTasksPane(cap);
    assert.ok(parsed.emptyMessage);
  }
});

test('live agy 1.6.4 captures: /agents (desktop & mobile 46-col)', () => {
  for (const id of ['agents/live-1.6.4-desktop-120x36', 'agents/live-1.6.4-mobile-46x28']) {
    const cap = loadLive(id);
    assert.equal(classifyScreen(cap).state, 'overlay_agents');
    const parsed = parseAgentsPane(cap);
    assert.equal(parsed.isOpen, true);
    assert.equal(parsed.agents.length, 1);
    assert.equal(parsed.selectedIndex, 0);
  }
});

test('live agy 1.6.4 captures: /artifact empty list (desktop & mobile 46-col)', () => {
  for (const id of ['artifacts/live-1.6.4-desktop-120x36', 'artifacts/live-1.6.4-mobile-46x28']) {
    const cap = loadLive(id);
    assert.equal(classifyScreen(cap).state, 'overlay_artifacts');
    const parsed = parseArtifactsPane(cap);
    assert.equal(parsed.isOpen, true);
    assert.equal(parsed.artifacts.length, 0);
    assert.ok(parsed.emptyMessage);
  }
});

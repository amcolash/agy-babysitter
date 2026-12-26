import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyScreen } from '../src/tui/classifier.js';
import {
  isAgentsOverlayOpen,
  isArtifactsOverlayOpen,
  parseAgentsPane,
  parseArtifactsPane
} from '../src/tuiParser.js';

const DESKTOP_DIV = '─'.repeat(100);
const MOBILE_DIV = '─'.repeat(46);

test('/agents desktop layout classifies as overlay_agents and parses agent rows', () => {
  const raw = [
    DESKTOP_DIV,
    '>',
    DESKTOP_DIV,
    'Create New Agents',
    '  Workspace: /home/testuser/repo/.agents/agents/{agent_name}/agent.md',
    '  Global: /home/testuser/.gemini/config/agents/{agent_name}/agent.md',
    'Available Agents',
    '> ● default  Default agent',
    '  ○ research  Read-only research agent',
    'Keyboard: ↑/↓ Navigate  enter Select / Toggle  k Kill Active Subagent  esc Go Back',
    'Context: 0% │ Daily Left ●●●●●●●  484.12% │ agy-babysitter (main*) │ Gemini Helium (Medium)'
  ].join('\n');

  assert.equal(classifyScreen(raw).state, 'overlay_agents');
  assert.equal(isAgentsOverlayOpen(raw), true);
  assert.equal(isArtifactsOverlayOpen(raw), false);

  const parsed = parseAgentsPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.selectedIndex, 0);
  assert.equal(parsed.agents.length, 2);
  assert.deepEqual(
    { name: parsed.agents[0].name, description: parsed.agents[0].description, active: parsed.agents[0].active, selected: parsed.agents[0].selected },
    { name: 'default', description: 'Default agent', active: true, selected: true }
  );
  assert.deepEqual(
    { name: parsed.agents[1].name, active: parsed.agents[1].active, selected: parsed.agents[1].selected },
    { name: 'research', active: false, selected: false }
  );
  assert.equal(parsed.createPaths.workspace, '/home/testuser/repo/.agents/agents/{agent_name}/agent.md');
});

test('/agents mobile 46-col layout classifies and parses wrapped footer cleanly', () => {
  const raw = [
    MOBILE_DIV,
    '>',
    MOBILE_DIV,
    'Create New Agents',
    '  Workspace: /home/testuser/agy-baby...',
    '  Global: /home/testuser/.gemini/config/age...',
    'Available Agents',
    '> ● default  Default agent',
    'Keyboard: ↑/↓ Navigate  enter Select / Toggle',
    'k Kill Active Subagent  esc Go Back',
    'Context: 0% │ Daily Left ●●●●●●●  482.14% │ ag'
  ].join('\n');

  const parsed = parseAgentsPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.agents.length, 1);
  assert.equal(parsed.agents[0].name, 'default');
  assert.equal(parsed.selectedIndex, 0);
});

test('/agents ignores Tip/Hint rows at the bottom of the list', () => {
  const raw = [
    DESKTOP_DIV,
    '>',
    DESKTOP_DIV,
    'Create New Agents',
    '  Workspace: /home/testuser/repo/.agents/agents/{agent_name}/agent.md',
    '  Global: /home/testuser/.gemini/config/agents/{agent_name}/agent.md',
    'Available Agents',
    '> ● default  Default agent',
    '  Tip: Define custom agents in .agents/agents/<name>/agent.md',
    'Keyboard: ↑/↓ Navigate  enter Select / Toggle  k Kill Active Subagent  esc Go Back',
    'Context: 0% │ Daily Left ●●●●●●●  484.12% │ agy-babysitter (main*) │ Gemini Helium (Medium)'
  ].join('\n');

  const parsed = parseAgentsPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.agents.length, 1);
  assert.equal(parsed.agents[0].name, 'default');
});

test('/artifact empty state classifies as overlay_artifacts', () => {
  const raw = [
    DESKTOP_DIV,
    '>',
    DESKTOP_DIV,
    'Artifacts',
    '  No artifacts',
    'Keyboard: ↑/↓ Navigate  p preview  enter open  ctrl+g open in editor  esc Dismiss',
    'Context: 0% │ Daily Left ●●●●●●●  482.14% │ agy-babysitter (main*) │ Gemini Helium (Medium)'
  ].join('\n');

  assert.equal(classifyScreen(raw).state, 'overlay_artifacts');
  assert.equal(isArtifactsOverlayOpen(raw), true);
  assert.equal(isAgentsOverlayOpen(raw), false);

  const parsed = parseArtifactsPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.artifacts.length, 0);
  assert.equal(parsed.emptyMessage, 'No artifacts');
});

test('/artifact populated list parses items and tracks selection', () => {
  const raw = [
    DESKTOP_DIV,
    '>',
    DESKTOP_DIV,
    'Artifacts',
    '  implementation_plan.md   ~/.gemini/brain/implementation_plan.md   Reviewed',
    '> walkthrough.md           ~/.gemini/brain/walkthrough.md           Updated',
    'Keyboard: ↑/↓ Navigate  p preview  enter open  ctrl+g open in editor  esc Dismiss',
    'Context: 12% │ Daily Left ●●●●●●●  480.00% │ agy-babysitter (main*) │ Gemini Helium (Medium)'
  ].join('\n');

  const parsed = parseArtifactsPane(raw);
  assert.equal(parsed.isOpen, true);
  assert.equal(parsed.selectedIndex, 1);
  assert.equal(parsed.artifacts.length, 2);
  assert.equal(parsed.artifacts[0].title, 'implementation_plan.md');
  assert.equal(parsed.artifacts[0].path, '~/.gemini/brain/implementation_plan.md');
  assert.equal(parsed.artifacts[1].title, 'walkthrough.md');
  assert.equal(parsed.artifacts[1].selected, true);
});

test('/artifact skips header with count, table header, and Tip lines', () => {
  const raw = [
    DESKTOP_DIV,
    '>',
    DESKTOP_DIV,
    'Artifacts (2)',
    '  Title                    Path                                     Status',
    '> artifact-comment-test.md  ~/.gemini/brain/artifact-comment-test.md  Review',
    '  Tip: Press p to preview',
    'Keyboard: ↑/↓ Navigate  p preview  enter open  ctrl+g open in editor  esc Dismiss',
    'Context: 12% │ Daily Left ●●●●●●●  480.00% │ agy-babysitter (main*) │ Gemini Helium (Medium)'
  ].join('\n');

  const parsed = parseArtifactsPane(raw);
  assert.equal(parsed.artifacts.length, 1);
  assert.equal(parsed.artifacts[0].title, 'artifact-comment-test.md');
});

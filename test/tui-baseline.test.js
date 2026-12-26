import test from 'node:test';
import assert from 'node:assert/strict';
import { listFixtures, loadFixture, assertSubset } from './helpers/fixtures.js';
import {
  isPaneThinking,
  isPaneAwaitingConfirmation,
  parsePanePrompt
} from '../src/sessionMonitor.js';
import {
  isInputBoxEmpty,
  hasActivePromptAtBottom,
  isQuotaOverlayOpen,
  isTasksOverlayOpen,
  isTaskOutputOverlayOpen,
  isResumeOverlayOpen,
  isModelOverlayOpen,
  parseQuotaPane,
  parseTasksPane,
  parseTaskOutputPane,
  parseResumePane,
  parseModelPane,
  extractStatusBarWorkspace,
  extractStatusBarModel
} from '../src/tuiParser.js';

const fixtureIds = listFixtures();

test('golden fixture discovery finds baseline fixtures', () => {
  assert.ok(fixtureIds.length >= 7, `Expected >= 7 fixtures, found ${fixtureIds.length}`);
});

for (const id of fixtureIds) {
  test(`fixture: ${id}`, () => {
    const fixture = loadFixture(id);
    if (!fixture.expected || fixture.expected._draft) {
      // Live captures without finalized .expected.json are validated by dedicated test files (e.g. tui-live-1.6.4.test.js)
      return;
    }

    const { captured, expected } = fixture;
    const { raw, plain } = captured;

    const statusBarModel = extractStatusBarModel(plain);
    const actual = {
      flags: {
        inputEmpty: isInputBoxEmpty(plain),
        hasActivePromptAtBottom: hasActivePromptAtBottom(plain),
        thinking: isPaneThinking(raw),
        awaitingConfirmation: isPaneAwaitingConfirmation(raw),
        quotaOpen: isQuotaOverlayOpen(plain),
        tasksOpen: isTasksOverlayOpen(plain),
        taskOutputOpen: isTaskOutputOverlayOpen(plain),
        resumeOpen: isResumeOverlayOpen(plain),
        modelOpen: isModelOverlayOpen(plain)
      },
      statusBar: {
        workspace: extractStatusBarWorkspace(plain),
        model: statusBarModel.model,
        thinkingLevel: statusBarModel.thinkingLevel
      }
    };

    if (expected.prompt) {
      actual.prompt = parsePanePrompt(raw);
    }
    if (expected.quota) {
      actual.quota = parseQuotaPane(captured);
    }
    if (expected.tasks) {
      actual.tasks = parseTasksPane(captured);
    }
    if (expected.taskOutput) {
      const parsedOut = parseTaskOutputPane(captured);
      actual.taskOutput = {
        ...parsedOut,
        lineCount: parsedOut.lines.length
      };
    }
    if (expected.resume) {
      actual.resume = parseResumePane(captured);
    }
    if (expected.model) {
      actual.model = parseModelPane(captured);
    }

    assertSubset(actual, expected, id);
  });
}

import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, execSync } from 'child_process';
import { AUGMENTED_PATH } from '../config.js';
import {
  hasSession,
  sendTmuxKeys,
  renameSession,
  getUniqueSessionName,
  sanitizeSessionName
} from '../tmuxManager.js';
import {
  broadcastSessionsList,
  broadcastSessionRenamed,
  renameSessionTracking,
  getSessionConversationId
} from '../sessionMonitor.js';
import {
  captureSessionPane,
  isInputBoxEmpty,
  hasCommandInInput,
  hasActivePromptAtBottom,
  isQuotaOverlayOpen,
  isTasksOverlayOpen,
  isTaskOutputOverlayOpen,
  isResumeOverlayOpen,
  isModelOverlayOpen,
  isAgentsOverlayOpen,
  isArtifactsOverlayOpen,
  parseQuotaPane,
  parseTasksPane,
  parseTaskOutputPane,
  parseResumePane,
  findResumeSessionIndex,
  isValidAutoRenameDir,
  parseModelPane,
  parseAgentsPane,
  parseArtifactsPane,
  extractStatusBarWorkspace
} from '../tuiParser.js';
import { getQuota } from '../quotaManager.js';
import { detectRegions } from '../tui/regions.js';
import { withSessionLock } from '../tui/sessionLock.js';
import { recordTuiDrift, getRecentTuiDriftEvents } from '../tui/drift.js';

const router = express.Router();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Checks whether a slash command is still pending inside the bottom input box region.
 * Falls back to full-pane trailing check when no input box region is detected.
 */
export function isCommandPendingInInput(captured, cmd) {
  if (!captured || !cmd) return false;
  const regions = detectRegions(captured);
  if (regions.inputBox) {
    return hasCommandInInput(regions.inputBox.lines.join('\n'), cmd);
  }
  return hasCommandInInput(captured.plain || '', cmd);
}

/**
 * Computes a resume page signature only when numeric start/end bounds are present.
 */
export function getResumePageSignature(parsed) {
  const start = parsed?.pageInfo?.start;
  const end = parsed?.pageInfo?.end;
  if (typeof start === 'number' && typeof end === 'number') {
    return `${start}-${end}`;
  }
  return null;
}

/**
 * Computes a signature from the visible /resume row titles, or null if no rows are present.
 */
export function getResumeTitlesSignature(parsed) {
  const sessions = parsed?.sessions;
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return null;
  }
  return sessions.map((s) => s?.title ?? '').join('\n');
}

/**
 * Determines whether /resume paging should fall back to PageDown/PageUp after Right/Left.
 * Avoids treating missing pageInfo ("undefined-undefined") as unchanged.
 */
export function shouldFallbackResumePage(beforeParsed, afterParsed) {
  const beforePageSig = getResumePageSignature(beforeParsed);
  const afterPageSig = getResumePageSignature(afterParsed);
  if (beforePageSig !== null && afterPageSig !== null) {
    return beforePageSig === afterPageSig;
  }
  const beforeTitlesSig = getResumeTitlesSignature(beforeParsed);
  const afterTitlesSig = getResumeTitlesSignature(afterParsed);
  if (beforeTitlesSig !== null && afterTitlesSig !== null) {
    return beforeTitlesSig === afterTitlesSig;
  }
  return false;
}

function normalizeKind(rawKind) {
  if (rawKind === 'tasks') return 'tasks';
  if (rawKind === 'resume') return 'resume';
  if (rawKind === 'model') return 'model';
  if (rawKind === 'agents') return 'agents';
  if (rawKind === 'artifacts' || rawKind === 'artifact') return 'artifacts';
  return 'quota';
}

function isOverlayOpen(kind, plain) {
  if (kind === 'tasks') return isTasksOverlayOpen(plain) || isTaskOutputOverlayOpen(plain);
  if (kind === 'resume') return isResumeOverlayOpen(plain);
  if (kind === 'model') return isModelOverlayOpen(plain);
  if (kind === 'agents') return isAgentsOverlayOpen(plain);
  if (kind === 'artifacts') return isArtifactsOverlayOpen(plain);
  return isQuotaOverlayOpen(plain);
}

function parseOverlay(kind, captured, sessionName = '') {
  if (kind === 'tasks') {
    if (isTaskOutputOverlayOpen(captured.plain)) {
      return { mode: 'output', ...parseTaskOutputPane(captured) };
    }
    return { mode: 'list', ...parseTasksPane(captured) };
  }
  if (kind === 'resume') return parseResumePane(captured);
  if (kind === 'model') return parseModelPane(captured);
  if (kind === 'agents') return parseAgentsPane(captured);
  if (kind === 'artifacts') {
    const parsed = parseArtifactsPane(captured);
    if ((!parsed.artifacts || parsed.artifacts.length === 0) && sessionName) {
      const diskArtifacts = listBrainArtifacts(sessionName);
      if (diskArtifacts.length > 0) {
        return {
          ...parsed,
          artifacts: diskArtifacts,
          selectedIndex: 0,
          emptyMessage: '',
          source: 'brain'
        };
      }
    }
    return parsed;
  }
  return parseQuotaPane(captured, { fallbackQuota: getQuota() });
}

function getCommandForKind(kind) {
  if (kind === 'tasks') return '/tasks';
  if (kind === 'resume') return '/resume';
  if (kind === 'model') return '/model';
  if (kind === 'agents') return '/agents';
  if (kind === 'artifacts') return '/artifact';
  return '/quota';
}

/**
 * Returns whether the session's input box is empty (safe to show slash-command buttons).
 */
router.get('/sessions/:name/tui/status', async (req, res) => {
  const sessionName = req.params.name;
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  try {
    const captured = await captureSessionPane(sessionName);
    return res.json({
      inputEmpty: isInputBoxEmpty(captured.plain),
      quotaOpen: isQuotaOverlayOpen(captured.plain),
      tasksOpen: isTasksOverlayOpen(captured.plain) || isTaskOutputOverlayOpen(captured.plain),
      resumeOpen: isResumeOverlayOpen(captured.plain),
      modelOpen: isModelOverlayOpen(captured.plain),
      agentsOpen: isAgentsOverlayOpen(captured.plain),
      artifactsOpen: isArtifactsOverlayOpen(captured.plain)
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Sends a slash command (/quota or /tasks) if its overlay isn't already open,
 * then polls briefly until the overlay renders.
 */
router.post('/sessions/:name/tui/open', async (req, res) => {
  const sessionName = req.params.name;
  const kind = normalizeKind(req.body?.kind);
  const force = Boolean(req.body?.force);

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      if (!isOverlayOpen(kind, captured.plain)) {
        if (!force && !isInputBoxEmpty(captured.plain)) {
          return res.status(409).json({
            error: 'Input box has text; clear it before running a slash command.',
            inputEmpty: false
          });
        }

        const cmd = getCommandForKind(kind);
        console.log(`[TUI] Sending '${cmd}' to session '${sessionName}'`);
        sendTmuxKeys(sessionName, `-l ${JSON.stringify(cmd)}`);
        await sleep(75);
        sendTmuxKeys(sessionName, 'Enter');

        let sentSecondEnter = false;
        // Poll every 70ms up to ~3.5s for the TUI overlay (and resume list items) to appear
        for (let i = 0; i < 50; i++) {
          await sleep(70);
          captured = await captureSessionPane(sessionName);
          if (isOverlayOpen(kind, captured.plain)) {
            if (kind === 'resume') {
              const resumeParsed = parseResumePane(captured);
              if (resumeParsed.sessions.length > 0 || resumeParsed.emptyMessage) {
                break;
              }
            } else if (kind === 'model') {
              const modelParsed = parseModelPane(captured);
              if (modelParsed.models.length > 0) {
                break;
              }
            } else {
              break;
            }
          }
          // If first Enter only accepted slash-command autocomplete, submit with a second Enter
          if (!sentSecondEnter && i >= 5 && isCommandPendingInInput(captured, cmd)) {
            sentSecondEnter = true;
            console.log(`[TUI] Command '${cmd}' still in input on '${sessionName}', sending second Enter`);
            sendTmuxKeys(sessionName, 'Enter');
          }
        }
      }

      const parsed = parseOverlay(kind, captured, sessionName);
      if (parsed.isOpen) {
        const itemCount =
          kind === 'quota'
            ? (parsed.items?.length ?? 0)
            : kind === 'tasks'
              ? parsed.mode === 'output'
                ? 1
                : (parsed.tasks?.length ?? 0)
              : kind === 'resume'
                ? parsed.emptyMessage
                  ? 1
                  : (parsed.sessions?.length ?? 0)
                : kind === 'model'
                  ? (parsed.models?.length ?? 0)
                  : 0;
        if (itemCount === 0) {
          recordTuiDrift(kind, 'empty_overlay_items', {
            session: sessionName,
            mode: parsed.mode || undefined
          });
        }
      }

      if (kind === 'resume') {
        console.log(
          `[TUI] open 'resume' on '${sessionName}': isOpen=${parsed.isOpen}, sessions=${parsed.sessions?.length}, pageInfo=${JSON.stringify(parsed.pageInfo)}`
        );
      } else {
        console.log(`[TUI] open '${kind}' on '${sessionName}': isOpen=${parsed.isOpen}`);
      }
      return res.json({
        success: true,
        kind,
        ...parsed
      });
    });
  } catch (err) {
    console.error(`[TUI] open '${kind}' error on '${sessionName}':`, err.message);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Returns TUI parser and region diagnostics for a session (auth-protected).
 */
router.get('/sessions/:name/tui/debug', async (req, res) => {
  const sessionName = req.params.name;
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    const captured = await captureSessionPane(sessionName);
    const regions = detectRegions(captured);
    return res.json({
      session: sessionName,
      meta: captured.meta || null,
      regions: {
        hasStatusBar: Boolean(regions.statusBar),
        hasInputBox: Boolean(regions.inputBox),
        hasOverlayBox: Boolean(regions.overlayBox)
      },
      status: {
        inputEmpty: isInputBoxEmpty(captured.plain),
        quotaOpen: isQuotaOverlayOpen(captured.plain),
        tasksOpen: isTasksOverlayOpen(captured.plain),
        taskOutputOpen: isTaskOutputOverlayOpen(captured.plain),
        resumeOpen: isResumeOverlayOpen(captured.plain),
        modelOpen: isModelOverlayOpen(captured.plain),
        agentsOpen: isAgentsOverlayOpen(captured.plain),
        artifactsOpen: isArtifactsOverlayOpen(captured.plain)
      },
      recentDrift: getRecentTuiDriftEvents(sessionName),
      raw: captured.raw
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Captures and parses the current /quota or /tasks overlay without sending keys.
 */
router.get('/sessions/:name/tui/capture', async (req, res) => {
  const sessionName = req.params.name;
  const kind = normalizeKind(req.query?.kind);

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    const captured = await captureSessionPane(sessionName);
    return res.json({
      success: true,
      kind,
      ...parseOverlay(kind, captured, sessionName)
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Closes the agy /quota or /tasks overlay by sending Escape if the overlay is still open.
 */
router.post('/sessions/:name/tui/close', async (req, res) => {
  const sessionName = req.params.name;
  const kind = normalizeKind(req.body?.kind);

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      const wasOpen = isOverlayOpen(kind, captured.plain);
      const hasPrompt = hasActivePromptAtBottom(captured.plain);
      let sentEscape = false;

      if (wasOpen) {
        sendTmuxKeys(sessionName, 'Escape');
        sentEscape = true;
        await sleep(120);
        captured = await captureSessionPane(sessionName);
        if (isOverlayOpen(kind, captured.plain)) {
          sendTmuxKeys(sessionName, 'Escape');
        }
      }

      console.log(`[TUI] close '${kind}' on '${sessionName}': wasOpen=${wasOpen}, hasPrompt=${hasPrompt}, sentEscape=${sentEscape}`);
      return res.json({ success: true, sentEscape });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Navigates to a target task in /tasks using Up/Down arrow keys and verifies selection.
 * @returns {Promise<{ ok: true, captured: any, parsed: any, targetIndex: number } | { ok: false, status: number, body: any }>}
 */
async function navigateToTaskInList(sessionName, requestedIndex, expectedTitle, actionLabel = 'action') {
  let captured = await captureSessionPane(sessionName);
  let parsed = parseTasksPane(captured);

  if (!parsed.isOpen) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'Tasks view is not currently open in this session.',
        ...parsed
      }
    };
  }

  let targetIndex = requestedIndex;
  if (expectedTitle) {
    const exactIdx = parsed.tasks.findIndex((t) => t.title === expectedTitle);
    if (exactIdx !== -1) {
      targetIndex = exactIdx;
    }
  }

  if (targetIndex < 0 || targetIndex >= parsed.tasks.length) {
    return {
      ok: false,
      status: 404,
      body: {
        error: 'Target task is no longer in the list.',
        ...parsed
      }
    };
  }

  console.log(
    `[TUI] tasks/${actionLabel} on '${sessionName}': requested=${requestedIndex}, target=${targetIndex}, selected=${parsed.selectedIndex}, total=${parsed.tasks.length}`
  );

  for (let attempt = 0; attempt < 2; attempt++) {
    if (parsed.selectedIndex === -1) break;
    const currentIdx = parsed.selectedIndex;
    const delta = targetIndex - currentIdx;
    if (delta === 0) break;

    const keyName = delta > 0 ? 'Down' : 'Up';
    const steps = Math.min(Math.abs(delta), 30);
    for (let s = 0; s < steps; s++) {
      sendTmuxKeys(sessionName, keyName);
      await sleep(55);
    }

    await sleep(110);
    captured = await captureSessionPane(sessionName);
    parsed = parseTasksPane(captured);

    if (expectedTitle) {
      const updatedIdx = parsed.tasks.findIndex((t) => t.title === expectedTitle);
      if (updatedIdx !== -1) targetIndex = updatedIdx;
    }
  }

  if (parsed.selectedIndex === -1 || parsed.selectedIndex !== targetIndex) {
    recordTuiDrift('tasks', 'selection_alignment_failed', {
      session: sessionName,
      action: actionLabel,
      selectedIndex: parsed.selectedIndex,
      targetIndex,
      total: parsed.tasks.length
    });
    console.warn(
      `[TUI] tasks/${actionLabel} aborted on '${sessionName}': selected=${parsed.selectedIndex}, target=${targetIndex}`
    );
    return {
      ok: false,
      status: 409,
      body: {
        error:
          parsed.selectedIndex === -1
            ? 'Could not detect currently selected task in list. Aborted for safety.'
            : `Could not align selection on target task (selected ${parsed.selectedIndex}, wanted ${targetIndex}).`,
        ...parsed
      }
    };
  }

  return { ok: true, captured, parsed, targetIndex };
}

/**
 * Navigates to a target task in /tasks using Up/Down arrow keys, verifies selection,
 * and sends 'K' to kill the task.
 */
router.post('/sessions/:name/tui/tasks/kill', async (req, res) => {
  const sessionName = req.params.name;
  const requestedIndex = Number(req.body?.targetIndex);
  const expectedTitle = typeof req.body?.expectedTitle === 'string' ? req.body.expectedTitle : '';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
    return res.status(400).json({ error: 'Valid targetIndex is required' });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      const nav = await navigateToTaskInList(sessionName, requestedIndex, expectedTitle, 'kill');
      if (!nav.ok) {
        return res.status(nav.status).json(nav.body);
      }

      let { captured, parsed, targetIndex } = nav;

      // Send 'k' (and fallback 'K' if still active) to kill the selected task
      const beforeTitle = parsed.tasks[targetIndex]?.title || '';
      const beforeStatus = parsed.tasks[targetIndex]?.status || '';
      sendTmuxKeys(sessionName, 'k');
      await sleep(220);

      captured = await captureSessionPane(sessionName);
      parsed = parseTasksPane(captured);

      const stillActive = parsed.tasks.some(
        (t) => t.title === beforeTitle && (t.status === 'running' || t.status === 'stalled' || t.status === beforeStatus)
      );
      if (stillActive && (beforeStatus === 'running' || beforeStatus === 'stalled')) {
        console.log(`[TUI] tasks/kill: 'k' left task active on '${sessionName}', trying 'K'`);
        sendTmuxKeys(sessionName, 'K');
        await sleep(220);
        captured = await captureSessionPane(sessionName);
        parsed = parseTasksPane(captured);
      }

      return res.json({
        success: true,
        ...parsed
      });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Navigates to a target task in /tasks and presses Enter to open its output view.
 */
router.post('/sessions/:name/tui/tasks/open-output', async (req, res) => {
  const sessionName = req.params.name;
  const requestedIndex = Number(req.body?.targetIndex);
  const expectedTitle = typeof req.body?.expectedTitle === 'string' ? req.body.expectedTitle : '';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
    return res.status(400).json({ error: 'Valid targetIndex is required' });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      // If output view is already open, just return its current capture
      let captured = await captureSessionPane(sessionName);
      if (isTaskOutputOverlayOpen(captured.plain)) {
        return res.json({
          success: true,
          taskTitle: expectedTitle,
          ...parseTaskOutputPane(captured)
        });
      }

      const nav = await navigateToTaskInList(sessionName, requestedIndex, expectedTitle, 'open-output');
      if (!nav.ok) {
        return res.status(nav.status).json(nav.body);
      }

      const taskTitle = nav.parsed.tasks[nav.targetIndex]?.title || expectedTitle;
      sendTmuxKeys(sessionName, 'Enter');

      let parsedOutput = null;
      for (let i = 0; i < 15; i++) {
        await sleep(80);
        captured = await captureSessionPane(sessionName);
        parsedOutput = parseTaskOutputPane(captured);
        if (parsedOutput.isOpen) {
          break;
        }
      }

      return res.json({
        success: true,
        taskTitle,
        ...(parsedOutput || parseTaskOutputPane(captured))
      });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Captures the currently open task output view without sending keys.
 */
router.get('/sessions/:name/tui/tasks/output', async (req, res) => {
  const sessionName = req.params.name;
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    const captured = await captureSessionPane(sessionName);
    return res.json(parseTaskOutputPane(captured));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Exits the task output view back to the /tasks list using Escape.
 */
router.post('/sessions/:name/tui/tasks/back', async (req, res) => {
  const sessionName = req.params.name;
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      if (isTaskOutputOverlayOpen(captured.plain)) {
        sendTmuxKeys(sessionName, 'Escape');
        for (let i = 0; i < 10; i++) {
          await sleep(70);
          captured = await captureSessionPane(sessionName);
          if (isTasksOverlayOpen(captured.plain)) {
            break;
          }
        }
      }
      return res.json({
        success: true,
        ...parseTasksPane(captured)
      });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Sends a one-shot slash command (/clear or /compact) if the input box is empty.
 */
async function handleOneShotSlashCommand(req, res, cmd) {
  const sessionName = req.params.name;
  const force = Boolean(req.body?.force);
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      if (!force && !isInputBoxEmpty(captured.plain)) {
        return res.status(409).json({
          error: `Input box has text; clear it before running ${cmd}.`,
          inputEmpty: false
        });
      }

      console.log(`[TUI] Sending '${cmd}' to session '${sessionName}'`);
      sendTmuxKeys(sessionName, `-l ${JSON.stringify(cmd)}`);
      await sleep(75);
      sendTmuxKeys(sessionName, 'Enter');

      await sleep(300);
      captured = await captureSessionPane(sessionName);
      if (isCommandPendingInInput(captured, cmd)) {
        sendTmuxKeys(sessionName, 'Enter');
      }

      return res.json({ success: true });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}

router.post('/sessions/:name/tui/clear', (req, res) => handleOneShotSlashCommand(req, res, '/clear'));
router.post('/sessions/:name/tui/compact', (req, res) => handleOneShotSlashCommand(req, res, '/compact'));

/**
 * Helper to navigate the /model list cursor to targetIndex using Up/Down arrows.
 */
async function alignModelCursor(sessionName, requestedIndex, expectedTitle = '') {
  let captured = await captureSessionPane(sessionName);
  let parsed = parseModelPane(captured);

  if (!parsed.isOpen) {
    return { errorStatus: 409, error: 'Model view is not currently open in this session.', parsed };
  }

  let targetIndex = requestedIndex;
  if (expectedTitle) {
    const exactIdx = parsed.models.findIndex((m) => m.title === expectedTitle);
    if (exactIdx !== -1) targetIndex = exactIdx;
  }

  if (targetIndex < 0 || targetIndex >= parsed.models.length) {
    return { errorStatus: 404, error: 'Target model is no longer in the list.', parsed };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    if (parsed.selectedIndex === -1) break;
    const currentIdx = parsed.selectedIndex;
    const delta = targetIndex - currentIdx;
    if (delta === 0) break;

    const keyName = delta > 0 ? 'Down' : 'Up';
    const steps = Math.min(Math.abs(delta), 30);
    for (let s = 0; s < steps; s++) {
      sendTmuxKeys(sessionName, keyName);
      await sleep(50);
    }

    await sleep(100);
    captured = await captureSessionPane(sessionName);
    parsed = parseModelPane(captured);

    if (expectedTitle) {
      const updatedIdx = parsed.models.findIndex((m) => m.title === expectedTitle);
      if (updatedIdx !== -1) targetIndex = updatedIdx;
    }
  }

  if (parsed.selectedIndex === -1 || parsed.selectedIndex !== targetIndex) {
    recordTuiDrift('model', 'selection_alignment_failed', {
      session: sessionName,
      selectedIndex: parsed.selectedIndex,
      targetIndex,
      total: parsed.models.length
    });
    return {
      errorStatus: 409,
      error:
        parsed.selectedIndex === -1
          ? 'Could not detect currently selected model in list. Aborted for safety.'
          : `Could not align selection on target model (selected ${parsed.selectedIndex}, wanted ${targetIndex}).`,
      parsed
    };
  }

  return { errorStatus: null, targetIndex, parsed };
}

/**
 * Focuses a model in /model using Up/Down without confirming, returning its effort options.
 */
router.post('/sessions/:name/tui/model/focus', async (req, res) => {
  const sessionName = req.params.name;
  const requestedIndex = Number(req.body?.targetIndex);
  const expectedTitle = typeof req.body?.expectedTitle === 'string' ? req.body.expectedTitle : '';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
    return res.status(400).json({ error: 'Valid targetIndex is required' });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      const aligned = await alignModelCursor(sessionName, requestedIndex, expectedTitle);
      if (aligned.errorStatus) {
        return res.status(aligned.errorStatus).json({ error: aligned.error, ...aligned.parsed });
      }
      let parsed = aligned.parsed;
      if (parsed.thinkingOptions.length < 2) {
        await sleep(100);
        const captured = await captureSessionPane(sessionName);
        parsed = parseModelPane(captured);
      }
      return res.json({ success: true, ...parsed });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Navigates to a target model in /model using Up/Down (and Left/Right if thinkingControlMode === 'arrows'),
 * verifies selection, and presses Enter to apply.
 */
router.post('/sessions/:name/tui/model/select', async (req, res) => {
  const sessionName = req.params.name;
  const requestedIndex = Number(req.body?.targetIndex);
  const expectedTitle = typeof req.body?.expectedTitle === 'string' ? req.body.expectedTitle : '';
  const thinkingDelta = Number(req.body?.thinkingDelta) || 0;

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
    return res.status(400).json({ error: 'Valid targetIndex is required' });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      const aligned = await alignModelCursor(sessionName, requestedIndex, expectedTitle);
      if (aligned.errorStatus) {
        return res.status(aligned.errorStatus).json({ error: aligned.error, ...aligned.parsed });
      }

      console.log(
        `[TUI] model/select on '${sessionName}': target=${aligned.targetIndex}, selected=${aligned.parsed.selectedIndex}, thinkingDelta=${thinkingDelta}`
      );

      // Adjust thinking level with Left/Right if applicable
      if (thinkingDelta !== 0) {
        const beforeParsed = aligned.parsed;
        const options = Array.isArray(beforeParsed.thinkingOptions) ? beforeParsed.thinkingOptions : [];
        const beforeIdx = options.indexOf(beforeParsed.activeThinkingLevel);
        const expectedIdx =
          options.length > 0 && beforeIdx !== -1
            ? Math.max(0, Math.min(options.length - 1, beforeIdx + thinkingDelta))
            : -1;
        const expectedLevel = expectedIdx !== -1 ? options[expectedIdx] : null;

        const lrKey = thinkingDelta > 0 ? 'Right' : 'Left';
        const steps = Math.min(Math.abs(thinkingDelta), 10);
        for (let s = 0; s < steps; s++) {
          sendTmuxKeys(sessionName, lrKey);
          await sleep(60);
        }
        await sleep(100);

        if (options.length > 0) {
          let afterCapture = await captureSessionPane(sessionName);
          let afterParsed = parseModelPane(afterCapture);
          let afterOptions =
            Array.isArray(afterParsed.thinkingOptions) && afterParsed.thinkingOptions.length > 0
              ? afterParsed.thinkingOptions
              : options;
          let afterIdx = afterOptions.indexOf(afterParsed.activeThinkingLevel);

          // Retry once if off by 1
          if (expectedIdx !== -1 && afterIdx !== -1 && Math.abs(expectedIdx - afterIdx) === 1) {
            const retryKey = expectedIdx > afterIdx ? 'Right' : 'Left';
            sendTmuxKeys(sessionName, retryKey);
            await sleep(120);
            afterCapture = await captureSessionPane(sessionName);
            afterParsed = parseModelPane(afterCapture);
            afterOptions =
              Array.isArray(afterParsed.thinkingOptions) && afterParsed.thinkingOptions.length > 0
                ? afterParsed.thinkingOptions
                : options;
            afterIdx = afterOptions.indexOf(afterParsed.activeThinkingLevel);
          }

          const levelChanged =
            beforeParsed.activeThinkingLevel &&
            afterParsed.activeThinkingLevel &&
            afterParsed.activeThinkingLevel !== beforeParsed.activeThinkingLevel;
          const verified =
            expectedLevel !== null
              ? afterParsed.activeThinkingLevel === expectedLevel
              : beforeIdx === -1
                ? Boolean(afterParsed.activeThinkingLevel)
                : levelChanged;

          if (!verified) {
            recordTuiDrift('model', 'thinking_level_verify_failed', {
              session: sessionName,
              beforeLevel: beforeParsed.activeThinkingLevel,
              expectedLevel,
              afterLevel: afterParsed.activeThinkingLevel,
              thinkingDelta
            });
            return res.status(409).json({
              error: `Could not verify thinking level after pressing ${lrKey} (expected ${expectedLevel || 'change'}, got ${afterParsed.activeThinkingLevel || 'unknown'}).`,
              ...afterParsed
            });
          }
        }
      }

      sendTmuxKeys(sessionName, 'Enter');

      for (let i = 0; i < 15; i++) {
        await sleep(100);
        const captured = await captureSessionPane(sessionName);
        if (hasActivePromptAtBottom(captured.plain) || !isModelOverlayOpen(captured.plain)) {
          break;
        }
      }

      return res.json({ success: true });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Pages forward or backward in the /resume list (tries Left/Right, then PageUp/PageDown).
 */
router.post('/sessions/:name/tui/resume/page', async (req, res) => {
  const sessionName = req.params.name;
  const direction = req.body?.direction === 'prev' ? 'prev' : 'next';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      const beforeParsed = parseResumePane(captured);
      let parsed = beforeParsed;

      if (!parsed.isOpen) {
        return res.status(409).json({
          error: 'Resume view is not currently open in this session.',
          ...parsed
        });
      }

      const primaryKey = direction === 'next' ? 'Right' : 'Left';
      const fallbackKey = direction === 'next' ? 'PageDown' : 'PageUp';

      sendTmuxKeys(sessionName, primaryKey);
      await sleep(120);
      captured = await captureSessionPane(sessionName);
      parsed = parseResumePane(captured);

      if (shouldFallbackResumePage(beforeParsed, parsed)) {
        sendTmuxKeys(sessionName, fallbackKey);
        await sleep(120);
        captured = await captureSessionPane(sessionName);
        parsed = parseResumePane(captured);
      }

      return res.json({
        success: true,
        ...parsed
      });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Navigates to a target session in /resume using Up/Down arrow keys, verifies selection,
 * presses Enter to resume it, and renames the tmux session to the new working dir if possible.
 */
router.post('/sessions/:name/tui/resume/select', async (req, res) => {
  const sessionName = req.params.name;
  const requestedIndex = Number(req.body?.targetIndex);
  const expectedTitle = typeof req.body?.expectedTitle === 'string' ? req.body.expectedTitle : '';
  const expectedCwd = typeof req.body?.expectedCwd === 'string' ? req.body.expectedCwd : '';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  if (!Number.isInteger(requestedIndex) || requestedIndex < 0) {
    return res.status(400).json({ error: 'Valid targetIndex is required' });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      let captured = await captureSessionPane(sessionName);
      let parsed = parseResumePane(captured);

      if (!parsed.isOpen) {
        return res.status(409).json({
          error: 'Resume view is not currently open in this session.',
          ...parsed
        });
      }

      const expectedTimestamp = typeof req.body?.expectedTimestamp === 'string' ? req.body.expectedTimestamp : '';

      let targetIndex = findResumeSessionIndex(parsed.sessions, {
        expectedTitle,
        expectedCwd,
        expectedTimestamp,
        requestedIndex
      });

      if (targetIndex < 0 || targetIndex >= parsed.sessions.length) {
        return res.status(404).json({
          error: 'Target session is no longer in the list.',
          ...parsed
        });
      }

      console.log(
        `[TUI] resume/select on '${sessionName}': requested=${requestedIndex}, target=${targetIndex}, selected=${parsed.selectedIndex}, total=${parsed.sessions.length}`
      );

      for (let attempt = 0; attempt < 2; attempt++) {
        if (parsed.selectedIndex === -1) break;
        const currentIdx = parsed.selectedIndex;
        const delta = targetIndex - currentIdx;
        if (delta === 0) break;

        const keyName = delta > 0 ? 'Down' : 'Up';
        const steps = Math.min(Math.abs(delta), 40);
        for (let s = 0; s < steps; s++) {
          sendTmuxKeys(sessionName, keyName);
          await sleep(55);
        }

        await sleep(110);
        captured = await captureSessionPane(sessionName);
        parsed = parseResumePane(captured);

        const updatedIdx = findResumeSessionIndex(parsed.sessions, {
          expectedTitle,
          expectedCwd,
          expectedTimestamp,
          requestedIndex: targetIndex
        });
        if (updatedIdx !== -1) targetIndex = updatedIdx;
      }

      if (parsed.selectedIndex === -1 || parsed.selectedIndex !== targetIndex) {
        recordTuiDrift('resume', 'selection_alignment_failed', {
          session: sessionName,
          selectedIndex: parsed.selectedIndex,
          targetIndex,
          total: parsed.sessions.length
        });
        return res.status(409).json({
          error:
            parsed.selectedIndex === -1
              ? 'Could not detect currently selected session in list. Aborted for safety.'
              : `Could not align selection on target session (selected ${parsed.selectedIndex}, wanted ${targetIndex}). Aborted for safety.`,
          ...parsed
        });
      }

      const chosenCwd = parsed.sessions[targetIndex]?.cwd || expectedCwd;

      // Press Enter to resume the selected session
      sendTmuxKeys(sessionName, 'Enter');

      // Poll briefly until /resume overlay closes and the resumed session renders
      for (let i = 0; i < 15; i++) {
        await sleep(100);
        captured = await captureSessionPane(sessionName);
        if (hasActivePromptAtBottom(captured.plain) || !isResumeOverlayOpen(captured.plain)) {
          break;
        }
      }

      // Determine new working directory name to optionally rename the tmux session
      let targetDirName = extractStatusBarWorkspace(captured.plain);
      if (!targetDirName && chosenCwd) {
        targetDirName = path.basename(chosenCwd.replace(/\/+$/, ''));
      }
      if (!targetDirName) {
        try {
          const paneCwd = execSync(
            `tmux display-message -p -t ${JSON.stringify('=' + sanitizeSessionName(sessionName) + ':')} "#{pane_current_path}" 2>/dev/null`,
            { encoding: 'utf-8', env: { ...process.env, PATH: AUGMENTED_PATH } }
          ).trim();
          if (paneCwd) targetDirName = path.basename(paneCwd);
        } catch (e) {}
      }

      let renamedFrom = null;
      let renamedTo = null;
      const validDir = targetDirName && isValidAutoRenameDir(targetDirName) ? targetDirName : '';
      const sanitizedTarget = validDir ? sanitizeSessionName(validDir) : '';
      const sanitizedCurrent = sanitizeSessionName(sessionName);

      if (
        sanitizedTarget &&
        sanitizedTarget !== 'session' &&
        sanitizedTarget !== sanitizedCurrent &&
        !sanitizedCurrent.startsWith(`${sanitizedTarget}-`)
      ) {
        const uniqueName = getUniqueSessionName(sanitizedTarget);
        const renameResult = renameSession(sessionName, uniqueName);
        if (renameResult.renamed) {
          renamedFrom = renameResult.oldName;
          renamedTo = renameResult.name;
          renameSessionTracking(renameResult.oldName, renameResult.name);
          broadcastSessionRenamed(renameResult.oldName, renameResult.name);
          broadcastSessionsList();
          console.log(`[TUI] Auto-renamed resumed session '${renamedFrom}' -> '${renamedTo}'`);
        }
      }

      return res.json({
        success: true,
        renamedFrom,
        renamedTo
      });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

const BRAIN_ROOT = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain');

function isPathWithin(targetPath, rootDir) {
  const resolved = path.resolve(targetPath);
  const root = path.resolve(rootDir);
  return resolved === root || resolved.startsWith(root + path.sep);
}

function listBrainArtifacts(sessionName) {
  const convId = getSessionConversationId(sessionName);
  if (!convId || !/^[A-Za-z0-9_-]+$/.test(convId)) return [];
  const dir = path.join(BRAIN_ROOT, convId);
  if (!isPathWithin(dir, BRAIN_ROOT) || !fs.existsSync(dir)) return [];
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.md'))
      .map((d, idx) => {
        const fullPath = path.join(dir, d.name);
        let metadata = null;
        const metaPath = `${fullPath}.metadata.json`;
        if (fs.existsSync(metaPath)) {
          try {
            metadata = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
          } catch {}
        }
        return {
          index: idx,
          title: d.name,
          path: fullPath,
          status: metadata?.requestFeedback ? 'Review' : '',
          summary: metadata?.summary || '',
          selected: idx === 0,
          rawLine: d.name
        };
      });
  } catch {
    return [];
  }
}

function resolveArtifactFilePath(sessionName, requestedPath, requestedTitle) {
  const candidates = [];
  if (requestedPath && typeof requestedPath === 'string') {
    const expanded = requestedPath.startsWith('~/')
      ? path.join(os.homedir(), requestedPath.slice(2))
      : requestedPath;
    candidates.push(path.resolve(expanded));
  }
  const convId = getSessionConversationId(sessionName);
  if (convId && /^[A-Za-z0-9_-]+$/.test(convId) && requestedTitle && typeof requestedTitle === 'string') {
    const baseName = path.basename(requestedTitle.trim());
    if (baseName) {
      candidates.push(path.join(BRAIN_ROOT, convId, baseName));
      if (!baseName.endsWith('.md')) {
        candidates.push(path.join(BRAIN_ROOT, convId, `${baseName}.md`));
      }
    }
  }
  for (const candidate of candidates) {
    if (isPathWithin(candidate, BRAIN_ROOT) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

export function formatArtifactReviewMessage({ title, action, note = '', comments = [] }) {
  const cleanTitle = (title || 'artifact').trim();
  const cleanNote = typeof note === 'string' ? note.trim() : '';
  const validComments = Array.isArray(comments)
    ? comments.filter((c) => c && typeof c.text === 'string' && c.text.trim())
    : [];

  let header;
  if (action === 'approve') {
    header = `Approved artifact "${cleanTitle}".`;
  } else if (action === 'reject') {
    header = `Rejected artifact "${cleanTitle}". Please revise based on my feedback:`;
  } else {
    header = `Comments on artifact "${cleanTitle}":`;
  }

  const parts = [header];
  if (cleanNote) {
    parts.push(cleanNote);
  }
  if (validComments.length > 0) {
    parts.push(
      ...validComments.map((c) => {
        const linePart = Number.isInteger(c.line) && c.line > 0 ? `Line ${c.line}` : 'Comment';
        const quote = typeof c.quote === 'string' && c.quote.trim()
          ? ` ("${c.quote.trim().slice(0, 80)}")`
          : '';
        return `- ${linePart}${quote}: ${c.text.trim()}`;
      })
    );
  }
  return parts.join('\n');
}

/**
 * Returns full markdown content and metadata for an artifact belonging to this session.
 */
router.get('/sessions/:name/tui/artifacts/content', async (req, res) => {
  const sessionName = req.params.name;
  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }
  const requestedPath = typeof req.query?.path === 'string' ? req.query.path : '';
  const requestedTitle = typeof req.query?.title === 'string' ? req.query.title : '';

  const resolvedPath = resolveArtifactFilePath(sessionName, requestedPath, requestedTitle);
  if (!resolvedPath) {
    return res.status(404).json({
      error: 'Could not locate the full markdown file for this artifact on disk.'
    });
  }

  try {
    const content = fs.readFileSync(resolvedPath, 'utf-8');
    let metadata = null;
    const metaPath = `${resolvedPath}.metadata.json`;
    if (fs.existsSync(metaPath)) {
      try {
        metadata = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      } catch {}
    }
    return res.json({
      success: true,
      title: path.basename(resolvedPath),
      path: resolvedPath,
      content,
      metadata
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

/**
 * Sends Accept / Reject / Comments review feedback for an artifact to the session prompt.
 */
router.post('/sessions/:name/tui/artifacts/review', async (req, res) => {
  const sessionName = req.params.name;
  const action = req.body?.action === 'approve' ? 'approve' : req.body?.action === 'reject' ? 'reject' : 'comment';
  const title = typeof req.body?.title === 'string' ? req.body.title : '';
  const note = typeof req.body?.note === 'string' ? req.body.note : '';
  const comments = Array.isArray(req.body?.comments) ? req.body.comments : [];

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    return await withSessionLock(sessionName, async () => {
      const captured = await captureSessionPane(sessionName);
      if (isArtifactsOverlayOpen(captured.plain)) {
        sendTmuxKeys(sessionName, 'Escape');
        await sleep(150);
      }

      const message = formatArtifactReviewMessage({ title, action, note, comments });
      const target = `${sanitizeSessionName(sessionName)}:`;
      const execOpts = { env: { ...process.env, PATH: AUGMENTED_PATH } };
      const msgLines = message.split('\n');
      for (let i = 0; i < msgLines.length; i++) {
        if (msgLines[i]) {
          execFileSync('tmux', ['send-keys', '-t', target, '-l', msgLines[i]], execOpts);
        }
        if (i < msgLines.length - 1) {
          execFileSync('tmux', ['send-keys', '-t', target, 'S-Enter'], execOpts);
        }
      }
      await sleep(80);
      sendTmuxKeys(sessionName, 'Enter');

      return res.json({ success: true, action, sent: message });
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;

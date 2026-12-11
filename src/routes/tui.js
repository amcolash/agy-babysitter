import express from 'express';
import path from 'path';
import { execSync } from 'child_process';
import { AUGMENTED_PATH } from '../config.js';
import {
  hasSession,
  sendTmuxKeys,
  renameSession,
  getUniqueSessionName,
  sanitizeSessionName
} from '../tmuxManager.js';
import { broadcastSessionsList, broadcastSessionRenamed, renameSessionTracking } from '../sessionMonitor.js';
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
  parseQuotaPane,
  parseTasksPane,
  parseTaskOutputPane,
  parseResumePane,
  parseModelPane,
  extractStatusBarWorkspace
} from '../tuiParser.js';

const router = express.Router();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeKind(rawKind) {
  if (rawKind === 'tasks') return 'tasks';
  if (rawKind === 'resume') return 'resume';
  if (rawKind === 'model') return 'model';
  return 'quota';
}

function isOverlayOpen(kind, plain) {
  if (kind === 'tasks') return isTasksOverlayOpen(plain) || isTaskOutputOverlayOpen(plain);
  if (kind === 'resume') return isResumeOverlayOpen(plain);
  if (kind === 'model') return isModelOverlayOpen(plain);
  return isQuotaOverlayOpen(plain);
}

function parseOverlay(kind, captured) {
  if (kind === 'tasks') {
    if (isTaskOutputOverlayOpen(captured.plain)) {
      return { mode: 'output', ...parseTaskOutputPane(captured) };
    }
    return { mode: 'list', ...parseTasksPane(captured) };
  }
  if (kind === 'resume') return parseResumePane(captured);
  if (kind === 'model') return parseModelPane(captured);
  return parseQuotaPane(captured);
}

function getCommandForKind(kind) {
  if (kind === 'tasks') return '/tasks';
  if (kind === 'resume') return '/resume';
  if (kind === 'model') return '/model';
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
      modelOpen: isModelOverlayOpen(captured.plain)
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
        if (!sentSecondEnter && i >= 5 && hasCommandInInput(captured.plain, cmd)) {
          sentSecondEnter = true;
          console.log(`[TUI] Command '${cmd}' still in input on '${sessionName}', sending second Enter`);
          sendTmuxKeys(sessionName, 'Enter');
        }
      }
    }

    const parsed = parseOverlay(kind, captured);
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
  } catch (err) {
    console.error(`[TUI] open '${kind}' error on '${sessionName}':`, err.message);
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
      ...parseOverlay(kind, captured)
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
    let captured = await captureSessionPane(sessionName);
    const wasOpen = isOverlayOpen(kind, captured.plain);
    const hasPrompt = hasActivePromptAtBottom(captured.plain);
    let sentEscape = false;

    if (wasOpen || !hasPrompt) {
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
    const currentIdx = parsed.selectedIndex >= 0 ? parsed.selectedIndex : 0;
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

  if (parsed.selectedIndex !== -1 && parsed.selectedIndex !== targetIndex) {
    console.warn(
      `[TUI] tasks/${actionLabel} aborted on '${sessionName}': selected=${parsed.selectedIndex} !== target=${targetIndex}`
    );
    return {
      ok: false,
      status: 409,
      body: {
        error: `Could not align selection on target task (selected ${parsed.selectedIndex}, wanted ${targetIndex}).`,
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
    if (hasCommandInInput(captured.plain, cmd)) {
      sendTmuxKeys(sessionName, 'Enter');
    }

    return res.json({ success: true });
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
    const currentIdx = parsed.selectedIndex >= 0 ? parsed.selectedIndex : 0;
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

  if (parsed.selectedIndex !== -1 && parsed.selectedIndex !== targetIndex) {
    return {
      errorStatus: 409,
      error: `Could not align selection on target model (selected ${parsed.selectedIndex}, wanted ${targetIndex}).`,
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
    const aligned = await alignModelCursor(sessionName, requestedIndex, expectedTitle);
    if (aligned.errorStatus) {
      return res.status(aligned.errorStatus).json({ error: aligned.error, ...aligned.parsed });
    }

    console.log(
      `[TUI] model/select on '${sessionName}': target=${aligned.targetIndex}, selected=${aligned.parsed.selectedIndex}, thinkingDelta=${thinkingDelta}`
    );

    // Adjust thinking level with Left/Right if applicable
    if (thinkingDelta !== 0) {
      const lrKey = thinkingDelta > 0 ? 'Right' : 'Left';
      const steps = Math.min(Math.abs(thinkingDelta), 10);
      for (let s = 0; s < steps; s++) {
        sendTmuxKeys(sessionName, lrKey);
        await sleep(60);
      }
      await sleep(100);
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
    let captured = await captureSessionPane(sessionName);
    let parsed = parseResumePane(captured);

    if (!parsed.isOpen) {
      return res.status(409).json({
        error: 'Resume view is not currently open in this session.',
        ...parsed
      });
    }

    const beforeSig = `${parsed.pageInfo?.start}-${parsed.pageInfo?.end}`;
    const primaryKey = direction === 'next' ? 'Right' : 'Left';
    const fallbackKey = direction === 'next' ? 'PageDown' : 'PageUp';

    sendTmuxKeys(sessionName, primaryKey);
    await sleep(120);
    captured = await captureSessionPane(sessionName);
    parsed = parseResumePane(captured);

    const afterPrimarySig = `${parsed.pageInfo?.start}-${parsed.pageInfo?.end}`;
    if (afterPrimarySig === beforeSig) {
      sendTmuxKeys(sessionName, fallbackKey);
      await sleep(120);
      captured = await captureSessionPane(sessionName);
      parsed = parseResumePane(captured);
    }

    return res.json({
      success: true,
      ...parsed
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
    let captured = await captureSessionPane(sessionName);
    let parsed = parseResumePane(captured);

    if (!parsed.isOpen) {
      return res.status(409).json({
        error: 'Resume view is not currently open in this session.',
        ...parsed
      });
    }

    let targetIndex = requestedIndex;
    if (expectedTitle) {
      const exactIdx = parsed.sessions.findIndex((s) => s.title === expectedTitle);
      if (exactIdx !== -1) targetIndex = exactIdx;
    }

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
      const currentIdx = parsed.selectedIndex >= 0 ? parsed.selectedIndex : 0;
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

      if (expectedTitle) {
        const updatedIdx = parsed.sessions.findIndex((s) => s.title === expectedTitle);
        if (updatedIdx !== -1) targetIndex = updatedIdx;
      }
    }

    if (parsed.selectedIndex !== -1 && parsed.selectedIndex !== targetIndex) {
      return res.status(409).json({
        error: `Could not align selection on target session (selected ${parsed.selectedIndex}, wanted ${targetIndex}). Aborted for safety.`,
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
    const sanitizedTarget = targetDirName ? sanitizeSessionName(targetDirName) : '';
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
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

export default router;

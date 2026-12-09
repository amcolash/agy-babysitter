import express from 'express';
import { hasSession, sendTmuxKeys } from '../tmuxManager.js';
import {
  captureSessionPane,
  isInputBoxEmpty,
  hasCommandInInput,
  hasActivePromptAtBottom,
  isQuotaOverlayOpen,
  isTasksOverlayOpen,
  parseQuotaPane,
  parseTasksPane
} from '../tuiParser.js';

const router = express.Router();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isOverlayOpen(kind, plain) {
  return kind === 'quota' ? isQuotaOverlayOpen(plain) : isTasksOverlayOpen(plain);
}

function parseOverlay(kind, captured) {
  return kind === 'quota' ? parseQuotaPane(captured) : parseTasksPane(captured);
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
      tasksOpen: isTasksOverlayOpen(captured.plain)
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
  const kind = req.body?.kind === 'tasks' ? 'tasks' : 'quota';

  if (!hasSession(sessionName)) {
    return res.status(404).json({ error: `Session '${sessionName}' not found` });
  }

  try {
    let captured = await captureSessionPane(sessionName);
    if (!isOverlayOpen(kind, captured.plain)) {
      if (!isInputBoxEmpty(captured.plain)) {
        return res.status(409).json({
          error: 'Input box has text; clear it before running a slash command.',
          inputEmpty: false
        });
      }

      const cmd = kind === 'tasks' ? '/tasks' : '/quota';
      console.log(`[TUI] Sending '${cmd}' to session '${sessionName}'`);
      sendTmuxKeys(sessionName, `-l ${JSON.stringify(cmd)}`);
      await sleep(75);
      sendTmuxKeys(sessionName, 'Enter');

      let sentSecondEnter = false;
      // Poll every 70ms up to ~2.1s for the TUI overlay to appear
      for (let i = 0; i < 30; i++) {
        await sleep(70);
        captured = await captureSessionPane(sessionName);
        if (isOverlayOpen(kind, captured.plain)) {
          break;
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
    console.log(`[TUI] open '${kind}' on '${sessionName}': isOpen=${parsed.isOpen}`);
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
  const kind = req.query?.kind === 'tasks' ? 'tasks' : 'quota';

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
  const kind = req.body?.kind === 'tasks' ? 'tasks' : 'quota';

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
    let captured = await captureSessionPane(sessionName);
    let parsed = parseTasksPane(captured);

    if (!parsed.isOpen) {
      return res.status(409).json({
        error: 'Tasks view is not currently open in this session.',
        ...parsed
      });
    }

    // Resolve targetIndex: prefer matching expectedTitle if list shifted
    let targetIndex = requestedIndex;
    if (expectedTitle) {
      const exactIdx = parsed.tasks.findIndex((t) => t.title === expectedTitle);
      if (exactIdx !== -1) {
        targetIndex = exactIdx;
      }
    }

    if (targetIndex < 0 || targetIndex >= parsed.tasks.length) {
      return res.status(404).json({
        error: 'Target task is no longer in the list.',
        ...parsed
      });
    }

    console.log(
      `[TUI] tasks/kill on '${sessionName}': requested=${requestedIndex}, target=${targetIndex}, selected=${parsed.selectedIndex}, total=${parsed.tasks.length}`
    );

    // Navigate from current selectedIndex to targetIndex (up to 2 corrective attempts)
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
        `[TUI] tasks/kill aborted on '${sessionName}': selected=${parsed.selectedIndex} !== target=${targetIndex}`
      );
      return res.status(409).json({
        error: `Could not align selection on target task (selected ${parsed.selectedIndex}, wanted ${targetIndex}). Aborted kill for safety.`,
        ...parsed
      });
    }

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

export default router;

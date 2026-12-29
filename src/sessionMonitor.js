import path from 'path';
import { execFile } from 'child_process';
import { WebSocket } from 'ws';
import { sendPushNotification } from './pushManager.js';
import { touchWakelock } from './wakelock.js';
import { listSessions, listSessionsAsync, sanitizeSessionName } from './tmuxManager.js';
import { AUGMENTED_PATH } from './config.js';
import { pruneSessionLabels, getSessionLabels, onSessionLabelsChange } from './sessionLabels.js';
import { stripAnsi } from './tui/ansi.js';
import { classifyScreen, hasActiveSpinner } from './tui/classifier.js';

export { stripAnsi };

// Stores notification state per session: Map<sessionName, 'settled' | 'input' | null>
const sessionStates = new Map();
// Stores parsed permission/confirmation prompt details per session: Map<sessionName, Object>
const sessionPrompts = new Map();
// Tracks consecutive misses when an 'input' state is active, to debounce clearing
const pendingInputMisses = new Map();
// Tracks sessions where the user actively dismissed the current prompt notification
const dismissedPromptSessions = new Set();
// Tracks most recent Antigravity conversationId per session (from lifecycle hooks)
const sessionConversationIds = new Map();
let wssInstance = null;
let monitorInterval = null;
let lastSessionsHash = '';
let unsubscribeLabels = null;

function getSessionsSignature(sessions) {
  return sessions.map((s) => `${s.name}:${s.cwd}`).sort().join('|');
}

/**
 * Detects if the terminal pane has an active thinking/spinner indicator (braille characters like ⣻, ⠋, ⠙)
 * in its active bottom lines.
 * @param {string} paneContent
 * @returns {boolean}
 */
export function isPaneThinking(paneContent) {
  if (!paneContent || typeof paneContent !== 'string') return false;
  return hasActiveSpinner(paneContent);
}

/**
 * Pattern that detects Antigravity confirmation prompts or interactive questions
 * in the active prompt area of the visible terminal pane.
 * @param {string} paneContent
 * @returns {boolean}
 */
export function isPaneAwaitingConfirmation(paneContent) {
  if (!paneContent || typeof paneContent !== 'string') return false;

  const screen = classifyScreen(paneContent);
  if (
    screen.state === 'idle_prompt' ||
    screen.state === 'overlay_quota' ||
    screen.state === 'overlay_tasks_list' ||
    screen.state === 'overlay_task_output' ||
    screen.state === 'overlay_resume' ||
    screen.state === 'overlay_model' ||
    screen.state === 'overlay_agents' ||
    screen.state === 'overlay_artifacts' ||
    screen.state === 'copy_mode' ||
    screen.state === 'non_agy'
  ) {
    return false;
  }
  if (screen.state === 'permission_prompt') {
    return true;
  }

  // Inspect the full visible pane (stripping box borders and status bar lines)
  // to support boxed │/┃ prompts and all cursor glyphs [>›❯▶»] consistently with parsePanePrompt()
  const plain = stripAnsi(paneContent);
  const stripBoxEdge = (line) => line.replace(/^\s*[│┃]\s?/, '').replace(/\s?[│┃]\s*$/, '');
  const isStatusLine = (line) =>
    /Context:\s*\d+%.*Daily Left/i.test(line) ||
    /^Quota\s+\d+[hd]/i.test(line) ||
    /Daily\s+Left\b/i.test(line);
  const rawPlainLines = plain.split('\n');
  let scopedLines = rawPlainLines;
  // When an input box is rendered with content below it (e.g. a slash-command autocomplete
  // dropdown for /clear, or an overlay below the input box), scope fallback prompt detection
  // strictly to the lines below it so numbered lists in chat history cannot false-trigger.
  const inputBox = screen.regions?.inputBox;
  if (inputBox && Number.isInteger(inputBox.bottomDivider)) {
    const statusStart = screen.regions?.statusBar ? screen.regions.statusBar.start : rawPlainLines.length;
    const belowLines = [];
    for (let i = inputBox.bottomDivider + 1; i < statusStart; i++) {
      const l = rawPlainLines[i];
      if (l && l.trim() && !isStatusLine(l)) {
        belowLines.push(l);
      }
    }
    if (belowLines.length > 0) {
      scopedLines = belowLines;
    }
  }

  const paneLines = scopedLines
    .filter((l) => !isStatusLine(l))
    .map(stripBoxEdge);
  const text = paneLines.join('\n');

  // Condition 1: Active interactive choice prompt (must have active navigation hint ↑/↓ AND menu choices with selection cursor)
  const hasNavCursor = /(?:↑\/↓|Navigate\s*·)/.test(text);
  const hasMenuChoices = /(?:^|\n)\s*(?:[>›❯▶»]|\s)\s*1\.\s+\S[\s\S]*?(?:^|\n)\s*(?:[>›❯▶»]|\s)\s*2\.\s+\S/m.test(text);
  if (hasNavCursor && hasMenuChoices) {
    return true;
  }

  // Condition 2: Permission prompt (requires permission header/question AND explicit affirmative + cancellation choices)
  const hasPermissionHeader = /(?:Requesting|Requires?)\s+permission|Run this command\?|Allow calling this tool\?|Allow access to|Do you want to (?:run|proceed|continue)/i.test(text);
  const hasYesChoice = /(?:(?:[>›❯▶»]|\s)\s*1\.\s*(?:Yes|Allow|Run)|\bYes,\s*(?:run|allow|proceed))\b/i.test(text);
  const hasNoChoice = /(?:(?:[>›❯▶»]|\s)\s*[23]\.\s*(?:No|Cancel|Reject|Deny)|\bNo,\s*cancel)\b/i.test(text);
  if (hasPermissionHeader && hasYesChoice && hasNoChoice) {
    return true;
  }

  // Condition 3: Generic interactive CLI prompt waiting at last non-empty line (e.g. [y/n] or (Y/n))
  let lastLine = '';
  for (let i = paneLines.length - 1; i >= 0; i--) {
    const trimmed = paneLines[i].trim();
    if (trimmed) {
      lastLine = trimmed;
      break;
    }
  }
  if (/(?:\[y\/n\]|\([yY]\/[nN]\)|\[[yY]\/[nN]\])\s*$/i.test(lastLine)) {
    return true;
  }

  return false;
}

/**
 * Classifies a numbered option label into a UI button variant.
 * @param {number} num
 * @param {string} label
 * @returns {{ variant: 'approve'|'always'|'deny'|'custom'|'default', isCustomInput: boolean }}
 */
export function classifyPromptOption(num, label) {
  const lower = (label || '').toLowerCase();
  const isCustomInput =
    /\b(?:tell\s+.*what to do|type\s+(?:something|a\s+response|custom|your)|custom\s+(?:response|reply|instruction)|other\s*\(\s*type|feedback|provide\s+instructions)\b/i.test(lower);
  if (isCustomInput) {
    return { variant: 'custom', isCustomInput: true };
  }
  if (/^(?:no|cancel|reject|deny|skip|decline)\b/i.test(lower)) {
    return { variant: 'deny', isCustomInput: false };
  }
  if (/always|don'?t ask again|this session|this workspace|allow all/i.test(lower)) {
    return { variant: 'always', isCustomInput: false };
  }
  if (/^(?:yes|allow|run|proceed|approve|accept|continue|confirm)\b/i.test(lower)) {
    return { variant: 'approve', isCustomInput: false };
  }
  return { variant: 'default', isCustomInput: false };
}

/**
 * Parses an active permission/confirmation prompt from the visible tmux pane content.
 * Returns null if no confirmation prompt is detected.
 * @param {string} paneContent
 * @returns {Object|null}
 */
export function parsePanePrompt(paneContent) {
  if (!isPaneAwaitingConfirmation(paneContent)) return null;

  const allRawLines = paneContent.split('\n');
  while (allRawLines.length > 0 && !stripAnsi(allRawLines[allRawLines.length - 1]).trim()) {
    allRawLines.pop();
  }
  const rawLines = allRawLines.slice(-60);
  const plainLines = rawLines.map(stripAnsi);

  const isDividerOrBorder = (line) => /^[\s─━═╭╮╰╯┌┐└┘│┃├┤┬┴┼]+$/.test(line);
  const isNavHint = (line) => /(?:↑\/↓|Navigate\s*·|Enter\s+Select|Esc\s+(?:to\s+)?Cancel|Esc\s+to\s+dismiss)/i.test(line);
  const isStatusLine = (line) => /Context:\s*\d+%.*Daily Left/i.test(line) || /^Quota\s+\d+[hd]/i.test(line);
  const stripBoxEdge = (line) => line.replace(/^\s*[│┃]\s?/, '').replace(/\s?[│┃]\s*$/, '');
  const stripAnsiBoxEdge = (line) =>
    line
      .replace(/^((?:\x1b\[[0-9;]*m)*)\s*[│┃]((?:\x1b\[[0-9;]*m)*)\s?/, '$1$2')
      .replace(/\s?[│┃]((?:\x1b\[[0-9;]*m)*)\s*$/, '$1');

  const optionStartRegex = /^\s*(?:([>›❯▶»])\s*)?(\d+)\.\s+(.+)$/;
  const isQuestionHeaderLine = (line) => /^\s*\?\s+\S/.test(line);

  const collectOptionGroup = (startIdx) => {
    const group = [];
    let endIdx = startIdx;
    for (let i = startIdx; i < plainLines.length; i++) {
      const cleaned = stripBoxEdge(plainLines[i]);
      if (
        isDividerOrBorder(cleaned) ||
        isNavHint(cleaned) ||
        isStatusLine(cleaned) ||
        isQuestionHeaderLine(cleaned)
      ) {
        break;
      }
      const match = cleaned.match(optionStartRegex);
      if (match) {
        const num = parseInt(match[2], 10);
        if (group.length > 0 && num <= group[group.length - 1].number) {
          break;
        }
        group.push({
          number: num,
          label: match[3].trim(),
          selected: Boolean(match[1])
        });
        endIdx = i;
      } else if (group.length > 0) {
        const trimmed = cleaned.trim();
        if (!trimmed) break;
        // Wrapped continuation of previous option
        group[group.length - 1].label += ' ' + trimmed;
        endIdx = i;
      }
    }
    return { options: group, startIdx, endIdx, hasSelected: group.some((o) => o.selected) };
  };

  // Gather candidate option groups starting with "1. ..." in the bottom 45 lines.
  // When multiple questions are rendered at once, prefer the last group that has
  // an active selection cursor ([>›❯▶»]); otherwise fall back to the last group in
  // the bottom 25 lines so earlier numbered lists in chat output are ignored.
  const allGroupsFloor = Math.max(0, plainLines.length - 45);
  const lastGroupFloor = Math.max(0, plainLines.length - 25);
  const candidateGroups = [];
  for (let i = allGroupsFloor; i < plainLines.length; i++) {
    const cleaned = stripBoxEdge(plainLines[i]);
    if (isDividerOrBorder(cleaned) || isNavHint(cleaned) || isStatusLine(cleaned)) continue;
    const match = cleaned.match(optionStartRegex);
    if (match && parseInt(match[2], 10) === 1) {
      const group = collectOptionGroup(i);
      if (group.options.length >= 2) {
        candidateGroups.push(group);
        i = group.endIdx;
      }
    }
  }

  let chosenGroup = null;
  for (let i = candidateGroups.length - 1; i >= 0; i--) {
    if (candidateGroups[i].hasSelected) {
      chosenGroup = candidateGroups[i];
      break;
    }
  }
  if (!chosenGroup) {
    for (let i = candidateGroups.length - 1; i >= 0; i--) {
      if (candidateGroups[i].startIdx >= lastGroupFloor) {
        chosenGroup = candidateGroups[i];
        break;
      }
    }
  }

  const options = chosenGroup ? chosenGroup.options : [];
  const firstOptionIdx = chosenGroup ? chosenGroup.startIdx : -1;

  if (options.length >= 2) {
    // Extract title, reason & context (including ANSI-colored diff blocks) from lines above firstOptionIdx
    const headerPlain = [];
    const headerRaw = [];
    let consecutiveBlanks = 0;
    let seenDivider = false;
    const isTopBoxBorder = (line) => /^\s*[╭┌][─━═]+[╮┐]\s*$/.test(line);
    const isBottomBoxBorder = (line) => /^\s*[╰└][─━═]+[╯┘]\s*$/.test(line);
    const isChatBoundary = (line) => /^(?:●\s+|▸\s*(?:Thought|Thinking)|[>›❯]\s+\S)/.test(line);
    const isPromptHeaderLine = (line) =>
      /(?:Requesting|Requires?)\s+permission|Run this command\?|Allow (?:calling|editing|writing|reading|access)|Do you want to /i.test(line);
    const isDiffMarker = (line) =>
      /^(?:diff --git\s+|index\s+[0-9a-f]+\.\.[0-9a-f]+|---\s+\S|\+\+\+\s+\S|@@\s+[-+0-9,\s]+@@)/.test(line);
    const isCodeFence = (line) => /^```/.test(line);

    const headerFloor = Math.max(0, firstOptionIdx - 45);
    let inDiffOrCode = false;
    for (let i = firstOptionIdx - 1; i >= headerFloor; i--) {
      const candidate = stripBoxEdge(plainLines[i]).trim();
      if (isTopBoxBorder(candidate)) break;
      if (isDiffMarker(candidate) || isCodeFence(candidate)) {
        inDiffOrCode = true;
        break;
      }
    }

    let inCodeFence = false;
    for (let i = firstOptionIdx - 1; i >= headerFloor; i--) {
      const cleanedPlain = stripBoxEdge(plainLines[i]).trim();
      const cleanedRaw = stripAnsiBoxEdge(rawLines[i]).replace(/\s+$/, '');

      if (isCodeFence(cleanedPlain)) {
        inCodeFence = !inCodeFence;
        headerPlain.unshift(cleanedPlain);
        headerRaw.unshift(cleanedRaw);
        continue;
      }

      if (!inDiffOrCode && !inCodeFence && isChatBoundary(cleanedPlain)) {
        break;
      }
      if (isBottomBoxBorder(cleanedPlain)) {
        continue;
      }
      if (isTopBoxBorder(cleanedPlain)) {
        const aboveIdx = i - 1;
        if (aboveIdx >= 0) {
          const abovePlain = stripBoxEdge(plainLines[aboveIdx]).trim();
          const aboveRaw = stripAnsiBoxEdge(rawLines[aboveIdx]).replace(/\s+$/, '');
          if (abovePlain && !isDividerOrBorder(abovePlain) && !isChatBoundary(abovePlain)) {
            headerPlain.unshift(abovePlain);
            headerRaw.unshift(aboveRaw);
          }
        }
        break;
      }
      if (isDividerOrBorder(cleanedPlain)) {
        // A horizontal divider inside a prompt often separates the section title (e.g. "Command" / "Edit") or diff from the question.
        // Keep scanning upward if we haven't crossed a divider yet; if we hit a second divider above, stop.
        if (seenDivider && headerPlain.length > 0 && !inDiffOrCode && !inCodeFence) break;
        seenDivider = true;
        continue;
      }
      if (!cleanedPlain) {
        consecutiveBlanks += 1;
        if (headerPlain.length > 0) {
          if (!inDiffOrCode && !inCodeFence && consecutiveBlanks >= 2) break;
          // If we already passed the top section divider (e.g. above "Command"), a blank line ends the prompt block
          if (!inDiffOrCode && !inCodeFence && seenDivider && /^(?:Command|Edit|Write|Read|Bash|Tool)\b/i.test(headerPlain[0])) {
            break;
          }
          headerPlain.unshift('');
          headerRaw.unshift('');
        }
        continue;
      }
      // When scanning upward in a multi-question prompt, stop before an earlier question's numbered options
      if (!inDiffOrCode && !inCodeFence && headerPlain.length > 0 && optionStartRegex.test(cleanedPlain)) {
        break;
      }
      consecutiveBlanks = 0;
      headerPlain.unshift(cleanedPlain);
      headerRaw.unshift(cleanedRaw);
      // Include the current question's "? ..." header line, then stop so earlier questions aren't pulled in
      if (!inDiffOrCode && !inCodeFence && isQuestionHeaderLine(cleanedPlain)) {
        break;
      }
    }

    // Trim leading/trailing blank lines in header
    while (headerPlain.length > 0 && !headerPlain[0]) {
      headerPlain.shift();
      headerRaw.shift();
    }
    while (headerPlain.length > 0 && !headerPlain[headerPlain.length - 1]) {
      headerPlain.pop();
      headerRaw.pop();
    }

    // Extract Reason line(s) and question title cleanly from header lines
    let reason = '';
    const filteredPlain = [];
    const filteredRaw = [];
    for (let idx = 0; idx < headerPlain.length; idx++) {
      if (/^Reason:\s*\S/i.test(headerPlain[idx])) {
        reason = reason ? `${reason}\n${headerPlain[idx]}` : headerPlain[idx];
      } else {
        filteredPlain.push(headerPlain[idx]);
        filteredRaw.push(headerRaw[idx]);
      }
    }

    let title = 'Permission Required';
    if (filteredPlain.length > 0) {
      const lastIdx = filteredPlain.length - 1;
      const lastLine = filteredPlain[lastIdx];
      const firstLine = filteredPlain[0];
      if (isQuestionHeaderLine(firstLine)) {
        // Join a "? ..." question and any wrapped continuation lines into the title
        const questionLines = [firstLine.replace(/^\s*\?\s+/, '')];
        let consumeCount = 1;
        while (consumeCount < filteredPlain.length && filteredPlain[consumeCount].trim()) {
          questionLines.push(filteredPlain[consumeCount].trim());
          consumeCount += 1;
        }
        title = questionLines.join(' ');
        filteredPlain.splice(0, consumeCount);
        filteredRaw.splice(0, consumeCount);
      } else if (isPromptHeaderLine(lastLine) || /^(?:Accept\s+this\s+file\s+edit|Apply\s+this\s+edit|Save\s+changes)\?/i.test(lastLine) || /\?$/.test(lastLine)) {
        title = lastLine;
        filteredPlain.pop();
        filteredRaw.pop();
      } else if (isPromptHeaderLine(firstLine) || /\?$/.test(firstLine) || filteredPlain.length === 1) {
        title = firstLine;
        filteredPlain.shift();
        filteredRaw.shift();
      } else {
        title = firstLine;
        filteredPlain.shift();
        filteredRaw.shift();
      }
    }

    const context = filteredPlain.join('\n').trim();
    const contextRawSlice = filteredRaw;
    while (contextRawSlice.length > 0 && !stripAnsi(contextRawSlice[0]).trim()) {
      contextRawSlice.shift();
    }
    while (contextRawSlice.length > 0 && !stripAnsi(contextRawSlice[contextRawSlice.length - 1]).trim()) {
      contextRawSlice.pop();
    }
    const contextAnsi = contextRawSlice.join('\n');

    const enrichedOptions = options.map((opt) => {
      const { variant, isCustomInput } = classifyPromptOption(opt.number, opt.label);
      return {
        number: opt.number,
        label: opt.label,
        selected: opt.selected,
        variant,
        isCustomInput,
        key: String(opt.number)
      };
    });

    return {
      kind: 'numbered',
      title,
      reason,
      context,
      contextAnsi,
      options: enrichedOptions
    };
  }

  // Fallback for [y/n] or (Y/n) prompts
  const nonEmptyIdx = [];
  for (let i = 0; i < plainLines.length; i++) {
    const t = stripBoxEdge(plainLines[i]).trim();
    if (t && !isDividerOrBorder(t)) nonEmptyIdx.push(i);
  }
  const lastIdx = nonEmptyIdx[nonEmptyIdx.length - 1];
  const lastLine = lastIdx !== undefined ? stripBoxEdge(plainLines[lastIdx]).trim() : 'Confirmation required';
  const contextIdxs = nonEmptyIdx.slice(-4, -1);
  const context = contextIdxs.map((idx) => stripBoxEdge(plainLines[idx]).trim()).join('\n').trim();
  const contextAnsi = contextIdxs.map((idx) => stripAnsiBoxEdge(rawLines[idx]).replace(/\s+$/, '')).join('\n');
  return {
    kind: 'yn',
    title: lastLine,
    context,
    contextAnsi,
    options: [
      { number: 1, label: 'Yes', selected: false, variant: 'approve', isCustomInput: false, key: 'y\r' },
      { number: 2, label: 'No', selected: false, variant: 'deny', isCustomInput: false, key: 'n\r' }
    ]
  };
}

/**
 * Checks if a session's visible tmux pane is thinking or waiting for user confirmation
 * @param {string} sessionName
 * @returns {Promise<{ awaiting: boolean, thinking: boolean, prompt: Object|null }>}
 */
export function inspectSessionPane(sessionName) {
  return new Promise((resolve) => {
    if (!sessionName) return resolve({ awaiting: false, thinking: false, prompt: null });
    const sanitized = sanitizeSessionName(sessionName);
    execFile(
      'tmux',
      ['capture-pane', '-e', '-t', `=${sanitized}:`, '-p'],
      { encoding: 'utf-8', timeout: 2500, env: { ...process.env, PATH: AUGMENTED_PATH } },
      (err, stdout) => {
        if (err || !stdout) {
          return resolve({ awaiting: false, thinking: false, prompt: null });
        }
        const awaiting = isPaneAwaitingConfirmation(stdout);
        const thinking = !awaiting && isPaneThinking(stdout);
        const prompt = awaiting ? parsePanePrompt(stdout) : null;
        resolve({ awaiting, thinking, prompt });
      }
    );
  });
}

/**
 * Checks if a session's visible tmux pane is waiting for user confirmation or input
 * @param {string} sessionName
 * @returns {Promise<boolean>}
 */
export async function checkSessionAwaitingInput(sessionName) {
  const { awaiting } = await inspectSessionPane(sessionName);
  return awaiting;
}

/**
 * Broadcasts the current list of active tmux sessions to all connected WebSocket clients
 * @param {Array} [sessions]
 */
export function broadcastSessionsList(sessions = null) {
  if (!wssInstance) return;
  const currentSessions = sessions || listSessions();
  const signature = getSessionsSignature(currentSessions);
  lastSessionsHash = signature;

  // Prune notification states and session labels for sessions that no longer exist
  const activeNames = new Set(currentSessions.map((s) => s.name));
  for (const name of sessionStates.keys()) {
    if (!activeNames.has(name)) {
      sessionStates.delete(name);
      sessionPrompts.delete(name);
      pendingInputMisses.delete(name);
      dismissedPromptSessions.delete(name);
    }
  }
  pruneSessionLabels(Array.from(activeNames));

  const msg = JSON.stringify({
    type: 'sessions_changed',
    sessions: currentSessions
  });

  wssInstance.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(msg);
      } catch (e) {}
    }
  });
}

/**
 * Broadcasts a session rename event to all connected WebSocket clients
 * @param {string} oldName
 * @param {string} newName
 */
export function broadcastSessionRenamed(oldName, newName) {
  if (!wssInstance || !oldName || !newName) return;
  const msg = JSON.stringify({
    type: 'session_renamed',
    oldName,
    newName
  });

  wssInstance.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      if (client.sessionName === oldName) {
        client.sessionName = newName;
      }
      try {
        client.send(msg);
      } catch (e) {}
    }
  });
}

/**
 * Transfers notification state tracking when a session is renamed
 * @param {string} oldName
 * @param {string} newName
 */
export function renameSessionTracking(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;
  if (sessionStates.has(oldName)) {
    sessionStates.set(newName, sessionStates.get(oldName));
    sessionStates.delete(oldName);
  }
  if (sessionPrompts.has(oldName)) {
    sessionPrompts.set(newName, sessionPrompts.get(oldName));
    sessionPrompts.delete(oldName);
  }
  if (pendingInputMisses.has(oldName)) {
    pendingInputMisses.set(newName, pendingInputMisses.get(oldName));
    pendingInputMisses.delete(oldName);
  }
  if (dismissedPromptSessions.has(oldName)) {
    dismissedPromptSessions.delete(oldName);
    dismissedPromptSessions.add(newName);
  }
}

/**
 * Broadcasts the current session labels to all connected WebSocket clients
 * @param {Record<string, string>} [labels]
 */
export function broadcastSessionLabels(labels = null) {
  if (!wssInstance) return;
  const currentLabels = labels || getSessionLabels();
  const msg = JSON.stringify({
    type: 'session_labels_changed',
    labels: currentLabels
  });

  wssInstance.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(msg);
      } catch (e) {}
    }
  });
}

/**
 * Stream handler when braille spinner characters (thinking/running) are streamed.
 * Lifts prompt dismissal tracking so future prompts will notify.
 * @param {string} sessionName
 */
let isCheckingSessions = false;

/**
 * Checks if tmux session list changed and inspects active sessions for permission prompts
 */
export async function checkSessionChanges() {
  if (isCheckingSessions) return;
  isCheckingSessions = true;
  try {
    const currentSessions = await listSessionsAsync();
    const signature = getSessionsSignature(currentSessions);
    if (signature !== lastSessionsHash) {
      broadcastSessionsList(currentSessions);
    }

    // Inspect active session panes concurrently for permission prompts / interactive menus
    await Promise.all(currentSessions.map(async (session) => {
      const { awaiting, thinking, prompt } = await inspectSessionPane(session.name);
      const currentState = sessionStates.get(session.name);

      if (thinking) {
        // Active thinking state detected via braille characters (e.g. ⣻):
        // Agent is working; reset dismissed prompt tracking so the next prompt will notify
        pendingInputMisses.delete(session.name);
        dismissedPromptSessions.delete(session.name);
        sessionPrompts.delete(session.name);
        if (currentState === 'input') {
          sessionStates.set(session.name, null);
          broadcastSessionNotification(session.name, null);
        }
        return;
      }

      if (awaiting) {
        pendingInputMisses.delete(session.name);
        const prevPromptJson = sessionPrompts.has(session.name) ? JSON.stringify(sessionPrompts.get(session.name)) : null;
        const nextPromptJson = prompt ? JSON.stringify(prompt) : null;
        if (prompt) {
          sessionPrompts.set(session.name, prompt);
        } else {
          sessionPrompts.delete(session.name);
        }

        // If user already dismissed notifications for this prompt, do not re-notify
        if (dismissedPromptSessions.has(session.name)) {
          return;
        }
        if (currentState !== 'input' || prevPromptJson !== nextPromptJson) {
          sessionStates.set(session.name, 'input');
          broadcastSessionNotification(session.name, 'input', prompt);
        }
      } else {
        // Prompt is no longer on screen: debounce before resetting dismissed status
        const misses = (pendingInputMisses.get(session.name) || 0) + 1;
        pendingInputMisses.set(session.name, misses);
        if (misses >= 3) {
          pendingInputMisses.delete(session.name);
          dismissedPromptSessions.delete(session.name);
          sessionPrompts.delete(session.name);
          if (currentState === 'input') {
            sessionStates.set(session.name, null);
            broadcastSessionNotification(session.name, null);
          }
        }
      }
    }));
  } catch (e) {}
  finally {
    isCheckingSessions = false;
  }
}

/**
 * Broadcasts quota updates to all connected browser WebSockets
 * @param {Object} quota
 */
export function broadcastQuota(quota) {
  if (!wssInstance || !quota) return;
  const msg = JSON.stringify({
    type: 'quota_changed',
    quota
  });
  wssInstance.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      try {
        client.send(msg);
      } catch (e) {}
    }
  });
}

/**
 * Broadcasts notification state changes to all connected browser WebSockets
 * @param {string} session
 * @param {'settled'|'input'|null} state
 */
let lastActiveClient = {
  clientId: null,
  pushEndpoint: null
};

export function setLastActiveClient(clientId, pushEndpoint = null) {
  if (clientId) {
    const nextEndpoint = pushEndpoint || null;
    const changed = lastActiveClient.clientId !== clientId || lastActiveClient.pushEndpoint !== nextEndpoint;
    lastActiveClient = {
      clientId,
      pushEndpoint: nextEndpoint
    };
    if (changed) {
      console.log(`[ActiveClient] Switched to ${clientId} (push: ${nextEndpoint ? 'yes' : 'no'})`);
    }
  }
}

export function broadcastSessionNotification(session, state, prompt = null) {
  if (!wssInstance || !session) return;
  const resolvedPrompt = state === 'input' ? (prompt || sessionPrompts.get(session) || null) : null;
  const msg = JSON.stringify({
    type: 'session_notification',
    session,
    state,
    prompt: resolvedPrompt,
    targetClientId: lastActiveClient.clientId
  });
  let anyClientVisible = false;
  wssInstance.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      if (client.isVisible) {
        anyClientVisible = true;
      }
      try {
        client.send(msg);
      } catch (e) {}
    }
  });

  if (state === 'input' || state === 'settled') {
    if (lastActiveClient.pushEndpoint || !anyClientVisible) {
      const body = state === 'input' ? 'Session awaiting input' : 'Turn completed';
      console.log(`[Push] Triggering '${state}' for '${session}' (target: ${lastActiveClient.pushEndpoint ? 'lastActive' : 'all'}, anyClientVisible: ${anyClientVisible})`);
      sendPushNotification(
        {
          title: `agy: ${session}`,
          body,
          session,
          state,
          tag: `agy-${session}`
        },
        { targetEndpoint: lastActiveClient.pushEndpoint || null }
      ).catch(() => {});
    } else {
      console.log(`[Push] Skipped '${state}' for '${session}' (anyClientVisible: ${anyClientVisible}, lastActivePush: no)`);
    }
  }
}

/**
 * Handles incoming lifecycle events from Antigravity hooks
 * @param {Object} payload
 * @param {string} payload.event - 'pre_invocation' | 'stop' | 'ask_question'
 * @param {string} payload.session - session or directory name
 * @param {string} [payload.workspacePath] - directory path of workspace
 * @param {string} [payload.conversationId]
 * @param {string} [payload.toolCall]
 */
export function handleLifecycleHookEvent({ event, session, workspacePath, conversationId, toolCall }) {
  const currentSessions = listSessions();
  let targetSession = null;
  const normalizedWp = workspacePath ? path.resolve(workspacePath) : null;

  // 1. Direct match: passed session name matches an active tmux session directly
  if (session) {
    const sessionMatch = currentSessions.find((s) => s.name === session);
    if (sessionMatch) {
      targetSession = sessionMatch.name;
    }
  }

  // 2. Match by workspacePath if session was mismatched or not found
  if (!targetSession && normalizedWp) {
    const cwdMatches = currentSessions.filter((s) => s.cwd && path.resolve(s.cwd) === normalizedWp);
    if (cwdMatches.length === 1) {
      targetSession = cwdMatches[0].name;
    } else if (cwdMatches.length > 1) {
      const exactNameMatch = cwdMatches.find((s) => s.name === session);
      targetSession = exactNameMatch ? exactNameMatch.name : cwdMatches[0].name;
    }
  }

  // 3. Fallback to passed session name if it exists in currentSessions
  if (!targetSession && session && currentSessions.some((s) => s.name === session)) {
    targetSession = session;
  }

  // 4. Final fallback to passed session name
  if (!targetSession && session) {
    targetSession = session;
  }

  if (!targetSession) return;

  if (conversationId && typeof conversationId === 'string') {
    sessionConversationIds.set(targetSession, conversationId.trim());
  }

  console.log(`[LifecycleHook] Received event '${event}' for session '${targetSession}' (original: '${session || ''}', workspace: '${workspacePath || ''}')`);
  touchWakelock();

  if (event === 'pre_invocation') {
    // Agent started thinking/working: clear notification state
    pendingInputMisses.delete(targetSession);
    dismissedPromptSessions.delete(targetSession);
    sessionStates.set(targetSession, null);
    broadcastSessionNotification(targetSession, null);
  } else if (event === 'stop') {
    // Agent finished turn: notify turn completed
    pendingInputMisses.delete(targetSession);
    dismissedPromptSessions.delete(targetSession);
    sessionStates.set(targetSession, 'settled');
    broadcastSessionNotification(targetSession, 'settled');
  } else if (event === 'ask_question' || (event === 'pre_tool_use' && toolCall === 'ask_question')) {
    // Agent is asking a question: user input is required
    pendingInputMisses.delete(targetSession);
    dismissedPromptSessions.delete(targetSession);
    sessionStates.set(targetSession, 'input');
    broadcastSessionNotification(targetSession, 'input');
  } else if (event === 'pre_tool_use') {
    // Agent called a tool (e.g. run_command, write_to_file) that might request permission.
    // Reset dismissed state since this is a new tool invocation that may prompt.
    dismissedPromptSessions.delete(targetSession);
    scheduleToolPermissionChecks(targetSession);
  } else if (event === 'post_tool_use') {
    // Tool completed: if session was in 'input' state, clear it
    if (sessionStates.get(targetSession) === 'input') {
      pendingInputMisses.delete(targetSession);
      sessionStates.set(targetSession, null);
      broadcastSessionNotification(targetSession, null);
    }
  }
}

/**
 * Schedules fast pane checks following a pre_tool_use hook event
 * @param {string} sessionName
 */
export function scheduleToolPermissionChecks(sessionName) {
  if (!sessionName) return;
  const delays = [100, 300, 700];
  for (const delay of delays) {
    setTimeout(async () => {
      // Don't overwrite if session has already changed to another state (like 'settled')
      if (sessionStates.get(sessionName) === 'settled') return;
      if (dismissedPromptSessions.has(sessionName)) return;
      const { awaiting, prompt } = await inspectSessionPane(sessionName);
      if (awaiting && sessionStates.get(sessionName) !== 'input') {
        pendingInputMisses.delete(sessionName);
        if (prompt) {
          sessionPrompts.set(sessionName, prompt);
        }
        sessionStates.set(sessionName, 'input');
        broadcastSessionNotification(sessionName, 'input', prompt);
      }
    }, delay);
  }
}

/**
 * Mark that a user interaction started a turn (clears existing badge)
 * @param {string} sessionName
 */
export function markTurnStarted(sessionName) {
  if (!sessionName) return;
  pendingInputMisses.delete(sessionName);
  dismissedPromptSessions.delete(sessionName);
  sessionPrompts.delete(sessionName);
  const prevState = sessionStates.get(sessionName);
  sessionStates.set(sessionName, null);
  if (prevState) {
    broadcastSessionNotification(sessionName, null);
  }
}

/**
 * Clears active notification state for a session and suppresses repeat notifications for current prompt
 * @param {string} sessionName
 */
export function clearNotification(sessionName) {
  if (!sessionName) return;
  pendingInputMisses.delete(sessionName);
  dismissedPromptSessions.add(sessionName);
  sessionPrompts.delete(sessionName);
  const prevState = sessionStates.get(sessionName);
  sessionStates.set(sessionName, null);
  if (prevState) {
    broadcastSessionNotification(sessionName, null);
  }
}

/**
 * Returns a map of all currently active notifications across sessions
 * @returns {Record<string, 'settled'|'input'>}
 */
export function getAllNotificationStates() {
  const states = {};
  for (const [name, state] of sessionStates.entries()) {
    if (state) {
      states[name] = state;
    }
  }
  return states;
}

export function getSessionConversationId(sessionName) {
  if (!sessionName) return null;
  return sessionConversationIds.get(sessionName) || null;
}

/**
 * Returns a map of all currently active parsed prompts across sessions
 * @returns {Record<string, Object>}
 */
export function getAllSessionPrompts() {
  const prompts = {};
  for (const [name, prompt] of sessionPrompts.entries()) {
    if (prompt && sessionStates.get(name) === 'input') {
      prompts[name] = prompt;
    }
  }
  return prompts;
}

/**
 * Initialize the session monitor with the WebSocket server instance and periodic polling
 * @param {import('ws').WebSocketServer} wss
 */
export function initSessionMonitor(wss) {
  wssInstance = wss;
  try {
    const initialSessions = listSessions();
    lastSessionsHash = getSessionsSignature(initialSessions);
  } catch (e) {}

  if (unsubscribeLabels) {
    unsubscribeLabels();
  }
  unsubscribeLabels = onSessionLabelsChange((labels) => {
    broadcastSessionLabels(labels);
  });

  if (monitorInterval) {
    clearInterval(monitorInterval);
  }
  // Check tmux sessions and prompt states every 750ms
  monitorInterval = setInterval(checkSessionChanges, 750);
}

/**
 * Stops session monitor and polling timer
 */
export function stopSessionMonitor() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
  if (unsubscribeLabels) {
    unsubscribeLabels();
    unsubscribeLabels = null;
  }
  sessionStates.clear();
  sessionPrompts.clear();
  pendingInputMisses.clear();
  dismissedPromptSessions.clear();
  wssInstance = null;
}

export default {
  initSessionMonitor,
  stopSessionMonitor,
  broadcastSessionsList,
  broadcastSessionLabels,
  broadcastSessionRenamed,
  renameSessionTracking,
  checkSessionChanges,
  broadcastQuota,
  handleLifecycleHookEvent,
  scheduleToolPermissionChecks,
  inspectSessionPane,
  checkSessionAwaitingInput,
  isPaneThinking,
  isPaneAwaitingConfirmation,
  parsePanePrompt,
  markTurnStarted,
  clearNotification,
  getAllNotificationStates,
  getAllSessionPrompts
};

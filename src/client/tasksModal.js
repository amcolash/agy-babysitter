import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('tasks-modal-overlay');
const sessionEl = document.getElementById('tasks-modal-session');
const loadingEl = document.getElementById('tasks-modal-loading');
const statusEl = document.getElementById('tasks-modal-status');
const listViewEl = document.getElementById('tasks-list-view');
const listEl = document.getElementById('tasks-modal-list');
const rawEl = document.getElementById('tasks-modal-raw');
const outputViewEl = document.getElementById('tasks-output-view');
const outputTitleEl = document.getElementById('tasks-output-title');
const outputMetaEl = document.getElementById('tasks-output-meta');
const outputContentEl = document.getElementById('tasks-output-content');
const btnOutputBack = document.getElementById('btn-tasks-output-back');
const btnToggleRaw = document.getElementById('btn-toggle-tasks-raw');
const btnRefresh = document.getElementById('btn-refresh-tasks-modal');
const btnClose = document.getElementById('btn-close-tasks-modal');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let isBusy = false;
let pollTimer = null;
let pointerDownOnBackdrop = false;
let lastTasksSignature = '';
let viewMode = 'list'; // 'list' | 'output'
let activeOutputTask = null;
let outputLines = [];
let lastRangeStart = null;
let lastRangeEnd = null;
let lastTotalLines = null;
let lastOutputSignature = '';
let lastTasksData = null;

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'tasks', {
    showRaw,
    viewMode,
    activeOutputTask,
    outputLines: outputLines.slice(),
    lastRangeStart,
    lastRangeEnd,
    lastTotalLines,
    lastTasksData
  });
}

function hideTasksOverlay() {
  isOpen = false;
  activeSession = null;
  stopPolling();
  if (overlay) overlay.classList.add('hidden');
}

function resetOutputBuffer() {
  outputLines = [];
  lastRangeStart = null;
  lastRangeEnd = null;
  lastTotalLines = null;
  lastOutputSignature = '';
}

const POLL_INTERVAL_MS = 600;
const OUTPUT_POLL_INTERVAL_MS = 300;

function getStatusBadge(status) {
  switch (status) {
    case 'stalled':
      return { label: 'Stalled', cls: 'bg-doom-red/20 text-doom-red border-doom-red/50 animate-pulse' };
    case 'running':
      return { label: 'Running', cls: 'bg-doom-blue/20 text-doom-blue border-doom-blue/50' };
    case 'completed':
      return { label: 'Done', cls: 'bg-doom-green/20 text-doom-green border-doom-green/40' };
    case 'failed':
      return { label: 'Failed', cls: 'bg-doom-red/20 text-doom-red border-doom-red/40' };
    case 'killed':
      return { label: 'Killed', cls: 'bg-doom-bg text-doom-fg-dark border-doom-border' };
    default:
      return { label: 'Active', cls: 'bg-doom-yellow/15 text-doom-yellow border-doom-yellow/40' };
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function setViewMode(mode) {
  const prevMode = viewMode;
  viewMode = mode === 'output' ? 'output' : 'list';
  if (listViewEl) listViewEl.classList.toggle('hidden', viewMode === 'output');
  if (outputViewEl) outputViewEl.classList.toggle('hidden', viewMode !== 'output');
  if (btnToggleRaw) btnToggleRaw.classList.toggle('hidden', viewMode === 'output');
  if (isOpen && prevMode !== viewMode) {
    startPolling();
  }
}

function startPolling() {
  stopPolling();
  const interval = viewMode === 'output' ? OUTPUT_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
  pollTimer = setInterval(() => {
    if (!isOpen || isBusy || !activeSession) return;
    if (viewMode === 'output') {
      fetchTaskOutput(true);
    } else {
      fetchTasks(false, true);
    }
  }, interval);
}

function renderTasksData(data, forceRender = false) {
  if (!listEl || !rawEl || !statusEl) return;
  lastTasksData = data;
  syncModalState();

  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const plainText = data?.plain || '';
  rawEl.textContent = plainText || 'No output captured.';

  const signature = JSON.stringify({
    isOpen: Boolean(data?.isOpen),
    emptyMessage: data?.emptyMessage || '',
    tasks: tasks.map((t) => ({
      index: t.index,
      title: t.title,
      status: t.status,
      elapsed: t.elapsed,
      selected: t.selected,
      details: t.details
    }))
  });
  if (!forceRender && signature === lastTasksSignature) {
    return;
  }
  lastTasksSignature = signature;

  listEl.innerHTML = '';

  if (tasks.length === 0) {
    if (data?.emptyMessage) {
      statusEl.textContent = data.emptyMessage;
      statusEl.classList.remove('hidden');
      rawEl.classList.toggle('hidden', !showRaw);
    } else {
      statusEl.textContent = data?.isOpen
        ? 'No tasks parsed — showing raw output.'
        : 'Tasks view did not appear in the terminal. Check raw output or try refreshing.';
      statusEl.classList.remove('hidden');
      rawEl.classList.remove('hidden');
    }
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);

  tasks.forEach((task) => {
    const badge = getStatusBadge(task.status);
    const canKill = task.status === 'stalled' || task.status === 'running' || task.status === 'unknown';

    const card = document.createElement('div');
    card.className = `flex flex-col gap-2 p-3 rounded-lg bg-doom-bg-dark border transition cursor-pointer hover:border-doom-yellow/60 ${
      task.selected ? 'border-doom-blue/70' : 'border-doom-border'
    }`;
    card.title = 'Click to view task output';
    card.addEventListener('click', () => handleOpenTaskOutput(task));

    const topRow = document.createElement('div');
    topRow.className = 'flex items-start justify-between gap-2';

    const infoCol = document.createElement('div');
    infoCol.className = 'flex flex-col gap-1 min-w-0 flex-1';

    const titleRow = document.createElement('div');
    titleRow.className = 'flex items-center gap-2 flex-wrap';

    const badgeEl = document.createElement('span');
    badgeEl.className = `text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border shrink-0 ${badge.cls}`;
    badgeEl.textContent = badge.label;

    const titleEl = document.createElement('span');
    titleEl.className = 'text-xs sm:text-sm font-semibold text-doom-fg-light break-words';
    titleEl.textContent = task.title;

    titleRow.appendChild(badgeEl);
    titleRow.appendChild(titleEl);
    infoCol.appendChild(titleRow);

    if (task.elapsed) {
      const metaEl = document.createElement('span');
      metaEl.className = 'text-[11px] font-mono text-doom-fg-dark';
      metaEl.textContent = `Elapsed: ${task.elapsed}`;
      infoCol.appendChild(metaEl);
    }

    topRow.appendChild(infoCol);

    if (canKill) {
      const killBtn = document.createElement('button');
      killBtn.type = 'button';
      killBtn.disabled = isBusy;
      killBtn.className =
        'px-2.5 py-1.5 rounded-md bg-doom-red/15 hover:bg-doom-red/30 active:bg-doom-red/40 text-doom-red border border-doom-red/40 text-xs font-bold transition shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
      killBtn.textContent = 'Kill';
      killBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleKillTask(task, killBtn);
      });
      topRow.appendChild(killBtn);
    }

    card.appendChild(topRow);

    if (Array.isArray(task.details) && task.details.length > 0) {
      const detailsEl = document.createElement('div');
      detailsEl.className = 'flex flex-col gap-0.5 pl-2 border-l-2 border-doom-border text-[11px] font-mono text-doom-fg-dark break-words';
      task.details.forEach((line) => {
        const p = document.createElement('div');
        p.textContent = line;
        detailsEl.appendChild(p);
      });
      card.appendChild(detailsEl);
    }

    listEl.appendChild(card);
  });
}

function findLineOverlap(existing, incoming) {
  const maxOverlap = Math.min(existing.length, incoming.length);
  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    const baseOffset = existing.length - k;
    for (let i = 0; i < k; i++) {
      if (existing[baseOffset + i] !== incoming[i]) {
        matches = false;
        break;
      }
    }
    if (matches) return k;
  }
  return 0;
}

function mergeOutputLines(data) {
  const incoming = Array.isArray(data?.lines) ? data.lines : [];
  if (incoming.length === 0) {
    return false;
  }

  const rangeStart = Number.isInteger(data?.rangeStart) ? data.rangeStart : null;
  const rangeEnd = Number.isInteger(data?.rangeEnd) ? data.rangeEnd : null;
  const totalLines = Number.isInteger(data?.totalLines) ? data.totalLines : null;

  if (outputLines.length === 0 || (totalLines !== null && lastTotalLines !== null && totalLines < lastTotalLines)) {
    outputLines = incoming.slice();
    lastRangeStart = rangeStart;
    lastRangeEnd = rangeEnd;
    lastTotalLines = totalLines;
    return true;
  }

  const hasValidRange =
    rangeStart !== null &&
    rangeEnd !== null &&
    rangeStart >= 1 &&
    rangeEnd >= rangeStart;
  const hasPrevRange =
    lastRangeStart !== null &&
    lastRangeEnd !== null &&
    lastRangeStart >= 1 &&
    lastRangeEnd >= lastRangeStart;

  if (hasValidRange && hasPrevRange) {
    // Prefer rangeStart/rangeEnd delta math whenever line numbers are valid and monotonic
    if (rangeEnd <= lastRangeEnd) {
      return false;
    }
    if (rangeStart > lastRangeEnd + 1) {
      const skipped = rangeStart - lastRangeEnd - 1;
      outputLines.push(`... (${skipped} lines skipped) ...`);
      outputLines = outputLines.concat(incoming);
    } else {
      const newCount = Math.min(incoming.length, rangeEnd - lastRangeEnd);
      outputLines = outputLines.concat(incoming.slice(incoming.length - newCount));
    }
  } else {
    // Fall back to suffix overlap only when range metadata is absent/invalid
    const overlap = findLineOverlap(outputLines, incoming);
    if (overlap === incoming.length) {
      lastRangeStart = rangeStart;
      lastRangeEnd = rangeEnd;
      lastTotalLines = totalLines;
      return false;
    }

    if (overlap > 0) {
      outputLines = outputLines.concat(incoming.slice(overlap));
    } else {
      // No overlap and no range metadata: append only if content actually changed
      const prevTail = outputLines.slice(-incoming.length);
      const same = prevTail.length === incoming.length && prevTail.every((l, i) => l === incoming[i]);
      if (same) return false;
      outputLines = outputLines.concat(incoming);
    }
  }

  lastRangeStart = rangeStart;
  lastRangeEnd = rangeEnd;
  lastTotalLines = totalLines;

  if (outputLines.length > 5000) {
    outputLines = outputLines.slice(-5000);
  }
  return true;
}

function renderTaskOutput(data, forceScroll = false) {
  if (!outputContentEl || !outputMetaEl) return;

  const changed = mergeOutputLines(data);
  const sig = `${outputLines.length}|${data?.rangeStart}|${data?.rangeEnd}|${data?.totalLines}`;

  if (data?.totalLines != null && data?.rangeEnd != null) {
    outputMetaEl.textContent = `${data.rangeStart ?? 1}–${data.rangeEnd} of ${data.totalLines} · Live`;
  } else {
    outputMetaEl.textContent = `${outputLines.length} lines · Live`;
  }

  if (!changed && sig === lastOutputSignature && !forceScroll) {
    return;
  }
  lastOutputSignature = sig;

  const wasNearBottom =
    forceScroll ||
    outputContentEl.scrollHeight - outputContentEl.scrollTop - outputContentEl.clientHeight < 40;

  outputContentEl.textContent = outputLines.length > 0 ? outputLines.join('\n') : 'Waiting for task output...';

  if (wasNearBottom) {
    outputContentEl.scrollTop = outputContentEl.scrollHeight;
  }
  syncModalState();
}

async function handleOpenTaskOutput(task) {
  if (!activeSession || isBusy) return;
  isBusy = true;
  activeOutputTask = { index: task.index, title: task.title };
  resetOutputBuffer();

  if (outputTitleEl) outputTitleEl.textContent = task.title || 'Task Output';
  if (outputMetaEl) outputMetaEl.textContent = 'Opening...';
  if (outputContentEl) outputContentEl.textContent = 'Loading task output...';
  setViewMode('output');

  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/tasks/open-output`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIndex: task.index,
        expectedTitle: task.title
      })
    });
    if (!isOpen || viewMode !== 'output') return;
    if (data?.taskTitle && outputTitleEl) {
      outputTitleEl.textContent = data.taskTitle;
    }
    renderTaskOutput(data, true);
  } catch (err) {
    if (!isOpen) return;
    showToast(`Could not open task output: ${err.message}`, 'error');
    setViewMode('list');
    activeOutputTask = null;
  } finally {
    isBusy = false;
  }
}

async function fetchTaskOutput(silent = false) {
  if (!activeSession || viewMode !== 'output') return;
  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/tasks/output`, {
      silent
    });
    if (!isOpen || viewMode !== 'output') return;
    if (data && data.isOpen === false) {
      // Output view closed in TUI (e.g. Esc pressed in terminal)
      setViewMode('list');
      activeOutputTask = null;
      await fetchTasks(false, true);
      return;
    }
    renderTaskOutput(data, false);
  } catch (err) {
    if (!isOpen || silent) return;
    showToast(`Output refresh failed: ${err.message}`, 'error');
  }
}

async function handleBackToList() {
  if (!activeSession || isBusy) return;
  isBusy = true;
  setViewMode('list');
  activeOutputTask = null;
  resetOutputBuffer();

  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/tasks/back`, {
      method: 'POST'
    });
    if (!isOpen) return;
    renderTasksData(data, true);
  } catch (err) {
    if (!isOpen) return;
    await fetchTasks(false, true);
  } finally {
    isBusy = false;
  }
}

async function handleKillTask(task, killBtn) {
  if (!activeSession || isBusy) return;
  isBusy = true;
  if (killBtn) {
    killBtn.disabled = true;
    killBtn.textContent = 'Killing...';
  }

  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/tasks/kill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIndex: task.index,
        expectedTitle: task.title
      })
    });
    if (!isOpen) return;
    renderTasksData(data, true);
    showToast('Sent kill signal to task', 'success');
  } catch (err) {
    if (!isOpen) return;
    showToast(`Kill failed: ${err.message}`, 'error');
    await fetchTasks(false, true);
  } finally {
    isBusy = false;
  }
}

async function fetchTasks(openCommand = true, silent = false, force = false) {
  if (!activeSession) return;
  if (!silent && loadingEl) loadingEl.classList.remove('hidden');
  if (!silent && statusEl) statusEl.classList.add('hidden');
  if (!silent && listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=tasks`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'tasks', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    if (data?.mode === 'output') {
      resetOutputBuffer();
      if (outputTitleEl) outputTitleEl.textContent = data.taskTitle || 'Task Output';
      setViewMode('output');
      renderTaskOutput(data, true);
      return;
    }
    setViewMode('list');
    renderTasksData(data);
  } catch (err) {
    if (!isOpen) return;
    if (!silent) {
      if (statusEl) {
        statusEl.textContent = `Failed to load tasks: ${err.message}`;
        statusEl.classList.remove('hidden');
      }
      showToast(`Tasks error: ${err.message}`, 'error');
    }
  } finally {
    if (!silent && loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openTasksModal({ force = false } = {}) {
  const session = getCurrentSession();
  if (!session) {
    showToast('No active session selected', 'warning');
    return;
  }

  activeSession = session;
  isOpen = true;
  showRaw = false;
  isBusy = false;
  lastTasksSignature = '';
  activeOutputTask = null;
  resetOutputBuffer();
  setViewMode('list');

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  if (overlay) overlay.classList.remove('hidden');
  lastTasksData = null;
  syncModalState();

  await fetchTasks(true, false, force);
  if (isOpen) {
    startPolling();
  }
}

export async function closeTasksModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'tasks');
  activeOutputTask = null;
  resetOutputBuffer();
  setViewMode('list');
  hideTasksOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'tasks' })
      });
    } catch (e) {
      // Ignore close errors if session ended or offline
    }
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function initTasksModal() {
  if (!overlay) return;

  registerTuiModal('tasks', {
    hideOverlay: hideTasksOverlay,
    restoreForSession: async (session, state = {}) => {
      activeSession = session;
      isOpen = true;
      isBusy = false;
      showRaw = Boolean(state.showRaw);
      lastTasksSignature = '';
      lastOutputSignature = '';
      lastTasksData = state.lastTasksData || null;
      activeOutputTask = state.activeOutputTask || null;
      outputLines = Array.isArray(state.outputLines) ? state.outputLines.slice() : [];
      lastRangeStart = state.lastRangeStart ?? null;
      lastRangeEnd = state.lastRangeEnd ?? null;
      lastTotalLines = state.lastTotalLines ?? null;

      if (sessionEl) sessionEl.textContent = session;
      if (rawEl) rawEl.classList.toggle('hidden', !showRaw);
      if (overlay) overlay.classList.remove('hidden');

      setViewMode(state.viewMode === 'output' ? 'output' : 'list');
      if (viewMode === 'output') {
        if (outputTitleEl) outputTitleEl.textContent = activeOutputTask?.title || 'Task Output';
        if (outputContentEl) {
          outputContentEl.textContent = outputLines.length > 0 ? outputLines.join('\n') : 'Loading task output...';
          outputContentEl.scrollTop = outputContentEl.scrollHeight;
        }
        if (outputMetaEl) {
          outputMetaEl.textContent =
            lastTotalLines != null && lastRangeEnd != null
              ? `${lastRangeStart ?? 1}–${lastRangeEnd} of ${lastTotalLines} · Live`
              : `${outputLines.length} lines · Live`;
        }
        await fetchTaskOutput(true);
      } else {
        if (lastTasksData) {
          renderTasksData(lastTasksData, true);
        }
        await fetchTasks(false, true);
      }

      if (isOpen) {
        startPolling();
      }
    }
  });

  if (btnClose) {
    btnClose.addEventListener('click', () => closeTasksModal());
  }

  if (btnOutputBack) {
    btnOutputBack.addEventListener('click', () => handleBackToList());
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => {
      if (viewMode === 'output') {
        fetchTaskOutput(false);
      } else {
        fetchTasks(false, false);
      }
    });
  }

  if (btnToggleRaw) {
    btnToggleRaw.addEventListener('click', () => {
      showRaw = !showRaw;
      if (rawEl) rawEl.classList.toggle('hidden', !showRaw);
    });
  }

  overlay.addEventListener('pointerdown', (e) => {
    pointerDownOnBackdrop = e.target === overlay;
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && pointerDownOnBackdrop) {
      closeTasksModal();
    }
    pointerDownOnBackdrop = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (viewMode === 'output') {
        handleBackToList();
      } else {
        closeTasksModal();
      }
    }
  }, true);
}

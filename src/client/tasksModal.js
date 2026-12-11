import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';

const overlay = document.getElementById('tasks-modal-overlay');
const sessionEl = document.getElementById('tasks-modal-session');
const loadingEl = document.getElementById('tasks-modal-loading');
const statusEl = document.getElementById('tasks-modal-status');
const listEl = document.getElementById('tasks-modal-list');
const rawEl = document.getElementById('tasks-modal-raw');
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

const POLL_INTERVAL_MS = 600;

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

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (!isOpen || isBusy || !activeSession) return;
    fetchTasks(false, true);
  }, POLL_INTERVAL_MS);
}

function renderTasksData(data, forceRender = false) {
  if (!listEl || !rawEl || !statusEl) return;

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
    card.className = `flex flex-col gap-2 p-3 rounded-lg bg-doom-bg-dark border ${
      task.selected ? 'border-doom-blue/70' : 'border-doom-border'
    }`;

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
      killBtn.addEventListener('click', () => handleKillTask(task, killBtn));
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

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  if (overlay) overlay.classList.remove('hidden');

  await fetchTasks(true, false, force);
  if (isOpen) {
    startPolling();
  }
}

export async function closeTasksModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  isOpen = false;
  activeSession = null;
  stopPolling();

  if (overlay) overlay.classList.add('hidden');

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

  if (btnClose) {
    btnClose.addEventListener('click', () => closeTasksModal());
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => fetchTasks(false, false));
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
      closeTasksModal();
    }
  }, true);
}

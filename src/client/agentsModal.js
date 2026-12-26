import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('agents-modal-overlay');
const sessionEl = document.getElementById('agents-modal-session');
const loadingEl = document.getElementById('agents-modal-loading');
const statusEl = document.getElementById('agents-modal-status');
const listEl = document.getElementById('agents-modal-list');
const rawEl = document.getElementById('agents-modal-raw');
const btnToggleRaw = document.getElementById('btn-toggle-agents-raw');
const btnRefresh = document.getElementById('btn-refresh-agents-modal');
const btnClose = document.getElementById('btn-close-agents-modal');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let lastData = null;
let pointerDownOnBackdrop = false;

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'agents', { showRaw, lastData });
}

function hideAgentsOverlay() {
  isOpen = false;
  activeSession = null;
  if (overlay) overlay.classList.add('hidden');
}

function renderAgentsData(data) {
  if (!listEl || !rawEl || !statusEl) return;
  listEl.innerHTML = '';

  const agents = Array.isArray(data?.agents) ? data.agents : [];
  rawEl.textContent = data?.plain || 'No output captured.';

  if (agents.length === 0) {
    statusEl.textContent = data?.emptyMessage
      ? data.emptyMessage
      : data?.isOpen
        ? 'Could not parse agents — showing raw output.'
        : 'Agents view did not appear in the terminal. Check raw output or try refreshing.';
    statusEl.classList.remove('hidden');
    rawEl.classList.toggle('hidden', Boolean(data?.emptyMessage) && !showRaw);
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);

  agents.forEach((agent) => {
    const card = document.createElement('div');
    card.className = `flex items-center justify-between gap-2 p-3 rounded-lg bg-doom-bg-dark border ${
      agent.selected ? 'border-doom-violet/70 bg-doom-violet/10' : 'border-doom-border'
    }`;

    const left = document.createElement('div');
    left.className = 'flex items-center gap-2 min-w-0';

    const dot = document.createElement('span');
    dot.className = `w-2 h-2 rounded-full shrink-0 ${agent.active ? 'bg-doom-green' : 'bg-doom-border'}`;

    const info = document.createElement('div');
    info.className = 'flex flex-col min-w-0';

    const nameEl = document.createElement('span');
    nameEl.className = 'text-xs sm:text-sm font-semibold text-doom-fg-light truncate';
    nameEl.textContent = agent.name;
    info.appendChild(nameEl);

    if (agent.description) {
      const descEl = document.createElement('span');
      descEl.className = 'text-[11px] text-doom-fg-dark truncate';
      descEl.textContent = agent.description;
      info.appendChild(descEl);
    }

    left.appendChild(dot);
    left.appendChild(info);
    card.appendChild(left);

    if (agent.active) {
      const badge = document.createElement('span');
      badge.className = 'text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-doom-green/20 text-doom-green border border-doom-green/40 shrink-0';
      badge.textContent = 'Active';
      card.appendChild(badge);
    }

    listEl.appendChild(card);
  });
}

async function fetchAgents(openCommand = true, force = false) {
  if (!activeSession) return;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');
  if (listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=agents`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'agents', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    lastData = data;
    syncModalState();
    renderAgentsData(data);
  } catch (err) {
    if (!isOpen) return;
    if (statusEl) {
      statusEl.textContent = `Failed to load agents: ${err.message}`;
      statusEl.classList.remove('hidden');
    }
    showToast(`Agents error: ${err.message}`, 'error');
  } finally {
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openAgentsModal({ force = false } = {}) {
  const session = getCurrentSession();
  if (!session) {
    showToast('No active session selected', 'warning');
    return;
  }

  activeSession = session;
  isOpen = true;
  showRaw = false;
  lastData = null;

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  if (overlay) overlay.classList.remove('hidden');
  syncModalState();

  await fetchAgents(true, force);
}

export async function closeAgentsModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'agents');
  hideAgentsOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'agents' })
      });
    } catch {}
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function initAgentsModal() {
  if (!overlay) return;

  registerTuiModal('agents', {
    hideOverlay: hideAgentsOverlay,
    restoreForSession: async (session, state = {}) => {
      activeSession = session;
      isOpen = true;
      showRaw = Boolean(state.showRaw);
      lastData = state.lastData || null;
      if (sessionEl) sessionEl.textContent = session;
      if (rawEl) rawEl.classList.toggle('hidden', !showRaw);
      if (overlay) overlay.classList.remove('hidden');
      if (lastData) renderAgentsData(lastData);
      await fetchAgents(false);
    }
  });

  if (btnClose) btnClose.addEventListener('click', () => closeAgentsModal());
  if (btnRefresh) btnRefresh.addEventListener('click', () => fetchAgents(false));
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
    if (e.target === overlay && pointerDownOnBackdrop) closeAgentsModal();
    pointerDownOnBackdrop = false;
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeAgentsModal();
    }
  }, true);
}

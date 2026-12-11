import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('quota-modal-overlay');
const sessionEl = document.getElementById('quota-modal-session');
const loadingEl = document.getElementById('quota-modal-loading');
const statusEl = document.getElementById('quota-modal-status');
const listEl = document.getElementById('quota-modal-list');
const rawEl = document.getElementById('quota-modal-raw');
const btnToggleRaw = document.getElementById('btn-toggle-quota-raw');
const btnRefresh = document.getElementById('btn-refresh-quota-modal');
const btnClose = document.getElementById('btn-close-quota-modal');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let lastData = null;
let pointerDownOnBackdrop = false;

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'quota', {
    showRaw,
    lastData
  });
}

function hideQuotaOverlay() {
  isOpen = false;
  activeSession = null;
  if (overlay) overlay.classList.add('hidden');
}

function getBarColorClass(pct, isUsed) {
  if (isUsed) {
    if (pct <= 50) return { bg: 'bg-doom-green', text: 'text-doom-green' };
    if (pct <= 75) return { bg: 'bg-doom-yellow', text: 'text-doom-yellow' };
    return { bg: 'bg-doom-red', text: 'text-doom-red' };
  }
  if (pct >= 60) return { bg: 'bg-doom-green', text: 'text-doom-green' };
  if (pct >= 25) return { bg: 'bg-doom-yellow', text: 'text-doom-yellow' };
  return { bg: 'bg-doom-red', text: 'text-doom-red' };
}

function renderQuotaData(data) {
  if (!listEl || !rawEl || !statusEl) return;
  listEl.innerHTML = '';

  const items = Array.isArray(data?.items) ? data.items : [];
  const plainText = data?.plain || '';

  rawEl.textContent = plainText || 'No output captured.';

  if (items.length === 0) {
    statusEl.textContent = data?.isOpen
      ? 'Could not parse structured quota items — showing raw output.'
      : 'Quota view did not appear in the terminal. Check raw output or try refreshing.';
    statusEl.classList.remove('hidden');
    rawEl.classList.remove('hidden');
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);

  if (data?.account && sessionEl) {
    sessionEl.textContent = `${activeSession} • ${data.account}`;
  }

  let lastRenderedGroup = null;

  items.forEach((item) => {
    const groupName = item.group || '';
    if (groupName && groupName !== lastRenderedGroup) {
      lastRenderedGroup = groupName;
      const sectionWrap = document.createElement('div');
      sectionWrap.className = 'flex flex-col gap-0.5 px-1 pt-2 pb-0.5';

      const sectionHeader = document.createElement('div');
      sectionHeader.className =
        'text-[11px] font-bold uppercase tracking-wider text-doom-blue flex items-center gap-2';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = groupName;
      const lineSpan = document.createElement('span');
      lineSpan.className = 'flex-1 h-px bg-doom-border';
      sectionHeader.appendChild(titleSpan);
      sectionHeader.appendChild(lineSpan);
      sectionWrap.appendChild(sectionHeader);

      if (item.groupModels) {
        const modelsEl = document.createElement('div');
        modelsEl.className = 'text-[10px] text-doom-fg-dark truncate';
        modelsEl.textContent = item.groupModels;
        sectionWrap.appendChild(modelsEl);
      }

      listEl.appendChild(sectionWrap);
    }

    const pct = Math.max(0, Math.min(100, Number(item.percentage) || 0));
    const colors = getBarColorClass(pct, Boolean(item.isUsed));

    const card = document.createElement('div');
    card.className = 'flex flex-col gap-1.5 p-3 rounded-lg bg-doom-bg-dark border border-doom-border';

    const topRow = document.createElement('div');
    topRow.className = 'flex items-center justify-between gap-2';

    const labelEl = document.createElement('span');
    labelEl.className = 'text-xs sm:text-sm font-semibold text-doom-fg-light truncate';
    labelEl.textContent = item.label || 'Quota';

    const pctEl = document.createElement('span');
    pctEl.className = `text-xs sm:text-sm font-bold font-mono shrink-0 ${colors.text}`;
    pctEl.textContent = `${pct.toFixed(1)}% ${item.isUsed ? 'used' : 'left'}`;

    topRow.appendChild(labelEl);
    topRow.appendChild(pctEl);

    const barTrack = document.createElement('div');
    barTrack.className = 'w-full h-2 rounded-full bg-doom-bg-alt border border-doom-border overflow-hidden';

    const barFill = document.createElement('div');
    barFill.className = `h-full rounded-full transition-all duration-300 ${colors.bg}`;
    barFill.style.width = `${pct}%`;
    barTrack.appendChild(barFill);

    card.appendChild(topRow);
    card.appendChild(barTrack);

    if (item.resetText) {
      const resetEl = document.createElement('div');
      resetEl.className = 'text-[11px] font-mono text-doom-fg-dark';
      const alreadyLabeled = /^(?:refreshes?|resets?|quota\s+available)/i.test(item.resetText);
      resetEl.textContent = alreadyLabeled ? item.resetText : `Resets: ${item.resetText}`;
      card.appendChild(resetEl);
    }

    listEl.appendChild(card);
  });
}

async function fetchQuota(openCommand = true, force = false) {
  if (!activeSession) return;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');
  if (listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=quota`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'quota', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    lastData = data;
    syncModalState();
    renderQuotaData(data);
  } catch (err) {
    if (!isOpen) return;
    if (statusEl) {
      statusEl.textContent = `Failed to load quota: ${err.message}`;
      statusEl.classList.remove('hidden');
    }
    showToast(`Quota error: ${err.message}`, 'error');
  } finally {
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openQuotaModal({ force = false } = {}) {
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

  await fetchQuota(true, force);
}

export async function closeQuotaModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'quota');
  hideQuotaOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'quota' })
      });
    } catch (e) {
      // Ignore close errors if session ended or offline
    }
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function initQuotaModal() {
  if (!overlay) return;

  registerTuiModal('quota', {
    hideOverlay: hideQuotaOverlay,
    restoreForSession: async (session, state = {}) => {
      activeSession = session;
      isOpen = true;
      showRaw = Boolean(state.showRaw);
      lastData = state.lastData || null;
      if (sessionEl) sessionEl.textContent = session;
      if (rawEl) rawEl.classList.toggle('hidden', !showRaw);
      if (overlay) overlay.classList.remove('hidden');
      if (lastData) {
        renderQuotaData(lastData);
      }
      await fetchQuota(false);
    }
  });

  if (btnClose) {
    btnClose.addEventListener('click', () => closeQuotaModal());
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => fetchQuota(false));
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
      closeQuotaModal();
    }
    pointerDownOnBackdrop = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeQuotaModal();
    }
  }, true);
}

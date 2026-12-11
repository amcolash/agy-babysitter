import { getCurrentSession } from './socket.js';
import { handleServerSessionRenamed } from './sessions.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('resume-modal-overlay');
const sessionEl = document.getElementById('resume-modal-session');
const loadingEl = document.getElementById('resume-modal-loading');
const statusEl = document.getElementById('resume-modal-status');
const listEl = document.getElementById('resume-modal-list');
const rawEl = document.getElementById('resume-modal-raw');
const btnToggleRaw = document.getElementById('btn-toggle-resume-raw');
const btnRefresh = document.getElementById('btn-refresh-resume-modal');
const btnClose = document.getElementById('btn-close-resume-modal');
const paginationEl = document.getElementById('resume-modal-pagination');
const pageInfoEl = document.getElementById('resume-modal-page-info');
const btnPrevPage = document.getElementById('btn-resume-prev-page');
const btnNextPage = document.getElementById('btn-resume-next-page');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let isBusy = false;
let lastData = null;
let pointerDownOnBackdrop = false;

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'resume', {
    showRaw,
    lastData
  });
}

function hideResumeOverlay() {
  isOpen = false;
  activeSession = null;
  if (overlay) overlay.classList.add('hidden');
}

function renderResumeData(data) {
  lastData = data;
  syncModalState();
  if (!listEl || !rawEl || !statusEl) return;
  listEl.innerHTML = '';

  const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
  const plainText = data?.plain || '';
  rawEl.textContent = plainText || 'No output captured.';

  if (paginationEl && pageInfoEl) {
    const p = data?.pageInfo;
    if (p && typeof p.start === 'number' && typeof p.total === 'number') {
      paginationEl.classList.remove('hidden');
      pageInfoEl.textContent = `${p.start}-${p.end} of ${p.total}`;
      if (btnPrevPage) btnPrevPage.disabled = isBusy || p.start <= 1;
      if (btnNextPage) btnNextPage.disabled = isBusy || p.end >= p.total;
    } else {
      paginationEl.classList.add('hidden');
    }
  }

  if (sessions.length === 0) {
    if (data?.emptyMessage) {
      statusEl.textContent = data.emptyMessage;
      statusEl.classList.remove('hidden');
      rawEl.classList.toggle('hidden', !showRaw);
    } else {
      statusEl.textContent = data?.isOpen
        ? 'Could not parse sessions — showing raw output.'
        : 'Resume view did not appear in the terminal. Check raw output or try refreshing.';
      statusEl.classList.remove('hidden');
      rawEl.classList.remove('hidden');
    }
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);

  sessions.forEach((item) => {
    const card = document.createElement('div');
    card.className = `flex flex-col gap-2 p-3 rounded-lg bg-doom-bg-dark border ${
      item.selected ? 'border-doom-blue/70' : 'border-doom-border'
    }`;

    const topRow = document.createElement('div');
    topRow.className = 'flex items-start justify-between gap-2';

    const infoCol = document.createElement('div');
    infoCol.className = 'flex flex-col gap-1 min-w-0 flex-1';

    const titleEl = document.createElement('span');
    titleEl.className = 'text-xs sm:text-sm font-semibold text-doom-fg-light break-words';
    titleEl.textContent = item.title;
    infoCol.appendChild(titleEl);

    if (item.cwd || item.steps || item.timestamp) {
      const metaEl = document.createElement('div');
      metaEl.className = 'flex items-center gap-2 flex-wrap text-[11px] font-mono text-doom-fg-dark';
      if (item.cwd) {
        const cwdSpan = document.createElement('span');
        cwdSpan.className = 'text-doom-blue truncate max-w-full';
        cwdSpan.textContent = item.cwd;
        metaEl.appendChild(cwdSpan);
      }
      if (item.steps) {
        const stepsSpan = document.createElement('span');
        stepsSpan.textContent = item.steps;
        metaEl.appendChild(stepsSpan);
      }
      if (item.timestamp) {
        const timeSpan = document.createElement('span');
        timeSpan.textContent = item.timestamp;
        metaEl.appendChild(timeSpan);
      }
      infoCol.appendChild(metaEl);
    }

    topRow.appendChild(infoCol);

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    if (item.isCurrent) {
      resumeBtn.disabled = true;
      resumeBtn.className =
        'px-2.5 py-1.5 rounded-md bg-doom-bg text-doom-fg-dark border border-doom-border text-xs font-semibold shrink-0 opacity-60 cursor-not-allowed';
      resumeBtn.textContent = 'Current';
    } else {
      resumeBtn.disabled = isBusy;
      resumeBtn.className =
        'px-2.5 py-1.5 rounded-md bg-doom-blue/15 hover:bg-doom-blue/30 active:bg-doom-blue/40 text-doom-blue border border-doom-blue/40 text-xs font-bold transition shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';
      resumeBtn.textContent = 'Resume';
      resumeBtn.addEventListener('click', () => handleSelectSession(item, resumeBtn));
    }
    topRow.appendChild(resumeBtn);

    card.appendChild(topRow);

    if (Array.isArray(item.details) && item.details.length > 0) {
      const detailsEl = document.createElement('div');
      detailsEl.className = 'flex flex-col gap-0.5 pl-2 border-l-2 border-doom-border text-[11px] font-mono text-doom-fg-dark break-words';
      item.details.forEach((line) => {
        const p = document.createElement('div');
        p.textContent = line;
        detailsEl.appendChild(p);
      });
      card.appendChild(detailsEl);
    }

    listEl.appendChild(card);
  });
}

async function handleSelectSession(item, resumeBtn) {
  if (!activeSession || isBusy) return;
  const targetSession = activeSession;
  isBusy = true;
  if (resumeBtn) {
    resumeBtn.disabled = true;
    resumeBtn.textContent = 'Resuming...';
  }

  try {
    const res = await safeFetchJson(`/api/sessions/${encodeURIComponent(targetSession)}/tui/resume/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIndex: item.index,
        expectedTitle: item.title,
        expectedCwd: item.cwd || ''
      })
    });

    // Close modal without sending Escape (since resume already closed the overlay)
    isOpen = false;
    activeSession = null;
    if (overlay) overlay.classList.add('hidden');

    if (res.renamedFrom && res.renamedTo) {
      handleServerSessionRenamed(res.renamedFrom, res.renamedTo);
      showToast(`Resumed session (renamed to '${res.renamedTo}')`, 'success');
    } else {
      showToast('Resumed session', 'success');
    }

    if (!isMobileDevice() && term) {
      term.focus();
    }
  } catch (err) {
    showToast(`Resume failed: ${err.message}`, 'error');
    if (isOpen) {
      await fetchResumeSessions(false);
    }
  } finally {
    isBusy = false;
  }
}

async function fetchResumeSessions(openCommand = true, force = false) {
  if (!activeSession) return;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');
  if (listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=resume`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'resume', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    renderResumeData(data);
  } catch (err) {
    if (!isOpen) return;
    if (statusEl) {
      statusEl.textContent = `Failed to load sessions: ${err.message}`;
      statusEl.classList.remove('hidden');
    }
    showToast(`Resume error: ${err.message}`, 'error');
  } finally {
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openResumeModal({ force = false } = {}) {
  const session = getCurrentSession();
  if (!session) {
    showToast('No active session selected', 'warning');
    return;
  }

  activeSession = session;
  isOpen = true;
  showRaw = false;
  isBusy = false;

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  if (overlay) overlay.classList.remove('hidden');
  lastData = null;
  syncModalState();

  await fetchResumeSessions(true, force);
}

export async function closeResumeModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'resume');
  hideResumeOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'resume' })
      });
    } catch (e) {
      // Ignore close errors if session ended or offline
    }
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

async function handlePageChange(direction) {
  if (!activeSession || isBusy) return;
  isBusy = true;
  if (btnPrevPage) btnPrevPage.disabled = true;
  if (btnNextPage) btnNextPage.disabled = true;

  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/resume/page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction })
    });
    if (!isOpen) return;
    isBusy = false;
    renderResumeData(data);
  } catch (err) {
    isBusy = false;
    if (isOpen) {
      showToast(`Page error: ${err.message}`, 'error');
      await fetchResumeSessions(false);
    }
  }
}

export function initResumeModal() {
  if (!overlay) return;

  registerTuiModal('resume', {
    hideOverlay: hideResumeOverlay,
    restoreForSession: async (session, state = {}) => {
      activeSession = session;
      isOpen = true;
      showRaw = Boolean(state.showRaw);
      isBusy = false;
      lastData = state.lastData || null;
      if (sessionEl) sessionEl.textContent = session;
      if (rawEl) rawEl.classList.toggle('hidden', !showRaw);
      if (overlay) overlay.classList.remove('hidden');
      if (lastData) {
        renderResumeData(lastData);
      }
      await fetchResumeSessions(false);
    }
  });

  if (btnClose) {
    btnClose.addEventListener('click', () => closeResumeModal());
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => fetchResumeSessions(false));
  }

  if (btnPrevPage) {
    btnPrevPage.addEventListener('click', () => handlePageChange('prev'));
  }

  if (btnNextPage) {
    btnNextPage.addEventListener('click', () => handlePageChange('next'));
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
      closeResumeModal();
    }
    pointerDownOnBackdrop = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeResumeModal();
    }
  }, true);
}

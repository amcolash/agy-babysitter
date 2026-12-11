import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('model-modal-overlay');
const sessionEl = document.getElementById('model-modal-session');
const loadingEl = document.getElementById('model-modal-loading');
const statusEl = document.getElementById('model-modal-status');
const listEl = document.getElementById('model-modal-list');
const rawEl = document.getElementById('model-modal-raw');
const thinkingSectionEl = document.getElementById('model-thinking-section');
const thinkingSliderEl = document.getElementById('model-thinking-slider');
const thinkingLabelEl = document.getElementById('model-thinking-label');
const thinkingTicksEl = document.getElementById('model-thinking-ticks');
const thinkingDescEl = document.getElementById('model-thinking-desc');
const btnToggleRaw = document.getElementById('btn-toggle-model-raw');
const btnRefresh = document.getElementById('btn-refresh-model-modal');
const btnClose = document.getElementById('btn-close-model-modal');
const btnCancel = document.getElementById('btn-cancel-model-modal');
const btnApply = document.getElementById('btn-apply-model-modal');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let isBusy = false;
let pointerDownOnBackdrop = false;

let lastData = null;
let activeLevels = [];

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'model', {
    showRaw,
    lastData
  });
}

function hideModelOverlay() {
  isOpen = false;
  activeSession = null;
  if (overlay) overlay.classList.add('hidden');
}
let initialArrowLevelIndex = 0;
let focusedModel = null;

function syncThinkingSlider(levels, selectedLevelName = '', description = '') {
  if (!thinkingSectionEl || !thinkingSliderEl || !thinkingLabelEl || !thinkingTicksEl) return;

  if (!Array.isArray(levels) || levels.length < 2) {
    activeLevels = [];
    thinkingSectionEl.classList.add('hidden');
    if (thinkingDescEl) thinkingDescEl.classList.add('hidden');
    return;
  }

  activeLevels = levels;
  thinkingSectionEl.classList.remove('hidden');
  thinkingSliderEl.min = '0';
  thinkingSliderEl.max = String(levels.length - 1);
  thinkingSliderEl.step = '1';

  let idx = levels.findIndex((l) => l.toLowerCase() === (selectedLevelName || '').toLowerCase());
  if (idx === -1) idx = Math.floor(levels.length / 2);
  initialArrowLevelIndex = idx;
  thinkingSliderEl.value = String(idx);
  thinkingLabelEl.textContent = levels[idx];

  thinkingTicksEl.innerHTML = '';
  levels.forEach((lvl) => {
    const span = document.createElement('span');
    span.textContent = lvl;
    thinkingTicksEl.appendChild(span);
  });

  if (thinkingDescEl) {
    if (description) {
      thinkingDescEl.textContent = description;
      thinkingDescEl.classList.remove('hidden');
    } else {
      thinkingDescEl.classList.add('hidden');
    }
  }
}

function getSelectedThinkingLevel() {
  if (!activeLevels.length || !thinkingSliderEl) return '';
  const idx = parseInt(thinkingSliderEl.value, 10) || 0;
  return activeLevels[idx] || '';
}

function renderModelData(data) {
  if (!listEl || !rawEl || !statusEl) return;
  lastData = data;
  listEl.innerHTML = '';

  const allModels = Array.isArray(data?.models) ? data.models : [];
  const models = allModels.filter((m) => !/^orchestrator\b/i.test(m.title || ''));
  const plainText = data?.plain || '';
  rawEl.textContent = plainText || 'No output captured.';

  if (models.length === 0) {
    syncThinkingSlider([]);
    focusedModel = null;
    if (btnApply) btnApply.disabled = true;
    statusEl.textContent = data?.isOpen
      ? 'Could not parse models — showing raw output.'
      : 'Model view did not appear in the terminal. Check raw output or try refreshing.';
    statusEl.classList.remove('hidden');
    rawEl.classList.remove('hidden');
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);
  if (btnApply) btnApply.disabled = isBusy;

  // Track which model row is currently highlighted in agy
  const selectedRow =
    models.find((m) => m.selected) ||
    models.find((m) => m.isCurrent) ||
    models[0];
  focusedModel = selectedRow || null;

  if (data.thinkingControlMode === 'arrows' && Array.isArray(data.thinkingOptions) && data.thinkingOptions.length >= 2) {
    syncThinkingSlider(data.thinkingOptions, data.activeThinkingLevel, data.effortDescription || '');
  } else {
    syncThinkingSlider([]);
  }

  models.forEach((model) => {
    const isSelected = focusedModel && focusedModel.index === model.index;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.disabled = isBusy;
    btn.className = `w-full flex items-center justify-between gap-2 p-3 rounded-lg bg-doom-bg-dark border text-left transition cursor-pointer disabled:opacity-50 ${
      isSelected
        ? 'border-doom-magenta ring-1 ring-doom-magenta/40 bg-doom-magenta/10'
        : 'border-doom-border hover:border-doom-magenta/50 hover:bg-doom-bg'
    }`;

    const leftWrap = document.createElement('div');
    leftWrap.className = 'flex items-center gap-2 min-w-0';

    const dot = document.createElement('span');
    dot.className = `w-2 h-2 rounded-full shrink-0 ${
      isSelected ? 'bg-doom-magenta' : 'bg-doom-border'
    }`;

    const titleEl = document.createElement('span');
    titleEl.className = 'text-xs sm:text-sm font-semibold text-doom-fg truncate';
    titleEl.textContent = model.title;

    leftWrap.appendChild(dot);
    leftWrap.appendChild(titleEl);
    btn.appendChild(leftWrap);

    if (model.isCurrent) {
      const badge = document.createElement('span');
      badge.className = 'text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-doom-magenta/20 text-doom-magenta border border-doom-magenta/40 shrink-0';
      badge.textContent = 'Current';
      btn.appendChild(badge);
    }

    btn.addEventListener('click', () => handleFocusModel(model));
    listEl.appendChild(btn);
  });
}

async function handleFocusModel(model, force = false) {
  if (!activeSession || isBusy) return;
  if (!force && focusedModel && focusedModel.index === model.index) return;

  isBusy = true;
  if (btnApply) btnApply.disabled = true;

  try {
    const data = await safeFetchJson(`/api/sessions/${encodeURIComponent(activeSession)}/tui/model/focus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIndex: model.index,
        expectedTitle: model.title
      })
    });
    if (!isOpen) return;
    isBusy = false;
    renderModelData(data);
  } catch (err) {
    isBusy = false;
    if (btnApply) btnApply.disabled = false;
    showToast(`Focus error: ${err.message}`, 'error');
  }
}

async function handleApplyModel() {
  if (!activeSession || isBusy || !focusedModel) return;
  const targetSession = activeSession;
  const chosenLevel = getSelectedThinkingLevel();

  let thinkingDelta = 0;
  if (lastData?.thinkingControlMode === 'arrows' && activeLevels.length > 1 && thinkingSliderEl) {
    const desiredIdx = parseInt(thinkingSliderEl.value, 10) || 0;
    thinkingDelta = desiredIdx - initialArrowLevelIndex;
  }

  isBusy = true;
  if (btnApply) {
    btnApply.disabled = true;
    btnApply.textContent = 'Applying...';
  }

  try {
    await safeFetchJson(`/api/sessions/${encodeURIComponent(targetSession)}/tui/model/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetIndex: focusedModel.index,
        expectedTitle: focusedModel.title,
        thinkingDelta
      })
    });

    isOpen = false;
    activeSession = null;
    if (overlay) overlay.classList.add('hidden');
    showToast(
      `Model set to ${focusedModel.title}${chosenLevel ? ` (${chosenLevel})` : ''}`,
      'success'
    );

    if (!isMobileDevice() && term) {
      term.focus();
    }
  } catch (err) {
    showToast(`Model error: ${err.message}`, 'error');
    if (isOpen) await fetchModels(false);
  } finally {
    isBusy = false;
    if (btnApply) {
      btnApply.disabled = false;
      btnApply.textContent = 'Apply';
    }
  }
}

async function fetchModels(openCommand = true, force = false) {
  if (!activeSession) return;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');
  if (listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=model`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'model', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    renderModelData(data);
    syncModalState();
    if (openCommand && isOpen) {
      const allModels = Array.isArray(data?.models) ? data.models : [];
      const visibleModels = allModels.filter((m) => !/^orchestrator\b/i.test(m.title || ''));
      const activeModel =
        visibleModels.find((m) => m.isCurrent) ||
        visibleModels.find((m) => m.selected) ||
        visibleModels[0];
      if (activeModel) {
        await handleFocusModel(activeModel, true);
      }
    }
  } catch (err) {
    if (!isOpen) return;
    if (statusEl) {
      statusEl.textContent = `Failed to load models: ${err.message}`;
      statusEl.classList.remove('hidden');
    }
    showToast(`Model error: ${err.message}`, 'error');
  } finally {
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openModelModal({ force = false } = {}) {
  const session = getCurrentSession();
  if (!session) {
    showToast('No active session selected', 'warning');
    return;
  }

  activeSession = session;
  isOpen = true;
  showRaw = false;
  isBusy = false;
  lastData = null;
  focusedModel = null;

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  if (thinkingSectionEl) thinkingSectionEl.classList.add('hidden');
  if (btnApply) {
    btnApply.disabled = true;
    btnApply.textContent = 'Apply';
  }
  if (overlay) overlay.classList.remove('hidden');
  syncModalState();

  await fetchModels(true, force);
}

export async function closeModelModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'model');
  hideModelOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'model' })
      });
    } catch (e) {}
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function initModelModal() {
  if (!overlay) return;

  registerTuiModal('model', {
    hideOverlay: hideModelOverlay,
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
        renderModelData(lastData);
      }
      await fetchModels(false);
    }
  });

  if (thinkingSliderEl && thinkingLabelEl) {
    thinkingSliderEl.addEventListener('input', () => {
      const idx = parseInt(thinkingSliderEl.value, 10) || 0;
      if (activeLevels[idx]) {
        thinkingLabelEl.textContent = activeLevels[idx];
      }
    });
  }

  if (btnApply) {
    btnApply.addEventListener('click', () => handleApplyModel());
  }

  if (btnCancel) {
    btnCancel.addEventListener('click', () => closeModelModal());
  }

  if (btnClose) {
    btnClose.addEventListener('click', () => closeModelModal());
  }

  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => fetchModels(false));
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
      closeModelModal();
    }
    pointerDownOnBackdrop = false;
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeModelModal();
    }
  }, true);
}

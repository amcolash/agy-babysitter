import { sendAction, sendInput, getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { openQuotaModal } from './quotaModal.js';
import { openTasksModal } from './tasksModal.js';
import { openResumeModal } from './resumeModal.js';
import { openModelModal } from './modelModal.js';
import { showToast } from './toast.js';
import { isMobileDevice } from './terminal.js';

const fabContainer = document.getElementById('fab-container');
const btnFab = document.getElementById('btn-fab');
const fabMenu = document.getElementById('fab-menu');
const fabCommandsSection = document.getElementById('fab-commands-section');
const btnFabClear = document.getElementById('btn-fab-clear');
const btnFabCompact = document.getElementById('btn-fab-compact');
const btnFabModel = document.getElementById('btn-fab-model');
const btnFabResume = document.getElementById('btn-fab-resume');
const btnFabQuota = document.getElementById('btn-fab-quota');
const btnFabTasks = document.getElementById('btn-fab-tasks');
const btnFabEsc = document.getElementById('btn-fab-esc');
const btnFabUp = document.getElementById('btn-fab-up');
const btnFabDown = document.getElementById('btn-fab-down');
const btnFabEnter = document.getElementById('btn-fab-enter');

let isFabOpen = false;
let isFabDisabled = true;

export function syncMobileDeviceState() {
  const mobile = isMobileDevice();
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('is-mobile-device', mobile);
  }
  if (fabContainer) {
    fabContainer.classList.toggle('hidden', !mobile && window.innerWidth > 768);
  }
}

export function isFabDisabledState() {
  return isFabDisabled;
}

export function setFabDisabled(disabled) {
  isFabDisabled = Boolean(disabled);
  if (isFabDisabled) {
    toggleFabMenu(false);
    if (btnFab) {
      btnFab.disabled = true;
      btnFab.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
    }
    if (fabContainer) {
      fabContainer.classList.add('pointer-events-none');
    }
  } else {
    if (btnFab) {
      btnFab.disabled = false;
      btnFab.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
    }
    if (fabContainer) {
      fabContainer.classList.remove('pointer-events-none');
    }
  }
}

async function refreshFabCommandVisibility() {
  const session = getCurrentSession();
  if (!session) {
    if (fabCommandsSection) fabCommandsSection.classList.add('hidden');
    if (btnFabClear) btnFabClear.classList.add('hidden');
    if (btnFabCompact) btnFabCompact.classList.add('hidden');
    if (btnFabModel) btnFabModel.classList.add('hidden');
    if (btnFabResume) btnFabResume.classList.add('hidden');
    if (btnFabQuota) btnFabQuota.classList.add('hidden');
    if (btnFabTasks) btnFabTasks.classList.add('hidden');
    return;
  }

  try {
    const status = await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/status`);
    if (!isFabOpen) return;
    const canShowClear = Boolean(status.inputEmpty);
    const canShowCompact = Boolean(status.inputEmpty);
    const canShowModel = Boolean(status.inputEmpty || status.modelOpen);
    const canShowResume = Boolean(status.inputEmpty || status.resumeOpen);
    const canShowQuota = Boolean(status.inputEmpty || status.quotaOpen);
    const canShowTasks = Boolean(status.inputEmpty || status.tasksOpen);
    const anyCommand = canShowClear || canShowCompact || canShowModel || canShowResume || canShowQuota || canShowTasks;
    if (fabCommandsSection) fabCommandsSection.classList.toggle('hidden', !anyCommand);
    if (btnFabClear) btnFabClear.classList.toggle('hidden', !canShowClear);
    if (btnFabCompact) btnFabCompact.classList.toggle('hidden', !canShowCompact);
    if (btnFabModel) btnFabModel.classList.toggle('hidden', !canShowModel);
    if (btnFabResume) btnFabResume.classList.toggle('hidden', !canShowResume);
    if (btnFabQuota) btnFabQuota.classList.toggle('hidden', !canShowQuota);
    if (btnFabTasks) btnFabTasks.classList.toggle('hidden', !canShowTasks);
  } catch (e) {
    if (fabCommandsSection) fabCommandsSection.classList.add('hidden');
    if (btnFabClear) btnFabClear.classList.add('hidden');
    if (btnFabCompact) btnFabCompact.classList.add('hidden');
    if (btnFabModel) btnFabModel.classList.add('hidden');
    if (btnFabResume) btnFabResume.classList.add('hidden');
    if (btnFabQuota) btnFabQuota.classList.add('hidden');
    if (btnFabTasks) btnFabTasks.classList.add('hidden');
  }
}

export function toggleFabMenu(forceState = null) {
  if (isFabDisabled && forceState !== false) return;
  isFabOpen = forceState !== null ? forceState : !isFabOpen;
  if (!fabMenu || !btnFab) return;

  if (isFabOpen) {
    if (fabCommandsSection) fabCommandsSection.classList.add('hidden');
    if (btnFabClear) btnFabClear.classList.add('hidden');
    if (btnFabCompact) btnFabCompact.classList.add('hidden');
    if (btnFabModel) btnFabModel.classList.add('hidden');
    if (btnFabResume) btnFabResume.classList.add('hidden');
    if (btnFabQuota) btnFabQuota.classList.add('hidden');
    if (btnFabTasks) btnFabTasks.classList.add('hidden');
    fabMenu.classList.remove('hidden');
    btnFab.classList.add('ring-2', 'ring-doom-blue', 'ring-offset-2', 'ring-offset-doom-bg');
    refreshFabCommandVisibility();
  } else {
    fabMenu.classList.add('hidden');
    btnFab.classList.remove('ring-2', 'ring-doom-blue', 'ring-offset-2', 'ring-offset-doom-bg');
  }
}

export function initActions() {
  syncMobileDeviceState();
  window.addEventListener('resize', syncMobileDeviceState);
  window.addEventListener('orientationchange', syncMobileDeviceState);

  // FAB Toggle
  if (btnFab) {
    btnFab.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu();
    });
  }

  // Close FAB menu on outside click
  document.addEventListener('click', (e) => {
    if (isFabOpen && fabContainer && !fabContainer.contains(e.target)) {
      toggleFabMenu(false);
    }
  });

  // FAB speed-dial buttons (Clear, Resume, Quota, Tasks, Esc, Up, Down, Enter)
  if (btnFabClear) {
    btnFabClear.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      const session = getCurrentSession();
      if (!session) return;
      try {
        await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/clear`, {
          method: 'POST'
        });
        showToast('Cleared conversation', 'success');
      } catch (err) {
        showToast(`Clear failed: ${err.message}`, 'error');
      }
    });
  }

  if (btnFabCompact) {
    btnFabCompact.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      const session = getCurrentSession();
      if (!session) return;
      try {
        await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/compact`, {
          method: 'POST'
        });
        showToast('Compacting context...', 'success');
      } catch (err) {
        showToast(`Compact failed: ${err.message}`, 'error');
      }
    });
  }

  if (btnFabModel) {
    btnFabModel.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      openModelModal();
    });
  }

  if (btnFabResume) {
    btnFabResume.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      openResumeModal();
    });
  }

  if (btnFabQuota) {
    btnFabQuota.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      openQuotaModal();
    });
  }

  if (btnFabTasks) {
    btnFabTasks.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      openTasksModal();
    });
  }

  if (btnFabEsc) {
    btnFabEsc.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      sendAction('escape');
    });
  }

  if (btnFabUp) {
    btnFabUp.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      sendInput('\x1b[A');
    });
  }

  if (btnFabDown) {
    btnFabDown.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      sendInput('\x1b[B');
    });
  }

  if (btnFabEnter) {
    btnFabEnter.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      sendAction('enter');
    });
  }
}

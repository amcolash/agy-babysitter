import { sendAction, sendInput, getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { openQuotaModal } from './quotaModal.js';
import { openTasksModal } from './tasksModal.js';
import { openResumeModal } from './resumeModal.js';
import { openModelModal } from './modelModal.js';
import { openAgentsModal } from './agentsModal.js';
import { openArtifactsModal } from './artifactsModal.js';
import { openConfirmModal } from './confirmModal.js';
import { showToast } from './toast.js';
import { isMobileDevice } from './terminal.js';

const fabContainer = document.getElementById('fab-container');
const btnFab = document.getElementById('btn-fab');
const fabMenu = document.getElementById('fab-menu');
const fabCommandsSection = document.getElementById('fab-commands-section');
const btnFabClear = document.getElementById('btn-fab-clear');
const btnFabCompact = document.getElementById('btn-fab-compact');
const btnFabAgents = document.getElementById('btn-fab-agents');
const btnFabArtifacts = document.getElementById('btn-fab-artifacts');
const btnFabModel = document.getElementById('btn-fab-model');
const btnFabResume = document.getElementById('btn-fab-resume');
const btnFabQuota = document.getElementById('btn-fab-quota');
const btnFabTasks = document.getElementById('btn-fab-tasks');
const fabNavKeys = document.getElementById('fab-nav-keys');
const btnFabEsc = document.getElementById('btn-fab-esc');
const btnFabUp = document.getElementById('btn-fab-up');
const btnFabDown = document.getElementById('btn-fab-down');
const btnFabEnter = document.getElementById('btn-fab-enter');

let isFabOpen = false;
let isFabDisabled = true;
let commandRefreshTimer = null;

const fabCommandButtons = [
  btnFabClear,
  btnFabCompact,
  btnFabAgents,
  btnFabArtifacts,
  btnFabModel,
  btnFabResume,
  btnFabQuota,
  btnFabTasks
].filter(Boolean);

function isDesktopCommandCardMode() {
  return !isMobileDevice() && window.innerWidth > 768;
}

function isCommandButtonDisabled(btn) {
  return !btn || btn.classList.contains('fab-cmd-disabled') || btn.disabled;
}

function setCommandButtonDisabled(btn, disabled) {
  if (!btn) return;
  const isDisabled = Boolean(disabled);
  btn.classList.toggle('fab-cmd-disabled', isDisabled);
  btn.setAttribute('aria-disabled', isDisabled ? 'true' : 'false');
}

function canTriggerCommandButton(btn) {
  if (isFabDisabled) return false;
  return !isCommandButtonDisabled(btn);
}

function syncFabMenuDisabledClass() {
  if (!fabMenu) return;
  const allDisabled =
    isFabDisabled ||
    (fabCommandButtons.length > 0 && fabCommandButtons.every((btn) => isCommandButtonDisabled(btn)));
  fabMenu.classList.toggle('fab-menu-disabled', allDisabled);
}

function setAllCommandButtonsDisabled(disabled) {
  fabCommandButtons.forEach((btn) => {
    setCommandButtonDisabled(btn, disabled);
  });
  syncFabMenuDisabledClass();
}

export function syncMobileDeviceState() {
  const mobile = isMobileDevice();
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('is-mobile-device', mobile);
  }
  const desktopCard = isDesktopCommandCardMode();

  if (btnFab) {
    btnFab.classList.toggle('hidden', desktopCard);
  }
  if (fabNavKeys) {
    fabNavKeys.classList.toggle('hidden', desktopCard);
  }
  if (fabCommandsSection) {
    fabCommandsSection.classList.toggle('pb-2', !desktopCard);
    fabCommandsSection.classList.toggle('border-b', !desktopCard);
    fabCommandsSection.classList.toggle('border-doom-border', !desktopCard);
  }
  if (fabMenu) {
    fabMenu.classList.toggle('mb-2.5', !desktopCard);
    if (desktopCard) {
      fabMenu.classList.toggle('hidden', isFabDisabled);
    } else {
      fabMenu.classList.toggle('hidden', !isFabOpen || isFabDisabled);
    }
  }

  if (desktopCard && !isFabDisabled) {
    scheduleFabCommandRefresh(0);
  }
}

export function isFabDisabledState() {
  return isFabDisabled;
}

export function isFabMenuOpen() {
  return !isDesktopCommandCardMode() && isFabOpen;
}

export function setFabDisabled(disabled) {
  isFabDisabled = Boolean(disabled);
  if (isFabDisabled) {
    isFabOpen = false;
    if (commandRefreshTimer) {
      clearTimeout(commandRefreshTimer);
      commandRefreshTimer = null;
    }
    if (fabMenu) {
      fabMenu.classList.add('hidden');
    }
    setAllCommandButtonsDisabled(true);
    if (btnFab) {
      btnFab.disabled = true;
      btnFab.classList.add('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
      btnFab.classList.remove('ring-2', 'ring-doom-blue', 'ring-offset-2', 'ring-offset-doom-bg');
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
    syncMobileDeviceState();
    scheduleFabCommandRefresh(100);
  }
}

async function refreshFabCommandAvailability() {
  if (isFabDisabled) {
    setAllCommandButtonsDisabled(true);
    return;
  }
  const session = getCurrentSession();
  if (!session) {
    setAllCommandButtonsDisabled(true);
    return;
  }

  try {
    const status = await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/status`, { silent: true });
    if (isFabDisabled) {
      setAllCommandButtonsDisabled(true);
      return;
    }
    if (!isDesktopCommandCardMode() && !isFabOpen) return;

    const inputEmpty = Boolean(status.inputEmpty);
    setCommandButtonDisabled(btnFabClear, !inputEmpty);
    setCommandButtonDisabled(btnFabCompact, !inputEmpty);
    setCommandButtonDisabled(btnFabAgents, !(inputEmpty || status.agentsOpen));
    setCommandButtonDisabled(btnFabArtifacts, !(inputEmpty || status.artifactsOpen));
    setCommandButtonDisabled(btnFabModel, !(inputEmpty || status.modelOpen));
    setCommandButtonDisabled(btnFabResume, !(inputEmpty || status.resumeOpen));
    setCommandButtonDisabled(btnFabQuota, !(inputEmpty || status.quotaOpen));
    setCommandButtonDisabled(btnFabTasks, !(inputEmpty || status.tasksOpen));
    syncFabMenuDisabledClass();
  } catch (e) {
    setAllCommandButtonsDisabled(true);
  }
}

export function scheduleFabCommandRefresh(delayMs = 350) {
  if (isFabDisabled) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  if (!isDesktopCommandCardMode() && !isFabOpen) return;

  if (commandRefreshTimer) {
    clearTimeout(commandRefreshTimer);
  }
  commandRefreshTimer = setTimeout(() => {
    commandRefreshTimer = null;
    refreshFabCommandAvailability();
  }, Math.max(0, delayMs));
}

export function toggleFabMenu(forceState = null) {
  if (isDesktopCommandCardMode()) return;
  if (isFabDisabled && forceState !== false) return;
  isFabOpen = forceState !== null ? forceState : !isFabOpen;
  if (!fabMenu || !btnFab) return;

  if (isFabOpen) {
    fabMenu.classList.remove('hidden');
    btnFab.classList.add('ring-2', 'ring-doom-blue', 'ring-offset-2', 'ring-offset-doom-bg');
    refreshFabCommandAvailability();
  } else {
    fabMenu.classList.add('hidden');
    btnFab.classList.remove('ring-2', 'ring-doom-blue', 'ring-offset-2', 'ring-offset-doom-bg');
  }
}

export function initActions() {
  syncFabMenuDisabledClass();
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

  // FAB command buttons (Clear, Compact, Model, Resume, Quota, Tasks) and navigation keys (Esc, Up, Down, Enter)
  if (btnFabClear) {
    btnFabClear.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabClear)) return;
      const force = isCommandButtonDisabled(btnFabClear);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      const session = getCurrentSession();
      if (!session) return;
      openConfirmModal({
        title: 'Clear Conversation?',
        message: `This will reset the current conversation context in '${session}'.`,
        confirmLabel: 'Clear',
        variant: 'danger',
        onConfirm: async () => {
          try {
            await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/clear`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ force })
            });
            showToast('Cleared conversation', 'success');
            scheduleFabCommandRefresh(400);
          } catch (err) {
            showToast(`Clear failed: ${err.message}`, 'error');
          }
        }
      });
    });
  }

  if (btnFabCompact) {
    btnFabCompact.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabCompact)) return;
      const force = isCommandButtonDisabled(btnFabCompact);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      const session = getCurrentSession();
      if (!session) return;
      openConfirmModal({
        title: 'Compact Context?',
        message: `This will summarize and compact the conversation history in '${session}'.`,
        confirmLabel: 'Compact',
        variant: 'info',
        onConfirm: async () => {
          try {
            await safeFetchJson(`/api/sessions/${encodeURIComponent(session)}/tui/compact`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ force })
            });
            showToast('Compacting context...', 'success');
            scheduleFabCommandRefresh(400);
          } catch (err) {
            showToast(`Compact failed: ${err.message}`, 'error');
          }
        }
      });
    });
  }

  if (btnFabAgents) {
    btnFabAgents.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabAgents)) return;
      const force = isCommandButtonDisabled(btnFabAgents);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openAgentsModal({ force });
    });
  }

  if (btnFabArtifacts) {
    btnFabArtifacts.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabArtifacts)) return;
      const force = isCommandButtonDisabled(btnFabArtifacts);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openArtifactsModal({ force });
    });
  }

  if (btnFabModel) {
    btnFabModel.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabModel)) return;
      const force = isCommandButtonDisabled(btnFabModel);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openModelModal({ force });
    });
  }

  if (btnFabResume) {
    btnFabResume.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabResume)) return;
      const force = isCommandButtonDisabled(btnFabResume);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openResumeModal({ force });
    });
  }

  if (btnFabQuota) {
    btnFabQuota.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabQuota)) return;
      const force = isCommandButtonDisabled(btnFabQuota);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openQuotaModal({ force });
    });
  }

  if (btnFabTasks) {
    btnFabTasks.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!canTriggerCommandButton(btnFabTasks)) return;
      const force = isCommandButtonDisabled(btnFabTasks);
      if (!isDesktopCommandCardMode()) toggleFabMenu(false);
      openTasksModal({ force });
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

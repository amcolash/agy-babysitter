import { sendAction, sendInput } from './socket.js';
import { openInputModal } from './inputModal.js';
import { isMobileDevice } from './terminal.js';

const fabContainer = document.getElementById('fab-container');
const btnFab = document.getElementById('btn-fab');
const fabMenu = document.getElementById('fab-menu');
const btnFabInput = document.getElementById('btn-fab-input');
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

export function toggleFabMenu(forceState = null) {
  if (isFabDisabled && forceState !== false) return;
  isFabOpen = forceState !== null ? forceState : !isFabOpen;
  if (!fabMenu || !btnFab) return;

  if (isFabOpen) {
    fabMenu.classList.remove('hidden');
    btnFab.classList.add('ring-2', 'ring-[#51afef]', 'ring-offset-2', 'ring-offset-[#282c34]');
  } else {
    fabMenu.classList.add('hidden');
    btnFab.classList.remove('ring-2', 'ring-[#51afef]', 'ring-offset-2', 'ring-offset-[#282c34]');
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

  // FAB speed-dial buttons (Input, Esc, Up, Down, Enter)
  if (btnFabInput) {
    btnFabInput.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isFabDisabled) return;
      toggleFabMenu(false);
      openInputModal();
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

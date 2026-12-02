import { initTerminal } from './terminal.js';
import { sendInput, sendResize } from './socket.js';
import { initSessions, loadSessions } from './sessions.js';
import { initModal, initInfo } from './modal.js';
import { initInputModal } from './inputModal.js';
import { initPermissionModal } from './permissionModal.js';
import { initFocusTraps } from './focusTrap.js';
import { initActions } from './actions.js';
import { initNotifications } from './notifications.js';
import { initSettings } from './settings.js';
import { initQuota } from './quota.js';
import { initDiscoveryUI, scheduleAutoScan } from './discoveryUI.js';

import { registerSW } from 'virtual:pwa-register';

// Initialize all UI subsystems
initNotifications();
initTerminal(sendInput, sendResize);
initSettings();
initSessions();
initModal();
initInputModal();
initPermissionModal();
initFocusTraps();
initActions();
initDiscoveryUI();

// Auto-updating PWA service worker
if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}

// Boot application data & initial session connection
(async function boot() {
  try {
    await initInfo();
    await initQuota();
    await loadSessions();
  } catch (err) {
    // If initial boot fails (e.g. app opened offline without tunnel), trigger local network scan immediately!
    scheduleAutoScan(true);
  }
})();

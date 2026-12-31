import { initTerminal } from './terminal.js';
import { sendInput, sendResize } from './socket.js';
import { initSessions, loadSessions } from './sessions.js';
import { initModal, initInfo } from './modal.js';
import { initInputModal } from './inputModal.js';
import { initPermissionModal } from './permissionModal.js';
import { initQuotaModal } from './quotaModal.js';
import { initTasksModal } from './tasksModal.js';
import { initResumeModal } from './resumeModal.js';
import { initModelModal } from './modelModal.js';
import { initAgentsModal } from './agentsModal.js';
import { initArtifactsModal } from './artifactsModal.js';
import { initConfirmModal } from './confirmModal.js';
import { initFocusTraps } from './focusTrap.js';
import { initActions } from './actions.js';
import { initNotifications } from './notifications.js';
import { initSettings } from './settings.js';
import { initQuota } from './quota.js';
import { initDiscoveryUI, resolvePreferredLocalServer } from './discoveryUI.js';
import { ensureAuthenticated } from './auth.js';

import { registerSW } from 'virtual:pwa-register';

// Initialize all UI subsystems
initNotifications();
initTerminal(sendInput, sendResize);
initSettings();
initSessions();
initModal();
initInputModal();
initPermissionModal();
initQuotaModal();
initTasksModal();
initResumeModal();
initModelModal();
initAgentsModal();
initArtifactsModal();
initConfirmModal();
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
    await resolvePreferredLocalServer();
    await ensureAuthenticated();
    await initInfo();
    await initQuota();
    await loadSessions();
  } catch (err) {
    // safeFetchJson already handles showing the disconnected overlay and polling the tunnel
  }
})();

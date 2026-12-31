import { term, handleTerminalResize, isMobileDevice, getSavedTerminalFontSize, saveTerminalFontSize } from './terminal.js';
import { showToast } from './toast.js';
import {
  requestBrowserNotificationPermission,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  sendTestPushNotification
} from './notifications.js';
import {
  getActiveServerUrl,
  setActiveServerUrl,
  getPreferredLocalServer,
  setPreferredLocalServer
} from './serverTarget.js';
import { SCAN_PORT } from './discovery.js';
import { probeQuickLocalServer, openScanModal } from './discoveryUI.js';

const SETTINGS_KEY = 'agy_app_settings';

const DEFAULT_FONT_STACK = '"SauceCodePro Nerd Font Mono", "SauceCodePro Nerd Font", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

const FONT_MAP = {
  'SauceCodePro Nerd Font Mono': DEFAULT_FONT_STACK,
  'JetBrains Mono, monospace': 'JetBrains Mono, "SauceCodePro Nerd Font Mono", monospace',
  'Fira Code, monospace': 'Fira Code, "SauceCodePro Nerd Font Mono", monospace',
  'Cascadia Code, monospace': 'Cascadia Code, "SauceCodePro Nerd Font Mono", monospace',
  'Menlo, Monaco, Consolas, monospace': 'Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  'ui-monospace, monospace': 'ui-monospace, SFMono-Regular, monospace'
};

const DEFAULT_SETTINGS = {
  soundEnabled: false,
  vibrationEnabled: true,
  browserNotificationsEnabled: false,
  pushNotificationsEnabled: false,
  cursorStyle: 'bar', // 'bar' (I-beam), 'block', 'underline'
  cursorBlink: true,
  fontFamily: 'SauceCodePro Nerd Font Mono'
};

let currentSettings = { ...DEFAULT_SETTINGS };

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      currentSettings = { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch (e) {
    currentSettings = { ...DEFAULT_SETTINGS };
  }
  return currentSettings;
}

export function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(currentSettings));
  } catch (e) {}
}

export function getSetting(key) {
  if (key in currentSettings) {
    return currentSettings[key];
  }
  return DEFAULT_SETTINGS[key];
}

export function updateSetting(key, value) {
  currentSettings[key] = value;
  saveSettings();
  applySettingsToTerminal();
}

export function applySettingsToTerminal() {
  if (!term) return;

  // Cursor Style
  const style = currentSettings.cursorStyle || 'bar';
  term.options.cursorStyle = style;
  term.options.cursorInactiveStyle = style;

  // Cursor Blink
  term.options.cursorBlink = currentSettings.cursorBlink !== false;

  // Font Family
  const fontKey = currentSettings.fontFamily || 'SauceCodePro Nerd Font Mono';
  term.options.fontFamily = FONT_MAP[fontKey] || fontKey || DEFAULT_FONT_STACK;

  // Font Size (synchronized with terminal.js persistence)
  const fontSize = getSavedTerminalFontSize();
  if (term.options.fontSize !== fontSize) {
    term.options.fontSize = fontSize;
  }

  handleTerminalResize();
}

// Modal DOM elements
let modalOverlay = null;
let btnOpenSettings = null;
let btnCloseSettings = null;
let btnDoneSettings = null;

let chkSound = null;
let chkVibration = null;
let chkBrowserNotifications = null;
let chkPushNotifications = null;
let btnTestPush = null;
let chkCursorBlink = null;
let rngFontSize = null;
let lblFontSize = null;
let btnFontDec = null;
let btnFontInc = null;
let selFontFamily = null;
let cursorStyleButtons = [];
let connectionSection = null;
let connectionModeButtons = [];
let lblConnectionDesc = null;

let settingsOpenedAt = 0;

export function openSettingsModal() {
  if (!modalOverlay) return;
  settingsOpenedAt = Date.now();
  syncUiFromSettings();
  modalOverlay.classList.remove('hidden');
}

export function closeSettingsModal() {
  if (!modalOverlay) return;
  modalOverlay.classList.add('hidden');
  if (!isMobileDevice() && term) {
    term.focus();
  }
}

function syncUiFromSettings() {
  if (chkSound) chkSound.checked = Boolean(currentSettings.soundEnabled);
  if (chkBrowserNotifications) chkBrowserNotifications.checked = Boolean(currentSettings.browserNotificationsEnabled);
  if (chkPushNotifications) chkPushNotifications.checked = Boolean(currentSettings.pushNotificationsEnabled);
  if (btnTestPush) {
    btnTestPush.classList.toggle('hidden', !currentSettings.pushNotificationsEnabled);
  }
  if (chkVibration) chkVibration.checked = currentSettings.vibrationEnabled !== false;
  if (chkCursorBlink) chkCursorBlink.checked = currentSettings.cursorBlink !== false;

  const curFontSize = getSavedTerminalFontSize();
  if (rngFontSize) rngFontSize.value = String(curFontSize);
  if (lblFontSize) lblFontSize.textContent = `${curFontSize}px`;

  if (selFontFamily) {
    selFontFamily.value = currentSettings.fontFamily || 'SauceCodePro Nerd Font Mono';
  }

  cursorStyleButtons.forEach((btn) => {
    const style = btn.dataset.cursorStyle;
    const isActive = (currentSettings.cursorStyle || 'bar') === style;
    if (isActive) {
      btn.className = 'btn-cursor-style flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-doom-blue/15 border border-doom-blue text-xs font-bold text-doom-blue shadow-sm transition cursor-pointer';
    } else {
      btn.className = 'btn-cursor-style flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-doom-bg-dark border border-doom-border text-xs text-doom-fg hover:text-doom-fg-light hover:border-doom-blue/60 transition cursor-pointer';
    }
  });

  if (connectionSection) {
    const isLocalOrigin = typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname.startsWith('127.'));
    connectionSection.classList.toggle('hidden', isLocalOrigin);

    if (!isLocalOrigin) {
      const activeUrl = getActiveServerUrl();
      const activeMode = activeUrl ? 'local' : 'online';
      connectionModeButtons.forEach((btn) => {
        const mode = btn.dataset.connectionMode;
        const isActive = mode === activeMode;
        if (isActive) {
          btn.className = 'btn-connection-mode flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-doom-blue/15 border border-doom-blue text-xs font-bold text-doom-blue shadow-sm transition cursor-pointer';
        } else {
          btn.className = 'btn-connection-mode flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg bg-doom-bg-dark border border-doom-border text-xs text-doom-fg hover:text-doom-fg-light hover:border-doom-blue/60 transition cursor-pointer';
        }
      });
      if (lblConnectionDesc) {
        const preferredUrl = getPreferredLocalServer();
        if (activeUrl) {
          lblConnectionDesc.textContent = `Connected locally to ${activeUrl}. Auto-switches here when available; falls back to Online when away.`;
        } else if (preferredUrl) {
          lblConnectionDesc.textContent = `Using online origin (${window.location.origin}). Will auto-switch to ${preferredUrl} when available.`;
        } else {
          lblConnectionDesc.textContent = `Using online origin (${window.location.origin}). Select Local to connect and auto-switch when available.`;
        }
      }
    }
  }
}

export function initSettings() {
  loadSettings();

  modalOverlay = document.getElementById('settings-modal-overlay');
  btnOpenSettings = document.getElementById('btn-open-settings');
  btnCloseSettings = document.getElementById('btn-close-settings-modal');
  btnDoneSettings = document.getElementById('btn-done-settings-modal');

  chkSound = document.getElementById('setting-sound-enabled');
  chkVibration = document.getElementById('setting-vibration-enabled');
  chkBrowserNotifications = document.getElementById('setting-browser-notifications-enabled');
  chkPushNotifications = document.getElementById('setting-push-notifications-enabled');
  btnTestPush = document.getElementById('btn-test-push-notification');

  const mobile = isMobileDevice();
  document.getElementById('setting-row-vibration')?.classList.toggle('hidden', !mobile);
  document.getElementById('setting-row-push-notifications')?.classList.toggle('hidden', !mobile);
  document.getElementById('setting-row-browser-notifications')?.classList.toggle('hidden', mobile);
  chkCursorBlink = document.getElementById('setting-cursor-blink');
  rngFontSize = document.getElementById('setting-font-size');
  lblFontSize = document.getElementById('setting-font-size-val');
  btnFontDec = document.getElementById('btn-font-dec');
  btnFontInc = document.getElementById('btn-font-inc');
  selFontFamily = document.getElementById('setting-font-family');
  cursorStyleButtons = Array.from(document.querySelectorAll('.btn-cursor-style'));
  connectionSection = document.getElementById('setting-section-connection');
  connectionModeButtons = Array.from(document.querySelectorAll('.btn-connection-mode'));
  lblConnectionDesc = document.getElementById('setting-connection-desc');

  // Attach Open / Close events
  if (btnOpenSettings) {
    btnOpenSettings.addEventListener('click', (e) => {
      e.preventDefault();
      openSettingsModal();
    });
  }

  const drawerSettingsBtn = document.getElementById('btn-drawer-settings');
  if (drawerSettingsBtn) {
    drawerSettingsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openSettingsModal();
    });
  }

  if (btnCloseSettings) {
    btnCloseSettings.addEventListener('click', closeSettingsModal);
  }
  if (btnDoneSettings) {
    btnDoneSettings.addEventListener('click', closeSettingsModal);
  }

  if (modalOverlay) {
    modalOverlay.addEventListener('click', (e) => {
      if (e.target === modalOverlay && Date.now() - settingsOpenedAt > 350) {
        closeSettingsModal();
      }
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalOverlay && !modalOverlay.classList.contains('hidden')) {
      closeSettingsModal();
    }
  });

  // Sound toggle listener
  if (chkSound) {
    chkSound.addEventListener('change', () => {
      updateSetting('soundEnabled', chkSound.checked);
    });
  }

  // Browser Notifications toggle listener
  if (chkBrowserNotifications) {
    chkBrowserNotifications.addEventListener('change', async () => {
      if (chkBrowserNotifications.checked) {
        try {
          const perm = await requestBrowserNotificationPermission();
          if (perm !== 'granted') {
            chkBrowserNotifications.checked = false;
            updateSetting('browserNotificationsEnabled', false);
            showToast('Browser notification permission denied.', 'warning');
            return;
          }
          updateSetting('browserNotificationsEnabled', true);
        } catch (err) {
          chkBrowserNotifications.checked = false;
          updateSetting('browserNotificationsEnabled', false);
          showToast(err.message || 'Browser notifications not supported.', 'error');
        }
      } else {
        updateSetting('browserNotificationsEnabled', false);
      }
    });
  }

  // Push Notifications toggle listener
  if (chkPushNotifications) {
    chkPushNotifications.addEventListener('change', async () => {
      if (chkPushNotifications.checked) {
        try {
          await subscribeToPushNotifications();
          updateSetting('pushNotificationsEnabled', true);
          if (btnTestPush) btnTestPush.classList.remove('hidden');
          showToast('Push notifications enabled.', 'success');
        } catch (err) {
          chkPushNotifications.checked = false;
          updateSetting('pushNotificationsEnabled', false);
          if (btnTestPush) btnTestPush.classList.add('hidden');
          showToast(err.message || 'Failed to enable push notifications.', 'error');
        }
      } else {
        try {
          await unsubscribeFromPushNotifications();
        } catch (e) {}
        updateSetting('pushNotificationsEnabled', false);
        if (btnTestPush) btnTestPush.classList.add('hidden');
      }
    });
  }

  // Test Push Notification button
  if (btnTestPush) {
    btnTestPush.addEventListener('click', async () => {
      try {
        const result = await sendTestPushNotification();
        if (!result || !result.sent) {
          const msg = result?.removed
            ? 'Push subscription expired and was removed. Toggle Push off and back on.'
            : 'Test push failed (0 subscriptions reached). Toggle Push off and back on.';
          showToast(msg, 'error');
          return;
        }
        showToast('Test push sent! Minimize or background the app to see it.', 'info');
      } catch (err) {
        showToast(err.message || 'Failed to send test push.', 'error');
      }
    });
  }

  // Vibration toggle listener
  if (chkVibration) {
    chkVibration.addEventListener('change', () => {
      updateSetting('vibrationEnabled', chkVibration.checked);
      if (chkVibration.checked && typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([20]);
      }
    });
  }

  // Cursor style buttons
  cursorStyleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const style = btn.dataset.cursorStyle || 'bar';
      updateSetting('cursorStyle', style);
      syncUiFromSettings();
    });
  });

  // Cursor blink toggle
  if (chkCursorBlink) {
    chkCursorBlink.addEventListener('change', () => {
      updateSetting('cursorBlink', chkCursorBlink.checked);
    });
  }

  // Font size slider & stepper buttons
  const setFontSize = (newSize) => {
    const clamped = Math.min(32, Math.max(8, newSize));
    saveTerminalFontSize(clamped);
    if (lblFontSize) lblFontSize.textContent = `${clamped}px`;
    if (rngFontSize) rngFontSize.value = String(clamped);
    applySettingsToTerminal();
  };

  if (rngFontSize) {
    rngFontSize.addEventListener('input', () => {
      const val = parseInt(rngFontSize.value, 10);
      if (val) setFontSize(val);
    });
  }

  if (btnFontDec) {
    btnFontDec.addEventListener('click', () => {
      const cur = getSavedTerminalFontSize();
      setFontSize(cur - 1);
    });
  }

  if (btnFontInc) {
    btnFontInc.addEventListener('click', () => {
      const cur = getSavedTerminalFontSize();
      setFontSize(cur + 1);
    });
  }

  // Font family dropdown
  if (selFontFamily) {
    selFontFamily.addEventListener('change', () => {
      updateSetting('fontFamily', selFontFamily.value);
    });
  }

  // Connection mode buttons (Online / Local, remembers preferred local server for future auto-switch)
  connectionModeButtons.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.connectionMode;
      const activeUrl = getActiveServerUrl();
      if (mode === 'online') {
        const hadPreferred = Boolean(getPreferredLocalServer());
        if (!activeUrl && !hadPreferred) return;
        setPreferredLocalServer('');
        setActiveServerUrl('');
        if (activeUrl) {
          showToast('Switching to Online...', 'info');
          setTimeout(() => window.location.reload(), 200);
        } else {
          syncSettingsUI();
          showToast('Auto-switch to Local disabled.', 'info');
        }
        return;
      }

      if (mode === 'local') {
        if (activeUrl) return;
        connectionModeButtons.forEach((b) => { b.disabled = true; });
        const origText = btn.textContent;
        btn.textContent = 'Checking...';
        try {
          const res = await probeQuickLocalServer(1400);
          if (res) {
            const target = res.baseUrl || `http://localhost:${SCAN_PORT}`;
            setPreferredLocalServer(target);
            setActiveServerUrl(target, { sessionOnly: true });
            showToast(`Switching to Local (${res.hostPort})...`, 'info');
            setTimeout(() => window.location.reload(), 200);
            return;
          }
          showToast('No known local server reachable. Tap "Scan / Select Local Server" to scan.', 'info');
        } finally {
          btn.textContent = origText;
          connectionModeButtons.forEach((b) => { b.disabled = false; });
        }
      }
    });
  });

  // Explicit Scan / Select Local Server button in Settings
  const btnSettingsScanLocal = document.getElementById('btn-settings-scan-local');
  if (btnSettingsScanLocal) {
    btnSettingsScanLocal.addEventListener('click', () => {
      closeSettingsModal();
      openScanModal({ sessionOnly: true });
    });
  }

  // Clear Service Worker & App Cache
  const btnClearSwCache = document.getElementById('btn-clear-sw-cache');
  if (btnClearSwCache) {
    btnClearSwCache.addEventListener('click', async () => {
      btnClearSwCache.disabled = true;
      btnClearSwCache.textContent = 'Clearing...';
      try {
        await clearAppCacheAndReload();
      } catch (err) {
        showToast(`Failed to clear cache: ${err.message}`, 'error');
        btnClearSwCache.disabled = false;
        btnClearSwCache.textContent = 'Clear & Reload';
      }
    });
  }

  // Initial apply on boot
  applySettingsToTerminal();
}

/**
 * Unregisters all Service Workers, deletes all CacheStorage caches, and hard reloads the page
 */
export async function clearAppCacheAndReload() {
  showToast('Clearing Service Worker & Cache Storage...', 'info', 2000);

  // 1. Unregister all service workers
  if ('serviceWorker' in navigator) {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister()));
    } catch (e) {
      console.warn('Failed to unregister service workers:', e);
    }
  }

  // 2. Clear all CacheStorage
  if ('caches' in window) {
    try {
      const cacheNames = await caches.keys();
      await Promise.all(cacheNames.map((name) => caches.delete(name)));
    } catch (e) {
      console.warn('Failed to delete caches:', e);
    }
  }

  // 3. Clear session storage
  try {
    sessionStorage.clear();
  } catch (e) {}

  // 4. Force reload from server, bypassing browser cache with cache-busting timestamp
  const url = new URL(window.location.href);
  url.searchParams.set('_sw_bust', Date.now().toString());
  window.location.replace(url.toString());
}

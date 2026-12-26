import { getCurrentSession, sendClearNotification, getClientId, setCachedPushEndpoint } from './socket.js';
import { getSetting } from './settings.js';
import { apiUrl } from './serverTarget.js';
import { authFetch } from './auth.js';

let audioCtx = null;
let audioUnlocked = false;

function getAudioContext() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      audioCtx = new AudioContextClass();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function unlockAudio() {
  if (audioUnlocked) return;
  const ctx = getAudioContext();
  if (ctx) {
    if (ctx.state === 'suspended') {
      ctx.resume().then(() => {
        audioUnlocked = true;
      }).catch(() => {});
    } else {
      audioUnlocked = true;
    }
  }
}

const NOTIFICATION_THROTTLE_MS = 2000;
const lastAlertTimeBySession = new Map();

/**
 * Play a synthesized warm, gentle acoustic chime and subtle haptic vibration for a tab/session
 * (throttled to at most once every 2 seconds per tab)
 * @param {string} [sessionName]
 */
export function playNotificationSound(sessionName = null) {
  try {
    const targetSession = sessionName || getCurrentSession() || '__default__';
    const now = Date.now();

    // 1. Check in-memory per-tab throttle (2 seconds)
    const lastSessionAlert = lastAlertTimeBySession.get(targetSession) || 0;
    if (now - lastSessionAlert < NOTIFICATION_THROTTLE_MS) {
      return;
    }

    // 2. Check cross-browser-tab throttle via localStorage (2 seconds per tab)
    const storageKey = `agy_last_ding_${targetSession}`;
    try {
      const stored = parseInt(localStorage.getItem(storageKey) || '0', 10);
      if (now - stored < NOTIFICATION_THROTTLE_MS) {
        lastAlertTimeBySession.set(targetSession, stored);
        return;
      }
      localStorage.setItem(storageKey, String(now));
    } catch (e) {}

    lastAlertTimeBySession.set(targetSession, now);

    // 3. Mobile haptic vibration if enabled (single subtle tap, throttled)
    if (getSetting('vibrationEnabled') !== false) {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([20]);
      }
    }

    // 4. Audio chime if enabled (throttled)
    if (!getSetting('soundEnabled')) {
      return;
    }

    const ctx = getAudioContext();
    if (!ctx) return;

    const scheduleChime = () => {
      const audioTime = ctx.currentTime;

      // Steep warm lowpass filter to produce a soft, organic wooden/tine timbre
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(850, audioTime);
      filter.Q.setValueAtTime(0.5, audioTime);
      filter.connect(ctx.destination);

      // Warm Rhodes / marimba voicing: F4 (349.23 Hz) -> C5 (523.25 Hz)
      const notes = [
        { freq: 349.23, delay: 0, gain: 0.038, len: 0.45 },
        { freq: 523.25, delay: 0.11, gain: 0.040, len: 0.55 }
      ];

      notes.forEach((note) => {
        const startTime = audioTime + note.delay;

        // Fundamental tone
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(note.freq, startTime);

        // Soft 25ms attack ramp and natural exponential decay
        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.linearRampToValueAtTime(note.gain, startTime + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, startTime + note.len);

        osc.connect(gain);
        gain.connect(filter);

        osc.start(startTime);
        osc.stop(startTime + note.len);

        // Subtle warm second harmonic (faint body warmth)
        const harmonicOsc = ctx.createOscillator();
        const harmonicGain = ctx.createGain();
        harmonicOsc.type = 'sine';
        harmonicOsc.frequency.setValueAtTime(note.freq * 2, startTime);

        harmonicGain.gain.setValueAtTime(0.0001, startTime);
        harmonicGain.gain.linearRampToValueAtTime(note.gain * 0.15, startTime + 0.015);
        harmonicGain.gain.exponentialRampToValueAtTime(0.0001, startTime + note.len * 0.4);

        harmonicOsc.connect(harmonicGain);
        harmonicGain.connect(filter);

        harmonicOsc.start(startTime);
        harmonicOsc.stop(startTime + note.len * 0.4);
      });
    };

    if (ctx.state === 'suspended') {
      ctx.resume().then(scheduleChime).catch(() => {});
    } else {
      scheduleChime();
    }
  } catch (e) {
    // Audio playback error (e.g. browser policy)
  }
}

export const playInputBellSound = playNotificationSound;
export const playSettledSound = playNotificationSound;

export function onTerminalResized() {
  // Terminal resize hook
}

// Session state storage: Map<sessionName, { lastSnapshot: string, notified: 'input'|'settled'|null }>
const sessionStates = new Map();

function getSessionState(sessionName) {
  if (!sessionStates.has(sessionName)) {
    sessionStates.set(sessionName, {
      lastSnapshot: null,
      notified: null,
      notifiedAt: 0,
      focusedAt: 0
    });
  }
  return sessionStates.get(sessionName);
}

let onNotificationChangeCallback = null;

export function setNotificationChangeCallback(cb) {
  onNotificationChangeCallback = cb;
}

export function getSessionNotification(sessionName) {
  const s = sessionStates.get(sessionName);
  return s ? s.notified : null;
}

export function pruneSessionNotifications(validSessionNames) {
  if (!Array.isArray(validSessionNames)) return;
  const valid = new Set(validSessionNames);
  for (const name of lastAlertTimeBySession.keys()) {
    if (!valid.has(name) && name !== '__default__') {
      lastAlertTimeBySession.delete(name);
    }
  }
  let changed = false;
  for (const name of sessionStates.keys()) {
    if (!valid.has(name)) {
      sessionStates.delete(name);
      changed = true;
    }
  }
  if (changed) {
    updatePageTitle();
    if (onNotificationChangeCallback) {
      onNotificationChangeCallback(null, null);
    }
  }
}

let focusDismissTimer = null;

export function cancelFocusDismissTimer() {
  if (focusDismissTimer) {
    clearTimeout(focusDismissTimer);
    focusDismissTimer = null;
  }
}

export function scheduleFocusDismiss(sessionName, delayMs = 6000) {
  if (!sessionName) return;
  cancelFocusDismissTimer();
  focusDismissTimer = setTimeout(() => {
    focusDismissTimer = null;
    if (getCurrentSession() === sessionName) {
      const s = sessionStates.get(sessionName);
      // Only auto-dismiss completed turns ('settled') while window is actively focused.
      // Never auto-dismiss 'input' prompts awaiting user confirmation!
      if (s && s.notified === 'settled' && typeof document !== 'undefined' && document.hasFocus() && !document.hidden) {
        clearSessionNotification(sessionName);
      }
    }
  }, delayMs);
}

export function clearSessionNotification(sessionName) {
  if (!sessionName) return;
  if (getCurrentSession() === sessionName) {
    cancelFocusDismissTimer();
    resetMouseOrigin();
  }
  const s = sessionStates.get(sessionName);
  if (s && s.notified !== null) {
    s.notified = null;
    s.notifiedAt = 0;
    updatePageTitle();
    if (onNotificationChangeCallback) {
      onNotificationChangeCallback(sessionName, null);
    }
    sendClearNotification(sessionName);
  }
}

export function renameSessionNotification(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;
  if (lastAlertTimeBySession.has(oldName)) {
    lastAlertTimeBySession.set(newName, lastAlertTimeBySession.get(oldName));
    lastAlertTimeBySession.delete(oldName);
  }
  if (sessionStates.has(oldName)) {
    sessionStates.set(newName, sessionStates.get(oldName));
    sessionStates.delete(oldName);
    updatePageTitle();
  }
}

export function getSessionPrompt(sessionName) {
  if (!sessionName) return null;
  const s = getSessionState(sessionName);
  return s.prompt || null;
}

function dispatchSessionPromptEvent(sessionName, state, prompt) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('agy:session-prompt', {
    detail: { session: sessionName, state, prompt: prompt || null }
  }));
}

export function handleServerSessionNotification(sessionName, state, targetClientId = null, prompt = null) {
  if (!sessionName) return;
  const s = getSessionState(sessionName);
  const prevState = s.notified;
  const nextPrompt = state === 'input' ? (prompt || null) : null;
  const prevPromptJson = s.prompt ? JSON.stringify(s.prompt) : null;
  const nextPromptJson = nextPrompt ? JSON.stringify(nextPrompt) : null;
  const promptChanged = prevPromptJson !== nextPromptJson;

  s.prompt = nextPrompt;
  if (promptChanged || prevState !== state) {
    dispatchSessionPromptEvent(sessionName, state, nextPrompt);
  }

  if (prevState === state) return;
  if (
    state === 'input' &&
    sessionName === getCurrentSession() &&
    s.lastInteractionAt &&
    Date.now() - s.lastInteractionAt < 3000
  ) {
    return;
  }
  s.notified = state;
  s.notifiedAt = state ? Date.now() : 0;
  updatePageTitle();
  if (onNotificationChangeCallback) {
    onNotificationChangeCallback(sessionName, state);
  }
  if (state) {
    if (!targetClientId || targetClientId === getClientId()) {
      playNotificationSound(sessionName);
    }
    showBrowserNotification(sessionName, state, targetClientId);
  }
  if (!state && getCurrentSession() === sessionName) {
    cancelFocusDismissTimer();
  }
  // If a turn completed ('settled') while this tab is active and window is focused, auto-clear after 6 seconds
  if (state === 'settled' && getCurrentSession() === sessionName && typeof document !== 'undefined' && document.hasFocus() && !document.hidden) {
    scheduleFocusDismiss(sessionName, 6000);
  }
}

function showBrowserNotification(sessionName, state, targetClientId = null) {
  if (typeof document === 'undefined' || (document.visibilityState === 'visible' && document.hasFocus())) return;
  if (targetClientId && targetClientId !== getClientId()) return;
  if (!getSetting('browserNotificationsEnabled')) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;

  try {
    const body = state === 'input' ? 'Session awaiting input' : 'Turn completed';
    const notif = new Notification(`agy: ${sessionName}`, {
      body,
      icon: '/icon-192.png',
      tag: `agy-${sessionName}`,
      renotify: true,
      requireInteraction: false
    });
    const autoCloseTimer = setTimeout(() => notif.close(), 5000);
    notif.onclick = () => {
      clearTimeout(autoCloseTimer);
      window.focus();
      notif.close();
      window.dispatchEvent(new CustomEvent('agy:focus-session', { detail: { session: sessionName } }));
    };
  } catch (e) {}
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function requestBrowserNotificationPermission() {
  if (typeof Notification === 'undefined') {
    throw new Error('Browser notifications are not supported in this browser.');
  }
  if (Notification.permission === 'granted') return 'granted';
  const permission = await Notification.requestPermission();
  return permission;
}

export async function subscribeToPushNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push notifications are not supported in this browser.');
  }
  const permission = await requestBrowserNotificationPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was denied.');
  }

  const registration = await navigator.serviceWorker.ready;
  const res = await authFetch(apiUrl('/api/push/vapid-public-key'));
  if (!res.ok) throw new Error('Failed to fetch VAPID public key.');
  const { publicKey } = await res.json();

  let subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    await subscription.unsubscribe().catch(() => {});
  }
  subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey)
  });

  const subRes = await authFetch(apiUrl('/api/push/subscribe'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription })
  });
  if (!subRes.ok) throw new Error('Failed to register push subscription on server.');
  setCachedPushEndpoint(subscription.endpoint);
  return subscription;
}

export async function unsubscribeFromPushNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription) {
    const endpoint = subscription.endpoint;
    await subscription.unsubscribe();
    setCachedPushEndpoint(null);
    await authFetch(apiUrl('/api/push/unsubscribe'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint })
    }).catch(() => {});
  }
}

export async function sendTestPushNotification() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('Push notifications are not supported.');
  }
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  const res = await authFetch(apiUrl('/api/push/test'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription?.endpoint || null })
  });
  if (!res.ok) throw new Error('Failed to send test push notification.');
  return res.json();
}

export function handleServerSessionNotificationsSync(states, prompts = {}) {
  if (!states) return;
  let changed = false;
  const current = getCurrentSession();
  for (const [name, state] of Object.entries(states)) {
    const s = getSessionState(name);
    const nextPrompt = state === 'input' ? (prompts[name] || null) : null;
    s.prompt = nextPrompt;
    if (s.notified !== state) {
      s.notified = state;
      s.notifiedAt = state ? Date.now() : 0;
      changed = true;
    }
    if (!state && current === name) {
      cancelFocusDismissTimer();
    }
    if (state === 'settled' && current === name && typeof document !== 'undefined' && document.hasFocus() && !document.hidden) {
      scheduleFocusDismiss(name, 6000);
    }
    if (name === current && state === 'input' && nextPrompt) {
      dispatchSessionPromptEvent(name, state, nextPrompt);
    }
  }
  if (changed) {
    updatePageTitle();
    if (onNotificationChangeCallback) {
      onNotificationChangeCallback(null, null);
    }
  }
}

export function onSessionConnected(sessionName) {
  if (!sessionName) return;
  const state = getSessionState(sessionName);
  state.lastSnapshot = null;
  state.focusedAt = Date.now();
  // Preserve notification state on connect so the bell remains visible until actual user interaction
  dispatchSessionPromptEvent(sessionName, state.notified, state.notified === 'input' ? state.prompt : null);
}

let mouseOriginX = null;
let mouseOriginY = null;

export function resetMouseOrigin() {
  mouseOriginX = null;
  mouseOriginY = null;
}

function isPermissionModalVisible() {
  if (typeof document === 'undefined') return false;
  const el = document.getElementById('permission-modal-overlay');
  return Boolean(el && !el.classList.contains('hidden'));
}

function handleMouseMove(e) {
  if (!e || typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
  if (isPermissionModalVisible()) {
    mouseOriginX = null;
    mouseOriginY = null;
    return;
  }
  const current = getCurrentSession();
  if (!current) {
    mouseOriginX = null;
    mouseOriginY = null;
    return;
  }

  const s = sessionStates.get(current);
  if (!s || s.notified === null) {
    mouseOriginX = null;
    mouseOriginY = null;
    return;
  }

  // Grace period during tab switch so the initial click to switch tabs does not immediately clear
  if (s.focusedAt && Date.now() - s.focusedAt < 300) {
    mouseOriginX = e.clientX;
    mouseOriginY = e.clientY;
    return;
  }

  // Grace period after notification arrival so moving mouse at the moment of chime doesn't kill it instantly
  if (s.notifiedAt && Date.now() - s.notifiedAt < 500) {
    mouseOriginX = e.clientX;
    mouseOriginY = e.clientY;
    return;
  }

  if (mouseOriginX === null || mouseOriginY === null) {
    mouseOriginX = e.clientX;
    mouseOriginY = e.clientY;
    return;
  }

  const dist = Math.hypot(e.clientX - mouseOriginX, e.clientY - mouseOriginY);
  if (dist > 10) {
    mouseOriginX = null;
    mouseOriginY = null;
    clearSessionNotification(current);
  }
}

function handleTouchMove(e) {
  if (e && e.touches && e.touches.length > 0) {
    handleMouseMove(e.touches[0]);
  }
}

export function onSessionFocused(sessionName) {
  if (!sessionName) return;
  const s = getSessionState(sessionName);
  s.focusedAt = Date.now();
  s.lastInteractionAt = Date.now();

  cancelFocusDismissTimer();
  resetMouseOrigin();

  // If this session has a completed turn ('settled'), dismiss 1.5s after switching to it so user sees it
  if (s.notified === 'settled') {
    scheduleFocusDismiss(sessionName, 1500);
  }
}

export function markTurnStarted(sessionName = null) {
  clientStreamBuffer = '';
  const target = sessionName || getCurrentSession();
  if (!target) return;
  cancelFocusDismissTimer();
  resetMouseOrigin();
  unlockAudio();
  const s = getSessionState(target);
  if (s.notified !== null) {
    clearSessionNotification(target);
  }
}

export function handleUserInteraction(e) {
  unlockAudio();
  if (isPermissionModalVisible()) return;
  const current = getCurrentSession();
  if (current) {
    const s = getSessionState(current);
    s.lastInteractionAt = Date.now();
    if (s.notified === null) return;

    // Keyboard interaction:
    if (e && e.type === 'keydown') {
      // Completed turn ('settled'): any keystroke dismisses the notification
      if (s.notified === 'settled') {
        clearSessionNotification(current);
        return;
      }
      // Pending input prompt ('input'): only Enter (submitting) dismisses the notification.
      // Arrow keys (up/down) and typing text into options do NOT dismiss, preventing repeated chime spam!
      if (s.notified === 'input' && e.key === 'Enter') {
        clearSessionNotification(current);
        return;
      }
      return;
    }

    // Clicking / pointerdown / mousedown / touchstart clears notification after focus grace period
    if (e && (e.type === 'pointerdown' || e.type === 'touchstart' || e.type === 'mousedown')) {
      if (s.focusedAt && Date.now() - s.focusedAt < 300) {
        return;
      }
      clearSessionNotification(current);
      return;
    }
  }
}

function updatePageTitle() {
  const current = getCurrentSession();
  const currentNotif = current ? getSessionNotification(current) : null;

  if (currentNotif) {
    document.title = `🔔 [${current}] ${currentNotif === 'input' ? 'Input Needed' : 'Done'} | agy`;
    return;
  }

  // Check background sessions for any pending notifications
  let bgNotifCount = 0;
  for (const [name, s] of sessionStates.entries()) {
    if (name !== current && s.notified) {
      bgNotifCount++;
    }
  }

  if (bgNotifCount > 0) {
    document.title = `🔔 (${bgNotifCount}) Alert | agy`;
  } else {
    document.title = 'agy';
  }
}

let clientStreamBuffer = '';

const STATUS_BAR_CHUNK_RE = /Context:\s*\d+%|Daily\s+Left\b|Quota\s+\d+[hd]\b/i;
const ACTIVE_PROMPT_CHUNK_RE = /↑\/↓|Navigate\s*·|(?:Requesting|Requires?)\s+permission|Run this command\?|Allow calling this tool\?|Allow access to|Do you want to (?:run|proceed|continue)/i;
const ACTIVE_SPINNER_CUE_RE = /[\u2800-\u28FF]\s*(?:\d+\/\d+\s+steps?|[A-Za-z]+ing\b|Thinking|Working|Running|Reading|Writing|Editing|Searching|Executing|Analyzing|Checking|Building|Testing)/i;

function stripStreamAnsi(str) {
  return str
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?:]*[A-Za-z]/g, '');
}

/**
 * Called on incoming terminal data
 */
export function onTerminalDataReceived(data) {
  if (!data || typeof data !== 'string') return;
  const current = getCurrentSession();
  if (!current) return;

  const s = sessionStates.get(current);
  if (!s || s.notified !== 'input') return;

  const plain = stripStreamAnsi(data);
  if (!/[\u2800-\u28FF]/.test(plain)) return;
  if (STATUS_BAR_CHUNK_RE.test(plain) || ACTIVE_PROMPT_CHUNK_RE.test(plain)) return;

  // Only clear stale 'input' notification when a braille spinner is paired with a thinking/working cue
  if (ACTIVE_SPINNER_CUE_RE.test(plain)) {
    clearSessionNotification(current);
  }
}

/**
 * Initialize interaction listeners to unlock audio and clear notifications on genuine user interaction
 */
export function initNotifications() {
  // Clear notification on genuine user actions (keyboard typing, clicking, touch, or mouse movement > 10px)
  const realInteractionEvents = [
    'keydown',
    'pointerdown',
    'mousedown',
    'touchstart'
  ];

  realInteractionEvents.forEach((ev) => {
    window.addEventListener(ev, handleUserInteraction, { capture: true, passive: true });
  });

  // Track mouse and touch movement to clear notifications if moved > 10px
  window.addEventListener('mousemove', handleMouseMove, { capture: true, passive: true });
  window.addEventListener('touchmove', handleTouchMove, { capture: true, passive: true });

  // AudioContext unlock on initial user gesture without clearing notifications
  const gestureEvents = ['click', 'keydown', 'touchstart'];
  gestureEvents.forEach((ev) => {
    window.addEventListener(ev, unlockAudio, { passive: true });
  });

  window.addEventListener('resize', onTerminalResized, { passive: true });
}

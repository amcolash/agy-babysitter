import fs from 'fs';
import os from 'os';
import path from 'path';
import * as webpush from 'web-push';

const CONFIG_DIR = path.join(os.homedir(), '.config', 'agy-babysitter');
const PUSH_FILE = path.join(CONFIG_DIR, 'push.json');
const PUSH_THROTTLE_MS = 2000;

let vapidKeys = null;
let subscriptions = [];
const lastPushBySession = new Map();

function loadPushState() {
  try {
    if (fs.existsSync(PUSH_FILE)) {
      const raw = fs.readFileSync(PUSH_FILE, 'utf-8');
      const data = JSON.parse(raw);
      if (data.vapidKeys && data.vapidKeys.publicKey && data.vapidKeys.privateKey) {
        vapidKeys = data.vapidKeys;
      }
      if (Array.isArray(data.subscriptions)) {
        subscriptions = data.subscriptions.filter((s) => s && s.endpoint && s.keys);
      }
    }
  } catch (e) {
    console.error('[Push] Failed to load push state:', e.message);
  }

  if (!vapidKeys) {
    vapidKeys = webpush.generateVAPIDKeys();
    savePushState();
  }

  webpush.setVapidDetails(
    'mailto:agy-babysitter@localhost',
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );
}

function savePushState() {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(
      PUSH_FILE,
      JSON.stringify({ vapidKeys, subscriptions }, null, 2),
      'utf-8'
    );
  } catch (e) {
    console.error('[Push] Failed to save push state:', e.message);
  }
}

loadPushState();

export function getVapidPublicKey() {
  return vapidKeys.publicKey;
}

export function addSubscription(subscription) {
  if (!subscription || !subscription.endpoint || !subscription.keys) {
    return false;
  }
  const idx = subscriptions.findIndex((s) => s.endpoint === subscription.endpoint);
  if (idx >= 0) {
    subscriptions[idx] = subscription;
  } else {
    subscriptions.push(subscription);
  }
  savePushState();
  try {
    const u = new URL(subscription.endpoint);
    console.log(`[Push] Subscribed ${u.host} (...${subscription.endpoint.slice(-12)}) [total: ${subscriptions.length}]`);
  } catch (e) {}
  return true;
}

export function removeSubscription(endpoint) {
  if (!endpoint) return false;
  const before = subscriptions.length;
  subscriptions = subscriptions.filter((s) => s.endpoint !== endpoint);
  if (subscriptions.length !== before) {
    savePushState();
    return true;
  }
  return false;
}

export async function sendPushNotification(payload, { bypassThrottle = false, targetEndpoint = null } = {}) {
  if (subscriptions.length === 0) return { sent: 0 };

  const sessionKey = payload.session || '__default__';
  if (!bypassThrottle) {
    const now = Date.now();
    const last = lastPushBySession.get(sessionKey) || 0;
    if (now - last < PUSH_THROTTLE_MS) {
      return { sent: 0, throttled: true };
    }
    lastPushBySession.set(sessionKey, now);
  }

  const targets = targetEndpoint
    ? subscriptions.filter((s) => s.endpoint === targetEndpoint)
    : subscriptions;

  if (targets.length === 0) {
    console.log('[Push] No matching push subscriptions for send');
    return { sent: 0 };
  }

  const body = JSON.stringify(payload);
  let sent = 0;
  let removed = false;

  await Promise.all(
    targets.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, body);
        sent += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          console.warn(`[Push] Removing expired subscription (${err.statusCode}) ...${sub.endpoint.slice(-12)}: ${err.body || err.message}`);
          subscriptions = subscriptions.filter((s) => s.endpoint !== sub.endpoint);
          removed = true;
        } else {
          console.error('[Push] Failed to send notification:', err.statusCode || err.message, err.body || '');
        }
      }
    })
  );

  if (removed) {
    savePushState();
  }

  console.log(`[Push] Sent ${sent}/${targets.length} notification(s) for '${payload.session || 'test'}'`);
  return { sent, removed };
}

# Notification System

`agy-babysitter` supports three notification channels—**Audio Chime / Haptics**, **Browser Notifications** (desktop), and **Web Push Notifications** (mobile)—with **last-visible-client routing** so alerts only fire on the device you used most recently.

## 1. Settings & Context-Aware UI

Settings are configured in the Settings modal ([`index.html`](../index.html), [`src/client/settings.js`](../src/client/settings.js)) and persisted in `localStorage` (`agy_app_settings`):

| Setting | Desktop | Mobile | Behavior |
| :--- | :---: | :---: | :--- |
| **Notification Chime** | Shown | Shown | Synthesized chime on `input` / `settled` events |
| **Haptic Vibration** | Hidden | Shown | Subtle `navigator.vibrate([20])` on alert |
| **Browser Notifications** | Shown | Hidden | Native `Notification` when tab is unfocused or hidden |
| **Push Notifications** | Hidden | Shown | Web Push via Service Worker (includes **Test** button) |

## 2. Last-Visible-Client Routing

To avoid dinging your phone while you're at your laptop (or dinging your laptop while you're walking around with your phone):

1. **Client Identity**: [`src/client/socket.js`](../src/client/socket.js) generates a persistent `clientId` (`agy_client_id` in `localStorage`) and caches the browser's `pushEndpoint` (if subscribed).
2. **Visibility Reporting**: `sendClientVisibility()` sends `{ type: 'client_visibility', visible, clientId, pushEndpoint }` over WebSocket on:
   - `socket.onopen` (including reconnects)
   - `document.visibilitychange`
   - `window` `focus`
   - Push subscription changes
3. **Server Tracking**: [`src/websocket.js`](../src/websocket.js) calls `setLastActiveClient(clientId, pushEndpoint)` in [`src/sessionMonitor.js`](../src/sessionMonitor.js) whenever a client reports `visible: true`, and refreshes it on active user messages (`input`, `action`, `permission_response`, `clear_notification`).
4. **Targeted Delivery**: In `broadcastSessionNotification(session, state)`:
   - `targetClientId` is included in the `session_notification` WebSocket payload.
   - [`src/client/notifications.js`](../src/client/notifications.js) only plays the audio chime and shows a browser notification if `!targetClientId || targetClientId === getClientId()`.
   - If `lastActiveClient.pushEndpoint` is set and `state` is `'input'` or `'settled'`, the server sends a Web Push **only** to `lastActiveClient.pushEndpoint` (even if another device's tab is still open).
   - If `lastActiveClient.pushEndpoint` is not set (e.g., after a server restart or after leaving desktop) and no client is currently visible (`!anyClientVisible`), the server falls back to sending Web Push to all registered push subscriptions.

## 3. Desktop & Mobile Behavior

- **Desktop (Browser Notifications)**:
  - Fires when `!(document.visibilityState === 'visible' && document.hasFocus())`—this handles both tab switching and Linux virtual desktop/workspace switching.
  - Sets `requireInteraction: false` and calls `notif.close()` after **5 seconds** so notifications dismiss cleanly without clogging KDE Plasma's notification history.
  - Clicking the notification focuses the window and dispatches `agy:focus-session` to switch to that session tab.
- **Mobile (Web Push)**:
  - Handled by [`public/push-sw.js`](../public/push-sw.js) (loaded into the Workbox Service Worker via `workbox.importScripts` in [`vite.config.js`](../vite.config.js)).
  - On `push`: skips showing a notification if any webapp window is currently `visible`.
  - On `notificationclick`: focuses or opens the webapp and posts `{ type: 'focus-session', session }` to switch to that session tab in [`src/client/sessions.js`](../src/client/sessions.js).

## 4. Backend & Persistence

- **VAPID & Subscriptions**: [`src/pushManager.js`](../src/pushManager.js) generates and persists VAPID keys and push subscriptions in `~/.config/agy-babysitter/push.json`, and automatically prunes expired (`404`/`410`) subscriptions.
- **API Routes** ([`src/routes/push.js`](../src/routes/push.js)):
  - `GET /api/push/vapid-public-key` — Returns `{ publicKey }`.
  - `POST /api/push/subscribe` — Stores a push subscription.
  - `POST /api/push/unsubscribe` — Removes a subscription by `endpoint`.
  - `POST /api/push/test` — Sends a test push notification.

const DEFAULT_COOLDOWN_MS = 30000;
const MAX_DRIFT_EVENTS = 50;

let driftEvents = [];
const lastLoggedAt = new Map();

/**
 * Records and logs a TUI drift event with per-(session, kind, reason) throttling
 * and stores it in a bounded in-memory ring buffer.
 *
 * @param {string} kind
 * @param {string} reason
 * @param {Object} [context]
 * @param {{ cooldownMs?: number, now?: number }} [options]
 * @returns {boolean} True if recorded/logged, false if throttled.
 */
export function recordTuiDrift(kind, reason, context = {}, options = {}) {
  const session = context?.session || context?.sessionName || 'unknown';
  const cooldownMs = options?.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const now = options?.now ?? Date.now();
  const throttleKey = `${session}:${kind}:${reason}`;

  const prev = lastLoggedAt.get(throttleKey);
  if (prev !== undefined && now - prev < cooldownMs) {
    return false;
  }

  lastLoggedAt.set(throttleKey, now);

  const event = {
    timestamp: new Date(now).toISOString(),
    ...context,
    session,
    kind,
    reason
  };

  driftEvents.push(event);
  if (driftEvents.length > MAX_DRIFT_EVENTS) {
    driftEvents.splice(0, driftEvents.length - MAX_DRIFT_EVENTS);
  }

  const extras = Object.entries(context)
    .filter(([k, v]) => k !== 'session' && k !== 'sessionName' && v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join(' ');

  console.warn(
    `[TUI:Drift] kind=${kind} reason=${reason} session=${session}${extras ? ` ${extras}` : ''}`
  );

  return true;
}

/**
 * Returns recent TUI drift events, optionally filtered to a single session.
 *
 * @param {string|null} [sessionName]
 * @returns {Array<Object>}
 */
export function getRecentTuiDriftEvents(sessionName = null) {
  if (!sessionName) {
    return driftEvents.slice();
  }
  return driftEvents.filter((event) => event.session === sessionName);
}

/**
 * Clears recorded drift events and throttle state (intended for tests).
 */
export function clearTuiDriftEvents() {
  driftEvents = [];
  lastLoggedAt.clear();
}

/**
 * Coordinates per-session TUI modals (quota, tasks, resume, model) so each
 * session tab preserves its own open modal state without blocking the tab bar.
 */

const registry = new Map(); // kind -> { hideOverlay, restoreForSession }
const sessionModals = new Map(); // sessionName -> { kind, state }
let currentActiveSession = null;

export function registerTuiModal(kind, handlers) {
  registry.set(kind, handlers);
}

export function setSessionModalState(session, kind, state = {}) {
  if (!session || !kind) return;
  const existing = sessionModals.get(session);
  if (existing && existing.kind !== kind) {
    const prevHandler = registry.get(existing.kind);
    if (prevHandler?.hideOverlay) prevHandler.hideOverlay();
  }
  sessionModals.set(session, { kind, state });
}

export function getSessionModalState(session, kind = null) {
  if (!session) return null;
  const entry = sessionModals.get(session);
  if (!entry) return null;
  if (kind && entry.kind !== kind) return null;
  return entry.state;
}

export function clearSessionModalState(session, kind = null) {
  if (!session) return;
  const entry = sessionModals.get(session);
  if (!entry) return;
  if (kind && entry.kind !== kind) return;
  sessionModals.delete(session);
}

export function renameSessionModalState(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;
  const entry = sessionModals.get(oldName);
  if (entry) {
    sessionModals.delete(oldName);
    sessionModals.set(newName, entry);
  }
  if (currentActiveSession === oldName) {
    currentActiveSession = newName;
  }
}

export function onActiveSessionChanged(nextSession) {
  if (nextSession === currentActiveSession) return;
  currentActiveSession = nextSession || null;

  for (const handler of registry.values()) {
    if (handler?.hideOverlay) {
      handler.hideOverlay();
    }
  }

  if (!nextSession) return;
  const entry = sessionModals.get(nextSession);
  if (!entry) return;
  const handler = registry.get(entry.kind);
  if (handler?.restoreForSession) {
    handler.restoreForSession(nextSession, entry.state);
  }
}

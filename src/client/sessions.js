import { writeTerminal, term, isMobileDevice } from "./terminal.js";
import { authFetch } from "./auth.js";
import {
  connectTerminal,
  disconnectTerminal,
  getCurrentSession,
  setCurrentSession,
  clearReconnectTimer,
  hideDisconnectedOverlay,
  updateStatus,
  sendSetSessionLabel,
} from "./socket.js";
import { showToast } from "./toast.js";
import { openModal } from "./modal.js";
import { safeFetchJson } from "./api.js";
import { apiUrl } from "./serverTarget.js";
import {
  getSessionNotification,
  clearSessionNotification,
  renameSessionNotification,
  setNotificationChangeCallback,
  pruneSessionNotifications,
  onSessionFocused,
} from "./notifications.js";
import {
  onActiveSessionChanged,
  renameSessionModalState,
  clearSessionModalState,
} from "./tuiModals.js";

const btnOpenDrawer = document.getElementById("btn-open-drawer");
const btnCloseDrawer = document.getElementById("btn-close-drawer");
const drawerBackdrop = document.getElementById("drawer-backdrop");
const sessionsDrawer = document.getElementById("sessions-drawer");
const btnDrawerNewSession = document.getElementById("btn-drawer-new-session");
const drawerSessionsList = document.getElementById("drawer-sessions-list");
const drawerSessionCount = document.getElementById("drawer-session-count");
const emptySessionState = document.getElementById("empty-session-state");
const btnEmptyNewSession = document.getElementById("btn-empty-new-session");
const headerSessionBadge = document.getElementById("header-session-badge");
const currentSessionLabel = document.getElementById("current-session-label");
const headerBgNotifBadge = document.getElementById("header-bg-notif-badge");
const headerBgNotifCount = document.getElementById("header-bg-notif-count");
const desktopTabsList = document.getElementById("desktop-tabs-list");
const btnDesktopNewSession = document.getElementById("btn-desktop-new-session");

const tabContextMenu = document.getElementById("tab-context-menu");
const tabMenuItemRename = document.getElementById("tab-menu-item-rename");
const tabMenuItemLabel = document.getElementById("tab-menu-item-label");
const tabMenuItemClose = document.getElementById("tab-menu-item-close");
const tabMenuItemCloseOthers = document.getElementById("tab-menu-item-close-others");

const renameModalOverlay = document.getElementById("rename-modal-overlay");
const formRenameSession = document.getElementById("form-rename-session");
const inputRenameSession = document.getElementById("input-rename-session");
const renameModalTitle = document.getElementById("rename-modal-title");
const renameModalSubtitle = document.getElementById("rename-modal-subtitle");
const renameModalError = document.getElementById("rename-modal-error");
const btnCloseRenameModal = document.getElementById("btn-close-rename-modal");
const btnCancelRenameModal = document.getElementById("btn-cancel-rename-modal");
const btnSubmitRenameModal = document.getElementById("btn-submit-rename-modal");

const labelModalOverlay = document.getElementById("label-modal-overlay");
const formSessionLabel = document.getElementById("form-session-label");
const inputSessionLabel = document.getElementById("input-session-label");
const labelModalTitle = document.getElementById("label-modal-title");
const labelModalSubtitle = document.getElementById("label-modal-subtitle");
const btnCloseLabelModal = document.getElementById("btn-close-label-modal");
const btnCancelLabelModal = document.getElementById("btn-cancel-label-modal");
const btnClearLabelModal = document.getElementById("btn-clear-label-modal");

let activeSessionsList = [];
let isDrawerOpen = false;
let draggedSessionName = null;
let contextMenuTargetSession = null;
let labelModalTargetSession = null;
let renameModalTargetSession = null;

const STORAGE_TAB_ORDER_KEY = "agy_tabs_order";
const STORAGE_SESSION_LABELS_KEY = "agy_session_labels";
let sessionLabels = {};

export function getSessionLabels() {
  return { ...sessionLabels };
}

export function getSessionLabel(sessionName) {
  if (!sessionName) return "";
  return typeof sessionLabels[sessionName] === "string" ? sessionLabels[sessionName] : "";
}

export function handleServerSessionLabels(labels) {
  if (labels && typeof labels === "object" && !Array.isArray(labels)) {
    sessionLabels = { ...labels };
    renderSessions();
  }
}

export async function setSessionLabel(sessionName, label) {
  if (!sessionName) return;
  const trimmed = (label || "").trim();
  if (trimmed) {
    sessionLabels[sessionName] = trimmed;
  } else {
    delete sessionLabels[sessionName];
  }
  renderSessions();

  // Send via WebSocket for fast real-time synchronization
  sendSetSessionLabel(sessionName, trimmed);

  // Persist to server via REST API
  try {
    if (trimmed) {
      await authFetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionName)}/label`), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
      });
    } else {
      await authFetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionName)}/label`), {
        method: "DELETE",
      });
    }
  } catch (err) {
    console.warn("Failed to persist session label to server:", err);
  }
}

export function pruneSessionLabels(validSessionNames) {
  if (!Array.isArray(validSessionNames)) return;
  const validSet = new Set(validSessionNames);
  let changed = false;
  for (const name of Object.keys(sessionLabels)) {
    if (!validSet.has(name)) {
      delete sessionLabels[name];
      changed = true;
    }
  }
  if (changed) {
    renderSessions();
  }
}

export async function migrateLocalStorageLabels() {
  try {
    const raw = localStorage.getItem(STORAGE_SESSION_LABELS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [name, lbl] of Object.entries(parsed)) {
          if (lbl && typeof lbl === "string" && !sessionLabels[name]) {
            await setSessionLabel(name, lbl);
          }
        }
      }
      localStorage.removeItem(STORAGE_SESSION_LABELS_KEY);
    }
  } catch (e) {}
}

export function getSessionDisplayName(sessionName) {
  const label = getSessionLabel(sessionName);
  return label ? `${sessionName} [${label}]` : sessionName;
}

export function closeTabContextMenu() {
  if (tabContextMenu) {
    tabContextMenu.classList.add("hidden");
  }
}

export function openTabContextMenu(clientX, clientY, sessionName) {
  if (!tabContextMenu || !sessionName) return;
  contextMenuTargetSession = sessionName;

  // Dismiss terminal context menu if open
  const terminalContextMenu = document.getElementById("terminal-context-menu");
  if (terminalContextMenu) terminalContextMenu.classList.add("hidden");

  // Disable "Close Other Tabs" if only 1 tab
  if (tabMenuItemCloseOthers) {
    const hasOthers = activeSessionsList.length > 1;
    if (hasOthers) {
      tabMenuItemCloseOthers.classList.remove("opacity-40", "cursor-not-allowed");
      tabMenuItemCloseOthers.removeAttribute("disabled");
    } else {
      tabMenuItemCloseOthers.classList.add("opacity-40", "cursor-not-allowed");
      tabMenuItemCloseOthers.setAttribute("disabled", "true");
    }
  }

  const menuWidth = 180;
  const menuHeight = 175;
  const x = Math.min(window.innerWidth - menuWidth - 10, Math.max(10, clientX));
  const y = Math.min(window.innerHeight - menuHeight - 10, Math.max(10, clientY));

  tabContextMenu.style.left = `${x}px`;
  tabContextMenu.style.top = `${y}px`;
  tabContextMenu.classList.remove("hidden");
}

export function openRenameModal(sessionName) {
  if (!renameModalOverlay || !sessionName) return;
  renameModalTargetSession = sessionName;
  closeTabContextMenu();

  if (renameModalTitle) {
    renameModalTitle.textContent = `Rename '${sessionName}'`;
  }
  if (renameModalSubtitle) {
    renameModalSubtitle.textContent = `Enter a new name for session '${sessionName}'`;
  }
  if (inputRenameSession) {
    inputRenameSession.value = sessionName;
  }
  if (renameModalError) {
    renameModalError.textContent = "";
    renameModalError.classList.add("hidden");
  }

  renameModalOverlay.classList.remove("hidden");
  setTimeout(() => {
    if (inputRenameSession) {
      inputRenameSession.focus();
      inputRenameSession.select();
    }
  }, 50);
}

export function closeRenameModal() {
  if (!renameModalOverlay) return;
  renameModalOverlay.classList.add("hidden");
  renameModalTargetSession = null;
  if (renameModalError) {
    renameModalError.textContent = "";
    renameModalError.classList.add("hidden");
  }
  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function handleServerSessionRenamed(oldName, newName) {
  if (!oldName || !newName || oldName === newName) return;

  // Update session name in activeSessionsList
  const sessionItem = activeSessionsList.find((s) => s.name === oldName);
  if (sessionItem) {
    sessionItem.name = newName;
  }

  // Transfer session label
  if (sessionLabels[oldName]) {
    sessionLabels[newName] = sessionLabels[oldName];
    delete sessionLabels[oldName];
  }

  // Transfer notifications
  renameSessionNotification(oldName, newName);
  renameSessionModalState(oldName, newName);

  // Update custom tab order in localStorage
  const tabOrder = getCustomTabOrder();
  const orderIdx = tabOrder.indexOf(oldName);
  if (orderIdx !== -1) {
    tabOrder[orderIdx] = newName;
    saveCustomTabOrder(tabOrder);
  }

  // If this was the current session, update state and re-attach
  if (getCurrentSession() === oldName) {
    setCurrentSession(newName);
    syncSessionToStorageAndUrl(newName);
    updateStatus("connected", `Connected (${newName})`);
    connectTerminal(newName);
  }

  // Re-render UI
  renderSessions();
}

export function openLabelModal(sessionName) {
  if (!labelModalOverlay || !sessionName) return;
  labelModalTargetSession = sessionName;
  closeTabContextMenu();

  if (labelModalTitle) {
    labelModalTitle.textContent = `Label '${sessionName}'`;
  }
  if (labelModalSubtitle) {
    labelModalSubtitle.textContent = `Set a custom label for session '${sessionName}'`;
  }

  const currentLabel = getSessionLabel(sessionName);
  if (inputSessionLabel) {
    inputSessionLabel.value = currentLabel;
  }

  if (btnClearLabelModal) {
    if (currentLabel) {
      btnClearLabelModal.classList.remove("hidden");
    } else {
      btnClearLabelModal.classList.add("hidden");
    }
  }

  labelModalOverlay.classList.remove("hidden");
  setTimeout(() => {
    if (inputSessionLabel) {
      inputSessionLabel.focus();
      inputSessionLabel.select();
    }
  }, 50);
}

export function closeLabelModal() {
  if (!labelModalOverlay) return;
  labelModalOverlay.classList.add("hidden");
  labelModalTargetSession = null;
  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export async function closeOtherSessions(keepSessionName) {
  const others = activeSessionsList.filter((s) => s.name !== keepSessionName);
  if (others.length === 0) {
    showToast("No other tabs to close", "info");
    return;
  }

  const confirmed = confirm(`Are you sure you want to close ${others.length} other session${others.length > 1 ? "s" : ""}?`);
  if (!confirmed) return;

  try {
    let failed = 0;
    for (const session of others) {
      try {
        const res = await authFetch(apiUrl(`/api/sessions/${encodeURIComponent(session.name)}`), {
          method: "DELETE",
        });
        const data = await res.json();
        if (!data.success) {
          failed++;
        } else {
          delete sessionLabels[session.name];
          clearSessionModalState(session.name);
        }
      } catch (err) {
        failed++;
      }
    }

    if (getCurrentSession() !== keepSessionName) {
      switchToSession(keepSessionName);
    }

    await loadSessions();

    if (failed === 0) {
      showToast(`Closed ${others.length} other session${others.length > 1 ? "s" : ""}`, "info");
    } else {
      showToast(`Closed ${others.length - failed} sessions (${failed} failed)`, "warning");
    }
  } catch (err) {
    showToast(`Error closing tabs: ${err.message}`, "error");
  }
}

export function getCustomTabOrder() {
  try {
    const raw = localStorage.getItem(STORAGE_TAB_ORDER_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {}
  return [];
}

export function saveCustomTabOrder(orderArray) {
  try {
    localStorage.setItem(STORAGE_TAB_ORDER_KEY, JSON.stringify(orderArray));
  } catch (e) {}
}

export function sortSessionsByCustomOrder(sessions) {
  if (!Array.isArray(sessions) || sessions.length <= 1) return sessions;
  const customOrder = getCustomTabOrder();
  if (customOrder.length === 0) return sessions;

  const orderMap = new Map();
  customOrder.forEach((name, idx) => orderMap.set(name, idx));

  return [...sessions].sort((a, b) => {
    const aOrder = orderMap.has(a.name) ? orderMap.get(a.name) : Infinity;
    const bOrder = orderMap.has(b.name) ? orderMap.get(b.name) : Infinity;
    if (aOrder !== bOrder) return aOrder - bOrder;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

function renderStatusIcon(isActive, notif) {
  if (notif) {
    return `<span class="status-icon-container w-3.5 h-3.5 flex-shrink-0 text-doom-yellow flex items-center justify-center animate-pulse" title="${notif === "input" ? "Waiting for input" : "Turn completed"}"><svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" /></svg></span>`;
  }
  return `<span class="status-icon-container w-2 h-2 rounded-full flex-shrink-0 ${
    isActive ? "bg-doom-green shadow-[0_0_6px_color-mix(in_srgb,var(--color-doom-green)_80%,transparent)]" : "bg-doom-fg-dark/50"
  }"></span>`;
}

export function getActiveSessions() {
  return activeSessionsList;
}

export function sanitizeName(name) {
  if (!name) return "session";
  return (
    name
      .trim()
      .replace(/[^a-zA-Z0-9_\-\.]+/g, "-")
      .replace(/^-+|-+$/g, "") || "session"
  );
}

export function computeUniqueSessionName(folderName) {
  const raw = sanitizeName(folderName);
  const existingNames = new Set(activeSessionsList.map((s) => s.name));

  if (!existingNames.has(raw)) {
    return raw;
  }

  const match = raw.match(/^(.*?)-(\d+)$/);
  const base = match ? match[1] : raw;
  let counter = match ? parseInt(match[2], 10) + 1 : 2;
  while (existingNames.has(`${base}-${counter}`)) {
    counter++;
  }

  return `${base}-${counter}`;
}

export function syncSessionToStorageAndUrl(sessionName) {
  if (!sessionName) return;
  if (currentSessionLabel) {
    currentSessionLabel.textContent = getSessionDisplayName(sessionName);
  }
  try {
    localStorage.setItem("agy_selected_session", sessionName);
    const url = new URL(window.location);
    if (url.searchParams.get("session") !== sessionName) {
      url.searchParams.set("session", sessionName);
      window.history.replaceState(null, "", url);
    }
  } catch (e) {}
}

export function switchToSession(sessionName) {
  if (!sessionName) return;
  clearReconnectTimer();
  syncSessionToStorageAndUrl(sessionName);
  connectTerminal(sessionName);
  onSessionFocused(sessionName);
  onActiveSessionChanged(sessionName);
  renderSessions();
}

if (typeof window !== 'undefined') {
  window.addEventListener('agy:focus-session', (e) => {
    const session = e.detail?.session;
    if (session) {
      switchToSession(session);
    }
  });
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'focus-session' && e.data.session) {
      switchToSession(e.data.session);
    }
  });
}

export function switchRelativeSession(direction) {
  if (!activeSessionsList || activeSessionsList.length <= 1) return false;
  const current = getCurrentSession();
  const currentIndex = activeSessionsList.findIndex((s) => s.name === current);
  let nextIndex = 0;
  if (currentIndex === -1) {
    nextIndex = direction > 0 ? 0 : activeSessionsList.length - 1;
  } else {
    nextIndex = (currentIndex + direction + activeSessionsList.length) % activeSessionsList.length;
  }
  const target = activeSessionsList[nextIndex];
  if (target) {
    switchToSession(target.name);
    return true;
  }
  return false;
}

export function getNotifiedSessionCount() {
  if (!activeSessionsList || activeSessionsList.length === 0) return 0;
  return activeSessionsList.reduce((count, session) => {
    return count + (session && getSessionNotification(session.name) ? 1 : 0);
  }, 0);
}

export function navigateSessionTab(direction = 1) {
  if (!activeSessionsList || activeSessionsList.length <= 1) return false;
  const notifCount = getNotifiedSessionCount();
  if (notifCount >= 1) {
    return switchToNextNotifiedSession(direction);
  }
  return switchRelativeSession(direction);
}

export function switchToNextNotifiedSession(direction = 1) {
  if (!activeSessionsList || activeSessionsList.length <= 1) return false;
  const current = getCurrentSession();
  const currentIndex = activeSessionsList.findIndex((s) => s.name === current);
  const total = activeSessionsList.length;
  const step = direction >= 0 ? 1 : -1;

  if (currentIndex === -1) {
    const start = step === 1 ? 0 : total - 1;
    const end = step === 1 ? total : -1;
    for (let i = start; step === 1 ? i < end : i > end; i += step) {
      const session = activeSessionsList[i];
      if (session && getSessionNotification(session.name)) {
        switchToSession(session.name);
        return true;
      }
    }
    return false;
  }

  for (let offset = 1; offset < total; offset++) {
    const checkIndex = ((currentIndex + offset * step) % total + total) % total;
    const session = activeSessionsList[checkIndex];
    if (session && getSessionNotification(session.name)) {
      switchToSession(session.name);
      return true;
    }
  }

  return false;
}

export function moveActiveSession(direction) {
  if (!activeSessionsList || activeSessionsList.length <= 1) return;
  const current = getCurrentSession();
  const currentIndex = activeSessionsList.findIndex((s) => s.name === current);
  if (currentIndex === -1) return;

  const targetIndex = currentIndex + direction;
  if (targetIndex < 0 || targetIndex >= activeSessionsList.length) return;

  const [moved] = activeSessionsList.splice(currentIndex, 1);
  activeSessionsList.splice(targetIndex, 0, moved);
  saveCustomTabOrder(activeSessionsList.map((s) => s.name));
  renderSessions();
}

export function clearSessionFromStorageAndUrl() {
  if (currentSessionLabel) {
    currentSessionLabel.textContent = "No Session";
  }
  try {
    localStorage.removeItem("agy_selected_session");
    const url = new URL(window.location);
    if (url.searchParams.has("session")) {
      url.searchParams.delete("session");
      window.history.replaceState(null, "", url);
    }
  } catch (e) {}
}

export function openDrawer() {
  if (window.innerWidth >= 768) return;
  const disconnectedOverlay = document.getElementById("server-disconnected-state");
  if (disconnectedOverlay && !disconnectedOverlay.classList.contains("hidden")) return;
  if (!sessionsDrawer || !drawerBackdrop) return;
  isDrawerOpen = true;
  drawerBackdrop.classList.add("open");
  sessionsDrawer.classList.add("open");
  loadSessions(getCurrentSession(), false);
}

export function closeDrawer() {
  if (!sessionsDrawer || !drawerBackdrop) return;
  isDrawerOpen = false;
  sessionsDrawer.classList.remove("open");
  drawerBackdrop.classList.remove("open");
  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function updateEmptyState(hasSessions) {
  if (emptySessionState) {
    if (hasSessions) {
      emptySessionState.classList.add("hidden");
    } else {
      emptySessionState.classList.remove("hidden");
    }
  }
  if (!hasSessions) {
    const mobileHeader = document.getElementById("mobile-session-header");
    if (headerSessionBadge) headerSessionBadge.classList.add("hidden");
    if (mobileHeader) {
      mobileHeader.classList.add("hidden");
      mobileHeader.classList.remove("flex");
    }
  }
}

export async function terminateSession(sessionName) {
  const confirmed = confirm(`Are you sure you want to terminate session '${sessionName}'?`);
  if (!confirmed) return false;

  try {
    const res = await authFetch(apiUrl(`/api/sessions/${encodeURIComponent(sessionName)}`), {
      method: "DELETE",
    });
    const data = await res.json();

    if (data.success) {
      showToast(`Terminated session '${sessionName}'`, "info");
      delete sessionLabels[sessionName];
      const wasCurrent = getCurrentSession() === sessionName;
      if (wasCurrent) {
        writeTerminal(`\r\n\x1b[33m[Session '${sessionName}' terminated]\x1b[0m\r\n`);
        disconnectTerminal();
        clearSessionFromStorageAndUrl();
      }
      await loadSessions();
      return true;
    } else {
      showToast(`Could not terminate session: ${data.error || "Unknown error"}`, "error");
      return false;
    }
  } catch (err) {
    showToast(`Failed to terminate session: ${err.message}`, "error");
    return false;
  }
}

function renderDesktopTabs() {
  if (!desktopTabsList) return;
  desktopTabsList.innerHTML = "";

  const current = getCurrentSession();

  if (activeSessionsList.length === 0) {
    desktopTabsList.innerHTML = `
      <span class="text-xs text-doom-fg-dark italic px-2 flex items-center">No active sessions</span>
    `;
    return;
  }

  activeSessionsList.forEach((session) => {
    const isActive = session.name === current;
    const notif = getSessionNotification(session.name);
    const tab = document.createElement("div");

    let tabClasses =
      "session-tab group flex items-center gap-2 px-3 py-1.5 text-xs transition cursor-pointer select-none max-w-[240px] flex-shrink-0 border-r border-doom-border ";
    if (isActive) {
      const topBorder = notif ? "border-t-doom-yellow" : "border-t-doom-blue";
      tabClasses += `bg-doom-bg-dark text-doom-fg-light font-bold border-t-2 ${topBorder} border-b-0`;
    } else if (notif) {
      tabClasses +=
        "bg-doom-bg text-doom-fg-light font-medium border-t-2 border-t-doom-yellow/80 border-b border-b-doom-border hover:bg-doom-bg-hover";
    } else {
      tabClasses +=
        "bg-doom-bg-alt text-doom-fg-dark hover:text-doom-fg-light hover:bg-doom-bg border-t-2 border-t-transparent border-b border-b-doom-border";
    }
    tab.className = tabClasses;
    tab.dataset.sessionName = session.name;
    const displayName = getSessionDisplayName(session.name);
    tab.title = `${displayName} (${session.cwd || session.path || "default"})\nRight-click for options\nDrag to reorder`;
    tab.setAttribute("draggable", "true");

    tab.innerHTML = `
      ${renderStatusIcon(isActive, notif)}
      <span class="tracking-tight truncate ${isActive ? "text-doom-blue" : notif ? "text-doom-fg-light" : ""}">${displayName}</span>
      <button
        type="button"
        draggable="false"
        title="Close session ${session.name} (Ctrl+W / Ctrl+D)"
        aria-label="Close session ${session.name}"
        class="btn-tab-close p-0.5 rounded text-doom-fg-dark hover:text-doom-red hover:bg-doom-red/15 active:bg-doom-red/30 transition flex-shrink-0 cursor-pointer ml-1"
      >
        <svg class="w-3.5 h-3.5 pointer-events-none" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    `;

    tab.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTabContextMenu(e.clientX, e.clientY, session.name);
    });

    tab.addEventListener("dragstart", (e) => {
      draggedSessionName = session.name;
      e.dataTransfer.setData("text/plain", session.name);
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => {
        tab.classList.add("opacity-40");
      }, 0);
    });

    tab.addEventListener("dragend", () => {
      draggedSessionName = null;
      tab.classList.remove("opacity-40");
      if (desktopTabsList) {
        desktopTabsList.querySelectorAll(".session-tab").forEach((t) => {
          t.classList.remove("border-l-2", "border-l-doom-blue", "border-r-2", "border-r-doom-blue");
        });
      }
    });

    tab.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!draggedSessionName || draggedSessionName === session.name) return;

      const rect = tab.getBoundingClientRect();
      const isBefore = e.clientX < rect.left + rect.width / 2;

      if (isBefore) {
        tab.classList.add("border-l-2", "border-l-doom-blue");
        tab.classList.remove("border-r-2", "border-r-doom-blue");
      } else {
        tab.classList.add("border-r-2", "border-r-doom-blue");
        tab.classList.remove("border-l-2", "border-l-doom-blue");
      }
    });

    tab.addEventListener("dragleave", () => {
      tab.classList.remove("border-l-2", "border-l-doom-blue", "border-r-2", "border-r-doom-blue");
    });

    tab.addEventListener("drop", (e) => {
      e.preventDefault();
      tab.classList.remove("border-l-2", "border-l-doom-blue", "border-r-2", "border-r-doom-blue");

      const sourceName = draggedSessionName || e.dataTransfer.getData("text/plain");
      const targetName = session.name;
      if (!sourceName || sourceName === targetName) return;

      const fromIndex = activeSessionsList.findIndex((s) => s.name === sourceName);
      if (fromIndex === -1) return;

      const rect = tab.getBoundingClientRect();
      const isAfter = e.clientX >= rect.left + rect.width / 2;

      const [movedItem] = activeSessionsList.splice(fromIndex, 1);
      const toIndex = activeSessionsList.findIndex((s) => s.name === targetName);
      if (toIndex === -1) {
        activeSessionsList.push(movedItem);
      } else if (isAfter) {
        activeSessionsList.splice(toIndex + 1, 0, movedItem);
      } else {
        activeSessionsList.splice(toIndex, 0, movedItem);
      }

      saveCustomTabOrder(activeSessionsList.map((s) => s.name));
      renderSessions();
    });

    tab.addEventListener("click", (e) => {
      if (e.target.closest(".btn-tab-close")) return;
      if (session.name !== getCurrentSession()) {
        switchToSession(session.name);
      } else {
        if (!isMobileDevice() && term) {
          term.focus();
        }
      }
    });

    const btnClose = tab.querySelector(".btn-tab-close");
    if (btnClose) {
      btnClose.addEventListener("click", async (e) => {
        e.stopPropagation();
        await terminateSession(session.name);
      });
    }

    desktopTabsList.appendChild(tab);

    if (isActive) {
      setTimeout(() => {
        tab.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }, 0);
    }
  });
}

function renderDrawerSessions() {
  if (!drawerSessionsList) return;
  drawerSessionsList.innerHTML = "";

  const current = getCurrentSession();

  if (activeSessionsList.length === 0) {
    drawerSessionsList.innerHTML = `
      <div class="text-xs text-doom-fg-dark p-4 text-center bg-doom-bg-dark border border-doom-border rounded-lg">
        No active sessions
      </div>
    `;
    return;
  }

  activeSessionsList.forEach((session) => {
    const isActive = session.name === current;
    const notif = getSessionNotification(session.name);
    const item = document.createElement("div");
    item.dataset.sessionName = session.name;

    let itemClasses = "group flex items-center justify-between p-2.5 rounded-lg border transition cursor-pointer select-none ";
    if (isActive) {
      itemClasses += notif ? "bg-doom-yellow/15 border-doom-yellow/60 shadow-sm" : "bg-doom-blue/10 border-doom-blue/50 shadow-sm";
    } else if (notif) {
      itemClasses += "bg-doom-yellow/10 border-doom-yellow/40 hover:bg-doom-yellow/15";
    } else {
      itemClasses += "bg-doom-bg-dark border-doom-border hover:border-doom-blue/40 hover:bg-doom-bg-dark/80";
    }
    item.className = itemClasses;

    const displayName = getSessionDisplayName(session.name);

    item.innerHTML = `
      <div class="flex items-center gap-2.5 flex-1 min-w-0">
        ${renderStatusIcon(isActive, notif)}
        <div class="flex flex-col min-w-0">
          <div class="flex items-center gap-1.5">
            <span class="text-xs md:text-sm font-bold ${isActive ? (notif ? "text-doom-yellow" : "text-doom-blue") : notif ? "text-doom-fg-light" : "text-doom-fg-light"} truncate">${displayName}</span>
            ${isActive ? (notif ? '<span class="text-[9px] uppercase px-1 py-0.2 bg-doom-yellow/20 text-doom-yellow rounded font-semibold">Alert</span>' : '<span class="text-[9px] uppercase px-1 py-0.2 bg-doom-blue/20 text-doom-blue rounded font-semibold">Active</span>') : notif ? '<span class="text-[9px] uppercase px-1 py-0.2 bg-doom-yellow/20 text-doom-yellow rounded font-semibold">Alert</span>' : ""}
          </div>
          <span class="text-[11px] text-doom-fg-dark truncate">${session.cwd || session.path || "default"}</span>
        </div>
      </div>
      <button
        type="button"
        title="Terminate session (Ctrl+W / Ctrl+D)"
        aria-label="Terminate session ${session.name}"
        class="btn-kill-session p-1.5 rounded text-doom-fg-dark hover:text-doom-red hover:bg-doom-red/10 active:bg-doom-red/20 transition flex-shrink-0 cursor-pointer"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    `;

    item.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTabContextMenu(e.clientX, e.clientY, session.name);
    });

    drawerSessionsList.appendChild(item);
  });
}

export function updateSessionTabIcons() {
  const current = getCurrentSession();

  // Update desktop tabs icons and lightening in-place
  if (desktopTabsList) {
    const tabs = desktopTabsList.querySelectorAll(".session-tab");
    tabs.forEach((tab) => {
      const name = tab.dataset.sessionName;
      const isActive = name === current;
      const notif = getSessionNotification(name);

      if (isActive) {
        const topBorder = notif ? "border-t-doom-yellow" : "border-t-doom-blue";
        tab.className =
          `session-tab group flex items-center gap-2 px-3 py-1.5 text-xs transition cursor-pointer select-none max-w-[240px] flex-shrink-0 border-r border-doom-border bg-doom-bg-dark text-doom-fg-light font-bold border-t-2 ${topBorder} border-b-0`;
      } else if (notif) {
        tab.className =
          "session-tab group flex items-center gap-2 px-3 py-1.5 text-xs transition cursor-pointer select-none max-w-[240px] flex-shrink-0 border-r border-doom-border bg-doom-bg text-doom-fg-light font-medium border-t-2 border-t-doom-yellow/80 border-b border-b-doom-border hover:bg-doom-bg-hover";
      } else {
        tab.className =
          "session-tab group flex items-center gap-2 px-3 py-1.5 text-xs transition cursor-pointer select-none max-w-[240px] flex-shrink-0 border-r border-doom-border bg-doom-bg-alt text-doom-fg-dark hover:text-doom-fg-light hover:bg-doom-bg border-t-2 border-t-transparent border-b border-b-doom-border";
      }

      const label = tab.querySelector("span.tracking-tight");
      if (label) {
        label.className = `tracking-tight truncate ${isActive ? (notif ? "text-doom-yellow" : "text-doom-blue") : notif ? "text-doom-fg-light" : ""}`;
        label.textContent = getSessionDisplayName(name);
      }

      const iconContainer = tab.querySelector(".status-icon-container");
      if (iconContainer) {
        iconContainer.outerHTML = renderStatusIcon(isActive, notif);
      }
    });
  }

  // Update drawer sessions icons and lightening in-place
  if (drawerSessionsList) {
    const items = drawerSessionsList.querySelectorAll("[data-session-name]");
    items.forEach((item) => {
      const name = item.dataset.sessionName;
      const isActive = name === current;
      const notif = getSessionNotification(name);

      if (isActive) {
        item.className =
          `group flex items-center justify-between p-2.5 rounded-lg border transition cursor-pointer select-none ${notif ? "bg-doom-yellow/15 border-doom-yellow/60 shadow-sm" : "bg-doom-blue/10 border-doom-blue/50 shadow-sm"}`;
      } else if (notif) {
        item.className =
          "group flex items-center justify-between p-2.5 rounded-lg border transition cursor-pointer select-none bg-doom-yellow/10 border-doom-yellow/40 hover:bg-doom-yellow/15";
      } else {
        item.className =
          "group flex items-center justify-between p-2.5 rounded-lg border transition cursor-pointer select-none bg-doom-bg-dark border-doom-border hover:border-doom-blue/40 hover:bg-doom-bg-dark/80";
      }

      const titleSpan = item.querySelector("span.font-bold");
      if (titleSpan) {
        titleSpan.textContent = getSessionDisplayName(name);
      }

      const iconContainer = item.querySelector(".status-icon-container");
      if (iconContainer) {
        iconContainer.outerHTML = renderStatusIcon(isActive, notif);
      }
    });
  }

  // Count notifications across sessions
  let totalNotifCount = 0;
  let bgNotifCount = 0;
  activeSessionsList.forEach((s) => {
    const notif = getSessionNotification(s.name);
    if (notif) {
      totalNotifCount++;
      if (s.name !== current) {
        bgNotifCount++;
      }
    }
  });

  // Update drawer session count with background alert summary
  if (drawerSessionCount) {
    if (bgNotifCount > 0) {
      drawerSessionCount.className =
        "text-[10px] px-1.5 py-0.5 rounded bg-doom-yellow/15 text-doom-yellow border border-doom-yellow/40 font-bold";
      drawerSessionCount.textContent = `${activeSessionsList.length} • ${bgNotifCount} alert${bgNotifCount > 1 ? "s" : ""}`;
    } else {
      drawerSessionCount.className =
        "text-[10px] px-1.5 py-0.5 rounded bg-doom-bg-dark text-doom-fg-dark border border-doom-border";
      drawerSessionCount.textContent = String(activeSessionsList.length);
    }
  }

  // Update current session badge
  if (currentSessionLabel && current) {
    currentSessionLabel.textContent = getSessionDisplayName(current);
  }

  // Update mobile header background notification badge (only when notif is NOT for current session)
  if (headerBgNotifBadge) {
    if (bgNotifCount > 0) {
      headerBgNotifBadge.classList.remove("hidden");
      headerBgNotifBadge.classList.add("flex");
      if (headerBgNotifCount) {
        headerBgNotifCount.textContent = String(bgNotifCount);
      }
      headerBgNotifBadge.title = `${bgNotifCount} background notification${bgNotifCount > 1 ? "s" : ""} - tap to jump`;
    } else {
      headerBgNotifBadge.classList.add("hidden");
      headerBgNotifBadge.classList.remove("flex");
    }
  }

  // Highlight header capsule border if notification is active
  if (headerSessionBadge) {
    const currentNotif = current ? getSessionNotification(current) : null;
    if (currentNotif || bgNotifCount > 0) {
      headerSessionBadge.classList.add("border-doom-yellow/60", "shadow-[0_0_6px_color-mix(in_srgb,var(--color-doom-yellow)_25%,transparent)]");
      headerSessionBadge.classList.remove("border-doom-border");
      const details = [];
      if (currentNotif) details.push(`Current: ${currentNotif === "input" ? "Input Needed" : "Done"}`);
      if (bgNotifCount > 0) details.push(`${bgNotifCount} background alert${bgNotifCount > 1 ? "s" : ""}`);
      headerSessionBadge.title = `${details.join(" • ")} - click to switch`;
    } else {
      headerSessionBadge.classList.add("border-doom-border");
      headerSessionBadge.classList.remove("border-doom-yellow/60", "shadow-[0_0_6px_color-mix(in_srgb,var(--color-doom-yellow)_25%,transparent)]");
      headerSessionBadge.title = "Click to switch sessions";
    }
  }
}

export function renderSessions() {
  renderDrawerSessions();
  renderDesktopTabs();
  updateSessionTabIcons();

  const mobileHeader = document.getElementById("mobile-session-header");
  const disconnectedOverlay = document.getElementById("server-disconnected-state");
  const isDisconnectedOverlayVisible = disconnectedOverlay && !disconnectedOverlay.classList.contains("hidden");

  if (activeSessionsList.length > 0 && !isDisconnectedOverlayVisible) {
    if (headerSessionBadge) headerSessionBadge.classList.remove("hidden");
    if (mobileHeader) {
      mobileHeader.classList.remove("hidden");
      mobileHeader.classList.add("flex");
    }
  } else {
    if (headerSessionBadge) headerSessionBadge.classList.add("hidden");
    if (mobileHeader) {
      mobileHeader.classList.add("hidden");
      mobileHeader.classList.remove("flex");
    }
  }
}

export function handleServerSessionsChanged(sessions) {
  if (Array.isArray(sessions)) {
    sessions.forEach((s) => {
      if (s.name && typeof s.label === "string") {
        if (s.label) {
          sessionLabels[s.name] = s.label;
        } else {
          delete sessionLabels[s.name];
        }
      }
    });
  }
  activeSessionsList = sortSessionsByCustomOrder(Array.isArray(sessions) ? sessions : []);
  pruneSessionNotifications(activeSessionsList.map((s) => s.name));
  pruneSessionLabels(activeSessionsList.map((s) => s.name));

  if (drawerSessionCount) {
    drawerSessionCount.textContent = String(activeSessionsList.length);
  }

  const hasSessions = activeSessionsList.length > 0;
  updateEmptyState(hasSessions);

  const current = getCurrentSession();

  if (!hasSessions) {
    if (current) {
      writeTerminal(`\r\n\x1b[33m[No active sessions remaining]\x1b[0m\r\n`);
      disconnectTerminal();
      clearSessionFromStorageAndUrl();
    }
    updateStatus("disconnected", "No active sessions");
    renderSessions();
    return;
  }

  // If a session is currently active
  if (current) {
    const isCurrentStillActive = activeSessionsList.some((s) => s.name === current);
    if (!isCurrentStillActive) {
      // Current session was closed/terminated
      showToast(`Session '${current}' ended`, "info");
      writeTerminal(`\r\n\x1b[33m[Session '${current}' ended]\x1b[0m\r\n`);

      // Switch to first available session
      const nextSession = activeSessionsList[0].name;
      clearReconnectTimer();
      syncSessionToStorageAndUrl(nextSession);
      connectTerminal(nextSession);
      onSessionFocused(nextSession);
    }
  } else {
    // Was in no-session state, but now sessions exist
    const savedSession = localStorage.getItem("agy_selected_session");
    let target = savedSession && activeSessionsList.some((s) => s.name === savedSession) ? savedSession : activeSessionsList[0].name;
    syncSessionToStorageAndUrl(target);
    connectTerminal(target);
    onSessionFocused(target);
  }

  renderSessions();
}

export async function loadSessions(selectSessionName = null, autoConnect = true) {
  try {
    const data = await safeFetchJson("/api/sessions");
    const sessions = data.sessions || [];
    if (data.labels && typeof data.labels === "object") {
      sessionLabels = { ...sessionLabels, ...data.labels };
    }
    if (Array.isArray(sessions)) {
      sessions.forEach((s) => {
        if (s.name && typeof s.label === "string" && s.label) {
          sessionLabels[s.name] = s.label;
        }
      });
    }
    activeSessionsList = sortSessionsByCustomOrder(sessions);
    pruneSessionNotifications(activeSessionsList.map((s) => s.name));
    pruneSessionLabels(activeSessionsList.map((s) => s.name));

    if (drawerSessionCount) {
      drawerSessionCount.textContent = String(activeSessionsList.length);
    }

    const hasSessions = activeSessionsList.length > 0;
    updateEmptyState(hasSessions);

    if (!hasSessions) {
      clearSessionFromStorageAndUrl();
      disconnectTerminal();
      updateStatus("disconnected", "No active sessions");
      renderSessions();
      if (autoConnect) {
        connectTerminal(null);
      }
      return;
    }

    // Determine target session: explicit > URL param > current > localStorage > first available
    const urlParams = new URLSearchParams(window.location.search);
    const savedSession = localStorage.getItem("agy_selected_session");
    const current = getCurrentSession();
    let target = selectSessionName;

    if (!target) {
      const urlSession = urlParams.get("session");
      if (urlSession && activeSessionsList.some((s) => s.name === urlSession)) {
        target = urlSession;
      } else if (current && activeSessionsList.some((s) => s.name === current)) {
        target = current;
      } else if (savedSession && activeSessionsList.some((s) => s.name === savedSession)) {
        target = savedSession;
      } else {
        target = activeSessionsList[0].name;
      }
    }

    // Fallback if target is not in current active sessions
    if (!activeSessionsList.some((s) => s.name === target)) {
      target = activeSessionsList[0].name;
    }

    syncSessionToStorageAndUrl(target);
    onSessionFocused(target);

    if (autoConnect) {
      if (!getCurrentSession() || getCurrentSession() !== target) {
        connectTerminal(target);
      } else {
        updateStatus("connected", `Connected (${target})`);
      }
    }

    renderSessions();
  } catch (err) {
    // safeFetchJson handled disconnected overlay and recovery polling
  }
}

export function initSessions() {
  migrateLocalStorageLabels();

  setNotificationChangeCallback(() => {
    updateSessionTabIcons();
  });

  if (desktopTabsList) {
    desktopTabsList.addEventListener("click", (e) => {
      const btnClose = e.target.closest(".btn-tab-close");
      const tab = e.target.closest(".session-tab");
      if (!tab) return;
      const sessionName = tab.dataset.sessionName;
      if (!sessionName) return;

      if (btnClose) {
        e.stopPropagation();
        terminateSession(sessionName);
        return;
      }

      if (sessionName !== getCurrentSession()) {
        switchToSession(sessionName);
      }
    });
  }

  if (drawerSessionsList) {
    drawerSessionsList.addEventListener("click", (e) => {
      const btnKill = e.target.closest(".btn-kill-session");
      const item = e.target.closest("[data-session-name]");
      if (!item) return;
      const sessionName = item.dataset.sessionName;
      if (!sessionName) return;

      if (btnKill) {
        e.stopPropagation();
        terminateSession(sessionName);
        return;
      }

      if (sessionName !== getCurrentSession()) {
        switchToSession(sessionName);
      }
      closeDrawer();
    });
  }

  if (btnOpenDrawer) {
    btnOpenDrawer.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDrawer();
    });
  }

  if (headerBgNotifBadge) {
    headerBgNotifBadge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const notifiedSession = activeSessionsList.find(
        (s) => s.name !== getCurrentSession() && getSessionNotification(s.name)
      );
      if (notifiedSession) {
        switchToSession(notifiedSession.name);
      } else {
        openDrawer();
      }
    });
  }

  if (headerSessionBadge) {
    headerSessionBadge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDrawer();
    });
  }

  if (btnDesktopNewSession) {
    btnDesktopNewSession.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openModal();
    });
  }

  if (btnCloseDrawer) {
    btnCloseDrawer.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeDrawer();
    });
  }

  if (drawerBackdrop) {
    drawerBackdrop.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeDrawer();
    });
  }

  if (btnDrawerNewSession) {
    btnDrawerNewSession.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeDrawer();
      openModal();
    });
  }

  if (btnEmptyNewSession) {
    btnEmptyNewSession.addEventListener("click", openModal);
  }

  // Tab Context Menu Item Handlers
  if (tabMenuItemRename) {
    tabMenuItemRename.addEventListener("click", () => {
      const target = contextMenuTargetSession;
      closeTabContextMenu();
      if (target) {
        openRenameModal(target);
      }
    });
  }

  if (tabMenuItemLabel) {
    tabMenuItemLabel.addEventListener("click", () => {
      const target = contextMenuTargetSession;
      closeTabContextMenu();
      if (target) {
        openLabelModal(target);
      }
    });
  }

  if (tabMenuItemClose) {
    tabMenuItemClose.addEventListener("click", async () => {
      const target = contextMenuTargetSession;
      closeTabContextMenu();
      if (target) {
        await terminateSession(target);
      }
    });
  }

  if (tabMenuItemCloseOthers) {
    tabMenuItemCloseOthers.addEventListener("click", async () => {
      const target = contextMenuTargetSession;
      closeTabContextMenu();
      if (target) {
        await closeOtherSessions(target);
      }
    });
  }

  // Dismiss context menu on click outside or window resize
  document.addEventListener("click", (e) => {
    if (tabContextMenu && !tabContextMenu.contains(e.target)) {
      closeTabContextMenu();
    }
  });

  window.addEventListener("resize", closeTabContextMenu);

  // Label Modal handlers
  if (formSessionLabel) {
    formSessionLabel.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!labelModalTargetSession) {
        closeLabelModal();
        return;
      }
      const sessionName = labelModalTargetSession;
      const newLabel = inputSessionLabel ? inputSessionLabel.value.trim() : "";
      closeLabelModal();
      await setSessionLabel(sessionName, newLabel);
      if (newLabel) {
        showToast(`Set label [${newLabel}] for '${sessionName}'`, "info");
      } else {
        showToast(`Cleared label for '${sessionName}'`, "info");
      }
    });
  }

  if (btnCloseLabelModal) {
    btnCloseLabelModal.addEventListener("click", closeLabelModal);
  }

  if (btnCancelLabelModal) {
    btnCancelLabelModal.addEventListener("click", closeLabelModal);
  }

  if (btnClearLabelModal) {
    btnClearLabelModal.addEventListener("click", async () => {
      if (!labelModalTargetSession) {
        closeLabelModal();
        return;
      }
      const sessionName = labelModalTargetSession;
      closeLabelModal();
      await setSessionLabel(sessionName, "");
      showToast(`Cleared label for '${sessionName}'`, "info");
    });
  }

  if (labelModalOverlay) {
    labelModalOverlay.addEventListener("click", (e) => {
      if (e.target === labelModalOverlay) {
        closeLabelModal();
      }
    });
  }

  // Rename Modal handlers
  if (formRenameSession) {
    formRenameSession.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!renameModalTargetSession) {
        closeRenameModal();
        return;
      }
      const oldName = renameModalTargetSession;
      const rawInput = inputRenameSession ? inputRenameSession.value.trim() : "";
      const newName = sanitizeName(rawInput);

      if (!newName) {
        if (renameModalError) {
          renameModalError.textContent = "Please enter a valid session name.";
          renameModalError.classList.remove("hidden");
        }
        return;
      }

      if (newName === oldName) {
        closeRenameModal();
        return;
      }

      if (activeSessionsList.some((s) => s.name === newName)) {
        if (renameModalError) {
          renameModalError.textContent = `A session named '${newName}' already exists.`;
          renameModalError.classList.remove("hidden");
        }
        return;
      }

      if (renameModalError) {
        renameModalError.classList.add("hidden");
      }
      if (btnSubmitRenameModal) {
        btnSubmitRenameModal.disabled = true;
      }

      try {
        const res = await safeFetchJson(`/api/sessions/${encodeURIComponent(oldName)}/rename`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ newName }),
        });

        closeRenameModal();
        const renamedName = res.name || newName;
        handleServerSessionRenamed(oldName, renamedName);
        showToast(`Renamed session to '${renamedName}'`, "success");
      } catch (err) {
        if (renameModalError) {
          renameModalError.textContent = err.message || "Failed to rename session";
          renameModalError.classList.remove("hidden");
        } else {
          showToast(`Error: ${err.message}`, "error");
        }
      } finally {
        if (btnSubmitRenameModal) {
          btnSubmitRenameModal.disabled = false;
        }
      }
    });
  }

  if (btnCloseRenameModal) {
    btnCloseRenameModal.addEventListener("click", closeRenameModal);
  }

  if (btnCancelRenameModal) {
    btnCancelRenameModal.addEventListener("click", closeRenameModal);
  }

  if (renameModalOverlay) {
    renameModalOverlay.addEventListener("click", (e) => {
      if (e.target === renameModalOverlay) {
        closeRenameModal();
      }
    });
  }

  // Escape key closes context menu, label modal, or drawer
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (tabContextMenu && !tabContextMenu.classList.contains("hidden")) {
        closeTabContextMenu();
        return;
      }
      if (renameModalOverlay && !renameModalOverlay.classList.contains("hidden")) {
        closeRenameModal();
        return;
      }
      if (labelModalOverlay && !labelModalOverlay.classList.contains("hidden")) {
        closeLabelModal();
        return;
      }
      if (isDrawerOpen) {
        closeDrawer();
        return;
      }
    }
  });
}

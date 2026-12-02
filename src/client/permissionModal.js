import { getCurrentSession, sendPermissionResponse } from './socket.js';
import { getSessionPrompt } from './notifications.js';
import { isMobileDevice } from './terminal.js';

function isFabVisible() {
  if (isMobileDevice()) return true;
  const fabContainer = document.getElementById('fab-container');
  if (!fabContainer) return false;
  return window.getComputedStyle(fabContainer).display !== 'none';
}

const overlay = document.getElementById('permission-modal-overlay');
const reasonEl = document.getElementById('permission-modal-reason');
const titleEl = document.getElementById('permission-modal-title');
const sessionEl = document.getElementById('permission-modal-session');
const contextEl = document.getElementById('permission-modal-context');
const optionsEl = document.getElementById('permission-modal-options');
const customSectionEl = document.getElementById('permission-modal-custom');
const customBadgeEl = document.getElementById('permission-modal-custom-badge');
const customHeaderEl = document.getElementById('permission-modal-custom-header');
const customInputEl = document.getElementById('permission-modal-custom-input');
const btnSendCustom = document.getElementById('btn-send-permission-custom');
const btnClose = document.getElementById('btn-close-permission-modal');

let isOpen = false;
let pointerDownOnBackdrop = false;
let activeSession = null;
let activePromptSignature = null;
let customOption = null;
let activeButtonOptions = [];
let activeButtonElements = [];
let highlightedIndex = 0;

// Tracks dismissed prompt signatures per session so dismissing doesn't immediately re-open on next poll
const dismissedSignatures = new Map();

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ANSI_16_COLORS = [
  '#1b2229', '#ff6c6b', '#98be65', '#ecbe7b',
  '#51afef', '#c678dd', '#46d9ff', '#bbc2cf',
  '#5b6268', '#ff6655', '#99bb66', '#da8548',
  '#46d9ff', '#a9a1e1', '#51afef', '#dfdfdf'
];

function ansi256ToCss(n) {
  if (n < 16) return ANSI_16_COLORS[n] || '#bbc2cf';
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const idx = n - 16;
  const r = Math.floor(idx / 36);
  const g = Math.floor((idx % 36) / 6);
  const b = idx % 6;
  const map = (c) => (c === 0 ? 0 : 55 + c * 40);
  return `rgb(${map(r)},${map(g)},${map(b)})`;
}

function ansiToHtml(input) {
  if (!input) return '';
  // Strip non-SGR CSI / OSC sequences first
  const cleaned = input
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '');

  const sgrRegex = /\x1b\[([0-9;]*)m/g;
  let result = '';
  let lastIndex = 0;

  let state = {
    fg: null,
    bg: null,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false
  };

  const buildStyle = () => {
    const fg = state.inverse ? (state.bg || '#1b2229') : state.fg;
    const bg = state.inverse ? (state.fg || '#dfdfdf') : state.bg;
    const parts = [];
    if (fg) parts.push(`color:${fg}`);
    if (bg) parts.push(`background-color:${bg}`);
    if (state.bold) parts.push('font-weight:700');
    if (state.dim) parts.push('opacity:0.65');
    if (state.italic) parts.push('font-style:italic');
    if (state.underline) parts.push('text-decoration:underline');
    return parts.join(';');
  };

  const appendText = (chunk) => {
    if (!chunk) return;
    const escaped = escapeHtml(chunk);
    const style = buildStyle();
    if (style) {
      result += `<span style="${style}">${escaped}</span>`;
    } else {
      result += escaped;
    }
  };

  let match;
  while ((match = sgrRegex.exec(cleaned)) !== null) {
    appendText(cleaned.slice(lastIndex, match.index));
    lastIndex = sgrRegex.lastIndex;

    const rawCodes = match[1] ? match[1].split(';').map((c) => parseInt(c, 10) || 0) : [0];
    for (let i = 0; i < rawCodes.length; i++) {
      const code = rawCodes[i];
      if (code === 0) {
        state = { fg: null, bg: null, bold: false, dim: false, italic: false, underline: false, inverse: false };
      } else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 3) state.italic = true;
      else if (code === 4) state.underline = true;
      else if (code === 7) state.inverse = true;
      else if (code === 22) { state.bold = false; state.dim = false; }
      else if (code === 23) state.italic = false;
      else if (code === 24) state.underline = false;
      else if (code === 27) state.inverse = false;
      else if (code >= 30 && code <= 37) state.fg = ANSI_16_COLORS[code - 30];
      else if (code === 39) state.fg = null;
      else if (code >= 40 && code <= 47) state.bg = ANSI_16_COLORS[code - 40];
      else if (code === 49) state.bg = null;
      else if (code >= 90 && code <= 97) state.fg = ANSI_16_COLORS[8 + (code - 90)];
      else if (code >= 100 && code <= 107) state.bg = ANSI_16_COLORS[8 + (code - 100)];
      else if (code === 38 || code === 48) {
        const isFg = code === 38;
        const mode = rawCodes[i + 1];
        if (mode === 5 && rawCodes[i + 2] !== undefined) {
          const css = ansi256ToCss(rawCodes[i + 2]);
          if (isFg) state.fg = css; else state.bg = css;
          i += 2;
        } else if (mode === 2 && rawCodes[i + 4] !== undefined) {
          const css = `rgb(${rawCodes[i + 2]},${rawCodes[i + 3]},${rawCodes[i + 4]})`;
          if (isFg) state.fg = css; else state.bg = css;
          i += 4;
        }
      }
    }
  }

  appendText(cleaned.slice(lastIndex));
  return result;
}

function getPromptSignature(prompt) {
  if (!prompt) return null;
  return JSON.stringify({
    title: prompt.title,
    reason: prompt.reason || '',
    context: prompt.context,
    options: (prompt.options || []).map((o) => `${o.number}:${o.label}`)
  });
}

function syncViewport() {
  if (!overlay) return;
  if (window.visualViewport) {
    const vv = window.visualViewport;
    overlay.style.top = `${Math.max(0, vv.offsetTop)}px`;
    overlay.style.height = `${vv.height}px`;
    overlay.style.bottom = 'auto';
  } else {
    overlay.style.top = '0px';
    overlay.style.height = '100dvh';
    overlay.style.bottom = '0px';
  }
}

function getOptionClasses(variant) {
  switch (variant) {
    case 'approve':
      return {
        btn: 'border-doom-green/40 bg-doom-green/10 hover:bg-doom-green/20 active:bg-doom-green/25 text-doom-fg-light',
        badge: 'bg-doom-green text-doom-bg-dark'
      };
    case 'always':
      return {
        btn: 'border-doom-blue/40 bg-doom-blue/10 hover:bg-doom-blue/20 active:bg-doom-blue/25 text-doom-fg-light',
        badge: 'bg-doom-blue text-doom-bg-dark'
      };
    case 'deny':
      return {
        btn: 'border-doom-red/40 bg-doom-red/10 hover:bg-doom-red/20 active:bg-doom-red/25 text-doom-fg-light',
        badge: 'bg-doom-red text-doom-bg-dark'
      };
    default:
      return {
        btn: 'border-doom-border bg-doom-bg hover:bg-doom-bg-hover active:bg-doom-bg-dark text-doom-fg-light',
        badge: 'bg-doom-border text-doom-fg-light'
      };
  }
}

function updateCustomSendState() {
  if (!btnSendCustom || !customInputEl) return;
  btnSendCustom.disabled = !customInputEl.value.trim();
}

function renderHighlight() {
  activeButtonElements.forEach((btn, idx) => {
    if (idx === highlightedIndex) {
      btn.classList.add('ring-2', 'ring-doom-blue', 'ring-offset-1', 'ring-offset-doom-bg-alt');
    } else {
      btn.classList.remove('ring-2', 'ring-doom-blue', 'ring-offset-1', 'ring-offset-doom-bg-alt');
    }
  });
}

export function closePermissionModal({ markDismissed = false } = {}) {
  if (!overlay) return;
  if (markDismissed && activeSession && activePromptSignature) {
    dismissedSignatures.set(activeSession, activePromptSignature);
  }
  isOpen = false;
  activeSession = null;
  activePromptSignature = null;
  customOption = null;
  activeButtonOptions = [];
  activeButtonElements = [];
  highlightedIndex = 0;
  if (customInputEl) {
    customInputEl.blur();
    customInputEl.value = '';
  }
  overlay.classList.add('hidden');
}

function submitOption(opt) {
  if (!activeSession || !opt) return;
  const targetSession = activeSession;
  const sig = activePromptSignature;
  if (sig) {
    dismissedSignatures.set(targetSession, sig);
  }
  sendPermissionResponse({
    session: targetSession,
    option: opt.number,
    key: opt.key
  });
  closePermissionModal();
}

function submitCustomInput() {
  if (!activeSession || !customOption || !customInputEl) return;
  const text = customInputEl.value.trim();
  if (!text) return;

  const targetSession = activeSession;
  const opt = customOption;
  const sig = activePromptSignature;
  if (sig) {
    dismissedSignatures.set(targetSession, sig);
  }
  sendPermissionResponse({
    session: targetSession,
    option: opt.number,
    key: opt.key,
    text
  });
  closePermissionModal();
}

export function openPermissionModal(sessionName, prompt) {
  if (!overlay || !prompt) return;
  if (!isFabVisible()) return;
  const sig = getPromptSignature(prompt);
  if (sig && dismissedSignatures.get(sessionName) === sig) {
    return;
  }

  activeSession = sessionName;
  activePromptSignature = sig;
  isOpen = true;

  if (reasonEl) {
    if (prompt.reason && prompt.reason.trim()) {
      reasonEl.textContent = prompt.reason.trim();
      reasonEl.classList.remove('hidden');
    } else {
      reasonEl.textContent = '';
      reasonEl.classList.add('hidden');
    }
  }
  if (titleEl) {
    titleEl.textContent = prompt.title || 'Permission Required';
  }
  if (sessionEl) {
    sessionEl.textContent = sessionName || '';
  }

  if (contextEl) {
    const rawContext = prompt.contextAnsi || prompt.context || '';
    if (rawContext.trim()) {
      contextEl.innerHTML = ansiToHtml(prompt.contextAnsi ? prompt.contextAnsi : prompt.context.trim());
      contextEl.classList.remove('hidden');
    } else {
      contextEl.innerHTML = '';
      contextEl.classList.add('hidden');
    }
  }

  const options = Array.isArray(prompt.options) ? prompt.options : [];
  const buttonOptions = options.filter((o) => !o.isCustomInput);
  const customOpt = options.find((o) => o.isCustomInput) || null;
  customOption = customOpt;
  activeButtonOptions = buttonOptions;
  activeButtonElements = [];
  const selectedIdx = buttonOptions.findIndex((o) => o.selected);
  highlightedIndex = selectedIdx >= 0 ? selectedIdx : 0;

  if (optionsEl) {
    optionsEl.innerHTML = '';
    for (let i = 0; i < buttonOptions.length; i++) {
      const opt = buttonOptions[i];
      const styles = getOptionClasses(opt.variant);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `w-full min-h-[44px] px-3 py-2.5 rounded-lg border text-left flex items-center gap-3 transition duration-150 cursor-pointer active:scale-[0.99] ${styles.btn}`;

      const badge = document.createElement('span');
      badge.className = `inline-flex items-center justify-center w-6 h-6 rounded text-xs font-bold font-mono shrink-0 ${styles.badge}`;
      badge.textContent = opt.key === 'y\r' ? 'Y' : opt.key === 'n\r' ? 'N' : String(opt.number);

      const label = document.createElement('span');
      label.className = 'text-xs sm:text-sm font-medium leading-snug break-words flex-1';
      label.textContent = opt.label;

      btn.appendChild(badge);
      btn.appendChild(label);
      btn.addEventListener('click', () => submitOption(opt));
      btn.addEventListener('focus', () => {
        highlightedIndex = i;
        renderHighlight();
      });
      btn.addEventListener('mouseenter', () => {
        highlightedIndex = i;
        renderHighlight();
      });
      optionsEl.appendChild(btn);
      activeButtonElements.push(btn);
    }
  }
  renderHighlight();

  if (customSectionEl) {
    if (customOpt) {
      if (customBadgeEl) {
        customBadgeEl.textContent = String(customOpt.number);
      }
      if (customHeaderEl) {
        customHeaderEl.textContent = customOpt.label || 'Tell Antigravity what to do instead';
      }
      if (customInputEl) {
        customInputEl.value = '';
      }
      updateCustomSendState();
      customSectionEl.classList.remove('hidden');
    } else {
      customSectionEl.classList.add('hidden');
    }
  }

  syncViewport();
  overlay.classList.remove('hidden');
}

function handlePromptEvent(detail) {
  const { session, state, prompt } = detail || {};
  const current = getCurrentSession();
  if (!session) return;

  // Clear dismissed tracking when prompt is no longer active
  if (state !== 'input' || !prompt) {
    dismissedSignatures.delete(session);
    if (isOpen && activeSession === session) {
      closePermissionModal();
    }
    return;
  }

  if (session !== current) return;

  const sig = getPromptSignature(prompt);
  if (isOpen && activeSession === session && activePromptSignature === sig) {
    return;
  }
  openPermissionModal(session, prompt);
}

export function isPermissionModalOpen() {
  return isOpen;
}

export function initPermissionModal() {
  if (!overlay) return;

  window.addEventListener('agy:session-prompt', (e) => {
    handlePromptEvent(e.detail);
  });

  if (btnClose) {
    btnClose.addEventListener('click', () => closePermissionModal({ markDismissed: true }));
  }

  overlay.addEventListener('pointerdown', (e) => {
    pointerDownOnBackdrop = e.target === overlay;
  });

  overlay.addEventListener('click', (e) => {
    if (pointerDownOnBackdrop && e.target === overlay) {
      closePermissionModal({ markDismissed: true });
    }
    pointerDownOnBackdrop = false;
  });

  if (customInputEl) {
    customInputEl.addEventListener('input', updateCustomSendState);
    customInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        submitCustomInput();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePermissionModal({ markDismissed: true });
      } else if (e.key === 'ArrowUp' && activeButtonOptions.length > 0) {
        const atStart = customInputEl.selectionStart === 0 && customInputEl.selectionEnd === 0;
        if (!customInputEl.value || atStart) {
          e.preventDefault();
          e.stopPropagation();
          highlightedIndex = activeButtonOptions.length - 1;
          activeButtonElements[highlightedIndex]?.focus();
          renderHighlight();
        }
      }
    });
    customInputEl.addEventListener('focus', () => {
      highlightedIndex = -1;
      renderHighlight();
      setTimeout(() => {
        if (isOpen) syncViewport();
      }, 150);
    });
  }

  if (btnSendCustom) {
    btnSendCustom.addEventListener('click', submitCustomInput);
  }

  document.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // When typing in the custom input box, let its own keydown handler manage Enter/Escape/ArrowUp
    if (customInputEl && document.activeElement === customInputEl) {
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePermissionModal({ markDismissed: true });
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (activeButtonOptions.length === 0) {
        if (customOption && customInputEl) customInputEl.focus();
        return;
      }
      if (highlightedIndex < activeButtonOptions.length - 1) {
        highlightedIndex += 1;
        activeButtonElements[highlightedIndex]?.focus();
        renderHighlight();
      } else if (customOption && customInputEl) {
        highlightedIndex = -1;
        renderHighlight();
        customInputEl.focus();
      } else {
        highlightedIndex = 0;
        activeButtonElements[highlightedIndex]?.focus();
        renderHighlight();
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (activeButtonOptions.length === 0) return;
      if (highlightedIndex > 0) {
        highlightedIndex -= 1;
        activeButtonElements[highlightedIndex]?.focus();
        renderHighlight();
      } else if (customOption && customInputEl) {
        highlightedIndex = -1;
        renderHighlight();
        customInputEl.focus();
      } else {
        highlightedIndex = activeButtonOptions.length - 1;
        activeButtonElements[highlightedIndex]?.focus();
        renderHighlight();
      }
      return;
    }

    if (e.key === 'Enter') {
      if (highlightedIndex >= 0 && highlightedIndex < activeButtonOptions.length) {
        e.preventDefault();
        e.stopPropagation();
        submitOption(activeButtonOptions[highlightedIndex]);
      }
      return;
    }

    // Number keys 1-9: select matching button option or focus custom input (e.g. 4)
    if (/^[1-9]$/.test(e.key)) {
      const num = parseInt(e.key, 10);
      const matchedBtn = activeButtonOptions.find((o) => o.number === num);
      if (matchedBtn) {
        e.preventDefault();
        e.stopPropagation();
        submitOption(matchedBtn);
        return;
      }
      if (customOption && customOption.number === num && customInputEl) {
        e.preventDefault();
        e.stopPropagation();
        customInputEl.focus();
      }
      return;
    }

    // Y / N keys for [y/n] confirmation prompts
    if (e.key === 'y' || e.key === 'Y' || e.key === 'n' || e.key === 'N') {
      const targetKey = e.key.toLowerCase() === 'y' ? 'y\r' : 'n\r';
      const matchedYn = activeButtonOptions.find((o) => o.key === targetKey);
      if (matchedYn) {
        e.preventDefault();
        e.stopPropagation();
        submitOption(matchedYn);
      }
    }
  }, true);

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => {
      if (isOpen) syncViewport();
    });
    window.visualViewport.addEventListener('scroll', () => {
      if (isOpen) syncViewport();
    });
  }

  // Check if current session already has an active prompt on init
  const current = getCurrentSession();
  if (current) {
    const existingPrompt = getSessionPrompt(current);
    if (existingPrompt) {
      openPermissionModal(current, existingPrompt);
    }
  }
}

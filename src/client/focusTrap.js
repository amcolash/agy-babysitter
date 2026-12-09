const MODAL_OVERLAY_IDS = [
  'permission-modal-overlay',
  'quota-modal-overlay',
  'tasks-modal-overlay',
  'resume-modal-overlay',
  'model-modal-overlay',
  'confirm-modal-overlay',
  'input-popup-overlay',
  'modal-overlay',
  'label-modal-overlay',
  'rename-modal-overlay',
  'settings-modal-overlay',
  'scan-modal-overlay'
];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const modalStack = [];

function isOverlayVisible(el) {
  if (!el) return false;
  if (el.classList.contains('hidden')) return false;
  return window.getComputedStyle(el).display !== 'none';
}

function isElementVisible(el, boundary) {
  if (!el) return false;
  let curr = el;
  while (curr && curr !== boundary) {
    if (curr.classList && curr.classList.contains('hidden')) return false;
    curr = curr.parentElement;
  }
  return el.offsetParent !== null || el.getClientRects().length > 0;
}

export function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) =>
    isElementVisible(el, container)
  );
}

function getTopVisibleOverlay() {
  for (let i = modalStack.length - 1; i >= 0; i--) {
    if (isOverlayVisible(modalStack[i].overlay)) {
      return modalStack[i].overlay;
    }
  }
  for (let i = MODAL_OVERLAY_IDS.length - 1; i >= 0; i--) {
    const el = document.getElementById(MODAL_OVERLAY_IDS[i]);
    if (isOverlayVisible(el)) return el;
  }
  return null;
}

function focusInitialElement(overlay) {
  if (!isOverlayVisible(overlay)) return;
  if (overlay.contains(document.activeElement) && document.activeElement !== overlay) {
    return;
  }

  // For permission modal, prefer focusing the first option button if available
  if (overlay.id === 'permission-modal-overlay') {
    const firstOptionBtn = overlay.querySelector('#permission-modal-options button:not(:disabled)');
    if (firstOptionBtn && isElementVisible(firstOptionBtn, overlay)) {
      firstOptionBtn.focus();
      return;
    }
  }

  const focusable = getFocusableElements(overlay);
  if (focusable.length > 0) {
    focusable[0].focus();
  }
}

function handleOverlayStateChange(overlay) {
  const visible = isOverlayVisible(overlay);
  const stackIdx = modalStack.findIndex((item) => item.overlay === overlay);

  if (visible && stackIdx === -1) {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalStack.push({ overlay, previousFocus });
    requestAnimationFrame(() => {
      focusInitialElement(overlay);
    });
  } else if (!visible && stackIdx !== -1) {
    const [removed] = modalStack.splice(stackIdx, 1);
    const prev = removed?.previousFocus;
    if (
      modalStack.length === 0 &&
      prev &&
      prev.isConnected &&
      prev !== document.body &&
      isElementVisible(prev, document.body)
    ) {
      requestAnimationFrame(() => {
        try {
          prev.focus();
        } catch (e) {}
      });
    }
  }
}

export function initFocusTraps() {
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes' && m.attributeName === 'class' && m.target instanceof HTMLElement) {
        handleOverlayStateChange(m.target);
      }
    }
  });

  for (const id of MODAL_OVERLAY_IDS) {
    const overlay = document.getElementById(id);
    if (!overlay) continue;

    const dialog = overlay.firstElementChild;
    if (dialog) {
      if (!dialog.getAttribute('role')) dialog.setAttribute('role', 'dialog');
      if (!dialog.getAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true');
    }

    observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
    if (isOverlayVisible(overlay)) {
      handleOverlayStateChange(overlay);
    }
  }

  // Trap Tab / Shift+Tab inside the topmost open modal
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Tab') return;
      const topOverlay = getTopVisibleOverlay();
      if (!topOverlay) return;

      const focusable = getFocusableElements(topOverlay);
      if (focusable.length === 0) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (!topOverlay.contains(active)) {
        e.preventDefault();
        e.stopPropagation();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        e.stopPropagation();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        e.stopPropagation();
        first.focus();
      }
    },
    true
  );

  // Prevent focus from escaping the topmost open modal
  document.addEventListener(
    'focusin',
    (e) => {
      const topOverlay = getTopVisibleOverlay();
      if (!topOverlay) return;
      if (e.target instanceof Node && topOverlay.contains(e.target)) return;

      const focusable = getFocusableElements(topOverlay);
      if (focusable.length > 0) {
        focusable[0].focus();
      }
    },
    true
  );
}

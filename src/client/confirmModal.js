import { isMobileDevice, term } from './terminal.js';

const overlay = document.getElementById('confirm-modal-overlay');
const dotEl = document.getElementById('confirm-modal-dot');
const titleEl = document.getElementById('confirm-modal-title');
const messageEl = document.getElementById('confirm-modal-message');
const btnClose = document.getElementById('btn-close-confirm-modal');
const btnCancel = document.getElementById('btn-cancel-confirm-modal');
const btnAccept = document.getElementById('btn-accept-confirm-modal');

let isOpen = false;
let pendingOnConfirm = null;
let pointerDownOnBackdrop = false;

export function closeConfirmModal() {
  if (!isOpen) return;
  isOpen = false;
  pendingOnConfirm = null;
  if (overlay) overlay.classList.add('hidden');
  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function openConfirmModal({
  title = 'Confirm Action',
  message = 'Are you sure?',
  confirmLabel = 'Confirm',
  variant = 'danger',
  onConfirm = null
} = {}) {
  if (!overlay) return;
  isOpen = true;
  pendingOnConfirm = onConfirm;

  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;

  if (dotEl) {
    dotEl.className = `w-2.5 h-2.5 rounded-full shrink-0 ${
      variant === 'info' ? 'bg-doom-cyan' : 'bg-doom-red'
    }`;
  }

  if (btnAccept) {
    btnAccept.textContent = confirmLabel;
    btnAccept.disabled = false;
    btnAccept.className =
      variant === 'info'
        ? 'px-4 py-1.5 rounded-md bg-doom-cyan hover:opacity-90 text-doom-bg-dark text-xs sm:text-sm font-bold transition shadow-md shadow-black/40 cursor-pointer disabled:opacity-40'
        : 'px-4 py-1.5 rounded-md bg-doom-red hover:bg-doom-red-hover text-doom-bg-dark text-xs sm:text-sm font-bold transition shadow-md shadow-black/40 cursor-pointer disabled:opacity-40';
  }

  overlay.classList.remove('hidden');
}

export function initConfirmModal() {
  if (!overlay) return;

  if (btnClose) btnClose.addEventListener('click', closeConfirmModal);
  if (btnCancel) btnCancel.addEventListener('click', closeConfirmModal);

  if (btnAccept) {
    btnAccept.addEventListener('click', async () => {
      const fn = pendingOnConfirm;
      closeConfirmModal();
      if (typeof fn === 'function') {
        await fn();
      }
    });
  }

  overlay.addEventListener('pointerdown', (e) => {
    pointerDownOnBackdrop = e.target === overlay;
  });

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && pointerDownOnBackdrop) {
      closeConfirmModal();
    }
    pointerDownOnBackdrop = false;
  });

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        e.stopPropagation();
        closeConfirmModal();
      }
    },
    true
  );
}

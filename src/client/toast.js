/**
 * Lightweight Doom One styled toast notification manager
 */

let toastContainer = null;

function ensureToastContainer() {
  if (!toastContainer || !document.body.contains(toastContainer)) {
    toastContainer = document.getElementById('toast-container');
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.id = 'toast-container';
      toastContainer.className = 'fixed top-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none max-w-sm w-full px-4 sm:px-0';
      document.body.appendChild(toastContainer);
    }
  }
  return toastContainer;
}

const typeStyles = {
  info: {
    border: 'border-doom-blue',
    badge: 'bg-doom-blue',
    text: 'text-doom-fg-light'
  },
  success: {
    border: 'border-doom-green',
    badge: 'bg-doom-green',
    text: 'text-doom-green'
  },
  error: {
    border: 'border-doom-red',
    badge: 'bg-doom-red',
    text: 'text-doom-red'
  },
  warning: {
    border: 'border-doom-yellow',
    badge: 'bg-doom-yellow',
    text: 'text-doom-yellow'
  }
};

/**
 * Display a toast notification
 * @param {string} message
 * @param {'info'|'success'|'error'|'warning'} [type='info']
 * @param {number} [duration=3000]
 */
export function showToast(message, type = 'info', duration = 3000) {
  const container = ensureToastContainer();
  const style = typeStyles[type] || typeStyles.info;

  const toast = document.createElement('div');
  toast.className = `flex items-center gap-2.5 bg-doom-bg-alt border ${style.border} ${style.text} text-xs md:text-sm px-3.5 py-2.5 rounded-lg shadow-xl shadow-black/60 pointer-events-auto transform transition-all duration-200 opacity-0 translate-y-2 font-mono`;

  toast.innerHTML = `
    <span class="w-2 h-2 rounded-full ${style.badge} flex-shrink-0"></span>
    <span class="flex-1 font-medium break-words">${message}</span>
  `;

  container.appendChild(toast);

  // Trigger smooth fade & slide in
  requestAnimationFrame(() => {
    toast.classList.remove('opacity-0', 'translate-y-2');
    toast.classList.add('opacity-100', 'translate-y-0');
  });

  // Auto-dismiss
  setTimeout(() => {
    toast.classList.remove('opacity-100', 'translate-y-0');
    toast.classList.add('opacity-0', '-translate-y-2');
    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 200);
  }, duration);
}

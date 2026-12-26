import { getCurrentSession } from './socket.js';
import { safeFetchJson } from './api.js';
import { isMobileDevice, term } from './terminal.js';
import { showToast } from './toast.js';
import { renderMarkdownBlocks, escapeHtml } from './markdown.js';
import {
  registerTuiModal,
  setSessionModalState,
  clearSessionModalState
} from './tuiModals.js';

const overlay = document.getElementById('artifacts-modal-overlay');
const cardEl = document.getElementById('artifacts-modal-card');
const titleEl = document.getElementById('artifacts-modal-title');
const sessionEl = document.getElementById('artifacts-modal-session');
const loadingEl = document.getElementById('artifacts-modal-loading');
const statusEl = document.getElementById('artifacts-modal-status');
const listEl = document.getElementById('artifacts-modal-list');
const detailEl = document.getElementById('artifacts-modal-detail');
const summaryEl = document.getElementById('artifacts-modal-summary');
const renderedEl = document.getElementById('artifacts-modal-rendered');
const reviewBarEl = document.getElementById('artifacts-review-bar');
const commentsCountEl = document.getElementById('artifacts-comments-count');
const btnSendComments = document.getElementById('btn-artifacts-send-comments');
const btnReject = document.getElementById('btn-artifacts-reject');
const btnApprove = document.getElementById('btn-artifacts-approve');
const btnBack = document.getElementById('btn-artifacts-back');
const rawEl = document.getElementById('artifacts-modal-raw');
const btnToggleRaw = document.getElementById('btn-toggle-artifacts-raw');
const btnRefresh = document.getElementById('btn-refresh-artifacts-modal');
const btnClose = document.getElementById('btn-close-artifacts-modal');

let isOpen = false;
let activeSession = null;
let showRaw = false;
let viewMode = 'list'; // 'list' | 'detail'
let lastData = null;
let activeArtifact = null; // { title, path, content, metadata }
let draftComments = []; // [{ line, quote, text }]
let activeComposerLine = null;
let isBusy = false;
let pointerDownOnBackdrop = false;

function syncModalState() {
  if (!activeSession || !isOpen) return;
  setSessionModalState(activeSession, 'artifacts', {
    showRaw,
    viewMode,
    lastData,
    activeArtifact,
    draftComments: draftComments.slice()
  });
}

function hideArtifactsOverlay() {
  isOpen = false;
  activeSession = null;
  if (overlay) overlay.classList.add('hidden');
}

function updateViewChrome() {
  const isDetail = viewMode === 'detail';
  if (cardEl) {
    cardEl.classList.toggle('max-w-xl', !isDetail);
    cardEl.classList.toggle('max-w-3xl', isDetail);
  }
  if (btnBack) btnBack.classList.toggle('hidden', !isDetail);
  if (listEl) listEl.classList.toggle('hidden', isDetail);
  if (detailEl) detailEl.classList.toggle('hidden', !isDetail);
  if (reviewBarEl) reviewBarEl.classList.toggle('hidden', !isDetail);
  if (titleEl) {
    titleEl.textContent = isDetail && activeArtifact?.title ? activeArtifact.title : 'Artifacts';
  }
  if (btnToggleRaw) {
    btnToggleRaw.textContent = showRaw ? 'Rendered' : 'Raw';
  }
  updateCommentsBadge();
}

function updateCommentsBadge() {
  const count = draftComments.length;
  if (commentsCountEl) {
    commentsCountEl.textContent = count === 0 ? '' : `${count} comment${count === 1 ? '' : 's'}`;
    commentsCountEl.classList.toggle('hidden', count === 0);
  }
  if (btnSendComments) {
    btnSendComments.classList.toggle('hidden', count === 0);
    btnSendComments.disabled = isBusy || count === 0;
  }
}

function renderArtifactDetail() {
  if (!activeArtifact || !renderedEl || !rawEl) return;

  if (summaryEl) {
    const sum = activeArtifact.metadata?.summary || '';
    if (sum) {
      summaryEl.textContent = sum;
      summaryEl.classList.remove('hidden');
    } else {
      summaryEl.classList.add('hidden');
    }
  }

  rawEl.textContent = activeArtifact.content || '';
  rawEl.classList.toggle('hidden', !showRaw);
  renderedEl.classList.toggle('hidden', showRaw);

  if (showRaw) {
    updateCommentsBadge();
    return;
  }

  const blocks = renderMarkdownBlocks(activeArtifact.content || '');
  renderedEl.innerHTML = '';

  const byLine = new Map();
  for (const c of draftComments) {
    if (!byLine.has(c.line)) byLine.set(c.line, []);
    byLine.get(c.line).push(c);
  }

  for (const block of blocks) {
    const wrap = document.createElement('div');
    wrap.className = 'group relative rounded px-1.5 py-0.5 hover:bg-doom-bg/60 transition';
    wrap.dataset.line = String(block.line);

    const row = document.createElement('div');
    row.className = 'flex items-start gap-2';

    const content = document.createElement('div');
    content.className = 'flex-1 min-w-0';
    content.innerHTML = block.html;

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.title = `Add comment on line ${block.line}`;
    addBtn.className =
      'shrink-0 opacity-40 sm:opacity-0 group-hover:opacity-100 focus:opacity-100 px-1.5 py-0.5 rounded text-[10px] font-mono text-doom-fg-dark hover:text-doom-orange hover:bg-doom-orange/15 border border-transparent hover:border-doom-orange/40 transition cursor-pointer';
    addBtn.textContent = `+ L${block.line}`;
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      activeComposerLine = activeComposerLine === block.line ? null : block.line;
      renderArtifactDetail();
    });

    row.appendChild(content);
    row.appendChild(addBtn);
    wrap.appendChild(row);

    // Existing comments for this line
    const lineComments = byLine.get(block.line) || [];
    for (const c of lineComments) {
      const chip = document.createElement('div');
      chip.className =
        'mt-1 ml-2 flex items-start justify-between gap-2 rounded-md border border-doom-orange/40 bg-doom-orange/10 px-2.5 py-1.5 text-[11px] text-doom-fg-light';
      chip.innerHTML = `<span class="flex-1 break-words"><strong class="text-doom-orange font-mono mr-1">L${c.line}:</strong>${escapeHtml(c.text)}</span>`;
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'text-doom-fg-dark hover:text-doom-red text-xs leading-none px-1 cursor-pointer';
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove comment';
      removeBtn.addEventListener('click', () => {
        draftComments = draftComments.filter((x) => x !== c);
        syncModalState();
        renderArtifactDetail();
      });
      chip.appendChild(removeBtn);
      wrap.appendChild(chip);
    }

    // Inline comment composer
    if (activeComposerLine === block.line) {
      const composer = document.createElement('div');
      composer.className = 'mt-1.5 ml-2 flex items-center gap-1.5';

      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = `Comment on line ${block.line}...`;
      input.className =
        'flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-doom-bg-dark border border-doom-orange/50 text-xs text-doom-fg-light focus:outline-none focus:border-doom-orange';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className =
        'px-2.5 py-1.5 rounded-md bg-doom-orange/20 hover:bg-doom-orange/30 text-doom-orange border border-doom-orange/40 text-xs font-semibold cursor-pointer';
      saveBtn.textContent = 'Add';

      const save = () => {
        const text = input.value.trim();
        if (!text) return;
        draftComments.push({ line: block.line, quote: block.quote || '', text });
        activeComposerLine = null;
        syncModalState();
        renderArtifactDetail();
      };

      saveBtn.addEventListener('click', save);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          activeComposerLine = null;
          renderArtifactDetail();
        }
      });

      composer.appendChild(input);
      composer.appendChild(saveBtn);
      wrap.appendChild(composer);
      setTimeout(() => input.focus(), 0);
    }

    renderedEl.appendChild(wrap);
  }

  updateCommentsBadge();
}

function renderArtifactsList(data) {
  if (!listEl || !rawEl || !statusEl) return;
  listEl.innerHTML = '';

  const artifacts = Array.isArray(data?.artifacts) ? data.artifacts : [];
  rawEl.textContent = data?.plain || 'No output captured.';

  if (artifacts.length === 0) {
    statusEl.textContent = data?.emptyMessage
      ? data.emptyMessage
      : data?.isOpen
        ? 'Could not parse artifacts — showing raw output.'
        : 'Artifacts view did not appear in the terminal. Check raw output or try refreshing.';
    statusEl.classList.remove('hidden');
    rawEl.classList.toggle('hidden', Boolean(data?.emptyMessage) && !showRaw);
    return;
  }

  statusEl.classList.add('hidden');
  rawEl.classList.toggle('hidden', !showRaw);

  artifacts.forEach((item) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `w-full text-left flex flex-col gap-1 p-3 rounded-lg bg-doom-bg-dark border hover:border-doom-orange/70 hover:bg-doom-orange/10 transition cursor-pointer ${
      item.selected ? 'border-doom-orange/60' : 'border-doom-border'
    }`;

    const topRow = document.createElement('div');
    topRow.className = 'flex items-center justify-between gap-2';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'text-xs sm:text-sm font-semibold text-doom-fg-light truncate';
    titleSpan.textContent = item.title;
    topRow.appendChild(titleSpan);

    if (item.status) {
      const badge = document.createElement('span');
      badge.className =
        'text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-doom-orange/15 text-doom-orange border border-doom-orange/40 shrink-0';
      badge.textContent = item.status;
      topRow.appendChild(badge);
    }

    card.appendChild(topRow);

    if (item.summary) {
      const sumEl = document.createElement('div');
      sumEl.className = 'text-[11px] text-doom-fg-dark line-clamp-2';
      sumEl.textContent = item.summary;
      card.appendChild(sumEl);
    } else if (item.path) {
      const pathEl = document.createElement('div');
      pathEl.className = 'text-[11px] font-mono text-doom-fg-dark truncate';
      pathEl.textContent = item.path;
      card.appendChild(pathEl);
    }

    card.addEventListener('click', () => openArtifactDetail(item));
    listEl.appendChild(card);
  });
}

async function openArtifactDetail(item) {
  if (!activeSession || isBusy) return;
  isBusy = true;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');

  try {
    const params = new URLSearchParams();
    if (item.path) params.set('path', item.path);
    if (item.title) params.set('title', item.title);
    const data = await safeFetchJson(
      `/api/sessions/${encodeURIComponent(activeSession)}/tui/artifacts/content?${params.toString()}`
    );
    if (!isOpen) return;
    activeArtifact = {
      title: data.title || item.title,
      path: data.path || item.path,
      content: data.content || '',
      metadata: data.metadata || null
    };
    draftComments = [];
    activeComposerLine = null;
    showRaw = false;
    viewMode = 'detail';
    updateViewChrome();
    renderArtifactDetail();
    syncModalState();
  } catch (err) {
    showToast(`Could not open artifact: ${err.message}`, 'error');
  } finally {
    isBusy = false;
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

async function submitArtifactReview(action) {
  if (!activeSession || !activeArtifact || isBusy) return;
  if (action === 'comment' && draftComments.length === 0) return;

  isBusy = true;
  if (btnApprove) btnApprove.disabled = true;
  if (btnReject) btnReject.disabled = true;
  if (btnSendComments) btnSendComments.disabled = true;

  const targetSession = activeSession;
  const title = activeArtifact.title;
  const comments = draftComments.slice();

  try {
    await safeFetchJson(`/api/sessions/${encodeURIComponent(targetSession)}/tui/artifacts/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, title, comments })
    });

    const label =
      action === 'approve'
        ? `Accepted ${title}`
        : action === 'reject'
          ? `Rejected ${title}`
          : `Sent ${comments.length} comment${comments.length === 1 ? '' : 's'} on ${title}`;
    showToast(label, action === 'reject' ? 'warning' : 'success');

    clearSessionModalState(targetSession, 'artifacts');
    draftComments = [];
    activeArtifact = null;
    viewMode = 'list';
    hideArtifactsOverlay();

    if (!isMobileDevice() && term) {
      term.focus();
    }
  } catch (err) {
    showToast(`Review failed: ${err.message}`, 'error');
  } finally {
    isBusy = false;
    if (btnApprove) btnApprove.disabled = false;
    if (btnReject) btnReject.disabled = false;
    updateCommentsBadge();
  }
}

async function fetchArtifacts(openCommand = true, force = false) {
  if (!activeSession) return;
  if (loadingEl) loadingEl.classList.remove('hidden');
  if (statusEl) statusEl.classList.add('hidden');
  if (listEl) listEl.innerHTML = '';

  try {
    const endpoint = openCommand
      ? `/api/sessions/${encodeURIComponent(activeSession)}/tui/open`
      : `/api/sessions/${encodeURIComponent(activeSession)}/tui/capture?kind=artifacts`;

    const data = await safeFetchJson(
      endpoint,
      openCommand
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'artifacts', force: Boolean(force) })
          }
        : undefined
    );
    if (!isOpen) return;
    lastData = data;
    syncModalState();
    renderArtifactsList(data);
  } catch (err) {
    if (!isOpen) return;
    if (statusEl) {
      statusEl.textContent = `Failed to load artifacts: ${err.message}`;
      statusEl.classList.remove('hidden');
    }
    showToast(`Artifacts error: ${err.message}`, 'error');
  } finally {
    if (loadingEl) loadingEl.classList.add('hidden');
  }
}

export async function openArtifactsModal({ force = false } = {}) {
  const session = getCurrentSession();
  if (!session) {
    showToast('No active session selected', 'warning');
    return;
  }

  activeSession = session;
  isOpen = true;
  showRaw = false;
  viewMode = 'list';
  activeArtifact = null;
  draftComments = [];
  activeComposerLine = null;
  lastData = null;

  if (sessionEl) sessionEl.textContent = session;
  if (rawEl) rawEl.classList.add('hidden');
  updateViewChrome();
  if (overlay) overlay.classList.remove('hidden');
  syncModalState();

  await fetchArtifacts(true, force);
}

export async function closeArtifactsModal() {
  if (!isOpen) return;
  const sessionToClose = activeSession;
  clearSessionModalState(sessionToClose, 'artifacts');
  viewMode = 'list';
  activeArtifact = null;
  draftComments = [];
  activeComposerLine = null;
  hideArtifactsOverlay();

  if (sessionToClose) {
    try {
      await safeFetchJson(`/api/sessions/${encodeURIComponent(sessionToClose)}/tui/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'artifacts' })
      });
    } catch {}
  }

  if (!isMobileDevice() && term) {
    term.focus();
  }
}

export function initArtifactsModal() {
  if (!overlay) return;

  registerTuiModal('artifacts', {
    hideOverlay: hideArtifactsOverlay,
    restoreForSession: async (session, state = {}) => {
      activeSession = session;
      isOpen = true;
      showRaw = Boolean(state.showRaw);
      viewMode = state.viewMode === 'detail' && state.activeArtifact ? 'detail' : 'list';
      lastData = state.lastData || null;
      activeArtifact = state.activeArtifact || null;
      draftComments = Array.isArray(state.draftComments) ? state.draftComments.slice() : [];
      activeComposerLine = null;

      if (sessionEl) sessionEl.textContent = session;
      updateViewChrome();
      if (overlay) overlay.classList.remove('hidden');
      if (viewMode === 'detail' && activeArtifact) {
        renderArtifactDetail();
      } else if (lastData) {
        renderArtifactsList(lastData);
      } else {
        await fetchArtifacts(false);
      }
    }
  });

  if (btnBack) {
    btnBack.addEventListener('click', () => {
      viewMode = 'list';
      activeComposerLine = null;
      showRaw = false;
      updateViewChrome();
      if (lastData) renderArtifactsList(lastData);
      syncModalState();
    });
  }

  if (btnApprove) btnApprove.addEventListener('click', () => submitArtifactReview('approve'));
  if (btnReject) btnReject.addEventListener('click', () => submitArtifactReview('reject'));
  if (btnSendComments) btnSendComments.addEventListener('click', () => submitArtifactReview('comment'));
  if (btnClose) btnClose.addEventListener('click', () => closeArtifactsModal());
  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => {
      if (viewMode === 'detail' && activeArtifact) {
        openArtifactDetail(activeArtifact);
      } else {
        fetchArtifacts(false);
      }
    });
  }
  if (btnToggleRaw) {
    btnToggleRaw.addEventListener('click', () => {
      showRaw = !showRaw;
      updateViewChrome();
      if (viewMode === 'detail') {
        renderArtifactDetail();
      } else if (rawEl) {
        rawEl.classList.toggle('hidden', !showRaw);
      }
      syncModalState();
    });
  }

  overlay.addEventListener('pointerdown', (e) => {
    pointerDownOnBackdrop = e.target === overlay;
  });
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && pointerDownOnBackdrop) closeArtifactsModal();
    pointerDownOnBackdrop = false;
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (activeComposerLine !== null) {
        activeComposerLine = null;
        renderArtifactDetail();
      } else if (viewMode === 'detail') {
        viewMode = 'list';
        showRaw = false;
        updateViewChrome();
        if (lastData) renderArtifactsList(lastData);
        syncModalState();
      } else {
        closeArtifactsModal();
      }
    }
  }, true);
}

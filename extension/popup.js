/**
 * popup.js
 * Runs inside popup.html. Communicates with the background service worker
 * via chrome.runtime.sendMessage, and reads state from chrome.storage.local.
 *
 * CHROME EXTENSION NOTE:
 * The popup is a separate browser context from the background service worker.
 * It can't share JS variables with it. All communication goes through
 * chrome.runtime.sendMessage and chrome.storage.
 */

'use strict';

// ─── DOM refs ─────────────────────────────────────────────────────────────────
const queueFile    = document.getElementById('queueFile');
const loadStatus   = document.getElementById('loadStatus');
const statTotal    = document.getElementById('statTotal');
const statDone     = document.getElementById('statDone');
const statFailed   = document.getElementById('statFailed');
const statNow      = document.getElementById('statNow');
const currentCase  = document.getElementById('currentCase');
const progressBar  = document.getElementById('progressBar');
const progressWrap = document.getElementById('progressWrap');
const timeInfo     = document.getElementById('timeInfo');
const sessionAlert = document.getElementById('sessionAlert');
const delayInput   = document.getElementById('delayInput');
const btnStart     = document.getElementById('btnStart');
const btnPause     = document.getElementById('btnPause');
const btnReset     = document.getElementById('btnReset');
const btnViewFailed = document.getElementById('btnViewFailed');

// ─── Init ─────────────────────────────────────────────────────────────────────
let pollInterval = null;

// Start polling storage as soon as the popup opens
startPolling();
refreshUI();

// ─── File loader ──────────────────────────────────────────────────────────────

queueFile.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  loadStatus.textContent = 'Reading…';
  try {
    const text = await file.text();
    const queue = JSON.parse(text);

    if (!Array.isArray(queue)) throw new Error('queue.json must be a JSON array');

    // Validate shape of first item
    if (queue.length > 0) {
      const first = queue[0];
      if (!first.id || !first.detail1 || !first.detail2) {
        throw new Error('Items must have id, detail1, detail2 fields');
      }
    }

    await sendMessage({ type: 'LOAD_QUEUE', queue });
    loadStatus.textContent = `✓ Loaded ${queue.length} cases`;
    loadStatus.style.color = '#198754';
    refreshUI();
  } catch (err) {
    loadStatus.textContent = `✗ ${err.message}`;
    loadStatus.style.color = '#dc3545';
  }

  // Reset file input so the same file can be loaded again
  queueFile.value = '';
});

// ─── Delay input ──────────────────────────────────────────────────────────────

delayInput.addEventListener('change', () => {
  const delay = parseInt(delayInput.value, 10);
  if (!isNaN(delay) && delay >= 500) {
    sendMessage({ type: 'SET_DELAY', delay });
  }
});

// ─── Buttons ──────────────────────────────────────────────────────────────────

btnStart.addEventListener('click', async () => {
  // We need the tab ID of the portal tab. Get the currently active tab.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab) {
    alert('No active tab found. Please open the portal tab first.');
    return;
  }

  if (!tab.url || !tab.url.includes('paklawpublication.com')) {
    alert(
      'The active tab is not on paklawpublication.com.\n\n' +
      'Please switch to the portal tab (the Create page), then click Start.'
    );
    return;
  }

  // Clear session-expired warning if user is resuming
  await chrome.storage.local.set({ sessionExpired: false });
  sessionAlert.style.display = 'none';

  const delay = parseInt(delayInput.value, 10) || 1500;
  await sendMessage({ type: 'START', tabId: tab.id, delay });
  refreshUI();
});

btnPause.addEventListener('click', async () => {
  await sendMessage({ type: 'PAUSE' });
  refreshUI();
});

btnReset.addEventListener('click', async () => {
  if (!confirm('Reset will clear the entire queue. Are you sure?')) return;
  await sendMessage({ type: 'RESET' });
  loadStatus.textContent = '';
  refreshUI();
});

btnViewFailed.addEventListener('click', () => {
  // Open the failed-cases viewer as a new tab
  chrome.tabs.create({ url: chrome.runtime.getURL('failed.html') });
});

// ─── Polling ──────────────────────────────────────────────────────────────────

function startPolling() {
  if (pollInterval) return;
  // Poll chrome.storage every 500ms and update the UI
  pollInterval = setInterval(refreshUI, 500);
}

// Stop polling when popup closes to avoid unnecessary wakeups
window.addEventListener('unload', () => {
  if (pollInterval) clearInterval(pollInterval);
});

// ─── UI refresh ───────────────────────────────────────────────────────────────

async function refreshUI() {
  const data = await getStorage([
    'queue', 'runState', 'currentId', 'startTime',
    'delay', 'sessionExpired',
  ]);

  const queue      = data.queue ?? [];
  const runState   = data.runState ?? 'idle';
  const currentId  = data.currentId;
  const startTime  = data.startTime;
  const delay      = data.delay ?? 1500;
  const expired    = data.sessionExpired ?? false;

  const total     = queue.length;
  const submitted = queue.filter(c => c.status === 'submitted').length;
  const failed    = queue.filter(c => c.status === 'failed').length;
  const pending   = queue.filter(c => c.status === 'pending').length;

  // Find the index of the current case (1-based for display)
  let nowIndex = '—';
  if (currentId) {
    const idx = queue.findIndex(c => c.id === currentId);
    if (idx !== -1) nowIndex = `${idx + 1}/${total}`;
  } else if (total > 0) {
    nowIndex = `${submitted + failed}/${total}`;
  }

  // Stats
  statTotal.textContent  = total   || '—';
  statDone.textContent   = total   ? submitted : '—';
  statFailed.textContent = total   ? failed    : '—';
  statNow.textContent    = total   ? nowIndex  : '—';

  // Current case preview
  if (currentId) {
    const c = queue.find(q => q.id === currentId);
    currentCase.textContent = c ? `Submitting: ${c.firstLine}` : '';
  } else if (runState === 'idle' && submitted === total && total > 0) {
    currentCase.textContent = 'All cases submitted!';
  } else {
    currentCase.textContent = runState === 'running' ? 'Starting…' : '';
  }

  // Progress bar
  if (total > 0) {
    progressWrap.style.display = 'block';
    progressBar.style.width = `${Math.round(((submitted + failed) / total) * 100)}%`;
  } else {
    progressWrap.style.display = 'none';
  }

  // Time info
  if (startTime && total > 0 && (submitted + failed) > 0) {
    const elapsed = Date.now() - startTime;
    const done    = submitted + failed;
    const perCase = elapsed / done;
    const remaining = pending * perCase;
    timeInfo.textContent =
      `Elapsed: ${formatDuration(elapsed)}  ·  ETA: ${formatDuration(remaining)}`;
  } else {
    timeInfo.textContent = '';
  }

  // Session expired alert
  sessionAlert.style.display = expired ? 'block' : 'none';

  // Sync delay input with stored value
  if (document.activeElement !== delayInput) {
    delayInput.value = delay;
  }

  // Button states
  const hasQueue   = total > 0;
  const hasPending = pending > 0;
  const isRunning  = runState === 'running';
  const isPaused   = runState === 'paused';
  const isIdle     = runState === 'idle';

  btnStart.disabled = !hasQueue || (!hasPending && !isPaused) || isRunning;
  btnStart.textContent = isPaused ? 'Resume' : 'Start';

  btnPause.disabled  = !isRunning;
  btnReset.disabled  = !hasQueue;
  btnViewFailed.disabled = failed === 0;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sendMessage(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(response);
      }
    });
  });
}

function getStorage(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

function formatDuration(ms) {
  if (!isFinite(ms) || ms < 0) return '…';
  const s = Math.round(ms / 1000);
  if (s < 60)  return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60)  return `${m}m ${r}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

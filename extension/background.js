/**
 * background.js — Service Worker (Manifest V3)
 *
 * ARCHITECTURE NOTE for Chrome extension newcomers:
 * In MV3, background scripts run as "service workers" — they have no persistent
 * DOM, can be terminated by Chrome when idle, and wake up only in response to
 * events (messages, alarms, tab updates). All persistent state lives in
 * chrome.storage.local, not in JS variables.
 *
 * The processing loop here is event-driven, not a while-loop:
 *   1. A message arrives  → we do one unit of work
 *   2. We trigger the next step by sending a message or updating storage
 *   3. The next event fires and continues the loop
 */

// ─── State keys in chrome.storage.local ──────────────────────────────────────
//
//  "queue"        : Array of case objects  { id, sourceFile, caseIndex,
//                                            firstLine, detail1, detail2,
//                                            status, failReason? }
//  "runState"     : "idle" | "running" | "paused"
//  "portalTabId"  : number — the tab running the portal
//  "currentId"    : string — id of the case currently being submitted
//  "delay"        : number — ms between submissions (default 1500)
//  "startTime"    : number — Date.now() when Start was clicked
//  "submittingAt" : number — Date.now() when we sent FILL_AND_SUBMIT (for timeout)
// ─────────────────────────────────────────────────────────────────────────────

const CREATE_URL = 'https://paklawpublication.com/Admin/CaseLaw/Create';
const DEFAULT_DELAY = 1500;
const SUBMIT_TIMEOUT_MS = 15000;

// ─── Entry point: listen for messages from popup and content script ───────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // We call an async handler and use sendResponse to keep the channel open.
  // Returning `true` tells Chrome we'll respond asynchronously.
  handleMessage(msg, sender).then(sendResponse).catch(err => {
    console.error('[BG] handleMessage error:', err);
    sendResponse({ ok: false, error: err.message });
  });
  return true;
});

// ─── Alarm listener — used for submission timeout ────────────────────────────

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'submitTimeout') {
    const data = await getStorage(['runState', 'currentId', 'queue', 'portalTabId']);
    if (data.runState !== 'running' || !data.currentId) return;

    console.warn('[BG] Submission timeout — marking case failed');
    await markCurrentFailed(data.queue, data.currentId, 'timeout');
    await advanceToNext(data.portalTabId);
  }
});

// ─── Message router ──────────────────────────────────────────────────────────

async function handleMessage(msg, sender) {
  switch (msg.type) {

    // Popup: user clicked Start or Resume
    case 'START': {
      const { tabId, delay } = msg;
      await chrome.storage.local.set({
        runState:   'running',
        portalTabId: tabId,
        delay:      delay ?? DEFAULT_DELAY,
        startTime:  Date.now(),
      });
      await processNextCase();
      return { ok: true };
    }

    // Popup: user clicked Pause
    case 'PAUSE': {
      await chrome.storage.local.set({ runState: 'paused' });
      return { ok: true };
    }

    // Popup: user clicked Reset (popup already confirmed with the user)
    case 'RESET': {
      await chrome.storage.local.set({
        queue:       [],
        runState:    'idle',
        currentId:   null,
        portalTabId: null,
        startTime:   null,
        submittingAt: null,
      });
      await chrome.alarms.clear('submitTimeout');
      return { ok: true };
    }

    // Popup: user loaded queue.json
    case 'LOAD_QUEUE': {
      const { queue } = msg;
      await chrome.storage.local.set({
        queue,
        runState:    'idle',
        currentId:   null,
        startTime:   null,
        submittingAt: null,
      });
      return { ok: true, count: queue.length };
    }

    // Popup: update the delay setting while running
    case 'SET_DELAY': {
      await chrome.storage.local.set({ delay: msg.delay });
      return { ok: true };
    }

    // Content script: the /Create page has loaded and is ready to receive data
    case 'PAGE_READY': {
      const data = await getStorage(['runState', 'currentId', 'queue', 'portalTabId', 'delay']);
      if (data.runState !== 'running') return { ok: true };

      // Honour the inter-submission delay before filling the next form
      const delay = data.delay ?? DEFAULT_DELAY;
      await sleep(delay);
      await processNextCase();
      return { ok: true };
    }

    // Content script: form submitted, we're now on the list page (success)
    case 'SUBMIT_SUCCESS': {
      await chrome.alarms.clear('submitTimeout');
      const data = await getStorage(['queue', 'currentId', 'portalTabId']);
      if (data.currentId) {
        await updateCaseStatus(data.queue, data.currentId, 'submitted');
      }
      // Navigate back to the Create page to begin the next case
      if (data.portalTabId) {
        await chrome.tabs.update(data.portalTabId, { url: CREATE_URL });
      }
      return { ok: true };
    }

    // Content script: submission failed (timeout or validation error)
    case 'SUBMIT_ERROR': {
      await chrome.alarms.clear('submitTimeout');
      const data = await getStorage(['queue', 'currentId', 'portalTabId']);
      if (data.currentId) {
        await markCurrentFailed(data.queue, data.currentId, msg.reason ?? 'unknown');
      }
      await advanceToNext(data.portalTabId);
      return { ok: true };
    }

    // Content script: the portal redirected to /Login — session expired
    case 'SESSION_EXPIRED': {
      await chrome.alarms.clear('submitTimeout');
      await chrome.storage.local.set({ runState: 'paused', sessionExpired: true });
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown message type: ${msg.type}` };
  }
}

// ─── Core loop ───────────────────────────────────────────────────────────────

/**
 * Find the next pending case and send it to the content script.
 * This is the heart of the automation loop.
 */
async function processNextCase() {
  const data = await getStorage(['runState', 'queue', 'portalTabId']);

  if (data.runState !== 'running') return; // paused or idle

  const queue = data.queue ?? [];
  const nextCase = queue.find(c => c.status === 'pending');

  if (!nextCase) {
    // All cases processed
    await chrome.storage.local.set({ runState: 'idle', currentId: null });
    console.log('[BG] All cases processed — done!');
    return;
  }

  await chrome.storage.local.set({
    currentId:    nextCase.id,
    submittingAt: Date.now(),
  });

  // Start a 15-second timeout alarm.
  // chrome.alarms are reliable across service-worker restarts, unlike setTimeout.
  await chrome.alarms.clear('submitTimeout');
  chrome.alarms.create('submitTimeout', { delayInMinutes: SUBMIT_TIMEOUT_MS / 60000 });

  // Send the case data to the content script running in the portal tab
  try {
    await chrome.tabs.sendMessage(data.portalTabId, {
      type:    'FILL_AND_SUBMIT',
      detail1: nextCase.detail1,
      detail2: nextCase.detail2,
    });
  } catch (err) {
    // Tab might have been closed or the content script not yet injected
    console.error('[BG] Could not reach content script:', err.message);
    await chrome.storage.local.set({ runState: 'paused' });
  }
}

/**
 * After marking a case failed, navigate to the Create page so we can continue.
 */
async function advanceToNext(tabId) {
  const data = await getStorage(['runState']);
  if (data.runState !== 'running') return;

  if (tabId) {
    await chrome.tabs.update(tabId, { url: CREATE_URL });
  }
  // PAGE_READY from the content script will trigger processNextCase()
}

// ─── Storage helpers ─────────────────────────────────────────────────────────

function getStorage(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

async function updateCaseStatus(queue, id, status, failReason) {
  const updated = queue.map(c => {
    if (c.id !== id) return c;
    return { ...c, status, ...(failReason ? { failReason } : {}) };
  });
  await chrome.storage.local.set({ queue: updated, currentId: null });
}

async function markCurrentFailed(queue, id, reason) {
  await updateCaseStatus(queue, id, 'failed', reason);
}

// ─── Utility ─────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * content.js — injected into every page under paklawpublication.com/Admin/*
 *
 * Responsibilities:
 *  • On the CREATE page: receive case data, fill the jHtmlArea editors, submit.
 *  • On the LIST page:   signal the background worker that submission succeeded.
 *  • Detect session expiry (redirect to /Login).
 *
 * CHROME EXTENSION NOTE:
 * Content scripts run inside the web page's context (same DOM) but in an
 * isolated JavaScript environment — they can't access the page's own JS
 * variables like jQuery directly. However they CAN access the DOM, and they
 * CAN call `window.jQuery` if the page has exposed it on window. We use that
 * to invoke jHtmlArea's API where available.
 */

(function () {
  'use strict';

  const CREATE_PATH_RE = /\/Admin\/CaseLaw\/Create/i;
  const LIST_PATH_RE   = /\/Admin\/CaseLaw(?!\/Create)/i;
  const LOGIN_PATH_RE  = /\/Login/i;

  const currentPath = window.location.pathname;

  // ─── Session-expired guard ────────────────────────────────────────────────
  if (LOGIN_PATH_RE.test(currentPath)) {
    chrome.runtime.sendMessage({ type: 'SESSION_EXPIRED' });
    return;
  }

  // ─── List page — submission landed here successfully ─────────────────────
  if (LIST_PATH_RE.test(currentPath)) {
    chrome.runtime.sendMessage({ type: 'SUBMIT_SUCCESS' });
    return;
  }

  // ─── Create page — ready to receive and fill the form ────────────────────
  if (CREATE_PATH_RE.test(currentPath)) {
    // Tell the background worker this page is ready
    chrome.runtime.sendMessage({ type: 'PAGE_READY' });

    // Listen for the fill-and-submit instruction from the background worker.
    // chrome.runtime.onMessage can only be added once per content script
    // lifetime (the page load), so this listener persists until the page
    // navigates away.
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg.type === 'FILL_AND_SUBMIT') {
        handleFillAndSubmit(msg.detail1, msg.detail2)
          .then(() => sendResponse({ ok: true }))
          .catch(err => {
            console.error('[CS] Fill error:', err);
            sendResponse({ ok: false, error: err.message });
          });
        return true; // keep channel open for async response
      }
    });
  }

  // ─── Fill the form and submit ─────────────────────────────────────────────

  async function handleFillAndSubmit(detail1Html, detail2Html) {
    // Double-check we're still on the Create page
    if (!CREATE_PATH_RE.test(window.location.pathname)) {
      chrome.runtime.sendMessage({ type: 'SESSION_EXPIRED' });
      return;
    }

    // Fill both jHtmlArea editor fields
    const ok1 = fillEditor('CaseLawDetail1AsHtml', detail1Html);
    const ok2 = fillEditor('CaseLawDetail2AsHtml', detail2Html);

    if (!ok1 || !ok2) {
      // Fields not found — possibly wrong page structure
      chrome.runtime.sendMessage({
        type:   'SUBMIT_ERROR',
        reason: 'fields-not-found',
      });
      return;
    }

    // Short pause so the browser/editor registers the changes
    await sleep(200);

    // Check for pre-existing validation errors before submitting
    if (hasValidationErrors()) {
      chrome.runtime.sendMessage({
        type:   'SUBMIT_ERROR',
        reason: 'validation',
      });
      return;
    }

    // Submit the form
    submitForm();

    // Set a 15-second watchdog: if we're still on the Create page after
    // 15 s, the submission didn't navigate away (something went wrong).
    const watchdog = setTimeout(() => {
      if (CREATE_PATH_RE.test(window.location.pathname)) {
        chrome.runtime.sendMessage({
          type:   'SUBMIT_ERROR',
          reason: 'timeout',
        });
      }
    }, 15000);

    // If the page navigates away the script is torn down — the background
    // service worker handles success via the LIST_PATH_RE branch above.
    // Clear the watchdog if the page starts unloading normally.
    window.addEventListener('beforeunload', () => clearTimeout(watchdog));
  }

  // ─── jHtmlArea editor filler ─────────────────────────────────────────────

  /**
   * Set the HTML content of a jHtmlArea editor.
   *
   * jHtmlArea hides the original <textarea> and creates an <iframe> right
   * after it (inside a <div class="jHtmlArea">). On form submit, jHtmlArea
   * copies the iframe's body.innerHTML back to the textarea. So we must
   * write to BOTH to be safe.
   *
   * DOM layout created by jHtmlArea:
   *
   *   <textarea id="CaseLawDetail1AsHtml" style="display:none">...</textarea>
   *   <div class="jHtmlArea">
   *     <div class="ToolBar">...</div>
   *     <iframe ...><html><body contenteditable>...</body></html></iframe>
   *   </div>
   */
  function fillEditor(textareaId, html) {
    const textarea = document.getElementById(textareaId);
    if (!textarea) {
      console.warn(`[CS] Textarea #${textareaId} not found`);
      return false;
    }

    // 1. Write to the hidden textarea (used by ASP.NET model binding on POST)
    textarea.value = html;

    // 2. Write to the jHtmlArea iframe so the editor visually reflects the
    //    content (and so jHtmlArea's own submit handler doesn't overwrite us)
    const iframe = findAssociatedIframe(textarea);
    if (iframe) {
      try {
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        if (doc && doc.body) {
          doc.body.innerHTML = html;
        }
      } catch (e) {
        console.warn(`[CS] Could not write to iframe for #${textareaId}:`, e);
      }
    }

    // 3. Try jHtmlArea's jQuery API (most reliable if jQuery is available)
    try {
      const jq = window.jQuery || window.$;
      if (jq && jq(textarea).data('jHtmlArea')) {
        jq(textarea).jHtmlArea('html', html);
      }
    } catch (e) {
      // jQuery not available or jHtmlArea not initialised — no problem,
      // steps 1 & 2 should be sufficient.
    }

    return true;
  }

  /**
   * Walk the DOM forward from a textarea to find the nearest .jHtmlArea div,
   * then return the <iframe> inside it.
   */
  function findAssociatedIframe(textarea) {
    // jHtmlArea inserts its wrapper div right after the textarea
    let el = textarea.nextElementSibling;
    while (el) {
      if (el.classList && el.classList.contains('jHtmlArea')) {
        return el.querySelector('iframe');
      }
      el = el.nextElementSibling;
    }
    // Fallback: any .jHtmlArea iframe on the page that isn't already matched
    return document.querySelector('.jHtmlArea iframe');
  }

  // ─── Form submission ─────────────────────────────────────────────────────

  function submitForm() {
    // Prefer clicking the submit button — it goes through any JS validation
    const btn = document.querySelector('input[type="submit"], button[type="submit"]');
    if (btn) {
      btn.click();
      return;
    }
    // Fallback: call form.submit() directly
    const form = document.querySelector('form');
    if (form) {
      form.submit();
    } else {
      console.error('[CS] No form element found on Create page');
    }
  }

  // ─── Validation error check ───────────────────────────────────────────────

  function hasValidationErrors() {
    const errors = document.querySelectorAll('.field-validation-error, .validation-summary-errors li');
    return errors.length > 0;
  }

  // ─── Utility ─────────────────────────────────────────────────────────────

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

})();

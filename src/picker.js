/* globals chrome */
/**
 * Element picker — injected on demand into the active tab.
 * Self-contained: runs in the isolated world, uses only DOM + extension messaging.
 */
(function () {
  'use strict';

  if (window.__wmPickerActive) { return; }
  window.__wmPickerActive = true;

  const api = (typeof browser !== 'undefined' && browser) ? browser : chrome;

  function msg(key) {
    try {
      return (api.i18n && api.i18n.getMessage(key)) || key;
    } catch {
      return key;
    }
  }

  const overlay = document.createElement('div');
  overlay.id = 'wm-picker-overlay';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';

  const tip = document.createElement('div');
  tip.textContent = msg('pickerHint');
  tip.style.cssText =
    'position:fixed;left:8px;bottom:8px;max-width:90vw;overflow:hidden;' +
    'text-overflow:ellipsis;white-space:nowrap;background:#111827;color:#fff;' +
    'padding:4px 8px;border-radius:4px;font:12px/1.4 sans-serif;pointer-events:none;';
  overlay.appendChild(tip);
  document.documentElement.appendChild(overlay);

  let highlighted = null;
  let prevOutline = '';
  let prevOutlineOffset = '';

  function cssEscape(s) {
    if (window.CSS && CSS.escape) { return CSS.escape(s); }
    return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
  }

  function restoreHighlight() {
    if (highlighted) {
      highlighted.style.outline = prevOutline;
      highlighted.style.outlineOffset = prevOutlineOffset;
      highlighted = null;
    }
  }

  function highlight(el) {
    if (el === highlighted) { return; }
    restoreHighlight();
    if (!el || el.nodeType !== 1 || el === document.documentElement) { return; }
    highlighted = el;
    prevOutline = el.style.outline;
    prevOutlineOffset = el.style.outlineOffset;
    el.style.outline = '2px solid #4f46e5';
    el.style.outlineOffset = '1px';
  }

  function nthOfType(el) {
    let idx = 0;
    let sib = el;
    while (sib) {
      if (sib.nodeType === 1 && sib.tagName === el.tagName) { idx++; }
      sib = sib.previousElementSibling;
    }
    let total = idx;
    sib = el.nextElementSibling;
    while (sib) {
      if (sib.nodeType === 1 && sib.tagName === el.tagName) { total++; }
      sib = sib.nextElementSibling;
    }
    return {index: idx, total: total};
  }

  function classPart(el) {
    return Array.prototype.slice.call(el.classList).slice(0, 2)
      .map((c) => '.' + cssEscape(c))
      .join('');
  }

  function buildPath(el, useIds) {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      let part = cur.tagName.toLowerCase();
      if (useIds && cur.id) {
        part += '#' + cssEscape(cur.id);
        parts.unshift(part);
        break;
      }
      const nth = nthOfType(cur);
      if (nth.total > 1) { part += ':nth-of-type(' + nth.index + ')'; }
      part += classPart(cur);
      parts.unshift(part);
      if (cur === document.documentElement) { break; }
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function getCssSelector(el) {
    if (el.id) {
      const idSel = '#' + cssEscape(el.id);
      try {
        if (document.querySelectorAll(idSel).length === 1) { return idSel; }
      } catch {
        // fall through
      }
    }
    const sel = buildPath(el, true);
    try {
      if (document.querySelectorAll(sel).length === 1) { return sel; }
    } catch {
      // fall through
    }
    return buildPath(el, false);
  }

  function getXPath(el) {
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName.toLowerCase();
      const nth = nthOfType(cur);
      parts.unshift(nth.total > 1 ? tag + '[' + nth.index + ']' : tag);
      if (cur === document.documentElement) { break; }
      cur = cur.parentElement;
    }
    return '/' + parts.join('/');
  }

  function cleanup() {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('selectstart', prevent, true);
    document.removeEventListener('mousedown', prevent, true);
    restoreHighlight();
    if (overlay.parentNode) { overlay.parentNode.removeChild(overlay); }
    window.__wmPickerActive = false;
  }

  function prevent(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  function onMove(e) {
    highlight(e.target);
  }

  function onKey(e) {
    if (e.key === 'Escape' || e.keyCode === 27) {
      e.preventDefault();
      e.stopPropagation();
      sendResult({type: 'wm:elementPicked', cancelled: true});
      cleanup();
    }
  }

  function sendResult(payload) {
    try {
      api.runtime.sendMessage(payload);
    } catch {
      // options page may be closed; nothing to do
    }
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    const el = e.target;
    if (!el || el.nodeType !== 1) {
      cleanup();
      return;
    }
    const payload = {
      type: 'wm:elementPicked',
      cssSelector: getCssSelector(el),
      xpath: getXPath(el),
      tagName: el.tagName ? el.tagName.toLowerCase() : '',
      pageUrl: location.href,
    };
    sendResult(payload);
    cleanup();
  }

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('selectstart', prevent, true);
  document.addEventListener('mousedown', prevent, true);
})();

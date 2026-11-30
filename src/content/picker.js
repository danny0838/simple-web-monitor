/* globals chrome */
/**
 * Element picker — bundled by rollup and injected on demand into the active tab.
 * Runs in the isolated world; uses only DOM + extension messaging.
 */
import {getCssSelector, getXPath} from './selector-utils.mjs';

if (!window.__wmPickerActive) {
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

  function restoreHighlight() {
    if (highlighted) {
      highlighted.style.outline = prevOutline;
      highlighted.style.outlineOffset = prevOutlineOffset;
      highlighted = null;
    }
  }

  function highlight(el) {
    if (el === highlighted) {
      return;
    }
    restoreHighlight();
    if (!el || el.nodeType !== 1 || el === document.documentElement) {
      return;
    }
    highlighted = el;
    prevOutline = el.style.outline;
    prevOutlineOffset = el.style.outlineOffset;
    el.style.outline = '2px solid #4f46e5';
    el.style.outlineOffset = '1px';
  }

  function cleanup() {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('selectstart', prevent, true);
    document.removeEventListener('mousedown', prevent, true);
    restoreHighlight();
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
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
}

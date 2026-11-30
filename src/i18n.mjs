import {WM} from './api.mjs';

/** i18n + tiny formatting helpers (ES module). */
export const I18N = (() => {
  const ext = WM.api;

  function t(key, substitutions) {
    try {
      const s = ext.i18n.getMessage(key, substitutions);
      return s || key;
    } catch {
      return key;
    }
  }

  /** Apply data-i18n* attributes under root (default: whole document). */
  function applyI18n(root) {
    const scope = root || document;
    scope.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.setAttribute('title', t(el.getAttribute('data-i18n-title')));
    });
    scope.querySelectorAll('[data-i18n-ph]').forEach((el) => {
      el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph')));
    });
    scope.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria')));
    });
  }

  /** Relative time string for a timestamp (ms). */
  function fmtTime(ts) {
    if (!ts) { return t('never'); }
    const diff = Date.now() - ts;
    if (diff < 60 * 1000) { return t('relJustNow'); }
    if (diff < 60 * 60 * 1000) { return t('relMinAgo', [String(Math.floor(diff / 60000))]); }
    if (diff < 24 * 60 * 60 * 1000) { return t('relHourAgo', [String(Math.floor(diff / 3600000))]); }
    if (diff < 7 * 24 * 60 * 60 * 1000) { return t('relDayAgo', [String(Math.floor(diff / 86400000))]); }
    return new Date(ts).toLocaleString();
  }

  return {t, applyI18n, fmtTime};
})();

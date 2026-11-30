'use strict';

/**
 * Shared helpers for the WebMonitor extension.
 * Loaded as a classic script (importScripts in background, <script> in pages).
 * Exposes a single global: WM
 */
const WM = (() => {
  const ext = (typeof browser !== 'undefined' && browser) ? browser : chrome;

  // ---- storage keys -------------------------------------------------------
  // storage.sync (small, cross-device):
  //   wm.index            -> string[] of monitor ids (ordered)
  //   wm.m.<id>           -> monitor record
  //   wm.settings         -> arbitrary settings object
  // storage.local:
  //   wm.logs             -> change log entries (capped)
  const MON_PREFIX = 'wm.m.';
  const IDX_KEY = 'wm.index';
  const SETTINGS_KEY = 'wm.settings';
  const LOGS_KEY = 'wm.logs';
  const LOG_CAP = 500;
  const CONTENT_SNIPPET = 500;

  // ---- monitor store ------------------------------------------------------
  async function getIndex() {
    const r = await ext.storage.sync.get(IDX_KEY);
    return Array.isArray(r[IDX_KEY]) ? r[IDX_KEY] : [];
  }

  async function getAllMonitors() {
    const ids = await getIndex();
    if (!ids.length) return [];
    const data = await ext.storage.sync.get(ids.map((id) => MON_PREFIX + id));
    return ids.map((id) => data[MON_PREFIX + id]).filter(Boolean);
  }

  async function getMonitor(id) {
    const data = await ext.storage.sync.get(MON_PREFIX + id);
    return data[MON_PREFIX + id] || null;
  }

  async function putMonitor(monitor) {
    const index = await getIndex();
    const sets = { [MON_PREFIX + monitor.id]: monitor };
    if (!index.includes(monitor.id)) {
      index.push(monitor.id);
      sets[IDX_KEY] = index;
    }
    await ext.storage.sync.set(sets);
  }

  /** Bulk-write the whole monitor list (used by options page / import). */
  async function saveMonitors(monitors) {
    const ids = monitors.map((m) => m.id);
    const sets = { [IDX_KEY]: ids };
    for (const m of monitors) sets[MON_PREFIX + m.id] = m;
    await ext.storage.sync.set(sets);
    // remove stale monitor keys
    const all = await ext.storage.sync.get(null);
    const stale = Object.keys(all).filter(
      (k) => k.startsWith(MON_PREFIX) && !ids.includes(k.slice(MON_PREFIX.length)),
    );
    if (stale.length) await ext.storage.sync.remove(stale);
  }

  async function deleteMonitor(id) {
    const index = await getIndex();
    const next = index.filter((x) => x !== id);
    await ext.storage.sync.set({ [IDX_KEY]: next });
    await ext.storage.sync.remove(MON_PREFIX + id);
  }

  // ---- settings -----------------------------------------------------------
  async function getSettings() {
    const r = await ext.storage.sync.get(SETTINGS_KEY);
    return r[SETTINGS_KEY] || {};
  }

  async function saveSettings(settings) {
    await ext.storage.sync.set({ [SETTINGS_KEY]: settings });
  }

  // ---- logs ---------------------------------------------------------------
  async function getLogs() {
    const r = await ext.storage.local.get(LOGS_KEY);
    return Array.isArray(r[LOGS_KEY]) ? r[LOGS_KEY] : [];
  }

  async function setLogs(logs) {
    await ext.storage.local.set({ [LOGS_KEY]: logs.slice(0, LOG_CAP) });
  }

  async function addLog(entry) {
    const logs = await getLogs();
    logs.unshift(entry);
    await setLogs(logs);
  }

  // ---- small utils --------------------------------------------------------
  function uid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    return 'wm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /** cyrb53 string hash -> 53-bit hex-ish string */
  function cyrb53(str, seed = 0) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  function normalizeText(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  function snip(s, max = CONTENT_SNIPPET) {
    const t = normalizeText(s);
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function actionTypes(monitor) {
    return Array.isArray(monitor.actions)
      ? monitor.actions.map((a) => (a && a.type) || a).filter(Boolean)
      : [];
  }

  function isMonitorStorageKey(key) {
    return key === IDX_KEY || key === SETTINGS_KEY || key.startsWith(MON_PREFIX);
  }

  function newMonitorId() {
    return uid();
  }

  return {
    api: ext,
    MON_PREFIX,
    IDX_KEY,
    SETTINGS_KEY,
    LOGS_KEY,
    LOG_CAP,
    CONTENT_SNIPPET,
    getIndex,
    getAllMonitors,
    getMonitor,
    putMonitor,
    saveMonitors,
    deleteMonitor,
    getSettings,
    saveSettings,
    getLogs,
    setLogs,
    addLog,
    uid,
    newMonitorId,
    cyrb53,
    normalizeText,
    snip,
    sleep,
    escapeHtml,
    actionTypes,
    isMonitorStorageKey,
  };
})();

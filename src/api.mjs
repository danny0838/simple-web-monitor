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
const LOG_CAP = 2000;
const CONTENT_SNIPPET = 500;

// ---- monitor store ------------------------------------------------------
async function getIndex() {
  const r = await browser.storage.sync.get(IDX_KEY);
  return Array.isArray(r[IDX_KEY]) ? r[IDX_KEY] : [];
}

async function getAllMonitors() {
  const ids = await getIndex();
  if (!ids.length) { return []; }
  const data = await browser.storage.sync.get(ids.map((id) => MON_PREFIX + id));
  return ids.map((id) => data[MON_PREFIX + id]).filter(Boolean);
}

async function getMonitor(id) {
  const data = await browser.storage.sync.get(MON_PREFIX + id);
  return data[MON_PREFIX + id] || null;
}

async function putMonitor(monitor) {
  const index = await getIndex();
  const sets = {[MON_PREFIX + monitor.id]: monitor};
  if (!index.includes(monitor.id)) {
    index.push(monitor.id);
    sets[IDX_KEY] = index;
  }
  await browser.storage.sync.set(sets);
}

/** Bulk-write the whole monitor list (used by options page / import). */
async function saveMonitors(monitors) {
  const ids = monitors.map((m) => m.id);
  const sets = {[IDX_KEY]: ids};
  for (const m of monitors) { sets[MON_PREFIX + m.id] = m; }
  await browser.storage.sync.set(sets);
  // remove stale monitor keys
  const all = await browser.storage.sync.get(null);
  const stale = Object.keys(all).filter(
    (k) => k.startsWith(MON_PREFIX) && !ids.includes(k.slice(MON_PREFIX.length)),
  );
  if (stale.length) { await browser.storage.sync.remove(stale); }
}

async function deleteMonitor(id) {
  const index = await getIndex();
  const next = index.filter((x) => x !== id);
  await browser.storage.sync.set({[IDX_KEY]: next});
  await browser.storage.sync.remove(MON_PREFIX + id);
}

// ---- group store ---------------------------------------------------------
// storage.sync: wm.gindex (id array) + wm.g.<id> (group record)
const GRO_PREFIX = 'wm.g.';
const GIDX_KEY = 'wm.gindex';

async function getGroupIndex() {
  const r = await browser.storage.sync.get(GIDX_KEY);
  return Array.isArray(r[GIDX_KEY]) ? r[GIDX_KEY] : [];
}

async function getAllGroups() {
  const ids = await getGroupIndex();
  if (!ids.length) { return []; }
  const data = await browser.storage.sync.get(ids.map((id) => GRO_PREFIX + id));
  return ids.map((id) => data[GRO_PREFIX + id]).filter(Boolean);
}

async function getGroup(id) {
  const data = await browser.storage.sync.get(GRO_PREFIX + id);
  return data[GRO_PREFIX + id] || null;
}

async function putGroup(group) {
  const index = await getGroupIndex();
  const sets = {[GRO_PREFIX + group.id]: group};
  if (!index.includes(group.id)) {
    index.push(group.id);
    sets[GIDX_KEY] = index;
  }
  await browser.storage.sync.set(sets);
}

/** Bulk-write the whole group list (used by options page). */
async function saveGroups(groups) {
  const ids = groups.map((g) => g.id);
  const sets = {[GIDX_KEY]: ids};
  for (const g of groups) { sets[GRO_PREFIX + g.id] = g; }
  await browser.storage.sync.set(sets);
  const all = await browser.storage.sync.get(null);
  const stale = Object.keys(all).filter(
    (k) => k.startsWith(GRO_PREFIX) && !ids.includes(k.slice(GRO_PREFIX.length)),
  );
  if (stale.length) { await browser.storage.sync.remove(stale); }
}

async function deleteGroup(id) {
  const index = await getGroupIndex();
  const next = index.filter((x) => x !== id);
  await browser.storage.sync.set({[GIDX_KEY]: next});
  await browser.storage.sync.remove(GRO_PREFIX + id);
}

function isGroupStorageKey(key) {
  return key === GIDX_KEY || key.startsWith(GRO_PREFIX);
}

/**
 * Read a group's rate limit. Both `rateWindow` (seconds) and `rateLimit`
 * (checks) must be positive for the limit to apply; otherwise the group is
 * unlimited. Returns {windowMs, limit} or null.
 */
function groupRateConfig(group) {
  if (!group) { return null; }
  const windowSec = Number(group.rateWindow) || 0;
  const limit = Number(group.rateLimit) || 0;
  if (windowSec <= 0 || limit <= 0) { return null; }
  return {windowMs: windowSec * 1000, limit};
}

// ---- settings -----------------------------------------------------------
async function getSettings() {
  const r = await browser.storage.sync.get(SETTINGS_KEY);
  return r[SETTINGS_KEY] || {};
}

async function saveSettings(settings) {
  await browser.storage.sync.set({[SETTINGS_KEY]: settings});
}

// ---- logs ---------------------------------------------------------------
async function getLogs() {
  const r = await browser.storage.local.get(LOGS_KEY);
  return Array.isArray(r[LOGS_KEY]) ? r[LOGS_KEY] : [];
}

async function setLogs(logs) {
  await browser.storage.local.set({[LOGS_KEY]: logs.slice(0, LOG_CAP)});
}

async function addLog(entry) {
  const logs = await getLogs();
  logs.unshift(newLog(entry));
  await setLogs(logs);
}

// XPathResult type constants (avoid relying on the globals).
const XPATH_FIRST_ORDERED_NODE = 9;
const XPATH_ORDERED_NODE_SNAPSHOT = 7;

/** Text of one element: textContent, plus `value` for form controls. */
function elementText(el) {
  let text = el.textContent || '';
  const tag = el.tagName;
  if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && el.value) {
    text += ' ' + el.value;
  }
  return text;
}

const SELECTOR_PREFIX_RE = /^(xpath:|css:)/;

/**
 * Selector encoding: `xpath:...` selects XPath, `css:...` (or no recognized
 * prefix) selects CSS. Returns {type, selector} with the prefix stripped.
 */
function parseSelector(raw) {
  const s = String(raw || '');
  if (s.startsWith('xpath:')) {
    return {type: 'xpath', selector: s.slice(6).trim()};
  }
  if (s.startsWith('css:')) {
    return {type: 'css', selector: s.slice(4).trim()};
  }
  return {type: 'css', selector: s};
}

/**
 * Resolve a monitor-like record's selector to its prefixed string form,
 * migrating legacy records that still carry a separate `selectorType` field.
 */
function resolveSelector(record) {
  const sel = String((record && record.selector) || '');
  if (record && record.selectorType === 'xpath' && sel && !SELECTOR_PREFIX_RE.test(sel)) {
    return 'xpath:' + sel;
  }
  return sel;
}

/**
 * Extract normalized text from a parsed HTML document. With
 * `selectorMode === 'all'` every match is collected and joined with ", ".
 */
function extractFromDocument(doc, selector, selectorMode) {
  const {type, selector: sel} = parseSelector(selector);
  const all = selectorMode === 'all';
  let els;
  try {
    if (type === 'xpath') {
      const r = doc.evaluate(
        sel,
        doc,
        null,
        all ? XPATH_ORDERED_NODE_SNAPSHOT : XPATH_FIRST_ORDERED_NODE,
        null,
      );
      els = [];
      if (all) {
        for (let i = 0; ; i += 1) {
          const n = r.snapshotItem(i);
          if (!n) { break; }
          els.push(n);
        }
      } else if (r.singleNodeValue) {
        els.push(r.singleNodeValue);
      }
    } else {
      els = all ? Array.from(doc.querySelectorAll(sel)) : [];
      if (!all) {
        const el = doc.querySelector(sel);
        els = el ? [el] : [];
      }
    }
  } catch (e) {
    return {found: false, error: 'Invalid selector: ' + e.message};
  }
  if (!els.length) { return {found: false}; }
  return {found: true, text: normalizeText(els.map(elementText).join(', '))};
}

// ---- pending element pick ------------------------------------------------
// Picker content script -> options page handoff via storage.session.
const PICK_KEY = 'wm.pendingPick';
const PICK_TTL_MS = 60000;

async function setPendingPick(pick) {
  await browser.storage.session.set({[PICK_KEY]: Object.assign({ts: Date.now()}, pick)});
}

async function getPendingPick() {
  const r = await browser.storage.session.get(PICK_KEY);
  const p = r[PICK_KEY];
  if (!p || Date.now() - (p.ts || 0) > PICK_TTL_MS) { return null; }
  return p;
}

async function clearPendingPick() {
  await browser.storage.session.remove(PICK_KEY);
}

async function injectPicker(tabId) {
  await browser.scripting.executeScript({
    target: {tabId},
    files: ['content/picker.js'],
  });
}

// ---- small utils --------------------------------------------------------
function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) { return crypto.randomUUID(); }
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

function normalizeMonitorActions(actions) {
  if (!Array.isArray(actions)) {
    return [{type: 'mark'}];
  }
  return actions
    .map((a) => (a && a.type) || a)
    .filter((x) => x === 'mark' || x === 'log')
    .map((type) => ({type}));
}

/** Migrate legacy `selectorType` records into the prefixed selector form. */
function migrateSelector(p) {
  const sel = String(p.selector || '');
  if (p.selectorType === 'xpath' && sel && !SELECTOR_PREFIX_RE.test(sel)) {
    return 'xpath:' + sel;
  }
  return sel;
}

/**
 * Single source of truth for monitor records: builds a complete, normalized
 * monitor from a partial preset. Used for new monitors, form defaults, and
 * import sanitizing so every path produces the same shape.
 */
function newMonitor(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  return {
    id: typeof p.id === 'string' && p.id ? p.id : uid(),
    name: String(p.name || ''),
    url: String(p.url || ''),
    mode: p.mode === 'dynamic' ? 'dynamic' : 'static',
    selectorMode: p.selectorMode === 'all' ? 'all' : 'first',
    selector: migrateSelector(p),
    interval: Math.max(30, parseInt(p.interval, 10) || 86400),
    intervalRandomDelay: Math.max(0, parseInt(p.intervalRandomDelay, 10) || 0),
    dynamicDelay: Math.max(0, parseInt(p.dynamicDelay, 10) || 0),
    actions: normalizeMonitorActions(p.actions),
    enabled: p.enabled !== false,
    groupId: String(p.groupId || ''),
    content: p.content ?? null,
    contentHash: p.contentHash ?? null,
    lastScanned: p.lastScanned ?? null,
    lastUpdated: p.lastUpdated ?? null,
    lastError: p.lastError ?? null,
    updated: !!p.updated,
    createdAt: Number(p.createdAt) || Date.now(),
  };
}

function isMonitorStorageKey(key) {
  return key === IDX_KEY || key === SETTINGS_KEY || key.startsWith(MON_PREFIX);
}

/**
 * Single source of truth for group records: builds a complete, normalized
 * group from a partial preset. `rateWindow`/`rateLimit` are kept only when
 * both are positive integers.
 */
function newGroup(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  const g = {
    id: typeof p.id === 'string' && p.id ? p.id : uid(),
    name: String(p.name || ''),
    parentId: String(p.parentId || ''),
    order: Number.isFinite(Number(p.order)) ? Number(p.order) : null,
    createdAt: Number(p.createdAt) || Date.now(),
  };
  const rateWindow = Math.floor(Number(p.rateWindow));
  const rateLimit = Math.floor(Number(p.rateLimit));
  if (rateWindow > 0 && rateLimit > 0) {
    g.rateWindow = rateWindow;
    g.rateLimit = rateLimit;
  }
  return g;
}

/**
 * Single source of truth for log entries: builds a complete, normalized log
 * record from a partial preset.
 */
function newLog(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  return {
    time: Number(p.time) || Date.now(),
    monitorId: String(p.monitorId || ''),
    name: String(p.name || ''),
    url: String(p.url || ''),
    mode: p.mode === 'dynamic' || p.mode === 'static' ? p.mode : '',
    content: String(p.content || ''),
    prev: String(p.prev || ''),
  };
}

// ---- i18n + formatting ---------------------------------------------------
function t(key, substitutions) {
  try {
    const s = browser.i18n.getMessage(key, substitutions);
    return s || key;
  } catch {
    return key;
  }
}

// Allow a leading `@@` for built-in messages (e.g. @@bidi_dir, @@extension_id).
const MSG_RE = /__MSG_([A-Za-z0-9_@]+)__/g;

function localizeMessage(text) {
  return text.replace(MSG_RE, (m, key) => {
    try {
      return browser.i18n.getMessage(key) || m;
    } catch {
      return m;
    }
  });
}

/** Replace __MSG_key__ placeholders in text nodes and attributes under root. */
function applyI18n(root) {
  const scope = root || document;
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) { textNodes.push(walker.currentNode); }
  for (const node of textNodes) {
    if (node.nodeValue.includes('__MSG_')) {
      node.nodeValue = localizeMessage(node.nodeValue);
    }
  }
  scope.querySelectorAll('*').forEach((el) => {
    for (const attr of el.attributes) {
      if (attr.value.includes('__MSG_')) {
        el.setAttribute(attr.name, localizeMessage(attr.value));
      }
    }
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

const i18n = {t, applyI18n, fmtTime};

const api = browser;

export {
  api,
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
  GRO_PREFIX,
  GIDX_KEY,
  getGroupIndex,
  getAllGroups,
  getGroup,
  putGroup,
  saveGroups,
  deleteGroup,
  isGroupStorageKey,
  groupRateConfig,
  getSettings,
  saveSettings,
  getLogs,
  setLogs,
  addLog,
  PICK_KEY,
  setPendingPick,
  getPendingPick,
  clearPendingPick,
  injectPicker,
  parseSelector,
  resolveSelector,
  extractFromDocument,
  uid,
  newMonitor,
  newGroup,
  newLog,
  cyrb53,
  normalizeText,
  snip,
  sleep,
  escapeHtml,
  actionTypes,
  isMonitorStorageKey,
  i18n,
};

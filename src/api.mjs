import {Cron} from './lib/croner.js';
import {JSONPath} from './lib/jsonpath-plus.js';

// ---- storage keys -------------------------------------------------------
// storage.local:
//   wm.settings                        -> arbitrary settings object
//   wm.m.<id>                          -> monitor record
//   wm.g.<id>                          -> group record
//   wm.l.<11-char time>.<13-char hash> -> log record
//   wm.trash                           -> soft-deleted monitor records
//   wm.exportSections                  -> which sections an export includes
const SETTINGS_KEY = 'wm.settings';
const EXPORT_SECTIONS_KEY = 'wm.exportSections';
const DEFAULT_EXPORT_SECTIONS = {settings: true, monitors: true, groups: true, logs: false, trash: false};
const MON_PREFIX = 'wm.m.';
const GRO_PREFIX = 'wm.g.';
const LOG_PREFIX = 'wm.l.';
const LOG_CAP = 2000;
const LOG_TIME_BIAS = 8.64e15;
const TRASH_KEY = 'wm.trash';
const TRASH_CAP = 1000;
const CONTENT_SNIPPET = 500;
const PREV_SNIPPET = 200;
const UNNAMED = '(unnamed)';
const AUTO_CLEAR_UPDATED = true;
const DYNAMIC_LOADER = 'tab';
const TOOLBAR_BEHAVIOR = 'monitors';
const FAVICON_PROVIDER = 'direct';
// Settings defaults are exactly the constants above; call sites may use
// either the named constant or DEFAULT_SETTINGS.<key>.
const DEFAULT_SETTINGS = {
  autoClearUpdated: AUTO_CLEAR_UPDATED,
  dynamicLoader: DYNAMIC_LOADER,
  toolbarBehavior: TOOLBAR_BEHAVIOR,
  faviconProvider: FAVICON_PROVIDER,
  contentLength: CONTENT_SNIPPET,
  prevLength: PREV_SNIPPET,
};

// ---- monitor store ------------------------------------------------------
async function getMonitorKeys() {
  const keys = await browser.storage.local.getKeys();
  return keys.filter((k) => k.startsWith(MON_PREFIX));
}

async function getAllMonitors() {
  const keys = await getMonitorKeys();
  if (!keys.length) { return []; }
  const data = await browser.storage.local.get(keys);
  return keys.map((k) => data[k]).filter(Boolean);
}

async function getMonitor(id) {
  const data = await browser.storage.local.get(MON_PREFIX + id);
  return data[MON_PREFIX + id] || null;
}

async function putMonitor(monitorOrList) {
  const list = Array.isArray(monitorOrList) ? monitorOrList : [monitorOrList];
  if (!list.length) { return; }
  const updates = {};
  for (const m of list) { updates[MON_PREFIX + m.id] = m; }
  await browser.storage.local.set(updates);
}

/**
 * Merge props into the stored monitor record; absent, deleted, or unrelated
 * fields are untouched (re-reads first to avoid clobbering concurrent writes).
 * @param {string} id
 * @param {object} props
 */
async function updateMonitor(id, props) {
  const monitor = await getMonitor(id);
  if (!monitor) { return; }
  await putMonitor(Object.assign(monitor, props));
}

/**
 * Bulk-write the whole monitor list (used by options page / import): every
 * passed record is written under its storage key and keys that vanished from
 * a pre-write key snapshot are removed, so concurrently created records stay.
 * @param {object[]} monitors
 * @returns {Promise<void>}
 */
async function saveMonitors(monitors) {
  const oldKeys = await getMonitorKeys();
  const updates = {};
  for (const m of monitors) { updates[MON_PREFIX + m.id] = m; }
  if (Object.keys(updates).length) { await browser.storage.local.set(updates); }
  const stale = oldKeys.filter((k) => !(k in updates));
  if (stale.length) { await browser.storage.local.remove(stale); }
}

async function deleteMonitor(id) {
  const monitor = await getMonitor(id);
  if (monitor) { await addToTrash(monitor); }
  await browser.storage.local.remove(MON_PREFIX + id);
}

// ---- scheduling ----------------------------------------------------------

// Cron evaluation is delegated to croner (vendored in src/lib/). Jobs are
// created paused — we only need pattern parsing and nextRun(), our own
// alarm/queue machinery does the actual scheduling. `mode: '5-or-6-parts'`
// accepts the familiar minute-hour-dom-month-dow format with an optional
// leading seconds field; `sloppyRanges` accepts the common `a/n` step
// syntax; local timezone and the standard dom/dow OR rule are croner
// defaults.
const CRON_OPTS = {paused: true, mode: '5-or-6-parts', sloppyRanges: true};

/**
 * Parse a cron expression into a paused croner job, or null when invalid.
 * @param {string} expr
 * @returns {Cron|null}
 */
function parseCron(expr) {
  try {
    return new Cron(String(expr || '').trim(), CRON_OPTS);
  } catch {
    return null;
  }
}

/**
 * First cron occurrence strictly after `start` (local time), or null when
 * the expression is invalid or never matches (e.g. Feb 30). Accepts a raw
 * expression or an already-parsed job from parseCron, so a caller that has
 * validated the expression can reuse it without re-parsing.
 * @param {string|Cron} cron - cron expression or a parsed (paused) job
 * @param {number} start
 * @returns {number|null}
 */
function nextCronTime(cron, start) {
  const job = typeof cron === 'string' ? parseCron(cron) : cron;
  return job?.nextRun(new Date(start))?.getTime() ?? null;
}

/**
 * The loose format for monitor.interval.
 * @typedef {number|monitorIntervalObject} monitorInterval
 */

/**
 * The canonical object format for monitor.interval, at least one property
 * should exist. Cron wins when both properties exist.
 * @typedef {Object} monitorIntervalObject
 * @property {number} [interval]
 * @property {string} [cron]
 */

/**
 * @typedef {{type: 'interval', value: number}|{type: 'cron', value: string}} intervalSpec
 */

/**
 * Parse monitorInterval and return an intervalSpec (or null when invalid).
 * @param {monitorInterval} spec
 * @returns {intervalSpec|null}
 */
function parseInterval(spec) {
  let value = spec?.cron;
  if (typeof value === 'string') {
    if (parseCron(value)) {
      return {type: 'cron', value};
    }
    return null;
  }

  const seconds = Number(spec?.interval ?? spec);
  if (Number.isFinite(seconds) && seconds > 0) {
    return {type: 'interval', value: seconds};
  }
  return null;
}

/**
 * Next check time (ms) for a monitor. Interval specs (`number` or
 * `{interval}`): `lastScanned + interval`. Cron specs (`{cron}`): the next
 * cron occurrence after `lastScanned`, giving catch-up-once semantics for
 * missed slots. Both add a deterministic per-cycle jitter derived from
 * `intervalRandomDelay` — a hash of id + lastScanned, so the offset is stable
 * across reconciles but changes each cycle, spreading checks without
 * blocking the queue on a sleep.
 * @param {object} monitor
 * @returns {number|null} timestamp, 0 when due immediately (never scanned),
 *   or null when unschedulable (disabled or invalid schedule spec)
 */
function getNextScanTime(monitor) {
  if (!monitor.enabled) { return null; }
  const spec = parseInterval(monitor.interval);
  let base;
  switch (spec?.type) {
    case 'cron': {
      if (!monitor.lastScanned) { return 0; } // never scanned → due immediately
      const job = parseCron(spec.value);
      base = nextCronTime(job, monitor.lastScanned);
      if (base == null) { return null; } // no occurrence within the search cap
      break;
    }
    case 'interval':
      if (!monitor.lastScanned) { return 0; } // never scanned → due immediately
      base = monitor.lastScanned + spec.value * 1000;
      break;
    default:
      return null; // missing or invalid schedule spec
  }
  const delay = Math.max(0, Number(monitor.intervalRandomDelay) || 0);
  if (!delay) { return base; }
  const jitter = cyrb53(monitor.id + ':' + monitor.lastScanned) % delay;
  return base + jitter * 1000;
}

// ---- group store ---------------------------------------------------------
async function getGroupKeys() {
  const keys = await browser.storage.local.getKeys();
  return keys.filter((k) => k.startsWith(GRO_PREFIX));
}

async function getAllGroups() {
  const keys = await getGroupKeys();
  if (!keys.length) { return []; }
  const data = await browser.storage.local.get(keys);
  return keys.map((k) => data[k]).filter(Boolean);
}

async function getGroup(id) {
  const data = await browser.storage.local.get(GRO_PREFIX + id);
  return data[GRO_PREFIX + id] || null;
}

async function putGroup(groupOrList) {
  const list = Array.isArray(groupOrList) ? groupOrList : [groupOrList];
  if (!list.length) { return; }
  const updates = {};
  for (const g of list) { updates[GRO_PREFIX + g.id] = g; }
  await browser.storage.local.set(updates);
}

/**
 * Bulk-write the whole group list (used by options page): every passed record
 * is written under its storage key and keys that vanished from a pre-write
 * key snapshot are removed, so concurrently created records stay.
 * @param {object[]} groups
 * @returns {Promise<void>}
 */
async function saveGroups(groups) {
  const oldKeys = await getGroupKeys();
  const updates = {};
  for (const g of groups) { updates[GRO_PREFIX + g.id] = g; }
  if (Object.keys(updates).length) { await browser.storage.local.set(updates); }
  const stale = oldKeys.filter((k) => !(k in updates));
  if (stale.length) { await browser.storage.local.remove(stale); }
}

async function deleteGroup(id) {
  await browser.storage.local.remove(GRO_PREFIX + id);
}

function isGroupStorageKey(key) {
  return key.startsWith(GRO_PREFIX);
}

/**
 * Read a group's rate limit. Both `rateWindow` (seconds) and `rateLimit`
 * (checks) must be positive for the limit to apply; otherwise the group is
 * unlimited.
 * @param {object} group
 * @returns {{windowMs: number, limit: number}|null}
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
  const r = await browser.storage.local.get(SETTINGS_KEY);
  return r[SETTINGS_KEY] || {};
}

async function saveSettings(settings) {
  await browser.storage.local.set({[SETTINGS_KEY]: settings});
}

/**
 * Which sections the options page ticks when exporting. Absent or unknown
 * stored members fall back to DEFAULT_EXPORT_SECTIONS.
 * @returns {Promise<Object<string, boolean>>} one boolean per default section
 */
async function getExportSections() {
  const r = await browser.storage.local.get(EXPORT_SECTIONS_KEY);
  const stored = r[EXPORT_SECTIONS_KEY] || {};
  const sections = {};
  for (const key in DEFAULT_EXPORT_SECTIONS) {
    sections[key] = stored[key] ?? DEFAULT_EXPORT_SECTIONS[key];
  }
  return sections;
}

/**
 * Remember the export section selection; keys outside the defaults are
 * dropped and every stored value becomes a boolean.
 * @param {Object<string, boolean>} sections
 */
async function saveExportSections(sections) {
  const stored = {};
  for (const key in DEFAULT_EXPORT_SECTIONS) { stored[key] = !!sections?.[key]; }
  await browser.storage.local.set({[EXPORT_SECTIONS_KEY]: stored});
}

/**
 * Build the import/export envelope for the given section switches; a section
 * that is off is left out entirely so an import leaves that store untouched.
 * @param {Object<string, boolean>} [sections]
 * @param {Object<string, Object>} [cached]
 * @returns {Promise<object>} envelope
 */
async function buildExportEnvelope(sections = DEFAULT_EXPORT_SECTIONS, cached = {}) {
  const data = {app: 'web-monitor', version: 1, exportedAt: new Date().toISOString()};
  if (sections.settings) { data.settings = cached.settings ?? await getSettings(); }
  if (sections.monitors) { data.monitors = cached.monitors ?? await getAllMonitors(); }
  if (sections.groups) { data.groups = cached.groups ?? await getAllGroups(); }
  if (sections.logs) { data.logs = cached.logs ?? await getLogs(); }
  if (sections.trash) { data.trash = cached.trash ?? await getTrash(); }
  return data;
}

/**
 * Whether this platform supports the dedicated dynamic loader window.
 * @returns {boolean}
 */
function supportsLoaderWindow() {
  return typeof browser.windows?.create === 'function';
}

/**
 * Whether this platform can open hidden tabs (`tabs.hide`).
 * @returns {boolean}
 */
function supportsHiddenTab() {
  return typeof browser.tabs?.hide === 'function';
}

/**
 * Resolve the effective dynamic loader mode on this platform.
 * @param {object} settings
 * @returns {'window'|'htab'|'tab'}
 */
function resolveDynamicLoader(settings) {
  const mode = settings.dynamicLoader ?? DYNAMIC_LOADER;
  return mode === 'window' && supportsLoaderWindow() ? 'window' :
    mode === 'htab' && supportsHiddenTab() ? 'htab' : 'tab';
}

function isMonitorStorageKey(key) {
  return key.startsWith(MON_PREFIX);
}

// ---- logs ---------------------------------------------------------------
// storage.local: wm.l.<11-char time>.<13-char hash> — one key per log entry.
// The time prefix is floored and biased by LOG_TIME_BIAS (the largest valid
// Date value) so even negative junk timestamps stay positive and keep sorting
// ascending; the hash tail is logUniqueKey(), so the same entry always maps
// to the same storage key — which lets saveLogs() overwrite entries per key
// and removeLog() delete a single entry. getLogs() hands back newest first,
// as the UI expects.
function isLogStorageKey(key) {
  return key.startsWith(LOG_PREFIX);
}

async function getLogKeys() {
  const keys = await browser.storage.local.getKeys();
  return keys.filter((k) => k.startsWith(LOG_PREFIX)).sort();
}

function logUniqueKey(entry) {
  const time = Math.floor(Number(entry?.time) || 0);
  // Object form on purpose: JSON.stringify drops undefined members, so an
  // identity field added in the future leaves old (field-less) entries hashing
  // the same.
  const identity = JSON.stringify({
    time,
    monitorId: entry?.monitorId,
    content: entry?.content,
    message: entry?.message || undefined,
  });
  const [a, b] = cyrb64(identity);
  return (BigInt(b) << 32n | BigInt(a)).toString(36).padStart(13, '0');
}

function logStorageKey(entry) {
  const time = Math.floor(Number(entry?.time) || 0) + LOG_TIME_BIAS;
  return LOG_PREFIX + time.toString(36).padStart(11, '0') + '.' + logUniqueKey(entry);
}

async function getLogs() {
  const keys = await getLogKeys();
  if (!keys.length) { return []; }
  const data = await browser.storage.local.get(keys);
  return keys.map((k) => data[k]).filter(Boolean).reverse();
}

/**
 * Bulk-write the whole log list (used by options page / import): every passed
 * entry is written under its storage key (overwriting the stored record, so
 * added or dropped props follow the input) and keys that vanished from a
 * pre-write key snapshot are removed, so concurrently added entries stay.
 * `logs` must be newest-first (as getLogs() returns it): the LOG_CAP trim
 * slices off the array tail, so the oldest entries must come last.
 * @param {object[]} logs
 * @returns {Promise<void>}
 */
async function saveLogs(logs) {
  const oldKeys = await getLogKeys();
  const updates = {};
  for (const entry of logs.slice(0, LOG_CAP)) { updates[logStorageKey(entry)] = entry; }
  if (Object.keys(updates).length) { await browser.storage.local.set(updates); }
  const stale = oldKeys.filter((k) => !(k in updates));
  if (stale.length) { await browser.storage.local.remove(stale); }
}

async function removeLog(entry) {
  await browser.storage.local.remove(logStorageKey(entry));
}

async function addLog(entry) {
  const log = newLog(entry);
  await browser.storage.local.set({[logStorageKey(log)]: log});
  const keys = await getLogKeys();
  if (keys.length > LOG_CAP) {
    await browser.storage.local.remove(keys.slice(0, keys.length - LOG_CAP));
  }
}

// ---- trash ---------------------------------------------------------------
// storage.local: wm.trash — soft-deleted monitor records (with `deletedAt`),
// newest first, capped at TRASH_CAP.

async function getTrash() {
  const r = await browser.storage.local.get(TRASH_KEY);
  return Array.isArray(r[TRASH_KEY]) ? r[TRASH_KEY] : [];
}

async function addToTrash(monitor) {
  const trash = await getTrash();
  trash.unshift(Object.assign({}, monitor, {deletedAt: Date.now()}));
  if (trash.length > TRASH_CAP) { trash.length = TRASH_CAP; }
  await browser.storage.local.set({[TRASH_KEY]: trash});
}

async function restoreMonitor(id) {
  const trash = await getTrash();
  const i = trash.findIndex((t) => t.id === id);
  if (i < 0) { return; }
  const record = Object.assign({}, trash[i]);
  delete record.deletedAt;
  trash.splice(i, 1);
  await browser.storage.local.set({[TRASH_KEY]: trash});
  await putMonitor(record);
}

async function purgeMonitor(id) {
  const trash = await getTrash();
  const next = trash.filter((t) => t.id !== id);
  if (next.length !== trash.length) {
    await browser.storage.local.set({[TRASH_KEY]: next});
  }
}

async function setTrash(trash) {
  await browser.storage.local.set({[TRASH_KEY]: trash.slice(0, TRASH_CAP)});
}

async function emptyTrash() {
  await browser.storage.local.set({[TRASH_KEY]: []});
}

/**
 * A field descriptor inside a monitor selector object.
 * @typedef {Object} monitorSelectorField
 * @property {string} type "property", "attribute"; unknown (incl. missing)
 *   values read the default text property
 * @property {string} value
 */

/**
 * The loose format for monitor.selector.
 * @typedef {string|monitorSelectorObject} monitorSelector
 */

/**
 * The canonical object format for monitor.selector.
 * @typedef {Object} monitorSelectorObject
 * @property {string} [type="css"] "css", "xpath", "json", "text"; unknown
 *   values behave as css
 * @property {string} [expr]
 * @property {string} [query="first"] "first", "last", "all"; unknown values
 *   behave as first
 * @property {monitorSelectorField} [field] missing, non-object, or
 *   unknown-type values read the default text property (innerText for a
 *   text/html document, textContent otherwise)
 * @property {string} [join=", "]
 * @property {boolean} [normalize=true]
 */

/**
 * Normalize a monitorSelector to the monitorSelectorObject shape: a string is
 * a bare CSS expression; an object is passed through (field/join/normalize
 * are import-only fields the options UI does not edit).
 * @param {monitorSelector} raw
 * @returns {monitorSelectorObject}
 */
function parseSelector(raw) {
  if (typeof raw === 'string') {
    return {expr: raw};
  }
  if (!(raw && typeof raw === 'object')) {
    return {expr: ''};
  }
  return raw;
}

/**
 * @typedef {Object} extractResult
 * @property {boolean} found
 * @property {string} [text]
 * @property {string} [error]
 */

/**
 * Extract text from a fetched body according to a monitorSelectorObject,
 * routed by selector type: "text" takes the whole body, "json" parses the
 * body and evaluates the JSONPath, otherwise the body is parsed as a
 * document (Chromium service worker delegates to an offscreen document).
 * @param {string} text
 * @param {string} mime
 * @param {monitorSelectorObject} selector
 * @returns {extractResult|Promise<extractResult>}
 */
function extractFromSource(text, mime, selector) {
  const {type = 'css'} = selector;
  if (type === 'text') {
    return extractFromText(text, selector);
  } else if (type === 'json') {
    return extractFromJsonSource(text, selector);
  } else if (!['text/html', 'application/xhtml+xml', 'text/xml', 'application/xml', 'image/svg+xml'].includes(mime)) {
    // treat everything else (including +xml) as XML
    mime = 'text/xml';
  }
  if (typeof DOMParser === 'undefined') {
    // Chromium service worker has no DOM — parse in an offscreen document.
    return parseDocOffscreen(text, mime, selector);
  }
  return extractFromDocumentSource(text, mime, selector);
}

async function parseDocOffscreen(text, mime, selector) {
  const offscreen = browser.offscreen;
  if (!offscreen) { throw new Error('offscreen API unavailable'); }
  if (!(await offscreen.hasDocument())) {
    await offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: 'Parse fetched document for static-mode monitors (DOMParser is unavailable in the service worker).',
    });
  }
  const r = await browser.runtime.sendMessage({
    type: 'wm:parseDoc',
    text,
    mime,
    selector,
  });
  if (!r) { throw new Error('offscreen parse failed'); }
  return r;
}

/**
 * Parse a document source and extract text; a non-text/html parse that
 * yields a parsererror element is reported as a not well-formed XML document.
 * @param {string} text
 * @param {string} mime
 * @param {monitorSelectorObject} selector
 * @returns {extractResult}
 */
function extractFromDocumentSource(text, mime, selector) {
  const doc = new DOMParser().parseFromString(text, mime);
  if (mime !== 'text/html' && doc.querySelector('parsererror')) {
    return {found: false, error: 'XML document not well-formed'};
  }
  return extractFromDocument(doc, selector);
}

/**
 * Extract text from a document according to a monitorSelectorObject,
 * normalizing whitespace unless the selector sets `normalize: false`.
 * @param {Document} doc
 * @param {monitorSelectorObject} selector
 * @returns {extractResult}
 */
function extractFromDocument(doc, selector) {
  const {
    type = 'css',
    expr,
    query = 'first',
    field,
    normalize = true,
    join = ', ',
  } = selector;
  try {
    let result;
    switch (type) {
      case 'css':
      default: {
        switch (query) {
          case 'first':
          default: {
            result = doc.querySelector(expr);
            break;
          }
          case 'last': {
            result = Array.prototype.slice.call(doc.querySelectorAll(expr), -1);
            break;
          }
          case 'all': {
            result = Array.from(doc.querySelectorAll(expr));
            break;
          }
        }
        break;
      }
      case 'xpath': {
        // 5 === ORDERED_NODE_ITERATOR_TYPE
        const r = doc.evaluate(expr, doc, null, 5, null);
        switch (query) {
          case 'first':
          default: {
            result = r.iterateNext();
            break;
          }
          case 'last': {
            let node;
            while ((node = r.iterateNext())) {
              result = node;
            }
            break;
          }
          case 'all': {
            result = [];
            let node;
            while ((node = r.iterateNext())) {
              result.push(node);
            }
            break;
          }
        }
        break;
      }
      case 'json':
      case 'text': {
        throw new Error('bad selector type for a document: ' + type);
      }
    }
    if (!Array.isArray(result)) { result = result ? [result] : []; }
    if (!result.length) { return {found: false}; }
    const {type: fType, value: fValue} = field || {};
    const values = result.map((elem) => {
      let value;
      switch (fType) {
        case 'property':
          value = elem[fValue ?? (doc.contentType === 'text/html' ? 'innerText' : 'textContent')];
          break;
        case 'attribute':
          value = elem.getAttribute(fValue);
          break;
        default:
          value = elem[doc.contentType === 'text/html' ? 'innerText' : 'textContent'];
          break;
      }
      value = String(value ?? '');
      if (normalize) { value = normalizeText(value); }
      return value;
    });
    const text = values.join(join);
    return {found: true, text};
  } catch (e) {
    return {found: false, error: 'Invalid selector: ' + e.message};
  }
}

/**
 * Parse a JSON source body, then evaluate the selector's JSONPath on it.
 * @param {string} text
 * @param {monitorSelectorObject} selector
 * @returns {extractResult}
 */
function extractFromJsonSource(text, selector) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return {found: false, error: 'Invalid JSON: ' + e.message};
  }
  return extractFromJson(data, selector);
}

/**
 * Evaluate the selector's JSONPath on parsed JSON data.
 * @param {unknown} data
 * @param {monitorSelectorObject} selector
 * @returns {extractResult}
 */
function extractFromJson(data, selector) {
  const {
    type = 'css',
    expr,
    query = 'first',
    normalize = true,
    join = ', ',
  } = selector;
  try {
    if (type !== 'json') {
      throw new Error('selector type must be "json"');
    }
    let results;
    try {
      results = JSONPath({
        path: expr.startsWith('$') ? expr : '$.' + expr,
        json: data,
        wrap: true,
      });
    } catch (e) {
      throw new Error('Invalid JSONPath: ' + e.message, {cause: e});
    }
    switch (query) {
      case 'first':
      default: {
        results = results.slice(0, 1);
        break;
      }
      case 'last': {
        results = results.slice(-1);
        break;
      }
      case 'all': {
        break;
      }
    }
    if (!results.length) { return {found: false}; }
    const values = results.map((value) => {
      value = String(value ?? '');
      if (normalize) { value = normalizeText(value); }
      return value;
    });
    const text = values.join(join);
    return {found: true, text};
  } catch (e) {
    return {found: false, error: 'Invalid selector: ' + e.message};
  }
}

/**
 * Take the whole source text as the extraction result, normalized unless
 * the selector sets `normalize: false`.
 * @param {string} text
 * @param {monitorSelectorObject} selector
 * @returns {extractResult}
 */
function extractFromText(text, selector) {
  const {
    type = 'css',
    normalize = true,
  } = selector;
  try {
    if (type !== 'text') {
      throw new Error('selector type must be "text"');
    }
    if (normalize) { text = normalizeText(text); }
    return {found: true, text};
  } catch (e) {
    return {found: false, error: 'Invalid selector: ' + e.message};
  }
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

// ---- pending monitor edit --------------------------------------------------
// Popup -> options page handoff via storage.session.
const EDIT_KEY = 'wm.pendingEdit';
const EDIT_TTL_MS = 60000;

async function setPendingEdit(id) {
  await browser.storage.session.set({[EDIT_KEY]: {id: String(id || ''), ts: Date.now()}});
}

async function getPendingEdit() {
  const r = await browser.storage.session.get(EDIT_KEY);
  const p = r[EDIT_KEY];
  if (!p || !p.id || Date.now() - (p.ts || 0) > EDIT_TTL_MS) { return null; }
  return p.id;
}

async function clearPendingEdit() {
  await browser.storage.session.remove(EDIT_KEY);
}

async function injectPicker(tabId) {
  await browser.scripting.executeScript({
    target: {tabId},
    files: ['content/picker.js'],
  });
}

// ---- small utils --------------------------------------------------------
function uid() {
  if (globalThis.crypto?.randomUUID) { return crypto.randomUUID(); }
  return 'wm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/**
 * cyrb string hash -> mixed 64-bit state as uint32 halves [h1, h2].
 * @param {string} str
 * @param {number} [seed]
 * @returns {number[]}
 */
function cyrb64(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0];
}

/**
 * cyrb string hash -> 53-bit integer (the original cyrb53 output).
 * @param {string} str
 * @param {number} [seed]
 * @returns {number}
 */
function cyrb53(str, seed = 0) {
  const [a, b] = cyrb64(str, seed);
  return 4294967296 * (2097151 & b) + a;
}

/**
 * cyrb string hash -> 64-bit hex string (two 32-bit halves, 16 chars).
 * @param {string} str
 * @param {number} [seed]
 * @returns {string}
 */
function cyrb64s(str, seed = 0) {
  const [a, b] = cyrb64(str, seed);
  return b.toString(16).padStart(8, '0') + a.toString(16).padStart(8, '0');
}

function normalizeText(s) {
  return (s || '').replace(/\s+/g, ' ').trim();
}

function snip(s, max = CONTENT_SNIPPET) {
  const t = normalizeText(s);
  return t.length > max ? t.slice(0, max) + '…' : t;
}

/**
 * Stored-content snippet length from settings, falling back to the default.
 * @param {object} settings
 * @param {string} key
 * @param {number} fallback
 * @returns {number}
 */
function snipLength(settings, key = 'contentLength', fallback = CONTENT_SNIPPET) {
  const n = Math.floor(Number(settings && settings[key]));
  return n > 0 ? n : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function debounce(fn, {timeout = 300} = {}) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, timeout);
  };
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function $(id) {
  return document.getElementById(id);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text != null) { node.textContent = text; }
  return node;
}

/**
 * Unstyled relative-time <time> node; the absolute local time is attached
 * as datetime/title only for finite timestamps. Wrap in a styled element
 * when presentation classes are needed.
 * @param {number} ts
 * @returns {HTMLTimeElement}
 */
function timeNode(ts) {
  const time = el('time', '', fmtTime(ts));
  if (Number.isFinite(ts)) {
    const abs = fmtLocalTs(ts);
    time.dateTime = abs;
    time.title = abs;
  }
  return time;
}

function isHttp(url) {
  return /^https?:\/\//i.test(url || '');
}

// ---- favicon ---------------------------------------------------------------
// Favicons are never stored: each <img> points at the site's /favicon.ico
// derived from the monitor URL, and falls back to the packaged globe icon
// (icons/favicon-fallback.svg, shipped inside the extension).

const FAVICON_FALLBACK = browser.runtime.getURL('icons/favicon-fallback.svg');

function faviconProviderUrl(provider, url) {
  if (!isHttp(url)) { return ''; }
  let u;
  try {
    u = new URL(url);
  } catch {
    return '';
  }
  switch (provider) {
    case 'google':
      return 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(u.hostname) + '&sz=32';
    case 'duckduckgo':
      return 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(u.hostname) + '.ico';
    case 'none':
      return '';
    case 'direct':
    default:
      u.pathname = '/favicon.ico';
      u.search = '';
      u.hash = '';
      return u.href;
  }
}

function faviconFallback(e) {
  e.target.src = FAVICON_FALLBACK;
}

function faviconImg(url, className, provider) {
  if (!isHttp(url)) { return null; }
  const img = el('img', className || 'favicon');
  img.alt = '';
  const src = faviconProviderUrl(provider, url);
  if (src) {
    img.loading = 'lazy';
    img.src = src;
    img.addEventListener('error', faviconFallback, {once: true});
  } else {
    img.src = FAVICON_FALLBACK;
  }
  return img;
}

// ---- record factories ----------------------------------------------------
/**
 * Single source of truth for monitor records: builds a complete record from
 * a partial preset by filling defaults (`value ?? default`) — provided values
 * pass through untouched (form validation guarantees sane input; unusual
 * imported values are kept as-is). Secondary fields default to `undefined`
 * so they are omitted from exported JSON; all consumers treat them as
 * absent/zero via `||`/`??`/truthiness. `id` is the exception: it is the
 * storage key, so it is stringified with a uid fallback.
 * @param {object} [preset]
 * @returns {object} monitor record
 */
function newMonitor(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  return {
    id: String(p.id || '') || uid(),
    name: p.name ?? '',
    url: p.url ?? '',
    mode: p.mode ?? 'static',
    selector: p.selector ?? '',
    interval: p.interval ?? 86400,
    intervalRandomDelay: p.intervalRandomDelay ?? undefined,
    dynamicDelay: p.dynamicDelay ?? undefined,
    dynamicReadTimeout: p.dynamicReadTimeout ?? undefined,
    actions: p.actions ?? [{type: 'mark'}],
    enabled: p.enabled ?? true,
    groupId: p.groupId ?? undefined,
    content: p.content ?? undefined,
    contentHash: p.contentHash ?? undefined,
    lastScanned: p.lastScanned ?? undefined,
    lastUpdated: p.lastUpdated ?? undefined,
    lastError: p.lastError ?? undefined,
    updated: p.updated ?? undefined,
    createdAt: p.createdAt ?? Date.now(),
  };
}

/**
 * Single source of truth for group records: same `value ?? default` policy
 * as `newMonitor` — provided values pass through, missing ones get defaults
 * (`order`/`rateWindow`/`rateLimit` default undefined = absent; consumers
 * treat them via `== null`/`Number() || 0`).
 * @param {object} [preset]
 * @returns {object} group record
 */
function newGroup(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  return {
    id: String(p.id || '') || uid(),
    name: p.name ?? '',
    parentId: p.parentId ?? '',
    order: p.order ?? undefined,
    rateWindow: p.rateWindow ?? undefined,
    rateLimit: p.rateLimit ?? undefined,
    createdAt: p.createdAt ?? Date.now(),
  };
}

/**
 * Single source of truth for log entries: same `value ?? default` policy as
 * `newMonitor`/`newGroup` — provided values pass through untouched.
 * @param {object} [preset]
 * @returns {object} log entry
 */
function newLog(preset) {
  const p = preset && typeof preset === 'object' ? preset : {};
  return {
    time: p.time ?? Date.now(),
    monitorId: p.monitorId ?? '',
    name: p.name ?? '',
    url: p.url ?? '',
    content: p.content ?? '',
    prev: p.prev ?? undefined,
    message: p.message ?? undefined,
  };
}

// ---- import sanitizers ---------------------------------------------------
/**
 * Validate a raw imported monitor entry: must be an object whose normalized
 * record has a non-empty name, url and selector, an http(s) url, and a
 * positive interval.
 * @param {*} raw
 * @returns {object|null} monitor record, or null if unusable
 */
function sanitizeMonitor(raw) {
  if (!raw || typeof raw !== 'object') { return null; }
  const m = newMonitor(raw);
  if (!m.name || !m.url || !m.selector || !parseInterval(m.interval)) { return null; }
  if (!isHttp(m.url)) { return null; }
  return m;
}

/**
 * Validate a raw imported group entry: must be an object with a non-empty name.
 * @param {*} raw
 * @returns {object|null} group record, or null if unusable
 */
function sanitizeGroup(raw) {
  if (!raw || typeof raw !== 'object') { return null; }
  const g = newGroup(raw);
  if (!g.name) { return null; }
  return g;
}

/**
 * Validate a raw imported log entry: must be an object with a numeric time.
 * @param {*} raw
 * @returns {object|null} log entry, or null if unusable
 */
function sanitizeLog(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.time)) { return null; }
  return newLog(raw);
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

/**
 * Replace __MSG_key__ placeholders in text nodes and attributes under root.
 * @param {Document|Element} [root]
 */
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

/**
 * Relative time string for a timestamp (ms).
 * @param {number} ts
 * @returns {string}
 */
function fmtTime(ts) {
  if (!Number.isFinite(ts)) { return t('never'); }
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) { return t('relJustNow'); }
  if (diff < 60 * 60 * 1000) { return t('relMinAgo', [String(Math.floor(diff / 60000))]); }
  if (diff < 24 * 60 * 60 * 1000) { return t('relHourAgo', [String(Math.floor(diff / 3600000))]); }
  if (diff < 7 * 24 * 60 * 60 * 1000) { return t('relDayAgo', [String(Math.floor(diff / 86400000))]); }
  return fmtLocalTs(ts);
}

/**
 * Format a timestamp as a local-time 'YYYY-MM-DD HH:MM:SS' string.
 * @param {Date|number} when
 * @returns {string}
 */
function fmtLocalTs(when) {
  const d = when instanceof Date ? when : new Date(when);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const i18n = {t, apply: applyI18n, fmtTime, fmtLocalTs};

export {
  SETTINGS_KEY,
  DEFAULT_SETTINGS,
  EXPORT_SECTIONS_KEY,
  DEFAULT_EXPORT_SECTIONS,
  MON_PREFIX,
  GRO_PREFIX,
  LOG_PREFIX,
  LOG_CAP,
  TRASH_KEY,
  CONTENT_SNIPPET,
  PREV_SNIPPET,
  UNNAMED,
  AUTO_CLEAR_UPDATED,
  DYNAMIC_LOADER,
  TOOLBAR_BEHAVIOR,
  FAVICON_PROVIDER,
  getMonitorKeys,
  getAllMonitors,
  getMonitor,
  putMonitor,
  updateMonitor,
  saveMonitors,
  deleteMonitor,
  parseCron,
  nextCronTime,
  parseInterval,
  getNextScanTime,
  getGroupKeys,
  getAllGroups,
  getGroup,
  putGroup,
  saveGroups,
  deleteGroup,
  isGroupStorageKey,
  groupRateConfig,
  getSettings,
  saveSettings,
  getExportSections,
  saveExportSections,
  buildExportEnvelope,
  supportsLoaderWindow,
  supportsHiddenTab,
  resolveDynamicLoader,
  getLogKeys,
  logUniqueKey,
  logStorageKey,
  getLogs,
  saveLogs,
  removeLog,
  addLog,
  getTrash,
  setTrash,
  restoreMonitor,
  purgeMonitor,
  emptyTrash,
  PICK_KEY,
  setPendingPick,
  getPendingPick,
  clearPendingPick,
  EDIT_KEY,
  setPendingEdit,
  getPendingEdit,
  clearPendingEdit,
  injectPicker,
  parseSelector,
  extractFromSource,
  extractFromDocumentSource,
  extractFromDocument,
  extractFromJson,
  FAVICON_FALLBACK,
  faviconProviderUrl,
  faviconImg,
  isHttp,
  uid,
  newMonitor,
  newGroup,
  newLog,
  sanitizeMonitor,
  sanitizeGroup,
  sanitizeLog,
  cyrb53,
  cyrb64,
  cyrb64s,
  normalizeText,
  snip,
  snipLength,
  sleep,
  debounce,
  escapeHtml,
  $,
  el,
  timeNode,
  isMonitorStorageKey,
  isLogStorageKey,
  i18n,
};

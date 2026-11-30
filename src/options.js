import * as WM from './api.mjs';

document.addEventListener('DOMContentLoaded', init);

let monitors = [];
let logs = [];
let editingId = null;
let pendingImport = null;
let sortValue = 'default';

function $(id) {
  return document.getElementById(id);
}

function t(key, subs) {
  return WM.i18n.t(key, subs);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined && text !== null) { node.textContent = text; }
  return node;
}

async function init() {
  WM.i18n.applyI18n();
  bindEvents();
  populateSortSelect();
  await reload();
  WM.api.storage.onChanged.addListener(onStorageChanged);
  await consumePendingPick();
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });
  $('addBtn').addEventListener('click', () => openEditor(null));
  $('sortMonitors').addEventListener('change', (e) => {
    sortValue = e.target.value;
    renderMonitors();
  });
  $('cancelBtn').addEventListener('click', closeEditor);
  $('editor').addEventListener('submit', (e) => {
    e.preventDefault();
    saveMonitor().catch((err) => showFormError(err.message));
  });
  $('fMode').addEventListener('change', updateModeUI);
  $('testBtn').addEventListener('click', runTest);
  $('checkNowBtn').addEventListener('click', runCheckNow);
  $('applySettingsBtn').addEventListener('click', toggleApplyRow);
  $('applyFrom').addEventListener('change', () => {
    applySettingsFromMonitor();
    $('applyRow').hidden = true;
    $('applyFrom').value = '';
  });
  $('pickedXPath').addEventListener('click', usePickedXPath);

  $('exportLogsBtn').addEventListener('click', exportLogs);
  $('clearLogsBtn').addEventListener('click', clearLogs);
  $('logFilter').addEventListener('change', renderLogs);

  $('exportBtn').addEventListener('click', exportSettings);
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', onImportFile);
  $('doImportBtn').addEventListener('click', doImport);
  $('resetBtn').addEventListener('click', resetAll);
}

function activateTab(id) {
  document.querySelectorAll('.tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === id);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.hidden = p.id !== id;
  });
}

async function reload() {
  monitors = await WM.getAllMonitors();
  logs = await WM.getLogs();
  renderMonitors();
  populateLogFilter();
  renderLogs();
}

function onStorageChanged(changes, area) {
  if (area === 'sync' && Object.keys(changes).some((k) => WM.isMonitorStorageKey(k))) {
    reload();
  } else if (area === 'local' && changes[WM.LOGS_KEY]) {
    WM.getLogs().then((l) => {
      logs = l;
      renderLogs();
    });
  } else if (area === 'session' && changes[WM.PICK_KEY]) {
    consumePendingPick();
  }
}

// ---------------------------------------------------------------------------
// Monitor list
// ---------------------------------------------------------------------------

const SORT_LABELS = {
  name: 'sortName',
  url: 'sortUrl',
  lastUpdated: 'lastUpdated',
  lastScanned: 'lastScanned',
};

function populateSortSelect() {
  const sel = $('sortMonitors');
  sel.textContent = '';
  const dirs = {name: ['asc', 'desc'], url: ['asc', 'desc'], lastUpdated: ['desc', 'asc'], lastScanned: ['desc', 'asc']};
  const addOption = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  };
  addOption('default', t('sortDefault'));
  for (const key of ['name', 'url', 'lastUpdated', 'lastScanned']) {
    for (const dir of dirs[key]) {
      addOption(
        key + ':' + dir,
        t('sortOptionFmt', [t(SORT_LABELS[key]), t(dir === 'asc' ? 'sortAsc' : 'sortDesc')]),
      );
    }
  }
}

function compareMonitors(a, b) {
  const [key, dir] = sortValue.split(':');
  let c;
  switch (key) {
    case 'name': c = (a.name || '').localeCompare(b.name || ''); break;
    case 'url': c = (a.url || '').localeCompare(b.url || ''); break;
    case 'lastUpdated': c = (a.lastUpdated || 0) - (b.lastUpdated || 0); break;
    case 'lastScanned': c = (a.lastScanned || 0) - (b.lastScanned || 0); break;
    default: return 0;
  }
  return dir === 'desc' ? -c : c;
}

function renderMonitors() {
  const list = $('monitorList');
  list.textContent = '';
  const sorted = sortValue === 'default' ? monitors : monitors.slice().sort(compareMonitors);
  for (const m of sorted) { list.appendChild(renderMonitor(m)); }
  $('emptyHint').hidden = monitors.length > 0;
}

function renderMonitor(m) {
  const card = el('article', 'monitor');

  const head = el('div', 'm-head');
  const left = el('div', 'm-title-row');

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = !!m.enabled;
  cb.title = t('fEnabled');
  cb.addEventListener('change', () => {
    m.enabled = cb.checked;
    WM.putMonitor(m);
  });

  const name = el('span', 'm-name' + (m.updated ? ' updated' : ''), m.name || '(unnamed)');
  if (m.updated) { name.title = t('updatedTitle'); }

  const modeBadge = el('span', 'badge mode-' + m.mode, m.mode);
  left.append(cb, name, modeBadge);
  if (m.updated) {
    const dot = el('span', 'updated-dot', '●');
    dot.title = t('updatedTitle');
    left.appendChild(dot);
  }

  const actions = el('div', 'm-actions');
  const checkBtn = el('button', 'btn small', t('checkNow'));
  checkBtn.type = 'button';
  checkBtn.addEventListener('click', () => {
    WM.api.runtime.sendMessage({type: 'wm:checkNow', id: m.id}).catch(() => {});
  });
  actions.appendChild(checkBtn);

  const editBtn = el('button', 'btn small', t('editMonitor'));
  editBtn.type = 'button';
  editBtn.addEventListener('click', () => openEditor(m));
  actions.appendChild(editBtn);

  const delBtn = el('button', 'btn small danger', t('delete'));
  delBtn.type = 'button';
  delBtn.addEventListener('click', async () => {
    if (!window.confirm(t('confirmDelete'))) { return; }
    await WM.deleteMonitor(m.id);
    await reload();
  });
  actions.appendChild(delBtn);

  head.append(left, actions);
  card.appendChild(head);

  card.appendChild(el('div', 'm-url muted', m.url));
  card.appendChild(el('div', 'm-content', m.content || '—'));

  const meta = el('div', 'm-meta muted');
  meta.textContent =
    t('lastScanned') + ': ' + WM.i18n.fmtTime(m.lastScanned) +
    ' · ' + t('lastUpdated') + ': ' + WM.i18n.fmtTime(m.lastUpdated) +
    ' · ' + (m.interval || 86400) + 's';
  meta.title = [
    m.lastScanned ? t('lastScanned') + ': ' + new Date(m.lastScanned).toLocaleString() : '',
    m.lastUpdated ? t('lastUpdated') + ': ' + new Date(m.lastUpdated).toLocaleString() : '',
  ].filter(Boolean).join(' · ');
  card.appendChild(meta);

  if (m.lastError) {
    card.appendChild(el('div', 'm-error', t('errorLabel') + ': ' + m.lastError));
  }

  card.addEventListener('click', (e) => {
    if (e.target.closest('button, input')) { return; }
    openMonitorPage(m);
  });

  return card;
}

function openMonitorPage(m) {
  if (m.updated) {
    m.updated = false;
    WM.putMonitor(m);
  }
  WM.api.tabs.create({url: m.url}).catch(() => {});
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

function openEditor(monitor) {
  editingId = monitor ? monitor.id : null;
  $('editorTitle').textContent = t(monitor ? 'editMonitor' : 'addMonitor');
  $('editor').hidden = false;
  $('formError').hidden = true;
  hideTestResult();

  $('fName').value = monitor ? monitor.name || '' : '';
  $('fUrl').value = monitor ? monitor.url || '' : '';
  $('fMode').value = monitor && monitor.mode === 'dynamic' ? 'dynamic' : 'static';
  $('fSelType').value = monitor && monitor.selectorType === 'xpath' ? 'xpath' : 'css';
  $('fSelector').value = monitor ? monitor.selector || '' : '';
  $('fInterval').value = monitor ? monitor.interval || 86400 : 86400;
  $('fIntervalRandom').value = monitor ? monitor.intervalRandomDelay || 0 : 0;
  $('fDynamicDelay').value = monitor ? monitor.dynamicDelay || 5 : 5;
  const acts = WM.actionTypes(monitor || {});
  $('actMark').checked = acts.includes('mark');
  $('actLog').checked = acts.includes('log');
  $('fUpdated').checked = monitor ? !!monitor.updated : false;
  $('fEnabled').checked = monitor ? !!monitor.enabled : true;
  $('checkNowBtn').hidden = !monitor;
  $('pickedXPath').hidden = true;
  $('pickedXPath').textContent = '';
  $('pickedXPath').dataset.xpath = '';
  $('applyRow').hidden = true;
  populateApplyFrom();

  updateModeUI();
  $('fName').focus();
}

function populateApplyFrom() {
  const sel = $('applyFrom');
  sel.textContent = '';
  const ph = document.createElement('option');
  ph.value = '';
  ph.textContent = t('applyFromPlaceholder');
  ph.disabled = true;
  ph.selected = true;
  sel.appendChild(ph);
  for (const m of monitors) {
    if (editingId && m.id === editingId) { continue; }
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = (m.name || '(unnamed)') + ' — ' + m.url;
    sel.appendChild(opt);
  }
}

function toggleApplyRow() {
  const row = $('applyRow');
  row.hidden = !row.hidden;
  if (!row.hidden) { populateApplyFrom(); }
}

function applySettingsFromMonitor() {
  const src = monitors.find((m) => m.id === $('applyFrom').value);
  if (!src) { return; }
  $('fMode').value = src.mode === 'dynamic' ? 'dynamic' : 'static';
  $('fSelType').value = src.selectorType === 'xpath' ? 'xpath' : 'css';
  $('fSelector').value = src.selector || '';
  $('fInterval').value = src.interval || 86400;
  $('fIntervalRandom').value = src.intervalRandomDelay || 0;
  $('fDynamicDelay').value = src.dynamicDelay || 5;
  const acts = WM.actionTypes(src);
  $('actMark').checked = acts.includes('mark');
  $('actLog').checked = acts.includes('log');
  $('fEnabled').checked = !!src.enabled;
  hideTestResult();
  updateModeUI();
}

function closeEditor() {
  $('editor').hidden = true;
  editingId = null;
}

function updateModeUI() {
  const isDynamic = $('fMode').value === 'dynamic';
  $('dynamicDelayRow').hidden = !isDynamic;
  $('modeHint').textContent = t(isDynamic ? 'modeDynamicHint' : 'modeStaticHint');
}

function collectForm() {
  const name = $('fName').value.trim();
  const url = $('fUrl').value.trim();
  const selector = $('fSelector').value.trim();
  if (!name) { throw new Error(t('fName')); }
  if (!selector) { throw new Error(t('fSelector')); }
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new Error(t('fUrl'), {cause: e});
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(t('fUrl'));
  }
  const interval = parseInt($('fInterval').value, 10);
  if (!Number.isFinite(interval) || interval < 30) { throw new Error(t('fInterval')); }
  const randomDelay = Math.max(0, parseInt($('fIntervalRandom').value, 10) || 0);
  const dynamicDelay = Math.max(0, parseInt($('fDynamicDelay').value, 10) || 0);

  const actions = [];
  if ($('actMark').checked) { actions.push({type: 'mark'}); }
  if ($('actLog').checked) { actions.push({type: 'log'}); }

  return {
    name,
    url,
    mode: $('fMode').value === 'dynamic' ? 'dynamic' : 'static',
    selectorType: $('fSelType').value === 'xpath' ? 'xpath' : 'css',
    selector,
    interval,
    intervalRandomDelay: randomDelay,
    dynamicDelay,
    actions,
    updated: $('fUpdated').checked,
    enabled: $('fEnabled').checked,
  };
}

function showFormError(msg) {
  $('formError').textContent = msg;
  $('formError').hidden = false;
}

async function saveMonitor() {
  $('formError').hidden = true;
  const data = collectForm();

  let monitor;
  if (editingId) {
    monitor = (await WM.getMonitor(editingId)) || {};
    Object.assign(monitor, data);
  } else {
    monitor = Object.assign(
      {
        id: WM.newMonitorId(),
        content: '',
        contentHash: '',
        hasBaseline: false,
        lastScanned: 0,
        lastUpdated: 0,
        lastError: '',
        updated: false,
        createdAt: Date.now(),
      },
      data,
    );
  }

  const list = monitors.some((m) => m.id === monitor.id)
    ? monitors.map((m) => (m.id === monitor.id ? monitor : m))
    : monitors.concat([monitor]);
  await WM.saveMonitors(list);
  closeEditor();
  await reload();
}

function hideTestResult() {
  $('testResult').hidden = true;
  $('testResult').textContent = '';
}

async function runTest() {
  hideTestResult();
  let data;
  try {
    data = collectForm();
  } catch (e) {
    showFormError(e.message);
    return;
  }
  const box = $('testResult');
  box.hidden = false;
  box.className = 'test-result';
  box.textContent = '…';
  let resp;
  try {
    resp = await WM.api.runtime.sendMessage({
      type: 'wm:test',
      monitor: Object.assign({id: editingId}, data),
    });
  } catch (e) {
    resp = {ok: false, error: String((e && e.message) || e)};
  }
  box.textContent = '';
  if (!resp || !resp.ok) {
    box.classList.add('error');
    box.textContent = t('testError') + ': ' + ((resp && resp.error) || 'unknown');
    return;
  }
  box.classList.add('ok');
  const parts = [t('testFound'), resp.preview || ''];
  if (resp.changed === true) { parts.push(t('testChanged')); }
  if (resp.changed === false) { parts.push(t('testSame')); }
  box.textContent = parts.join(' — ');
}

async function runCheckNow() {
  if (!editingId) { return; }
  const btn = $('checkNowBtn');
  btn.disabled = true;
  try {
    await WM.api.runtime.sendMessage({type: 'wm:checkNow', id: editingId});
  } catch {
    // ignore
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Element picker — results arrive via storage.session pending pick, stored
// by the background page after the picker content script reports a selection.
// ---------------------------------------------------------------------------

async function consumePendingPick() {
  const pick = await WM.getPendingPick();
  if (!pick) { return; }
  await WM.clearPendingPick();
  applyPendingPick(pick);
}

function showXPathHint(xpath) {
  const hint = $('pickedXPath');
  if (xpath) {
    hint.hidden = false;
    hint.dataset.xpath = xpath;
    hint.textContent = t('xpathHint') + ': ' + xpath;
    hint.title = xpath;
  } else {
    hint.hidden = true;
    hint.textContent = '';
    hint.dataset.xpath = '';
  }
}

function applyPendingPick(pick) {
  const selector = pick.cssSelector || pick.xpath || '';
  if (!selector) { return; }
  if ($('editor').hidden) { openEditor(null); }
  $('fSelType').value = pick.cssSelector ? 'css' : 'xpath';
  $('fSelector').value = selector;
  showXPathHint(pick.xpath || '');
  if (!editingId) {
    $('fUrl').value = pick.pageUrl || $('fUrl').value;
    if (pick.pageTitle && !$('fName').value) { $('fName').value = pick.pageTitle; }
  }
}

function usePickedXPath() {
  const xp = $('pickedXPath').dataset.xpath;
  if (!xp) { return; }
  $('fSelType').value = 'xpath';
  $('fSelector').value = xp;
}

// ---------------------------------------------------------------------------
// Logs
// ---------------------------------------------------------------------------

function populateLogFilter() {
  const sel = $('logFilter');
  const prev = sel.value;
  sel.textContent = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = t('logsFilterAll');
  sel.appendChild(all);
  for (const m of monitors) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name || m.id;
    sel.appendChild(opt);
  }
  if ([...sel.options].some((o) => o.value === prev)) { sel.value = prev; }
}

function renderLogs() {
  const filter = $('logFilter').value;
  const items = logs.filter((l) => !filter || l.monitorId === filter);
  const list = $('logList');
  list.textContent = '';
  $('logsEmpty').hidden = items.length > 0;
  for (const entry of items.slice(0, 200)) {
    const row = el('div', 'log-entry');
    const head = el('div', 'log-head');
    head.appendChild(el('span', 'log-time muted', WM.i18n.fmtTime(entry.time)));
    const nameEl = el('span', 'log-name' + (entry.url ? ' link' : ''), entry.name || entry.monitorId || '');
    if (entry.url) {
      nameEl.title = entry.url;
      nameEl.addEventListener('click', () => {
        WM.api.tabs.create({url: entry.url}).catch(() => {});
      });
    }
    head.appendChild(nameEl);
    if (entry.mode) { head.appendChild(el('span', 'badge mode-' + entry.mode, entry.mode)); }
    const delBtn = el('button', 'btn small danger', t('delete'));
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const i = logs.indexOf(entry);
      if (i < 0) { return; }
      logs.splice(i, 1);
      await WM.setLogs(logs);
      renderLogs();
    });
    head.appendChild(delBtn);
    row.appendChild(head);
    row.appendChild(el('div', 'log-content', entry.content || ''));
    if (entry.prev && entry.prev !== entry.content) {
      row.appendChild(el('div', 'log-prev muted', '← ' + entry.prev));
    }
    list.appendChild(row);
  }
}

function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], {type: 'application/json'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function exportLogs() {
  downloadJSON(
    {app: 'web-monitor', kind: 'logs', exportedAt: new Date().toISOString(), logs},
    'web-monitor-log.json',
  );
}

async function clearLogs() {
  if (!window.confirm(t('confirmClearLogs'))) { return; }
  await WM.setLogs([]);
  await reload();
}

// ---------------------------------------------------------------------------
// Import / export / reset
// ---------------------------------------------------------------------------

async function exportSettings() {
  const data = {
    app: 'web-monitor',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: await WM.getSettings(),
    monitors,
  };
  downloadJSON(data, 'web-monitor-settings.json');
}

function onImportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) { return; }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || data.app !== 'web-monitor' || !Array.isArray(data.monitors)) {
        throw new Error('bad format');
      }
      pendingImport = data;
      $('importOptions').hidden = false;
      $('ioMsg').textContent = t('confirmImport');
    } catch {
      $('ioMsg').textContent = t('importBad');
    }
  };
  reader.readAsText(file);
}

function sanitizeMonitor(raw) {
  if (!raw || typeof raw !== 'object') { return null; }
  const m = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : WM.newMonitorId(),
    name: String(raw.name || ''),
    url: String(raw.url || ''),
    mode: raw.mode === 'dynamic' ? 'dynamic' : 'static',
    selectorType: raw.selectorType === 'xpath' ? 'xpath' : 'css',
    selector: String(raw.selector || ''),
    interval: Math.max(30, parseInt(raw.interval, 10) || 86400),
    intervalRandomDelay: Math.max(0, parseInt(raw.intervalRandomDelay, 10) || 0),
    dynamicDelay: Math.max(0, parseInt(raw.dynamicDelay, 10) || 0),
    actions: Array.isArray(raw.actions)
      ? raw.actions
          .map((a) => (a && a.type) || a)
          .filter((x) => x === 'mark' || x === 'log')
          .map((type) => ({type}))
      : [],
    enabled: raw.enabled !== false,
    content: String(raw.content || ''),
    contentHash: String(raw.contentHash || ''),
    hasBaseline: !!raw.hasBaseline,
    lastScanned: Number(raw.lastScanned) || 0,
    lastUpdated: Number(raw.lastUpdated) || 0,
    lastError: String(raw.lastError || ''),
    updated: !!raw.updated,
    createdAt: Number(raw.createdAt) || Date.now(),
  };
  if (!m.name || !m.url || !m.selector) { return null; }
  if (!/^https?:\/\//i.test(m.url)) { return null; }
  return m;
}

async function doImport() {
  if (!pendingImport) { return; }
  if (!window.confirm(t('confirmImport'))) { return; }
  const mode = document.querySelector('input[name="importMode"]:checked').value;
  const incoming = pendingImport.monitors
    .map(sanitizeMonitor)
    .filter(Boolean);

  // dedupe by id, last wins
  const byId = new Map();
  for (const m of incoming) { byId.set(m.id, m); }

  let list;
  if (mode === 'replace') {
    list = [...byId.values()];
  } else {
    const existingIds = new Set(monitors.map((m) => m.id));
    list = monitors.slice();
    for (const m of byId.values()) {
      if (!existingIds.has(m.id)) { list.push(m); }
    }
  }

  await WM.saveMonitors(list);
  if (pendingImport.settings && typeof pendingImport.settings === 'object') {
    const old = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, old, pendingImport.settings));
  }
  pendingImport = null;
  $('importOptions').hidden = true;
  $('ioMsg').textContent = t('importOk');
  await reload();
}

async function resetAll() {
  if (!window.confirm(t('confirmReset'))) { return; }
  await WM.saveMonitors([]);
  await WM.setLogs([]);
  await WM.saveSettings({});
  await reload();
}

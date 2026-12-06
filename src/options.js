import * as WM from './api.mjs';

const {t, fmtTime} = WM.i18n;
const {$, el, sanitizeMonitor, sanitizeGroup, sanitizeLog} = WM;

document.addEventListener('DOMContentLoaded', init);

let monitors = [];
let groups = [];
let logs = [];
let trash = [];
const dialogStack = [];

function getActiveDialog() {
  return document.querySelector('dialog:modal');
}
let pendingImport = null;
let pendingImportLogs = null;
let sortValue = 'default';
let groupFilterId = '';
let includeSubgroups = false;
const UNGROUPED_FILTER = '__none__';
let dragGroupId = null;

async function init() {
  WM.i18n.apply();
  bindEvents();
  populateSortSelect();
  const settings = await WM.getSettings();
  applySettings(settings);
  await reload();
  WM.api.storage.onChanged.addListener(onStorageChanged);
  await consumePendingEdit();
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
  $('groupFilter').addEventListener('change', (e) => {
    groupFilterId = e.target.value;
    renderMonitors();
  });
  $('includeSubgroups').addEventListener('click', () => {
    includeSubgroups = !includeSubgroups;
    renderMonitors();
  });
  $('addGroupBtn').addEventListener('click', () => openGroupEditor(null));
  const glist = $('groupList');
  glist.addEventListener('dragstart', onGroupDragStart);
  glist.addEventListener('dragover', onGroupDragOver);
  glist.addEventListener('drop', onGroupDrop);
  glist.addEventListener('dragend', onGroupDragEnd);

  $('exportLogsBtn').addEventListener('click', exportLogs);
  $('importLogsBtn').addEventListener('click', () => $('importLogsFile').click());
  $('importLogsFile').addEventListener('change', onImportLogsFile);
  $('doImportLogsBtn').addEventListener('click', doImportLogs);
  $('clearLogsBtn').addEventListener('click', clearLogs);
  $('logFilter').addEventListener('change', renderLogs);

  $('dynamicLoader').addEventListener('change', async (e) => {
    const s = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, s, {dynamicLoader: e.target.value}));
  });
  $('toolbarBehavior').addEventListener('change', async (e) => {
    const s = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, s, {toolbarBehavior: e.target.value}));
  });
  for (const key of ['contentLength', 'prevLength']) {
    $(key).addEventListener('change', async (e) => {
      const n = e.target.valueAsNumber;
      if (!(n > 0)) { return; }
      const s = await WM.getSettings();
      await WM.saveSettings(Object.assign({}, s, {[key]: n}));
    });
  }
  $('exportBtn').addEventListener('click', exportSettings);
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', onImportFile);
  $('doImportBtn').addEventListener('click', doImport);
  $('resetBtn').addEventListener('click', resetAll);
  $('emptyTrashBtn').addEventListener('click', emptyTrash);
}

function activateTab(id) {
  document.querySelectorAll('.tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === id);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.hidden = p.id !== id;
  });
}

function applySettings(settings) {
  $('dynamicLoader').value = settings.dynamicLoader === 'window' ? 'window' : 'tab';
  $('toolbarBehavior').value = settings.toolbarBehavior;
  if ($('toolbarBehavior').selectedIndex < 0) { $('toolbarBehavior').value = 'monitors'; }
  $('contentLength').value = WM.snipLength(settings);
  $('prevLength').value = WM.snipLength(settings, 'prevLength', WM.PREV_SNIPPET);
}

async function reload() {
  monitors = await WM.getAllMonitors();
  groups = await WM.getAllGroups();
  logs = await WM.getLogs();
  trash = await WM.getTrash();
  populateGroupFilter();
  renderMonitors();
  renderGroups();
  populateLogFilter();
  renderLogs();
  renderTrash();
}

const scheduleReload = WM.debounce(() => reload());
const scheduleLogsRefresh = WM.debounce(() => {
  WM.getLogs().then((l) => {
    logs = l;
    populateLogFilter();
    renderLogs();
  });
});

function onStorageChanged(changes, area) {
  switch (area) {
    case 'sync':
      if (changes[WM.SETTINGS_KEY]) {
        applySettings(changes[WM.SETTINGS_KEY].newValue || {});
      }
      if (Object.keys(changes).some(
        (k) => WM.isMonitorStorageKey(k) || WM.isGroupStorageKey(k),
      )) {
        scheduleReload();
      }
      break;
    case 'local':
      if (changes[WM.LOGS_KEY]) { scheduleLogsRefresh(); }
      if (changes[WM.TRASH_KEY]) {
        WM.getTrash().then((x) => {
          trash = x;
          renderTrash();
        });
      }
      break;
    case 'session':
      if (changes[WM.PICK_KEY] || changes[WM.EDIT_KEY]) {
        consumePendingEdit();
        consumePendingPick();
      }
      break;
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

function populateGroupFilter() {
  const sel = $('groupFilter');
  const prev = groupFilterId;
  sel.textContent = '';
  const addOpt = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  };
  addOpt('', t('filterAllGroups'));
  for (const {group: g} of flattenGroups()) {
    addOpt(g.id, groupPath(g));
  }
  addOpt(UNGROUPED_FILTER, t('noGroup'));
  sel.value = sel.querySelector(`option[value="${CSS.escape(prev)}"]`) ? prev : '';
  groupFilterId = sel.value;
}

function syncSubgroupToggle() {
  const btn = $('includeSubgroups');
  btn.disabled = !(groupFilterId && groupFilterId !== UNGROUPED_FILTER);
  btn.setAttribute('aria-pressed', String(includeSubgroups));
}

function renderMonitors() {
  syncSubgroupToggle();
  const list = $('monitorList');
  list.textContent = '';
  let filtered;
  if (groupFilterId === UNGROUPED_FILTER) {
    filtered = monitors.filter((m) => !m.groupId);
  } else if (groupFilterId && includeSubgroups) {
    const ids = descendantGroupIds(groupFilterId);
    filtered = monitors.filter((m) => ids.has(m.groupId));
  } else if (groupFilterId) {
    filtered = monitors.filter((m) => m.groupId === groupFilterId);
  } else {
    filtered = monitors;
  }
  const sorted = sortValue === 'default' ? filtered : filtered.slice().sort(compareMonitors);
  for (const m of sorted) { list.appendChild(renderMonitor(m)); }
  $('emptyHint').hidden = filtered.length > 0;
}

function fmtInterval(sec) {
  for (const [size, suffix] of [[86400, 'd'], [3600, 'h'], [60, 'm']]) {
    if (sec >= size) {
      return `${Math.round(sec / size * 10) / 10}${suffix}`;
    }
  }
  return `${sec}s`;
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

  const name = document.createElement('a');
  name.className = 'm-name' + (m.updated ? ' updated' : '');
  if (/^https?:\/\//i.test(m.url)) {
    name.href = m.url;
    name.target = '_blank';
    name.rel = 'noopener';
  }
  name.textContent = m.name || '(unnamed)';
  if (m.updated) { name.title = t('updatedTitle'); }

  left.append(cb, name);
  if (m.groupId) {
    const g = groups.find((x) => x.id === m.groupId);
    if (g) { left.appendChild(el('span', 'badge', g.name)); }
  }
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
    await WM.deleteMonitor(m.id);
    await reload();
  });
  actions.appendChild(delBtn);

  head.append(left, actions);
  card.appendChild(head);

  card.appendChild(el('div', 'm-content', m.content || '—'));

  const meta = el('div', 'm-meta muted');
  meta.textContent =
    t('lastScanned') + ': ' + fmtTime(m.lastScanned) +
    ' · ' + t('lastUpdated') + ': ' + fmtTime(m.lastUpdated) +
    ' · ' + fmtInterval(m.interval);
  meta.title = [
    m.lastScanned ? t('lastScanned') + ': ' + new Date(m.lastScanned).toLocaleString() : '',
    m.lastUpdated ? t('lastUpdated') + ': ' + new Date(m.lastUpdated).toLocaleString() : '',
  ].filter(Boolean).join(' · ');
  card.appendChild(meta);

  if (m.lastError) {
    card.appendChild(el('div', 'm-error', t('errorLabel') + ': ' + m.lastError));
  }

  return card;
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

function descendantGroupIds(rootId) {
  const ids = new Set(rootId ? [rootId] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of groups) {
      if (ids.has(g.parentId) && !ids.has(g.id)) {
        ids.add(g.id);
        changed = true;
      }
    }
  }
  return ids;
}

function groupPath(g) {
  const names = [];
  const seen = new Set();
  let cur = g;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(cur.name || '(unnamed)');
    cur = groups.find((x) => x.id === cur.parentId);
  }
  return names.join(' / ');
}

function sortedGroups() {
  return groups.slice().sort(groupComparator);
}

function groupComparator(a, b) {
  const ao = a.order == null ? Number.MAX_SAFE_INTEGER : a.order;
  const bo = b.order == null ? Number.MAX_SAFE_INTEGER : b.order;
  if (ao !== bo) { return ao - bo; }
  return (a.name || '').localeCompare(b.name || '');
}

function childGroups(parentId) {
  return groups.filter((g) => (g.parentId || '') === (parentId || ''));
}

function flattenGroups() {
  const out = [];
  const seen = new Set();
  const walk = (pid, depth) => {
    for (const g of childGroups(pid).sort(groupComparator)) {
      if (seen.has(g.id)) { continue; }
      seen.add(g.id);
      out.push({group: g, depth});
      walk(g.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

function showGroupMonitors(groupId) {
  groupFilterId = groupId;
  populateGroupFilter();
  activateTab('monitorSection');
  renderMonitors();
}

function renderGroups() {
  const list = $('groupList');
  list.textContent = '';
  $('groupsEmpty').hidden = groups.length > 0;
  for (const {group: g, depth} of flattenGroups()) {
    list.appendChild(renderGroup(g, depth));
  }
  list.appendChild(renderUngroupedEntry());
}

function renderUngroupedEntry() {
  const card = el('article', 'monitor group ungrouped');
  const head = el('div', 'm-head');
  const left = el('div', 'm-title-row');
  const nameBtn = el('button', 'g-name', t('noGroup'));
  nameBtn.type = 'button';
  nameBtn.title = t('gShowMonitors');
  nameBtn.addEventListener('click', () => {
    groupFilterId = UNGROUPED_FILTER;
    populateGroupFilter();
    activateTab('monitorSection');
    renderMonitors();
  });
  left.appendChild(nameBtn);
  head.appendChild(left);
  card.appendChild(head);
  const count = monitors.filter((m) => !m.groupId).length;
  const meta = el('div', 'm-meta muted');
  meta.textContent = t('groupContains', [String(count)]);
  card.appendChild(meta);
  return card;
}

function renderGroup(g, depth) {
  const card = el('article', 'monitor group');
  card.draggable = true;
  card.dataset.id = g.id;
  const head = el('div', 'm-head');
  const left = el('div', 'm-title-row');
  const nameBtn = el('button', 'g-name', g.name || '(unnamed)');
  nameBtn.style.setProperty('--depth', depth);
  nameBtn.type = 'button';
  nameBtn.title = t('gShowMonitors');
  nameBtn.addEventListener('click', () => showGroupMonitors(g.id));
  left.appendChild(nameBtn);
  head.append(left, groupActions(g));
  card.appendChild(head);

  const ids = descendantGroupIds(g.id);
  const count = monitors.filter((m) => ids.has(m.groupId)).length;
  const meta = el('div', 'm-meta muted');
  const rate = WM.groupRateConfig(g);
  meta.textContent =
    t('groupContains', [String(count)]) +
    (rate ? ' · ' + t('groupRateInfo', [String(g.rateWindow), String(g.rateLimit)]) : '');
  card.appendChild(meta);
  return card;
}

function groupActions(g) {
  const actions = el('div', 'm-actions');

  const checkBtn = el('button', 'btn small', t('checkNow'));
  checkBtn.type = 'button';
  checkBtn.addEventListener('click', () => {
    const ids = descendantGroupIds(g.id);
    const list = monitors.filter((m) => ids.has(m.groupId)).map((m) => m.id);
    if (list.length) {
      WM.api.runtime.sendMessage({type: 'wm:checkNow', id: list}).catch(() => {});
    }
  });
  actions.appendChild(checkBtn);

  const editBtn = el('button', 'btn small', t('editGroup'));
  editBtn.type = 'button';
  editBtn.addEventListener('click', () => openGroupEditor(g));
  actions.appendChild(editBtn);

  const delBtn = el('button', 'btn small danger', t('delete'));
  delBtn.type = 'button';
  delBtn.addEventListener('click', async () => {
    if (!window.confirm(t('confirmDeleteGroup'))) { return; }
    await deleteGroupCascade(g);
  });
  actions.appendChild(delBtn);
  return actions;
}

async function deleteGroupCascade(g) {
  const parentId = g.parentId || '';
  const nextGroups = groups
    .filter((x) => x.id !== g.id)
    .map((x) => (x.parentId === g.id ? Object.assign({}, x, {parentId}) : x));
  const nextMonitors = monitors.map((m) =>
    (m.groupId === g.id ? Object.assign({}, m, {groupId: undefined}) : m));
  await WM.saveGroups(nextGroups);
  await WM.saveMonitors(nextMonitors);
  await reload();
}

// ---------------------------------------------------------------------------
// Group drag & drop
// ---------------------------------------------------------------------------

function groupCardFrom(e) {
  return e.target.closest('.monitor.group');
}

function dropZoneFor(card, clientY) {
  const rect = card.getBoundingClientRect();
  const y = (clientY - rect.top) / rect.height;
  return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'into';
}

function clearDropIndicators() {
  for (const c of $('groupList').querySelectorAll('.drop-before,.drop-after,.drop-into')) {
    c.classList.remove('drop-before', 'drop-after', 'drop-into');
  }
}

/**
 * Resolve the drop target from the cursor's Y position. When the pointer is
 * over a card, use its before/into/after zone; in the gap between cards (or
 * outside them), pick the nearest card edge so drops never fall through to
 * the list container.
 * @param {number} clientY
 * @returns {{card: Element, zone: string}|null}
 */
function dropTargetAt(clientY) {
  const cards = [...$('groupList').querySelectorAll('.monitor.group[data-id]')]
    .filter((c) => !c.classList.contains('dragging'));
  if (!cards.length) { return null; }
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (clientY >= rect.top && clientY <= rect.bottom) {
      return {card, zone: dropZoneFor(card, clientY)};
    }
  }
  let best = null;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
    const zone = clientY < rect.top ? 'before' : 'after';
    if (!best || dist < best.dist) { best = {card, zone, dist}; }
  }
  return best && {card: best.card, zone: best.zone};
}

function onGroupDragStart(e) {
  const card = groupCardFrom(e);
  if (!card) { return; }
  dragGroupId = card.dataset.id;
  e.dataTransfer.setData('text/plain', dragGroupId);
  e.dataTransfer.effectAllowed = 'move';
  card.classList.add('dragging');
}

function onGroupDragOver(e) {
  if (!dragGroupId) { return; }
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  clearDropIndicators();
  const t = dropTargetAt(e.clientY);
  if (t && t.card.dataset.id !== dragGroupId) {
    t.card.classList.add('drop-' + t.zone);
  }
}

async function onGroupDrop(e) {
  e.preventDefault();
  const dragId = dragGroupId;
  dragGroupId = null;
  clearDropIndicators();
  if (!dragId) { return; }
  const t = dropTargetAt(e.clientY);
  if (t && t.card.dataset.id !== dragId) {
    await moveGroup(dragId, t.card.dataset.id, t.zone);
  }
}

function onGroupDragEnd() {
  dragGroupId = null;
  clearDropIndicators();
  const card = document.querySelector('.monitor.group.dragging');
  if (card) { card.classList.remove('dragging'); }
}

async function persistGroupLayout(entries) {
  // entries: [{id, parentId, order}] — order is the index among siblings
  const byId = new Map(entries.map((x) => [x.id, x]));
  const next = groups.map((g) => {
    const u = byId.get(g.id);
    return u ? Object.assign({}, g, {parentId: u.parentId, order: u.order}) : g;
  });
  await WM.saveGroups(next);
  await reload();
}

function layoutEntries(parentId, orderedIds) {
  return orderedIds.map((id, i) => ({id, parentId, order: i}));
}

async function moveGroup(dragId, targetId, zone) {
  const drag = groups.find((g) => g.id === dragId);
  const target = groups.find((g) => g.id === targetId);
  if (!drag || !target) { return; }
  const descendants = descendantGroupIds(dragId);

  let newParent;
  let siblings;
  let idx;
  if (zone === 'into') {
    newParent = targetId;
    if (descendants.has(newParent)) { return; }
    siblings = childGroups(newParent).filter((g) => g.id !== dragId).sort(groupComparator);
    idx = siblings.length;
  } else {
    newParent = target.parentId || '';
    if (descendants.has(newParent)) { return; }
    siblings = childGroups(newParent).filter((g) => g.id !== dragId).sort(groupComparator);
    const ti = siblings.findIndex((g) => g.id === targetId);
    idx = ti < 0 ? siblings.length : ti + (zone === 'after' ? 1 : 0);
  }
  siblings.splice(idx, 0, drag);
  await persistGroupLayout(layoutEntries(newParent, siblings.map((g) => g.id)));
}


// ---------------------------------------------------------------------------
// Group editor
// ---------------------------------------------------------------------------

function populateGroupParentSelect(currentParentId) {
  const sel = $('gParent');
  sel.textContent = '';
  const addOpt = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  };
  addOpt('', t('gParentNone'));
  const gid = $('editingGroupId').value;
  const excluded = gid ? descendantGroupIds(gid) : new Set();
  for (const g of sortedGroups()) {
    if (excluded.has(g.id)) { continue; }
    addOpt(g.id, groupPath(g));
  }
  sel.value = currentParentId;
}

// Dialogs are kept as detached elements in dialogStack so all their state
// (fields, datalist, scroll position) survives untouched. Only one dialog is
// attached at a time, so document.getElementById keeps working as before.
function mountDialog(tpl) {
  const cur = getActiveDialog();
  if (cur) {
    cur.close();
    cur.remove();
    dialogStack.push(cur);
  }
  const dlg = tpl.content.firstElementChild.cloneNode(true);
  document.body.appendChild(dlg);
  WM.i18n.apply(dlg);
  return dlg;
}

function closeDialog() {
  const prev = dialogStack.pop();
  const cur = getActiveDialog();
  if (cur) { cur.close(); cur.remove(); }
  if (prev) {
    document.body.appendChild(prev);
    prev.showModal();
  }
}

const groupTpl = $('groupDialogTpl');

function validateGroupForm(dlg) {
  const q = (sel) => dlg.querySelector(sel);

  const gid = q('#editingGroupId').value;
  const parentId = q('#gParent').value;
  const cycleError = gid && parentId && descendantGroupIds(gid).has(parentId)
    ? t('groupCycleError')
    : '';
  q('#gParent').setCustomValidity(cycleError);

  const rateWindow = q('#gRateWindow').valueAsNumber || 0;
  const rateLimit = q('#gRateLimit').valueAsNumber || 0;
  const pairError = (rateWindow > 0) !== (rateLimit > 0) ? t('gRatePairError') : '';
  q('#gRateWindow').setCustomValidity(pairError);
  q('#gRateLimit').setCustomValidity(pairError);
}

function wireGroupEditor(dlg) {
  dlg.querySelector('#groupCancelBtn').addEventListener('click', closeDialog);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeDialog();
  });
  dlg.querySelector('form').addEventListener('change', () => validateGroupForm(dlg));
  dlg.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveGroup().catch((err) => window.alert(err.message));
  });
  validateGroupForm(dlg);
}

function openGroupEditor(group) {
  const dlg = mountDialog(groupTpl);
  const g = WM.newGroup(group);
  $('editingGroupId').value = group ? g.id : '';
  $('groupEditorTitle').textContent = t(group ? 'editGroup' : 'addGroup');
  $('gName').value = g.name;
  $('gRateWindow').value = g.rateWindow || '';
  $('gRateLimit').value = g.rateLimit || '';
  populateGroupParentSelect(g.parentId);
  wireGroupEditor(dlg);
  dlg.showModal();
}

async function saveGroup() {
  const name = $('gName').value.trim();
  const parentId = $('gParent').value;
  const gid = $('editingGroupId').value;
  const existing = gid ? groups.find((g) => g.id === gid) : null;
  const group = WM.newGroup(Object.assign({}, existing, {
    name,
    parentId,
    rateWindow: $('gRateWindow').valueAsNumber || undefined,
    rateLimit: $('gRateLimit').valueAsNumber || undefined,
  }));
  await WM.putGroup(group);
  closeDialog();
  await reload();
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

const editorTpl = $('editorDialogTpl');

const ACTIONS = new Map([
  ['mark', 'actMark'],
  ['notify', 'actNotify'],
  ['log', 'actLog'],
  ['post', 'actPost'],
  ['message', 'actMessage'],
]);

function actionTypeLabel(type) {
  const key = ACTIONS.get(type);
  return key ? t(key) : type;
}

// Per-type extra input: log gets a custom message, message gets a target id.
function actionExtraInput(type, action) {
  switch (type) {
    case 'log': {
      return Object.assign(document.createElement('input'), {
        type: 'text',
        className: 'action-extra action-message',
        placeholder: t('actionMessage'),
        value: action?.message || '',
      });
    }
    case 'post': {
      return Object.assign(document.createElement('input'), {
        type: 'url',
        className: 'action-extra action-url',
        placeholder: t('actionPostUrl'),
        value: action?.url || '',
        required: true,
      });
    }
    case 'message': {
      return Object.assign(document.createElement('input'), {
        type: 'text',
        className: 'action-extra action-extid',
        placeholder: t('actionExtensionId'),
        value: action?.extensionId || '',
        required: true,
      });
    }
    default: {
      return null;
    }
  }
}

function actionRow(action) {
  const type = action?.type;
  const row = el('div', 'action-row');
  const del = el('button', 'btn small action-remove', '×');
  del.type = 'button';
  del.title = t('actionRemove');
  row.appendChild(del);
  const sel = document.createElement('select');
  sel.className = 'action-type';
  const types = [...ACTIONS.keys(), ...(!ACTIONS.has(type) ? [type] : [])];
  for (const t of types) {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = actionTypeLabel(t);
    sel.appendChild(opt);
  }
  sel.value = String(type);
  row.appendChild(sel);
  const extra = actionExtraInput(type, action);
  if (extra) { row.appendChild(extra); }
  if (!ACTIONS.has(type)) {
    const data = document.createElement('input');
    data.type = 'hidden';
    data.className = 'action-data';
    data.value = JSON.stringify(action);
    row.appendChild(data);
  }
  return row;
}

function renderActions(actions) {
  const list = $('actionList');
  list.textContent = '';
  for (const a of actions || []) {
    if (a?.type) { list.appendChild(actionRow(a)); }
  }
}

function wireEditor(dlg) {
  dlg.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    saveMonitor().catch((err) => window.alert(err.message));
  });
  const actionList = dlg.querySelector('#actionList');
  dlg.querySelector('#actionAdd').addEventListener('click', () => {
    actionList.appendChild(actionRow({type: 'mark'}));
  });
  actionList.addEventListener('change', (e) => {
    if (!e.target.classList.contains('action-type')) { return; }
    const row = e.target.closest('.action-row');
    row.querySelector('.action-extra')?.remove();
    const extra = actionExtraInput(e.target.value);
    if (extra) { row.appendChild(extra); }
  });
  actionList.addEventListener('click', (e) => {
    if (e.target.classList.contains('action-remove')) {
      e.target.closest('.action-row').remove();
    }
  });
  dlg.querySelector('#cancelBtn').addEventListener('click', closeDialog);
  dlg.querySelector('#fMode').addEventListener('change', updateModeUI);
  dlg.querySelector('#testBtn').addEventListener('click', runTest);
  dlg.querySelector('#checkNowBtn').addEventListener('click', runCheckNow);
  dlg.querySelector('#applySettingsBtn').addEventListener('click', toggleApplyRow);
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeDialog();
  });
  dlg.querySelector('#applyFrom').addEventListener('change', () => {
    applySettingsFromMonitor();
    $('applyRow').hidden = true;
    $('applyFrom').value = '';
  });
}

function openEditor(monitor) {
  const dlg = mountDialog(editorTpl);
  $('editingId').value = monitor ? monitor.id : '';
  $('editorTitle').textContent = t(monitor ? 'editMonitor' : 'addMonitor');
  hideTestResult();

  const m = WM.newMonitor(monitor);
  $('fName').value = m.name;
  $('fUrl').value = m.url;
  $('fMode').value = m.mode;
  $('fSelectorMode').value = m.selectorMode;
  $('fSelector').value = m.selector;
  $('fInterval').value = m.interval;
  $('fIntervalRandom').value = m.intervalRandomDelay;
  $('fDynamicDelay').value = m.dynamicDelay;
  $('fDynamicReadTimeout').value = m.dynamicReadTimeout;
  renderActions(m.actions);
  $('fUpdated').checked = m.updated;
  $('fEnabled').checked = m.enabled;
  populateMonitorGroupSelect(m.groupId);
  $('checkNowBtn').hidden = !monitor;
  setSelectorSuggestions([]);
  $('applyRow').hidden = true;
  populateApplyFrom();

  wireEditor(dlg);
  updateModeUI();
  dlg.showModal();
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
  const eid = $('editingId').value;
  for (const m of monitors) {
    if (eid && m.id === eid) { continue; }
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
  const s = WM.newMonitor(src);
  $('fMode').value = s.mode;
  $('fSelectorMode').value = s.selectorMode;
  $('fSelector').value = s.selector;
  $('fInterval').value = s.interval;
  $('fIntervalRandom').value = s.intervalRandomDelay;
  $('fDynamicDelay').value = s.dynamicDelay;
  $('fDynamicReadTimeout').value = s.dynamicReadTimeout;
  renderActions(s.actions);
  $('fEnabled').checked = s.enabled;
  $('fGroup').value = s.groupId || '';
  hideTestResult();
  updateModeUI();
}

function populateMonitorGroupSelect(currentId) {
  const sel = $('fGroup');
  sel.textContent = '';
  const addOpt = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  };
  for (const {group: g} of flattenGroups()) {
    addOpt(g.id, groupPath(g));
  }
  addOpt('', t('noGroup'));
  sel.value = currentId || '';
}

function updateModeUI() {
  const isDynamic = $('fMode').value === 'dynamic';
  $('modeHint').textContent = t(isDynamic ? 'modeDynamicHint' : 'modeStaticHint');
}

function collectForm() {
  const name = $('fName').value.trim();
  const url = $('fUrl').value.trim();
  const selector = $('fSelector').value.trim();
  // Format checks (required, url/selector patterns, numeric min/step) are
  // enforced by native constraint validation; `|| undefined` maps blank
  // optional fields to absent.
  const actions = [...$('actionList').querySelectorAll('.action-row')].map((row) => {
    const type = row.querySelector('.action-type').value;
    if (ACTIONS.has(type)) {
      const action = {type};
      switch (type) {
        case 'log': {
          const message = (row.querySelector('.action-message')?.value || '').trim();
          if (message) { action.message = message; }
          break;
        }
        case 'post': {
          const url = (row.querySelector('.action-url')?.value || '').trim();
          if (url) { action.url = url; }
          break;
        }
        case 'message': {
          const extensionId = (row.querySelector('.action-extid')?.value || '').trim();
          if (extensionId) { action.extensionId = extensionId; }
          break;
        }
      }
      return action;
    }
    const raw = row.querySelector('.action-data')?.value;
    try {
      const orig = raw && JSON.parse(raw);
      if (orig && typeof orig === 'object') {
        orig.type = type;
        return orig;
      }
    } catch {
      // fall through to a plain {type} below
    }
    return {type};
  });

  return {
    name,
    url,
    mode: $('fMode').value,
    selectorMode: $('fSelectorMode').value,
    selector,
    interval: $('fInterval').valueAsNumber,
    intervalRandomDelay: $('fIntervalRandom').valueAsNumber || undefined,
    dynamicDelay: $('fDynamicDelay').valueAsNumber || undefined,
    dynamicReadTimeout: $('fDynamicReadTimeout').valueAsNumber || undefined,
    actions,
    updated: $('fUpdated').checked,
    enabled: $('fEnabled').checked,
    groupId: $('fGroup').value || undefined,
  };
}

async function saveMonitor() {
  const data = collectForm();

  const eid = $('editingId').value;
  let monitor;
  if (eid) {
    monitor = (await WM.getMonitor(eid)) || {};
    Object.assign(monitor, data);
  } else {
    monitor = WM.newMonitor(data);
  }

  const list = monitors.some((m) => m.id === monitor.id)
    ? monitors.map((m) => (m.id === monitor.id ? monitor : m))
    : monitors.concat([monitor]);
  await WM.saveMonitors(list);
  closeDialog();
  await reload();
}

function hideTestResult() {
  $('testResult').hidden = true;
  $('testResult').textContent = '';
}

async function runTest() {
  hideTestResult();
  // type="button" bypasses form validation; run it explicitly so Test gets
  // the same checks as Save.
  const form = $('testBtn').form;
  if (form && !form.reportValidity()) { return; }
  let data;
  try {
    data = collectForm();
  } catch (e) {
    window.alert(e.message);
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
      monitor: Object.assign({id: $('editingId').value || null}, data),
    });
  } catch (e) {
    resp = {ok: false, error: e.message};
  }
  box.textContent = '';
  if (!resp || !resp.ok) {
    box.classList.add('error');
    box.textContent = t('testError') + ': ' + (resp?.error || 'unknown');
    return;
  }
  box.classList.add('ok');
  const parts = [t('testFound'), resp.preview || ''];
  if (resp.changed === true) { parts.push(t('testChanged')); }
  if (resp.changed === false) { parts.push(t('testSame')); }
  box.textContent = parts.join(' — ');
}

async function runCheckNow() {
  const eid = $('editingId').value;
  if (!eid) { return; }
  const btn = $('checkNowBtn');
  btn.disabled = true;
  try {
    await WM.api.runtime.sendMessage({type: 'wm:checkNow', id: eid});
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

async function consumePendingEdit() {
  const id = await WM.getPendingEdit();
  if (!id) { return; }
  await WM.clearPendingEdit();
  const m = await WM.getMonitor(id);
  if (!m) { return; }
  activateTab('monitorSection'); // the editor lives in the monitors tab
  openEditor(m);
}

async function consumePendingPick() {
  const pick = await WM.getPendingPick();
  if (!pick) { return; }
  await WM.clearPendingPick();
  applyPendingPick(pick);
}

function setSelectorSuggestions(entries) {
  const dl = $('selectorSuggestions');
  dl.textContent = '';
  for (const e of entries) {
    if (!e.value) { continue; }
    const opt = document.createElement('option');
    opt.value = e.value;
    if (e.label) { opt.label = e.label; }
    dl.appendChild(opt);
  }
}

function applyPendingPick(pick) {
  const selector = pick.cssSelector || (pick.xpath ? 'xpath:' + pick.xpath : '');
  if (!selector) { return; }
  activateTab('monitorSection'); // the editor lives in the monitors tab
  // Always open a fresh editor: if one is already open (e.g. editing
  // another monitor), openEditor pushes the current context onto the stack.
  openEditor(null);
  $('fSelector').value = selector;
  setSelectorSuggestions([
    {value: pick.cssSelector, label: 'CSS'},
    {value: pick.xpath ? 'xpath:' + pick.xpath : '', label: 'XPath'},
  ]);
  $('fUrl').value = pick.pageUrl || $('fUrl').value;
  if (pick.pageTitle && !$('fName').value) { $('fName').value = pick.pageTitle; }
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
  const ids = new Set();
  for (const l of logs) {
    if (l.monitorId) { ids.add(l.monitorId); }
  }
  for (const m of monitors) {
    if (!ids.has(m.id)) { continue; }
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
  const updatedIds = new Set();
  for (const m of monitors) {
    if (m.updated) { updatedIds.add(m.id); }
  }
  const list = $('logList');
  list.textContent = '';
  $('logsEmpty').hidden = items.length > 0;
  for (const entry of items) {
    const isUpdated = updatedIds.has(entry?.monitorId);
    const row = el('div', 'log-entry' + (isUpdated ? ' updated' : ''));
    const head = el('div', 'log-head');
    const timeEl = el('span', 'log-time muted', fmtTime(entry.time));
    if (entry.time) { timeEl.title = new Date(entry.time).toLocaleString(); }
    head.appendChild(timeEl);
    let nameEl;
    if (entry.url && /^https?:\/\//i.test(entry.url)) {
      nameEl = document.createElement('a');
      nameEl.className = 'log-name link';
      nameEl.href = entry.url;
      nameEl.target = '_blank';
      nameEl.rel = 'noopener';
    } else {
      nameEl = el('span', 'log-name', '');
    }
    nameEl.textContent = entry.name || entry.monitorId || '';
    head.appendChild(nameEl);
    const delBtn = el('button', 'btn small danger', t('delete'));
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const i = logs.indexOf(entry);
      if (i < 0) { return; }
      logs.splice(i, 1);
      await WM.setLogs(logs);
      populateLogFilter();
      renderLogs();
    });
    head.appendChild(delBtn);
    row.appendChild(head);
    if (entry.message) {
      row.appendChild(el('div', 'log-message', entry.message));
    }
    row.appendChild(el('div', 'log-content', entry.content || ''));
    if (entry.prev && entry.prev !== entry.content) {
      row.appendChild(el('div', 'log-prev muted', '← ' + entry.prev));
    }
    list.appendChild(row);
  }
}

function renderTrash() {
  const section = $('trashSection');
  const list = $('trashList');
  list.textContent = '';
  section.hidden = trash.length === 0;
  $('trashCount').textContent = trash.length;
  for (const entry of trash) {
    const row = el('div', 'log-entry');
    const head = el('div', 'log-head');
    head.appendChild(el('span', 'log-name', entry.name || entry.id || '(unnamed)'));
    const timeEl = el('span', 'log-time muted', fmtTime(entry.deletedAt));
    if (entry.deletedAt) { timeEl.title = new Date(entry.deletedAt).toLocaleString(); }
    head.appendChild(timeEl);
    const actions = el('div', 'trash-actions');
    const restoreBtn = el('button', 'btn small', t('restore'));
    restoreBtn.type = 'button';
    restoreBtn.addEventListener('click', async () => {
      await WM.restoreMonitor(entry.id);
      await reload();
    });
    const purgeBtn = el('button', 'btn small danger', t('deleteForever'));
    purgeBtn.type = 'button';
    purgeBtn.addEventListener('click', async () => {
      if (!window.confirm(t('confirmDeleteForever'))) { return; }
      await WM.purgeMonitor(entry.id);
      await reload();
    });
    actions.append(restoreBtn, purgeBtn);
    head.appendChild(actions);
    row.appendChild(head);
    list.appendChild(row);
  }
}

async function emptyTrash() {
  if (!window.confirm(t('confirmEmptyTrash'))) { return; }
  await WM.emptyTrash();
  await reload();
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

// Local timestamp YYYYmmddHHMMSS for export filenames.
function timestamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return p(d.getFullYear(), 4) + p(d.getMonth() + 1) + p(d.getDate())
    + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

const ioMsgTimers = new Map();

function showIoMsg(id, key, kind = '') {
  const msg = $(id);
  clearTimeout(ioMsgTimers.get(id));
  msg.textContent = t(key);
  msg.className = 'io-msg' + (kind ? ' ' + kind : '');
  msg.hidden = false;
  ioMsgTimers.set(id, setTimeout(() => { msg.hidden = true; }, 4000));
}

function exportLogs() {
  downloadJSON(
    {app: 'web-monitor', kind: 'logs', exportedAt: new Date().toISOString(), logs},
    `web-monitor-log-${timestamp()}.json`,
  );
}

async function clearLogs() {
  if (!window.confirm(t('confirmClearLogs'))) { return; }
  const filter = $('logFilter').value;
  logs = logs.filter((l) => filter && l.monitorId !== filter);
  await WM.setLogs(logs);
  populateLogFilter();
  renderLogs();
}

function onImportLogsFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) { return; }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || data.app !== 'web-monitor' || !Array.isArray(data.logs)) {
        throw new Error('bad format');
      }
      pendingImportLogs = data.logs;
      $('importLogsOptions').hidden = false;
      showIoMsg('logIoMsg', 'confirmImportLogs');
    } catch {
      showIoMsg('logIoMsg', 'importLogsBad', 'bad');
    }
  };
  reader.readAsText(file);
}

function logKey(e) {
  return e.time + '|' + e.monitorId + '|' + e.content;
}

async function doImportLogs() {
  if (!pendingImportLogs) { return; }
  if (!window.confirm(t('confirmImportLogs'))) { return; }
  const mode = document.querySelector('input[name="importLogsMode"]:checked').value;
  const incoming = pendingImportLogs.map(sanitizeLog).filter(Boolean);

  let list;
  if (mode === 'replace') {
    list = incoming;
  } else {
    const seen = new Set(logs.map(logKey));
    list = logs.slice();
    for (const e of incoming) {
      const k = logKey(e);
      if (seen.has(k)) { continue; }
      seen.add(k);
      list.push(e);
    }
  }
  list.sort((a, b) => b.time - a.time);

  await WM.setLogs(list);
  pendingImportLogs = null;
  $('importLogsOptions').hidden = true;
  showIoMsg('logIoMsg', 'importOk', 'ok');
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
    groups,
    monitors,
    trash: await WM.getTrash(),
  };
  downloadJSON(data, `web-monitor-settings-${timestamp()}.json`);
}

function onImportFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) { return; }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || data.app !== 'web-monitor' || !Array.isArray(data.monitors) ||
        (data.trash != null && !Array.isArray(data.trash))) {
        throw new Error('bad format');
      }
      pendingImport = data;
      $('importOptions').hidden = false;
      showIoMsg('ioMsg', 'confirmImport');
    } catch {
      showIoMsg('ioMsg', 'importBad', 'bad');
    }
  };
  reader.readAsText(file);
}

async function doImport() {
  if (!pendingImport) { return; }
  if (!window.confirm(t('confirmImport'))) { return; }
  const mode = document.querySelector('input[name="importMode"]:checked').value;
  const incoming = (pendingImport.monitors || [])
    .map(sanitizeMonitor)
    .filter(Boolean);
  const incomingGroups = (pendingImport.groups || [])
    .map(sanitizeGroup)
    .filter(Boolean);

  // dedupe by id, last wins
  const byId = new Map();
  for (const m of incoming) { byId.set(m.id, m); }
  const groupsById = new Map();
  for (const g of incomingGroups) { groupsById.set(g.id, g); }

  let list;
  let groupList;
  if (mode === 'replace') {
    list = [...byId.values()];
    groupList = [...groupsById.values()];
  } else {
    const existingIds = new Set(monitors.map((m) => m.id));
    list = monitors.slice();
    for (const m of byId.values()) {
      if (!existingIds.has(m.id)) { list.push(m); }
    }
    const existingGroupIds = new Set(groups.map((g) => g.id));
    groupList = groups.slice();
    for (const g of groupsById.values()) {
      if (!existingGroupIds.has(g.id)) { groupList.push(g); }
    }
  }

  // drop references to groups that do not exist in the final set
  const validGroupIds = new Set(groupList.map((g) => g.id));
  groupList = groupList.map((g) =>
    (g.parentId && !validGroupIds.has(g.parentId)
      ? Object.assign({}, g, {parentId: ''})
      : g));
  list = list.map((m) =>
    (m.groupId && !validGroupIds.has(m.groupId)
      ? Object.assign({}, m, {groupId: undefined})
      : m));

  await WM.saveGroups(groupList);
  await WM.saveMonitors(list);
  if (Array.isArray(pendingImport.trash)) {
    const incomingTrash = pendingImport.trash.filter(
      (e) => e && typeof e === 'object' && typeof e.id === 'string' && e.id,
    );
    let trashList;
    if (mode === 'replace') {
      trashList = incomingTrash;
    } else {
      const existingIds = new Set(trash.map((e) => e.id));
      trashList = trash.slice();
      for (const e of incomingTrash) {
        if (!existingIds.has(e.id)) { trashList.push(e); }
      }
    }
    trashList.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
    await WM.setTrash(trashList);
  }
  if (pendingImport.settings && typeof pendingImport.settings === 'object') {
    const old = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, old, pendingImport.settings));
  }
  pendingImport = null;
  $('importOptions').hidden = true;
  showIoMsg('ioMsg', 'importOk', 'ok');
  await reload();
}

async function resetAll() {
  if (!window.confirm(t('confirmReset'))) { return; }
  await WM.saveMonitors([]);
  await WM.saveGroups([]);
  await WM.setLogs([]);
  await WM.emptyTrash();
  await WM.saveSettings({});
  await reload();
}

import * as WM from './api.mjs';
import {
  UNGROUPED_FILTER,
  applyGroupLayout,
  cascadeDeleteGroup,
  compareMonitors,
  computeGroupMove,
  descendantGroupIds,
  dedupeById,
  dropDanglingGroupRefs,
  filterMonitors,
  flattenGroups,
  fmtInterval,
  fmtIntervalInput,
  fmtSelectorInput,
  groupPath,
  layoutEntries,
  cronRunPreview,
  mergeObjects,
  parseDurationInput,
  parseIntervalInput,
  parseSelectorInput,
  sortedGroups,
  validateImport,
} from './options.mjs';

const {t, fmtTime} = WM.i18n;
const {$, el, AUTO_CLEAR_UPDATED, isHttp, DYNAMIC_LOADER, FAVICON_PROVIDER, TOOLBAR_BEHAVIOR, logUniqueKey, sanitizeMonitor, sanitizeGroup, sanitizeLog} = WM;

document.addEventListener('DOMContentLoaded', init);

let monitors = [];
let groups = [];
let logs = [];
let trash = [];
const dialogStack = [];
let autoClearUpdated = AUTO_CLEAR_UPDATED;
let faviconProvider = FAVICON_PROVIDER;

function getActiveDialog() {
  return document.querySelector('dialog:modal');
}
let pendingImport = null;
let sortValue = 'createdAt:asc';
let groupFilterId = '';
let includeSubgroups = false;
let dragGroupId = null;

async function init() {
  WM.i18n.apply();
  bindEvents();
  populateSortSelect();
  const settings = await WM.getSettings();
  applySettings(settings);
  applyExportSections(await WM.getExportSections());
  await reload();
  browser.storage.onChanged.addListener(onStorageChanged);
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
  $('faviconProvider').addEventListener('change', async (e) => {
    faviconProvider = e.target.value;
    const s = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, s, {faviconProvider}));
  });
  $('autoClearUpdated').addEventListener('change', async (e) => {
    const s = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, s, {autoClearUpdated: e.target.checked}));
  });
  for (const key of ['contentLength', 'prevLength']) {
    $(key).addEventListener('change', async (e) => {
      const n = e.target.valueAsNumber;
      if (!(n > 0)) { return; }
      const s = await WM.getSettings();
      await WM.saveSettings(Object.assign({}, s, {[key]: n}));
    });
  }
  for (const key in WM.DEFAULT_EXPORT_SECTIONS) {
    sectionBox(key).addEventListener('change', persistExportSections);
  }
  $('exportBtn').addEventListener('click', exportSettings);
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', onImportFile);
  $('importMergeBtn').addEventListener('click', () => doImport('merge'));
  $('importReplaceBtn').addEventListener('click', () => doImport('replace'));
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
  $('autoClearUpdated').checked = autoClearUpdated = settings.autoClearUpdated ?? AUTO_CLEAR_UPDATED;

  const loader = $('dynamicLoader');
  loader.value = settings.dynamicLoader ?? DYNAMIC_LOADER;
  const windowSupported = WM.supportsLoaderWindow();
  const hiddenSupported = WM.supportsHiddenTab();
  loader.querySelector('option[value="window"]').disabled = !windowSupported;
  loader.querySelector('option[value="htab"]').disabled = !hiddenSupported;
  $('dynamicLoaderHint').hidden = !(
    (loader.value === 'window' && !windowSupported) ||
    (loader.value === 'htab' && !hiddenSupported)
  );

  $('toolbarBehavior').value = settings.toolbarBehavior ?? TOOLBAR_BEHAVIOR;
  $('faviconProvider').value = settings.faviconProvider ?? FAVICON_PROVIDER;
  faviconProvider = $('faviconProvider').value;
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
    case 'local':
      if (changes[WM.SETTINGS_KEY]) {
        applySettings(changes[WM.SETTINGS_KEY].newValue || {});
      }
      if (changes[WM.EXPORT_SECTIONS_KEY]) {
        applyExportSections(changes[WM.EXPORT_SECTIONS_KEY].newValue);
      }
      if (Object.keys(changes).some(
        (k) => WM.isMonitorStorageKey(k) || WM.isGroupStorageKey(k),
      )) {
        scheduleReload();
      }
      if (Object.keys(changes).some((k) => WM.isLogStorageKey(k))) { scheduleLogsRefresh(); }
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
  createdAt: 'createdAt',
  lastUpdated: 'lastUpdated',
  lastScanned: 'lastScanned',
};

function populateSortSelect() {
  const sel = $('sortMonitors');
  sel.textContent = '';
  const dirs = {name: ['asc', 'desc'], url: ['asc', 'desc'], createdAt: ['desc', 'asc'], lastUpdated: ['desc', 'asc'], lastScanned: ['desc', 'asc']};
  const addOption = (value, text) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = text;
    sel.appendChild(opt);
  };
  for (const key of Object.keys(SORT_LABELS)) {
    for (const dir of dirs[key]) {
      addOption(
        key + ':' + dir,
        t('sortOptionFmt', [t(SORT_LABELS[key]), t(dir === 'asc' ? 'sortAsc' : 'sortDesc')]),
      );
    }
  }
  sel.value = sortValue;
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
  for (const {group: g} of flattenGroups(groups)) {
    addOpt(g.id, groupPath(groups, g));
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
  const filtered = filterMonitors(monitors, groups, groupFilterId, includeSubgroups);
  const sorted = filtered.slice().sort((a, b) => compareMonitors(sortValue, a, b));
  for (const m of sorted) { list.appendChild(renderMonitor(m)); }
  $('emptyHint').hidden = filtered.length > 0;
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
    WM.updateMonitor(m.id, {enabled: m.enabled});
  });

  const name = document.createElement('a');
  name.className = 'm-name' + (m.updated ? ' updated' : '');
  if (isHttp(m.url)) {
    name.href = m.url;
    name.target = '_blank';
    name.rel = 'noopener';
    name.addEventListener('click', () => {
      if (autoClearUpdated && m.updated) {
        m.updated = false;
        WM.updateMonitor(m.id, {updated: m.updated});
      }
    });
  }
  name.textContent = m.name || '(unnamed)';
  if (m.updated) { name.title = t('updatedTitle'); }

  left.append(cb);
  const fav = WM.faviconImg(m.url, null, faviconProvider);
  if (fav) { name.prepend(fav); }
  left.appendChild(name);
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
    browser.runtime.sendMessage({type: 'wm:checkNow', id: m.id}).catch(() => {});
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
  for (const {group: g, depth} of flattenGroups(groups)) {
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

  const ids = descendantGroupIds(groups, g.id);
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
    const ids = descendantGroupIds(groups, g.id);
    const list = monitors.filter((m) => ids.has(m.groupId)).map((m) => m.id);
    if (list.length) {
      browser.runtime.sendMessage({type: 'wm:checkNow', id: list}).catch(() => {});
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
  const next = cascadeDeleteGroup(groups, monitors, g);
  await WM.saveGroups(next.groups);
  await WM.saveMonitors(next.monitors);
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
  await WM.saveGroups(applyGroupLayout(groups, entries));
  await reload();
}

async function moveGroup(dragId, targetId, zone) {
  const move = computeGroupMove(groups, dragId, targetId, zone);
  if (!move) { return; }
  await persistGroupLayout(layoutEntries(move.parentId, move.orderedIds));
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
  const excluded = gid ? descendantGroupIds(groups, gid) : new Set();
  for (const g of sortedGroups(groups)) {
    if (excluded.has(g.id)) { continue; }
    addOpt(g.id, groupPath(groups, g));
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
  const cycleError = gid && parentId && descendantGroupIds(groups, gid).has(parentId)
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
  sel.dataset.orig = JSON.stringify(action);
  row.appendChild(sel);
  const extra = actionExtraInput(type, action);
  if (extra) { row.appendChild(extra); }
  row.appendChild(del);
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
    if (extra) {
      // Keep DOM order = column order (select, extra, remove): the sparse
      // auto-placement cursor would otherwise drop the extra input to a
      // second subgrid row after the column-3 remove button.
      row.insertBefore(extra, row.querySelector('.action-remove'));
    }
  });
  actionList.addEventListener('click', (e) => {
    if (e.target.classList.contains('action-remove')) {
      e.target.closest('.action-row').remove();
    }
  });
  dlg.querySelector('#cancelBtn').addEventListener('click', closeDialog);
  dlg.querySelector('#fMode').addEventListener('change', updateModeUI);
  const fInterval = dlg.querySelector('#fInterval');
  const fIntervalHint = dlg.querySelector('#fIntervalHint');
  const validateInterval = () => {
    const raw = fInterval.value.trim();
    const spec = parseIntervalInput(raw);
    const ok = spec != null && !(typeof spec === 'number' && spec <= 0);
    fInterval.setCustomValidity(ok ? '' : t('intervalFormatError'));
    if (!raw) {
      fIntervalHint.textContent = t('intervalHint');
      fIntervalHint.classList.remove('error');
    } else if (!ok) {
      fIntervalHint.textContent = t('intervalFormatError');
      fIntervalHint.classList.add('error');
    } else if (typeof spec === 'number') {
      fIntervalHint.textContent = t('intervalParsedFmt', [fmtIntervalInput(spec), String(spec)]);
      fIntervalHint.classList.remove('error');
    } else {
      // preview the next runs so the expression's meaning is visible;
      // a valid-but-never-firing pattern falls back to the plain echo
      const runs = cronRunPreview(spec.cron);
      fIntervalHint.textContent = runs.length
        ? `${t('intervalCronRunsFmt', [String(runs.length)])}\n${runs.join('\n')}`
        : t('intervalCronFmt', [spec.cron]);
      fIntervalHint.classList.remove('error');
    }
  };
  fInterval.addEventListener('input', validateInterval);
  fInterval.addEventListener('change', validateInterval);
  const fIntervalRandom = dlg.querySelector('#fIntervalRandom');
  const fIntervalRandomHint = dlg.querySelector('#fIntervalRandomHint');
  const validateRandomDelay = () => {
    const raw = fIntervalRandom.value.trim();
    const sec = parseDurationInput(raw);
    fIntervalRandom.setCustomValidity(raw && sec == null ? t('randomDelayFormatError') : '');
    if (!raw) {
      fIntervalRandomHint.textContent = t('randomDelayHint');
      fIntervalRandomHint.classList.remove('error');
    } else if (sec == null) {
      fIntervalRandomHint.textContent = t('randomDelayFormatError');
      fIntervalRandomHint.classList.add('error');
    } else {
      fIntervalRandomHint.textContent = t('intervalParsedFmt', [fmtIntervalInput(sec), String(sec)]);
      fIntervalRandomHint.classList.remove('error');
    }
  };
  fIntervalRandom.addEventListener('input', validateRandomDelay);
  fIntervalRandom.addEventListener('change', validateRandomDelay);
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
  ({
    selector: $('fSelector').value,
    selectorMode: $('fSelectorMode').value,
  } = fmtSelectorInput(WM.parseSelector(m.selector)));
  $('fSelector').dataset.orig = JSON.stringify(m.selector);
  $('fInterval').value = fmtIntervalInput(m.interval);
  $('fIntervalRandom').value = m.intervalRandomDelay == null ? '' : fmtIntervalInput(m.intervalRandomDelay);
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
  ({
    selector: $('fSelector').value,
    selectorMode: $('fSelectorMode').value,
  } = fmtSelectorInput(WM.parseSelector(s.selector)));
  $('fSelector').dataset.orig = JSON.stringify(s.selector);
  $('fInterval').value = fmtIntervalInput(s.interval);
  $('fIntervalRandom').value = s.intervalRandomDelay == null ? '' : fmtIntervalInput(s.intervalRandomDelay);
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
  for (const {group: g} of flattenGroups(groups)) {
    addOpt(g.id, groupPath(groups, g));
  }
  addOpt('', t('noGroup'));
  sel.value = currentId || '';
}

function updateModeUI() {
  const mode = $('fMode').value;
  const key = mode === 'live' ? 'modeLiveHint' : mode === 'dynamic' ? 'modeDynamicHint' : 'modeStaticHint';
  $('modeHint').textContent = t(key);
}

function collectForm() {
  const name = $('fName').value.trim();
  const url = $('fUrl').value.trim();

  const selector = (() => {
    const el = $('fSelector');
    try {
      const orig = JSON.parse(el.dataset.orig || 'null');
      if (orig != null) {
        const fmt = fmtSelectorInput(WM.parseSelector(orig));
        if (el.value === fmt.selector && $('fSelectorMode').value === fmt.selectorMode) {
          return orig;
        }
      }
    } catch {
      // dirty orig — rebuild from the form inputs below
    }
    return parseSelectorInput(el.value, $('fSelectorMode').value);
  })();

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
    const raw = row.querySelector('.action-type').dataset.orig;
    try {
      const orig = raw && JSON.parse(raw);
      if (orig?.type !== type) { throw new Error('no original data'); }
      return orig;
    } catch {
      // fall through to a plain {type} below
    }
    return {type};
  });

  return {
    name,
    url,
    mode: $('fMode').value,
    selector,
    interval: parseIntervalInput($('fInterval').value) || undefined,
    intervalRandomDelay: parseDurationInput($('fIntervalRandom').value) || undefined,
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
    resp = await browser.runtime.sendMessage({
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
    await browser.runtime.sendMessage({type: 'wm:checkNow', id: eid});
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
  const selector = pick.cssSelector || (pick.xpath ? 'xpath: ' + pick.xpath : '');
  if (!selector) { return; }
  openEditor(null);
  $('fSelector').value = selector;
  setSelectorSuggestions([
    {value: pick.cssSelector, label: 'CSS'},
    {value: pick.xpath ? 'xpath: ' + pick.xpath : '', label: 'XPath'},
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
  const monitorsMap = new Map(monitors.map(m => [m.id, m]));
  const list = $('logList');
  list.textContent = '';
  $('logsEmpty').hidden = items.length > 0;
  for (const entry of items) {
    const monitor = monitorsMap.get(entry?.monitorId);
    const isUpdated = !!monitor?.updated;
    const row = el('div', 'log-entry' + (isUpdated ? ' updated' : ''));
    const head = el('div', 'log-head');
    const timeEl = el('span', 'log-time muted', fmtTime(entry.time));
    if (entry.time) { timeEl.title = new Date(entry.time).toLocaleString(); }
    head.appendChild(timeEl);
    let nameEl;
    if (isHttp(entry.url)) {
      nameEl = document.createElement('a');
      nameEl.className = 'log-name link';
      nameEl.href = entry.url;
      nameEl.target = '_blank';
      nameEl.rel = 'noopener';
      nameEl.addEventListener('click', () => {
        if (autoClearUpdated && isUpdated) {
          monitor.updated = false;
          WM.updateMonitor(monitor.id, {updated: monitor.updated});
        }
      });
    } else {
      nameEl = el('span', 'log-name', '');
    }
    nameEl.textContent = entry.name || entry.monitorId || '';
    const fav = WM.faviconImg(entry.url, null, faviconProvider);
    if (fav) { nameEl.prepend(fav); }
    head.appendChild(nameEl);
    const actions = el('div', 'actions');
    const editBtn = el('button', 'btn small', t('editMonitor'));
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openEditor(monitor));
    editBtn.disabled = !monitor;
    actions.appendChild(editBtn);
    const delBtn = el('button', 'btn small danger', t('delete'));
    delBtn.type = 'button';
    delBtn.addEventListener('click', async () => {
      const i = logs.indexOf(entry);
      if (i < 0) { return; }
      logs.splice(i, 1);
      await WM.removeLog(entry);
      populateLogFilter();
      renderLogs();
    });
    actions.appendChild(delBtn);
    head.appendChild(actions);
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
    let trashName;
    if (isHttp(entry.url)) {
      trashName = el('a', 'log-name link');
      trashName.href = entry.url;
      trashName.target = '_blank';
      trashName.rel = 'noopener';
    } else {
      trashName = el('span', 'log-name');
    }
    trashName.textContent = entry.name || entry.id || '(unnamed)';
    const fav = WM.faviconImg(entry.url, null, faviconProvider);
    if (fav) { trashName.prepend(fav); }
    head.appendChild(trashName);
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

function showIoMsg(id, key, kind = '', subs) {
  const msg = $(id);
  clearTimeout(ioMsgTimers.get(id));
  msg.textContent = t(key, subs);
  msg.className = 'io-msg' + (kind ? ' ' + kind : '');
  msg.hidden = false;
  ioMsgTimers.set(id, setTimeout(() => { msg.hidden = true; }, 4000));
}

async function clearLogs() {
  if (!window.confirm(t('confirmClearLogs'))) { return; }
  const filter = $('logFilter').value;
  logs = logs.filter((l) => filter && l.monitorId !== filter);
  await WM.saveLogs(logs);
  populateLogFilter();
  renderLogs();
}

// ---------------------------------------------------------------------------
// Import / export / reset
// ---------------------------------------------------------------------------

// The export picker's checkboxes, one per WM.DEFAULT_EXPORT_SECTIONS key.
function sectionBox(key) {
  return $('export' + key[0].toUpperCase() + key.slice(1));
}

function applyExportSections(stored) {
  const sections = Object.assign({}, WM.DEFAULT_EXPORT_SECTIONS, stored || {});
  for (const key in WM.DEFAULT_EXPORT_SECTIONS) { sectionBox(key).checked = !!sections[key]; }
}

async function persistExportSections() {
  const sections = {};
  for (const key in WM.DEFAULT_EXPORT_SECTIONS) { sections[key] = sectionBox(key).checked; }
  await WM.saveExportSections(sections);
}

async function exportSettings() {
  const data = {app: 'web-monitor', version: 1, exportedAt: new Date().toISOString()};
  if (sectionBox('settings').checked) { data.settings = await WM.getSettings(); }
  if (sectionBox('monitors').checked) { data.monitors = monitors; }
  if (sectionBox('groups').checked) { data.groups = groups; }
  if (sectionBox('logs').checked) { data.logs = logs; }
  if (sectionBox('trash').checked) { data.trash = trash; }
  downloadJSON(data, `web-monitor-settings-${timestamp()}.json`);
}

function onImportFile(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) { return; }
  const reader = new FileReader();
  reader.onload = () => {
    try {
      pendingImport = validateImport(JSON.parse(reader.result));
      $('importOptions').hidden = false;
    } catch (ex) {
      showIoMsg('ioMsg', 'importBad', 'bad', [ex.message]);
    }
  };
  reader.readAsText(file);
}

async function doImport(mode) {
  if (!pendingImport) { return; }
  // the button already chose the mode, so only the destructive one asks again
  if (mode === 'replace' && !window.confirm(t('confirmImportReplace'))) { return; }
  const keyFunc = (x) => x.id;
  // an absent section leaves its store untouched
  const hasGroups = Array.isArray(pendingImport.groups);
  const hasMonitors = Array.isArray(pendingImport.monitors);

  if (hasGroups || hasMonitors) {
    const incoming = dedupeById(
      (pendingImport.monitors || []).map(sanitizeMonitor).filter(Boolean),
    );
    const incomingGroups = dedupeById(
      (pendingImport.groups || []).map(sanitizeGroup).filter(Boolean),
    );
    const groupList = hasGroups ? mergeObjects(groups, incomingGroups, keyFunc, mode) : groups;
    const monitorList = hasMonitors ? mergeObjects(monitors, incoming, keyFunc, mode) : monitors;
    const merged = dropDanglingGroupRefs(groupList, monitorList);
    await WM.saveGroups(merged.groups);
    await WM.saveMonitors(merged.monitors);
  }
  if (Array.isArray(pendingImport.logs)) {
    const incomingLogs = pendingImport.logs.map(sanitizeLog).filter(Boolean);
    const logList = mergeObjects(logs, incomingLogs, logUniqueKey, mode)
      .sort((a, b) => b.time - a.time);
    await WM.saveLogs(logList);
  }
  if (Array.isArray(pendingImport.trash)) {
    const incomingTrash = pendingImport.trash.filter(
      (e) => e && typeof e === 'object' && typeof e.id === 'string' && e.id,
    );
    const trashList = mergeObjects(trash, incomingTrash, keyFunc, mode)
      .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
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
  await browser.storage.local.clear();
  await reload();
}

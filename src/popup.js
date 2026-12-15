import * as WM from './api.mjs';

const {t, fmtTime} = WM.i18n;
const {$, el, AUTO_CLEAR_UPDATED, FAVICON_PROVIDER, isHttp, TOOLBAR_BEHAVIOR} = WM;

const LOG_POPUP_LIMIT = 200;

document.addEventListener('DOMContentLoaded', init);

let autoClearUpdated = AUTO_CLEAR_UPDATED;
let faviconProvider = FAVICON_PROVIDER;
let view = TOOLBAR_BEHAVIOR;
let logs = [];
let monitorMap = new Map();
const shownMonitorIds = new Set();

async function init() {
  WM.i18n.apply();
  $('optionsBtn').addEventListener('click', () => browser.runtime.openOptionsPage());
  $('addMonitorBtn').addEventListener('click', pickElementOnPage);
  const settings = await WM.getSettings();
  autoClearUpdated = settings.autoClearUpdated ?? AUTO_CLEAR_UPDATED;
  faviconProvider = settings.faviconProvider ?? FAVICON_PROVIDER;
  view = settings.toolbarBehavior ?? TOOLBAR_BEHAVIOR;
  if (view === 'logs') {
    $('monitorView').hidden = true;
    $('logView').hidden = false;
    monitorMap = new Map((await WM.getAllMonitors()).map((m) => [m.id, m]));
    logs = await WM.getLogs();
    renderLogs();
  } else {
    await render();
  }
  await refreshAddButton();
  browser.storage.onChanged.addListener(onStorageChanged);
  document.addEventListener('click', () => {
    document.querySelectorAll('.row-menu:not([hidden])').forEach((x) => { x.hidden = true; });
  });
}

const scheduleRefresh = WM.debounce(() => {
  if (view === 'logs') {
    Promise.all([WM.getLogs(), WM.getAllMonitors()]).then(([l, ms]) => {
      logs = l;
      monitorMap = new Map(ms.map((m) => [m.id, m]));
      renderLogs();
    });
  } else {
    render();
  }
});

function onStorageChanged(changes, area) {
  switch (area) {
    case 'local':
      if (changes[WM.SETTINGS_KEY]) {
        autoClearUpdated = (changes[WM.SETTINGS_KEY].newValue || {}).autoClearUpdated ?? AUTO_CLEAR_UPDATED;
        faviconProvider = (changes[WM.SETTINGS_KEY].newValue || {}).faviconProvider ?? FAVICON_PROVIDER;
      }
      if (view === 'logs') {
        const updatedChanged = Object.keys(changes).some((k) =>
          k.startsWith(WM.MON_PREFIX) &&
          changes[k].oldValue?.updated !== changes[k].newValue?.updated);
        if (updatedChanged || Object.keys(changes).some((k) => WM.isLogStorageKey(k))) { scheduleRefresh(); }
      } else if (Object.keys(changes).some((k) => WM.isMonitorStorageKey(k))) {
        scheduleRefresh();
      }
      break;
  }
}

async function refreshAddButton() {
  const btn = $('addMonitorBtn');
  try {
    const tabs = await browser.tabs.query({active: true, currentWindow: true});
    const tab = tabs && tabs[0];
    // tab.url is only exposed for pages the extension may access; internal
    // pages (chrome://, about:, ...) come back empty and cannot host the picker.
    const ok = isHttp(tab?.url);
    btn.disabled = !ok;
    btn.title = ok ? '' : t('pickHint');
  } catch {
    btn.disabled = false;
  }
}

async function pickElementOnPage() {
  try {
    const tabs = await browser.tabs.query({active: true, currentWindow: true});
    const tab = tabs && tabs[0];
    if (tab?.id != null && isHttp(tab.url)) {
      await WM.injectPicker(tab.id);
    }
  } catch (e) {
    console.error('[web-monitor] picker injection failed:', e);
  }
}

function clearUpdated(entry) {
  if (!autoClearUpdated || !entry.monitorId) { return; }
  const m = monitorMap.get(entry.monitorId);
  if (m?.updated) {
    m.updated = false;
    WM.updateMonitor(m.id, {updated: m.updated});
  }
}

// Hover "⋯" menu shared by both views: toggle the monitor's updated flag,
// open its editor in the options page, and optionally delete the row's
// underlying record (log entry or monitor).
function appendRowMenu(head, monitor, onDelete) {
  const menuBtn = el('button', 'btn small menu-btn', '⋯');
  menuBtn.type = 'button';
  menuBtn.title = t('moreActions');
  const menu = el('div', 'row-menu');
  menu.hidden = true;

  const toggleItem = el('button', 'menu-item', '');
  toggleItem.type = 'button';
  toggleItem.disabled = !monitor;
  toggleItem.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!monitor) { return; }
    monitor.updated = !monitor.updated;
    WM.updateMonitor(monitor.id, {updated: monitor.updated});
    menu.hidden = true;
  });

  const editItem = el('button', 'menu-item', t('editMonitor'));
  editItem.type = 'button';
  editItem.disabled = !monitor;
  editItem.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!monitor) { return; }
    await WM.setPendingEdit(monitor.id);
    await browser.runtime.openOptionsPage();
    menu.hidden = true;
  });

  menu.append(toggleItem, editItem);

  if (onDelete) {
    const delItem = el('button', 'menu-item danger', t('delete'));
    delItem.type = 'button';
    delItem.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onDelete();
      menu.hidden = true;
    });
    menu.appendChild(delItem);
  }

  menuBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const opening = menu.hidden;
    toggleItem.textContent = t(monitor?.updated ? 'markNotUpdated' : 'markUpdated');
    document.querySelectorAll('.row-menu').forEach((x) => { x.hidden = true; });
    menu.hidden = !opening;
  });
  head.append(menuBtn, menu);
}

function renderLogs() {
  const list = $('logList');
  list.textContent = '';
  const items = logs.slice(0, LOG_POPUP_LIMIT);
  $('logEmpty').hidden = items.length > 0;

  for (const entry of items) {
    const linked = isHttp(entry.url);
    const monitor = monitorMap.get(entry.monitorId);
    const row = el('a', 'item' + (monitor?.updated ? ' updated' : ''));
    if (linked) {
      row.href = entry.url;
      row.target = '_blank';
      row.rel = 'noopener';
    }
    const head = el('div', 'item-head');
    const fav = WM.faviconImg(entry.url, null, faviconProvider);
    if (fav) { head.appendChild(fav); }
    const name = el('span', 'name' + (linked ? ' link' : ''), entry.name || '(unnamed)');
    name.title = entry.name || '(unnamed)';
    head.appendChild(name);

    appendRowMenu(head, monitor, () => {
      const i = logs.indexOf(entry);
      if (i >= 0) {
        logs.splice(i, 1);
        WM.removeLog(entry);
      }
      renderLogs();
    });
    row.appendChild(head);

    if (entry.content) { row.appendChild(el('div', 'content', entry.content)); }
    if (entry.prev && entry.prev !== entry.content) {
      row.appendChild(el('div', 'meta muted', '← ' + entry.prev));
    }

    const meta = el('div', 'meta muted');
    meta.textContent = fmtTime(entry.time) + (entry.message ? ' · ' + entry.message : '');
    meta.title = new Date(entry.time).toLocaleString();
    row.appendChild(meta);

    row.addEventListener('click', () => clearUpdated(entry));
    list.appendChild(row);
  }
}

async function render() {
  const all = await WM.getAllMonitors();
  const monitors = all
    .filter((m) => m.updated || shownMonitorIds.has(m.id))
    .sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0));
  shownMonitorIds.clear();
  for (const m of monitors) { shownMonitorIds.add(m.id); }
  const list = $('list');
  list.textContent = '';
  $('empty').hidden = monitors.length > 0;
  $('empty').textContent = t(all.length ? 'noUpdates' : 'monitorsEmpty');

  for (const m of monitors) {
    const row = el('a', 'item' + (m.updated ? ' updated' : ''));
    if (isHttp(m.url)) {
      row.href = m.url;
      row.target = '_blank';
      row.rel = 'noopener';
    }
    const head = el('div', 'item-head');
    const fav = WM.faviconImg(m.url, null, faviconProvider);
    if (fav) { head.appendChild(fav); }
    const name = el('span', 'name', m.name || '(unnamed)');
    name.title = m.name || '(unnamed)';
    head.appendChild(name);
    appendRowMenu(head, m, () => {
      WM.deleteMonitor(m.id).catch((e) => console.error('[web-monitor] delete failed:', e));
    });
    row.appendChild(head);

    if (m.content) { row.appendChild(el('div', 'content', m.content)); }

    const meta = el('div', 'meta muted');
    meta.textContent = t('lastUpdated') + ' ' + fmtTime(m.lastUpdated);
    if (m.lastUpdated) { meta.title = new Date(m.lastUpdated).toLocaleString(); }
    row.appendChild(meta);

    if (m.lastError) {
      row.appendChild(el('div', 'error', t('errorLabel') + ': ' + m.lastError));
    }

    row.addEventListener('click', () => {
      if (autoClearUpdated && m.updated) {
        m.updated = false;
        WM.updateMonitor(m.id, {updated: m.updated});
      }
    });
    list.appendChild(row);
  }
}

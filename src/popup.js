import * as WM from './api.mjs';

document.addEventListener('DOMContentLoaded', init);

let autoClearUpdated = false;

async function init() {
  WM.i18n.applyI18n();
  $('optionsBtn').addEventListener('click', () => WM.api.runtime.openOptionsPage());
  $('addMonitorBtn').addEventListener('click', pickElementOnPage);
  const cb = $('autoClearUpdated');
  const settings = await WM.getSettings();
  autoClearUpdated = settings.popupAutoClearUpdated !== false;
  cb.checked = autoClearUpdated;
  cb.addEventListener('change', async () => {
    autoClearUpdated = cb.checked;
    const s = await WM.getSettings();
    await WM.saveSettings(Object.assign({}, s, {popupAutoClearUpdated: autoClearUpdated}));
  });
  await refreshAddButton();
  await render();
  WM.api.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') { return; }
    if (changes[WM.SETTINGS_KEY]) {
      autoClearUpdated = (changes[WM.SETTINGS_KEY].newValue || {}).popupAutoClearUpdated !== false;
      cb.checked = autoClearUpdated;
    }
    if (Object.keys(changes).some((k) => WM.isMonitorStorageKey(k))) {
      render();
    }
  });
}

function $(id) {
  return document.getElementById(id);
}

async function refreshAddButton() {
  const btn = $('addMonitorBtn');
  try {
    const tabs = await WM.api.tabs.query({active: true, currentWindow: true});
    const tab = tabs && tabs[0];
    // tab.url is only exposed for pages the extension may access; internal
    // pages (chrome://, about:, ...) come back empty and cannot host the picker.
    const ok = !!(tab && /^https?:\/\//i.test(tab.url || ''));
    btn.disabled = !ok;
    btn.title = ok ? '' : WM.i18n.t('pickHint');
  } catch {
    btn.disabled = false;
  }
}

async function pickElementOnPage() {
  try {
    const tabs = await WM.api.tabs.query({active: true, currentWindow: true});
    const tab = tabs && tabs[0];
    if (tab && tab.id != null && /^https?:\/\//i.test(tab.url || '')) {
      await WM.injectPicker(tab.id);
    }
  } catch (e) {
    console.error('[web-monitor] picker injection failed:', e);
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined && text !== null) { node.textContent = text; }
  return node;
}

async function render() {
  const all = await WM.getAllMonitors();
  const monitors = all
    .filter((m) => m.updated)
    .sort((a, b) => (b.lastUpdated || 0) - (a.lastUpdated || 0));
  const list = $('list');
  list.textContent = '';
  $('empty').hidden = monitors.length > 0;
  $('empty').textContent = WM.i18n.t(all.length ? 'noUpdates' : 'monitorsEmpty');

  for (const m of monitors) {
    const row = el('a', 'item' + (m.updated ? ' updated' : ''));
    if (/^https?:\/\//i.test(m.url)) {
      row.href = m.url;
      row.target = '_blank';
      row.rel = 'noopener';
    }
    const head = el('div', 'item-head');
    const name = el('span', 'name', m.name || '(unnamed)');
    name.title = m.name || '(unnamed)';
    head.appendChild(name);
    if (m.updated) { head.appendChild(el('span', 'dot', '●')); }
    row.appendChild(head);

    if (m.content) { row.appendChild(el('div', 'content', m.content)); }

    const meta = el('div', 'meta muted');
    meta.textContent =
      WM.i18n.t('lastUpdated') + ' ' + WM.i18n.fmtTime(m.lastUpdated);
    if (m.lastUpdated) { meta.title = new Date(m.lastUpdated).toLocaleString(); }
    row.appendChild(meta);

    if (m.lastError) {
      row.appendChild(el('div', 'error', WM.i18n.t('errorLabel') + ': ' + m.lastError));
    }

    row.addEventListener('click', () => {
      if (autoClearUpdated && m.updated) {
        m.updated = false;
        WM.putMonitor(m);
      }
    });
    list.appendChild(row);
  }
}

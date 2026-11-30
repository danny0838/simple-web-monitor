import * as WM from './api.mjs';

document.addEventListener('DOMContentLoaded', init);

async function init() {
  WM.i18n.applyI18n();
  $('optionsBtn').addEventListener('click', () => WM.api.runtime.openOptionsPage());
  $('addMonitorBtn').addEventListener('click', pickElementOnPage);
  await render();
  WM.api.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && Object.keys(changes).some((k) => WM.isMonitorStorageKey(k))) {
      render();
    }
  });
}

function $(id) {
  return document.getElementById(id);
}

async function pickElementOnPage() {
  try {
    const tabs = await WM.api.tabs.query({active: true, currentWindow: true});
    const tab = tabs && tabs[0];
    if (tab && tab.id != null) {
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
    const row = el('div', 'item' + (m.updated ? ' updated' : ''));

    const head = el('div', 'item-head');
    const name = el('span', 'name', m.name || '(unnamed)');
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

    row.title = m.url;
    row.addEventListener('click', () => {
      if (m.updated) {
        m.updated = false;
        WM.putMonitor(m);
      }
      WM.api.tabs.create({url: m.url}).catch(() => {});
    });
    list.appendChild(row);
  }
}

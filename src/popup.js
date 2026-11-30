import {WM} from './lib/api.mjs';
import {I18N} from './lib/i18n.mjs';

document.addEventListener('DOMContentLoaded', init);

async function init() {
  I18N.applyI18n();
  $('optionsBtn').addEventListener('click', () => WM.api.runtime.openOptions().catch(() => {}));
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

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined && text !== null) { node.textContent = text; }
  return node;
}

async function render() {
  const monitors = await WM.getAllMonitors();
  const list = $('list');
  list.textContent = '';
  $('empty').hidden = monitors.length > 0;

  for (const m of monitors) {
    const row = el('div', 'item' + (m.updated ? ' updated' : ''));

    const head = el('div', 'item-head');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!m.enabled;
    cb.title = I18N.t('fEnabled');
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      m.enabled = cb.checked;
      WM.putMonitor(m);
    });
    const name = el('span', 'name', m.name || '(unnamed)');
    head.append(cb, name);
    if (m.updated) { head.appendChild(el('span', 'dot', '●')); }
    row.appendChild(head);

    if (m.content) { row.appendChild(el('div', 'content', m.content)); }

    const meta = el('div', 'meta muted');
    meta.textContent =
      I18N.t('lastScanned') + ' ' + I18N.fmtTime(m.lastScanned) +
      ' · ' + I18N.t('lastUpdated') + ' ' + I18N.fmtTime(m.lastUpdated);
    row.appendChild(meta);

    if (m.lastError) {
      row.appendChild(el('div', 'error', I18N.t('errorLabel') + ': ' + m.lastError));
    }

    row.title = m.url;
    row.addEventListener('click', () => WM.api.runtime.openOptions().catch(() => {}));
    list.appendChild(row);
  }
}

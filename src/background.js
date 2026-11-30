import * as WM from './api.mjs';

const ALARM_PREFIX = 'wm-';
const LOAD_TIMEOUT_MS = 90000;
const READ_RETRY_MS = 15000;
const READ_POLL_MS = 1000;

let queue = Promise.resolve();

function enqueue(task) {
  queue = queue.then(task).catch((err) => {
    console.error('[web-monitor] task failed:', err);
  });
  return queue;
}

// ---------------------------------------------------------------------------
// Element extraction
// ---------------------------------------------------------------------------

/**
 * Self-contained function injected into pages via scripting.executeScript.
 * Must not reference anything outside its own scope.
 */
function extractElementInPage(selectorType, selector) {
  function norm(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }
  let el;
  if (selectorType === 'xpath') {
    try {
      // 9 === XPathResult.FIRST_ORDERED_NODE_TYPE (avoids relying on the global)
      const r = document.evaluate(selector, document, null, 9, null);
      el = r.singleNodeValue;
    } catch (e) {
      return {found: false, error: 'Invalid XPath: ' + e.message};
    }
  } else {
    try {
      el = document.querySelector(selector);
    } catch (e) {
      return {found: false, error: 'Invalid selector: ' + e.message};
    }
  }
  if (!el) { return {found: false}; }
  let text = el.textContent || '';
  const tag = el.tagName;
  if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && el.value) {
    text += ' ' + el.value;
  }
  return {found: true, text: norm(text)};
}

// ---------------------------------------------------------------------------
// Check implementations
// ---------------------------------------------------------------------------

async function staticRead(monitor) {
  const res = await fetch(monitor.url, {credentials: 'include', redirect: 'follow'});
  if (!res.ok) { throw new Error('HTTP ' + res.status); }
  const html = await res.text();
  if (typeof DOMParser === 'undefined') {
    // Chromium service worker has no DOM — parse in an offscreen document.
    return parseHtmlOffscreen(html, monitor.selectorType, monitor.selector);
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return WM.extractFromDocument(doc, monitor.selectorType, monitor.selector);
}

async function parseHtmlOffscreen(html, selectorType, selector) {
  const offscreen = WM.api.offscreen;
  if (!offscreen) { throw new Error('offscreen API unavailable'); }
  if (!(await offscreen.hasDocument())) {
    await offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: 'Parse fetched HTML for static-mode monitors (DOMParser is unavailable in the service worker).',
    });
  }
  const r = await WM.api.runtime.sendMessage({
    type: 'wm:parseHTML',
    html,
    selectorType,
    selector,
  });
  if (!r) { throw new Error('offscreen parse failed'); }
  return r;
}

async function waitForReady(tabId, deadline) {
  while (Date.now() < deadline) {
    try {
      const r = await WM.api.scripting.executeScript({
        target: {tabId},
        func: () => document.readyState,
      });
      if (r && r[0] && r[0].result === 'complete') { return true; }
    } catch {
      // page may still be navigating; keep polling
    }
    await WM.sleep(500);
  }
  return false;
}

async function dynamicRead(monitor) {
  const tab = await WM.api.tabs.create({url: monitor.url, active: false, pinned: true});
  try {
    await waitForReady(tab.id, Date.now() + LOAD_TIMEOUT_MS);
    const delay = Math.max(0, monitor.dynamicDelay || 0) * 1000;
    if (delay > 0) { await WM.sleep(delay); }

    const readDeadline = Date.now() + READ_RETRY_MS;
    let lastResult = null;
    for (;;) {
      try {
        const r = await WM.api.scripting.executeScript({
          target: {tabId: tab.id},
          func: extractElementInPage,
          args: [monitor.selectorType, monitor.selector],
        });
        lastResult = r && r[0] ? r[0].result : null;
        if (lastResult && lastResult.found) {
          return {found: true, text: lastResult.text};
        }
      } catch (e) {
        lastResult = {found: false, error: String((e && e.message) || e)};
      }
      if (Date.now() >= readDeadline) { break; }
      await WM.sleep(READ_POLL_MS);
    }
    return {
      found: false,
      error: (lastResult && lastResult.error) || 'element not found',
    };
  } finally {
    try {
      await WM.api.tabs.remove(tab.id);
    } catch {
      // tab may already be gone
    }
  }
}

async function readMonitor(monitor) {
  return monitor.mode === 'dynamic' ? dynamicRead(monitor) : staticRead(monitor);
}

// ---------------------------------------------------------------------------
// Change handling
// ---------------------------------------------------------------------------

async function updateBadge() {
  try {
    const monitors = await WM.getAllMonitors();
    const count = monitors.filter((m) => m.updated).length;
    await WM.api.action.setBadgeText({text: count ? String(count) : ''});
    await WM.api.action.setBadgeBackgroundColor({color: '#e11d48'});
  } catch (e) {
    console.error('[web-monitor] badge update failed:', e);
  }
}

async function runCheck(monitor) {
  const scannedAt = Date.now();
  const randomDelay = Math.max(0, monitor.intervalRandomDelay || 0);
  if (randomDelay > 0) { await WM.sleep(Math.random() * randomDelay * 1000); }

  let result;
  try {
    result = await readMonitor(monitor);
    if (!result || !result.found) {
      throw new Error((result && result.error) || 'element not found');
    }
  } catch (e) {
    monitor.lastError = String((e && e.message) || e);
    monitor.lastScanned = scannedAt;
    await WM.putMonitor(monitor);
    await updateBadge();
    return;
  }

  const text = WM.normalizeText(result.text);
  const hash = WM.cyrb53(text);
  const isFirst = !monitor.hasBaseline;
  const changed = !isFirst && hash !== monitor.contentHash;
  const prevContent = monitor.content || '';

  monitor.lastScanned = scannedAt;
  monitor.lastError = '';
  monitor.content = WM.snip(text);
  monitor.contentHash = hash;
  monitor.hasBaseline = true;

  if (isFirst) {
    monitor.lastUpdated = scannedAt;
    monitor.updated = false;
  } else if (changed) {
    monitor.lastUpdated = scannedAt;
    const actions = WM.actionTypes(monitor);
    if (actions.includes('mark')) { monitor.updated = true; }
    if (actions.includes('log')) {
      await WM.addLog({
        time: scannedAt,
        monitorId: monitor.id,
        name: monitor.name,
        url: monitor.url,
        mode: monitor.mode,
        content: WM.snip(text),
        prev: WM.snip(prevContent, 200),
      });
    }
  }

  await WM.putMonitor(monitor);
  await updateBadge();
}

async function runCheckById(id) {
  const monitor = await WM.getMonitor(id);
  if (!monitor || !monitor.enabled) { return; }
  await runCheck(monitor);
}

// ---------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------

async function reconcileAlarms() {
  const monitors = await WM.getAllMonitors();
  const desired = new Map();
  for (const m of monitors) {
    if (m.enabled) {
      desired.set(m.id, Math.max(0.5, (m.interval || 300) / 60));
    }
  }

  const existing = await WM.api.alarms.getAll();
  const byName = new Map(
    existing.filter((a) => a.name.startsWith(ALARM_PREFIX)).map((a) => [a.name, a]),
  );

  for (const [name, alarm] of byName) {
    const id = name.slice(ALARM_PREFIX.length);
    const want = desired.get(id);
    if (want === undefined || Math.abs((alarm.periodInMinutes || 0) - want) > 0.001) {
      await WM.api.alarms.clear(name);
      byName.delete(name);
    }
  }

  for (const [id, periodMin] of desired) {
    const name = ALARM_PREFIX + id;
    if (!byName.has(name)) {
      await WM.api.alarms.create(name, {
        periodInMinutes: periodMin,
        delayInMinutes: Math.min(0.5, periodMin),
      });
    }
  }
}

WM.api.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(ALARM_PREFIX)) { return; }
  const id = alarm.name.slice(ALARM_PREFIX.length);
  enqueue(() => runCheckById(id));
});

WM.api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') { return; }
  if (Object.keys(changes).some((k) => WM.isMonitorStorageKey(k))) {
    reconcileAlarms().catch((e) => console.error('[web-monitor] reconcile failed:', e));
  }
});

// ---------------------------------------------------------------------------
// Context menu: pick an element on the page -> options add-monitor flow
// ---------------------------------------------------------------------------

const menusApi = WM.api.contextMenus || WM.api.menus;
const MENU_PICK_ID = 'wm-pick-element';

async function setupContextMenu() {
  if (!menusApi) { return; }
  await menusApi.removeAll();
  await menusApi.create({
    id: MENU_PICK_ID,
    title: WM.i18n.t('menuPickElement'),
    contexts: ['all'],
  });
}

if (menusApi) {
  menusApi.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_PICK_ID || !tab || tab.id == null) { return; }
    WM.injectPicker(tab.id).catch((e) => {
      console.error('[web-monitor] picker injection failed:', e);
    });
  });
}

WM.api.runtime.onInstalled.addListener(() => {
  setupContextMenu().catch(() => {});
  reconcileAlarms().catch(() => {});
});
WM.api.runtime.onStartup.addListener(() => {
  setupContextMenu().catch(() => {});
  reconcileAlarms().catch(() => {});
});
setupContextMenu().catch(() => {});
reconcileAlarms().catch((e) => console.error('[web-monitor] initial reconcile failed:', e));

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function handleTest(monitor) {
  // monitor may be a partial record from the editor form
  const pseudo = {
    url: monitor.url,
    mode: monitor.mode === 'dynamic' ? 'dynamic' : 'static',
    selectorType: monitor.selectorType === 'xpath' ? 'xpath' : 'css',
    selector: monitor.selector,
    dynamicDelay: Math.max(0, monitor.dynamicDelay || 0),
  };
  try {
    const result = await readMonitor(pseudo);
    if (!result || !result.found) {
      return {
        ok: false,
        found: false,
        error: (result && result.error) || 'element not found',
      };
    }
    const text = WM.normalizeText(result.text);
    const hash = WM.cyrb53(text);
    let changed = null;
    if (monitor.id) {
      const stored = await WM.getMonitor(monitor.id);
      if (stored && stored.hasBaseline) {
        changed = hash !== stored.contentHash;
      }
    }
    return {
      ok: true,
      found: true,
      preview: WM.snip(text, 500),
      hash,
      changed,
    };
  } catch (e) {
    return {ok: false, found: false, error: String((e && e.message) || e)};
  }
}

async function markRead(id) {
  const m = await WM.getMonitor(id);
  if (m && m.updated) {
    m.updated = false;
    await WM.putMonitor(m);
  }
  await updateBadge();
}

async function handleElementPicked(msg) {
  if (msg.cancelled) { return; }
  const pageUrl = String(msg.pageUrl || '');
  if (!/^https?:\/\//i.test(pageUrl)) { return; }
  await WM.setPendingPick({
    cssSelector: msg.cssSelector || '',
    xpath: msg.xpath || '',
    tagName: msg.tagName || '',
    pageTitle: msg.pageTitle || '',
    pageUrl,
  });
  await WM.api.runtime.openOptionsPage();
}

async function markAllRead() {
  const monitors = await WM.getAllMonitors();
  let dirty = false;
  for (const m of monitors) {
    if (m.updated) {
      m.updated = false;
      dirty = true;
    }
  }
  if (dirty) { await WM.saveMonitors(monitors); }
  await updateBadge();
}

WM.api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') { return false; }
  switch (msg.type) {
    case 'wm:test':
      handleTest(msg.monitor || {}).then(sendResponse);
      return true;
    case 'wm:checkNow':
      // fire-and-forget: the check may take a while (dynamic mode); UI refreshes
      // via storage.onChanged when the monitor record is written.
      enqueue(() => runCheckById(msg.id));
      sendResponse({ok: true});
      return false;
    case 'wm:markRead':
      markRead(msg.id).then(() => sendResponse({ok: true}));
      return true;
    case 'wm:elementPicked':
      handleElementPicked(msg)
        .then(() => sendResponse({ok: true}))
        .catch((e) => sendResponse({ok: false, error: String((e && e.message) || e)}));
      return true;
    case 'wm:markAllRead':
      markAllRead().then(() => sendResponse({ok: true}));
      return true;
    default:
      return false;
  }
});

import * as WM from './api.mjs';
import {injectedFunction as extractElementInPage} from './snippet/extractor.mjs';

const {t} = WM.i18n;

const TIMER_ALARM = 'wm-timer';
const ALARM_MIN_DELAY_MS = 30000;
const LOAD_TIMEOUT_MS = 90000;
const READ_POLL_MS = 500;
const RATE_WAIT_MAX_MS = 0x7fffffff; // setTimeout fires immediately when giving a larger number

// Check queue: insertion-ordered Set used as a FIFO queue that doubles as a
// de-dup set (waiting + running). Schedule state lives in storage
// (lastScanned), so losing the in-memory queue to an event page / service
// worker restart is recovered by the next due-scan.
const checkQueue = new Set();
let pumping = false;
let repumpRequested = false;
let repumpTimer = null; // pending setTimeout that re-arms the pump

// Tabs a check currently holds: a dynamic loader tab, or the tab of an
// untracked (dry run or disabled) check. Adoption has to skip them, or another
// monitor on the same URL would take a tab that is still in use and get it
// closed under its feet. Every such tab is closed by its own check and
// tabs.onRemoved drops the id again.
const busyTabs = new Set();

function enqueueCheck(id) {
  if (checkQueue.has(id)) { return; }
  checkQueue.add(id);
  pumpQueue();
}

// Re-run the pump soon: immediately when idle, or right after the current
// pass when a group edit may have changed rate-limit budgets mid-pump.
function requestRepump() {
  if (pumping) {
    repumpRequested = true;
    return;
  }
  pumpQueue();
}

async function pumpQueue() {
  if (pumping) { return; }
  pumping = true;
  if (repumpTimer) {
    clearTimeout(repumpTimer);
    repumpTimer = null;
  }
  try {
    let stalled = 0;
    let minWaitMs = RATE_WAIT_MAX_MS;
    while (checkQueue.size > 0) {
      const id = checkQueue.values().next().value; // oldest entry, O(1)
      const monitor = await WM.getMonitor(id);
      // Manual checks bypass `enabled`; the due-scan only queues enabled monitors.
      if (!monitor) {
        checkQueue.delete(id);
        continue;
      }
      const slot = await acquireGroupSlot(monitor.groupId);
      if (!slot.allowed) {
        // Out of quota: move to the tail so other groups run first.
        checkQueue.delete(id);
        checkQueue.add(id);
        stalled += 1;
        minWaitMs = Math.min(minWaitMs, slot.waitMs || 1000);
        // Once every queued id has been denied, exit the current pump and
        // arm a `setTimeout` for the soonest window's end, which any
        // `enqueueCheck` clears to re-pump immediately.
        if (stalled >= checkQueue.size) {
          repumpTimer = setTimeout(pumpQueue, minWaitMs);
          return;
        }
        continue;
      }
      checkQueue.delete(id);
      stalled = 0;
      minWaitMs = RATE_WAIT_MAX_MS;
      try {
        await runCheck(monitor);
      } catch (err) {
        console.error('[web-monitor] task failed:', err);
      }
    }
  } finally {
    pumping = false;
    if (repumpRequested) {
      repumpRequested = false;
      pumpQueue();
    }
  }
}

// ---------------------------------------------------------------------------
// Group rate limiting
// ---------------------------------------------------------------------------

// Fixed-window counters persisted in storage.session, so a worker restart
// does not silently reset a group's budget. The session scope clears them
// when the browser closes; the object is a lazily loaded write-through cache.
const RATE_WINDOWS_KEY = 'wm.rateWindows';
const groupRateWindows = Object.create(null); // groupId -> {windowStart, count}
let rateWindowsLoaded = false;

async function loadRateWindows() {
  if (rateWindowsLoaded) { return; }
  rateWindowsLoaded = true;
  try {
    const {[RATE_WINDOWS_KEY]: data} = await browser.storage.session.get(RATE_WINDOWS_KEY);
    if (data && typeof data === 'object') {
      for (const [gid, win] of Object.entries(data)) {
        const {windowStart, count} = win || {};
        if (Number.isFinite(windowStart) && Number.isFinite(count)) {
          groupRateWindows[gid] = win;
        }
      }
    }
  } catch (e) {
    console.error('[web-monitor] rate window load failed:', e.message);
  }
}

async function saveRateWindows() {
  try {
    await browser.storage.session.set({[RATE_WINDOWS_KEY]: groupRateWindows});
  } catch (e) {
    console.error('[web-monitor] rate window save failed:', e.message);
  }
}

/**
 * Consume one check slot for the group, if the configured budget allows.
 * Returns {allowed: false, waitMs} (without consuming) when the window is used
 * up. Groups without a limit — and ungrouped monitors — are always allowed.
 * @param {string} groupId
 * @returns {Promise<{allowed: boolean, waitMs?: number}>}
 */
async function acquireGroupSlot(groupId) {
  if (!groupId) { return {allowed: true}; }
  await loadRateWindows();
  const cfg = WM.groupRateConfig(await WM.getGroup(groupId));
  if (!cfg) {
    // Removed or reconfigured to unlimited: drop any persisted window too.
    if (groupRateWindows[groupId] !== undefined) {
      delete groupRateWindows[groupId];
      await saveRateWindows();
    }
    return {allowed: true};
  }
  const now = Date.now();
  let win = groupRateWindows[groupId];
  if (!win || now - win.windowStart >= cfg.windowMs) {
    win = {windowStart: now, count: 0};
    groupRateWindows[groupId] = win;
    await saveRateWindows();
  }
  if (win.count >= cfg.limit) {
    return {allowed: false, waitMs: win.windowStart + cfg.windowMs - now};
  }
  win.count += 1;
  await saveRateWindows();
  return {allowed: true};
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
    return parseHtmlOffscreen(html, monitor.selector);
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return WM.extractFromDocument(doc, monitor.selector);
}

async function parseHtmlOffscreen(html, selector) {
  const offscreen = browser.offscreen;
  if (!offscreen) { throw new Error('offscreen API unavailable'); }
  if (!(await offscreen.hasDocument())) {
    await offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: 'Parse fetched HTML for static-mode monitors (DOMParser is unavailable in the service worker).',
    });
  }
  const r = await browser.runtime.sendMessage({
    type: 'wm:parseHTML',
    html,
    selector,
  });
  if (!r) { throw new Error('offscreen parse failed'); }
  return r;
}

// ---------------------------------------------------------------------------
// Dynamic loader
// ---------------------------------------------------------------------------

const LOADER_WINDOW_KEY = 'wm.loaderWindow';
let loaderWindowId = null;
let loaderWindowLoaded = false;

async function getLoaderWindowId() {
  if (!loaderWindowLoaded) {
    loaderWindowLoaded = true;
    try {
      const {[LOADER_WINDOW_KEY]: id} = await browser.storage.session.get(LOADER_WINDOW_KEY);
      loaderWindowId = Number.isInteger(id) ? id : null;
    } catch {
      loaderWindowId = null;
    }
  }
  return loaderWindowId;
}

async function setLoaderWindowId(id) {
  loaderWindowId = id;
  loaderWindowLoaded = true;
  try {
    if (id == null) {
      await browser.storage.session.remove(LOADER_WINDOW_KEY);
    } else {
      await browser.storage.session.set({[LOADER_WINDOW_KEY]: id});
    }
  } catch {
    // session storage unavailable; in-memory id still works this run
  }
}

/**
 * The dedicated loader window persists across checks: it hosts a placeholder
 * page and each check opens a temporary tab inside it. Created minimized and
 * kept that way; if the user closed it, a fresh one is created.
 * @returns {Promise<number>} window id
 */
async function ensureLoaderWindow() {
  const id = await getLoaderWindowId();
  if (id != null) {
    try {
      await browser.windows.get(id);
      return id;
    } catch {
      await setLoaderWindowId(null);
    }
  }
  const win = await browser.windows.create({
    url: browser.runtime.getURL('loader.html'),
    state: 'minimized',
  });
  await setLoaderWindowId(win.id);
  return win.id;
}

async function reconcileLoaderTab(tab) {
  const updateArgs = {
    ...(('mutedInfo' in tab) && {muted: true}),
    ...(('autoDiscardable' in tab) && {autoDiscardable: false}),
  };
  if (!Object.keys(updateArgs).length) { return; }
  try {
    await browser.tabs.update(tab.id, updateArgs);
  } catch {
    // best effort: the tab may already be closed again
  }
}

/**
 * Wait until the tab finishes loading (tabs.onUpdated status 'complete'),
 * then keep watching for `delay` ms more. Rejects when the tab is closed
 * (tabs.onRemoved) at any point, the reloader fails, or the load timeout
 * elapses.
 * @param {Tab} tab - a tab just created, or an existing live tab to keep
 * @param {object} [opts]
 * @param {number} [opts.timeout]
 * @param {number} [opts.delay]
 * @param {Function} [opts.reloader] - starts a navigation on this tab; it runs
 *   after the listeners are attached and until that navigation has begun no
 *   completion counts, because both browsers report extra ones while they
 *   restore a discarded tab
 * @returns {Promise<void>}
 */
function waitForReady(tab, {timeout = LOAD_TIMEOUT_MS, delay = 0, reloader} = {}) {
  const tabId = tab.id;
  return new Promise((resolve, reject) => {
    let settled = false;
    let loaded = false;
    let delayTimer = null;
    let reloading = typeof reloader === 'function';
    const finish = (fn, arg) => {
      if (settled) { return; }
      settled = true;
      clearTimeout(timer);
      if (delayTimer) { clearTimeout(delayTimer); }
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onRemoved.removeListener(onRemoved);
      fn(arg);
    };
    const onLoaded = () => {
      if (loaded) { return; }
      loaded = true;
      clearTimeout(timer);
      if (delay > 0) {
        delayTimer = setTimeout(() => finish(resolve), delay);
      } else {
        finish(resolve);
      }
    };
    // When reloading a discarded tab:
    // Firefox: {status=complete,url=undefined}
    // (=> {status=complete,url=...})
    // (=> {status=loading})
    // (=> {status=complete})
    // => {status=loading,url=...}
    // => {status=complete}
    // Chromium: {status=unloaded,url=undefined}
    // => {status=loading}
    // => {status=complete}
    const onUpdated = (id, changeInfo) => {
      if (id !== tabId) { return; }
      if (changeInfo.status === 'loading' && reloading && (changeInfo.url || tab.status === 'unloaded')) {
        reloading = false;
        return;
      }
      if (changeInfo.status === 'complete' && !reloading) {
        onLoaded();
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) {
        finish(reject, new Error(loaded ? 'tab closed during delay' : 'tab closed during load'));
      }
    };
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.tabs.onRemoved.addListener(onRemoved);
    const timer = setTimeout(
      () => finish(reject, new Error('page load timed out')),
      timeout,
    );

    if (reloading) {
      Promise.resolve(reloader(tab)).catch((e) => finish(reject, e));
    }
    // The page may have finished loading before the listeners attached.
    // Firefox: a just created tab has status=complete and no url, and soon
    // triggers onUpdated with status=loading and url=...
    // Chromium: a just created tab has status=loading and no url, and soon
    // triggers onUpdated with url=...
    else if (tab.status === 'complete' && tab.url) {
      onLoaded();
    }
  });
}

/**
 * Element read polling on an already-loaded tab; timeout 0 = single attempt.
 * @param {number} tabId
 * @param {object} monitor
 * @param {object} [opts]
 * @param {number} [opts.timeout]
 * @returns {Promise<{found: boolean, text?: string, error?: string}>}
 */
async function readTab(tabId, monitor, {timeout = 0} = {}) {
  const readDeadline = Date.now() + timeout;
  let lastResult;
  for (;;) {
    try {
      const r = await browser.scripting.executeScript({
        target: {tabId},
        func: extractElementInPage,
        args: [monitor.selector],
        injectImmediately: true,
      });
      lastResult = r?.[0]?.result ?? null;
      if (lastResult?.found) {
        return {found: true, text: lastResult.text};
      }
    } catch (e) {
      lastResult = {found: false, error: e.message};
    }
    if (Date.now() >= readDeadline) { break; }
    await WM.sleep(READ_POLL_MS);
  }
  return {
    found: false,
    error: lastResult?.error || 'element not found',
  };
}

async function dynamicRead(monitor) {
  const settings = await WM.getSettings();
  const dynamicLoader = WM.resolveDynamicLoader(settings);
  const createArgs = dynamicLoader === 'window'
    ? {windowId: await ensureLoaderWindow(), url: monitor.url, active: false}
    : dynamicLoader === 'htab'
      ? {url: monitor.url, active: false}
      : {url: monitor.url, active: false, pinned: true};
  const tab = await browser.tabs.create(createArgs);
  busyTabs.add(tab.id);
  if (dynamicLoader === 'htab') {
    browser.tabs.hide(tab.id).catch(() => {}); // async: the tab may close again right away
  }
  reconcileLoaderTab(tab); // async and do best effort
  try {
    const delay = Math.max(0, monitor.dynamicDelay || 0) * 1000;
    await waitForReady(tab, {delay});
    const timeout = Math.max(0, Number(monitor.dynamicReadTimeout) || 0) * 1000;
    return await readTab(tab.id, monitor, {timeout});
  } finally {
    try {
      await browser.tabs.remove(tab.id);
    } catch {
      // tab may already be gone
    }
  }
}

// ---------------------------------------------------------------------------
// Live tabs (mode 'live': the tab stays open and is re-read on every check)
// ---------------------------------------------------------------------------

// Tab ids only live as long as the browser session, so the mapping lives in
// storage.session. After a browser restart the restored pinned tabs are
// adopted again by URL (see adoptLiveTab).
const LIVE_TABS_KEY = 'wm.liveTabs';
const liveTabs = Object.create(null); // monitorId -> {tabId, url}
let liveTabsLoaded = false;

async function loadLiveTabs() {
  if (liveTabsLoaded) { return; }
  liveTabsLoaded = true;
  try {
    const {[LIVE_TABS_KEY]: data} = await browser.storage.session.get(LIVE_TABS_KEY);
    for (const [id, entry] of Object.entries(data || {})) {
      if (Number.isInteger(entry?.tabId) && typeof entry.url === 'string') {
        liveTabs[id] = entry;
      }
    }
  } catch (e) {
    console.error('[web-monitor] live tab load failed:', e.message);
  }
}

async function setLiveTab(monitorId, entry) {
  if (entry) {
    liveTabs[monitorId] = entry;
  } else {
    delete liveTabs[monitorId];
  }
  try {
    await browser.storage.session.set({[LIVE_TABS_KEY]: liveTabs});
  } catch (e) {
    console.error('[web-monitor] live tab save failed:', e.message);
  }
}

function wantsLiveTab(monitor) {
  return monitor?.mode === 'live' && !!monitor.enabled;
}

/**
 * Re-adopt a live tab that outlived its stored id: pinned/hidden tabs are
 * restored with the browser session, so without this every restart would leave
 * an untracked tab behind and open a duplicate. Tabs a running check still
 * holds are skipped, so a monitor never takes over a tab that is in use.
 * @param {object} monitor
 * @param {Set<number>} trackedTabIds tabs already owned by another monitor
 * @returns {Promise<object|null>} the matching tab, if any
 */
async function adoptLiveTab(monitor, trackedTabIds) {
  if (!/^https?:\/\//i.test(String(monitor.url || ''))) { return null; }
  try {
    // `tabs.query({url})` compares match patterns, which cannot carry a port,
    // so match the URL here instead (the extension has no `tabs` permission,
    // but `<all_urls>` exposes `tab.url`).
    const tabs = await browser.tabs.query({url: ["https://*/*", "http://*/*"]});
    // Match extensionId, hidden, mute, and autoDiscardable for better
    // specificity. They are not mandatory since they may not be restored by
    // the browser from the previous session, or may be tweaked by the user.
    const weight = (tab) =>
      (tab.mutedInfo?.extensionId === browser.runtime.id ? 8 : 0) +
      (tab.hidden === true ? 4 : 0) +
      (tab.mutedInfo?.muted === true ? 2 : 0) +
      (tab.autoDiscardable === false ? 1 : 0);
    const candidates = tabs
      .filter(({id, url, pinned, hidden}) => (pinned || hidden)
        && url === monitor.url && !trackedTabIds.has(id) && !busyTabs.has(id))
      .sort((a, b) => weight(b) - weight(a));
    return candidates[0] || null;
  } catch {
    return null;
  }
}

/**
 * The monitor's live tab, opening or navigating it only when needed — an
 * ordinary check never reloads the page, it reads whatever the page currently
 * shows. A `temporary` tab is untracked (dry runs, disabled monitors) and must
 * be closed by the caller; a dry run previews another URL in such a tab, so it
 * never moves the monitor's own tab.
 * @param {object} monitor
 * @param {object} [opts]
 * @param {boolean} [opts.keep]
 * @returns {Promise<{tabId: number, temporary?: boolean}>}
 */
async function ensureLiveTab(monitor, {keep = true} = {}) {
  await loadLiveTabs();
  const delay = Math.max(0, monitor.dynamicDelay || 0) * 1000;
  let entry = liveTabs[monitor.id];
  let owned = null;
  if (entry) {
    try {
      owned = await browser.tabs.get(entry.tabId);
    } catch {
      // closed by the user: forget it and open a fresh tab below
      await setLiveTab(monitor.id, null);
      entry = null;
    }
  }
  // A browser restart clears the stored ids while the pinned live tabs are
  // restored, so adopt such a tab instead of opening a duplicate.
  let adopted = null;
  if (!entry && keep) {
    const tracked = new Set(Object.values(liveTabs).map((e) => e.tabId));
    adopted = await adoptLiveTab(monitor, tracked);
  }
  // A dry run previews the URL it was given: when the monitor's tab is on
  // another page, read a temporary tab instead of navigating the live tab away.
  const previewElsewhere = !keep && !!entry && entry.url !== monitor.url;
  if ((entry || adopted) && !previewElsewhere) {
    const liveTab = adopted || owned;
    const tabId = liveTab.id;
    const loadUrl = !adopted && entry.url !== monitor.url ? monitor.url : null;
    const suspended = !loadUrl && !!liveTab.discarded;
    const reloader = loadUrl
      // the monitor URL was edited: point the same tab at the new page
      ? (tab) => browser.tabs.update(tab.id, {url: loadUrl})
      : suspended
        // a suspended tab has no document yet, so it has to be loaded before reading
        ? (tab) => browser.tabs.reload(tab.id)
        : null;
    if (loadUrl || suspended || adopted) {
      await Promise.all([
        waitForReady(liveTab, {delay, reloader}),
        setLiveTab(monitor.id, {tabId, url: monitor.url}),
        ...(adopted ? [reconcileLoaderTab(liveTab)] : []),
      ]);
    }
    return {tabId};
  }
  const settings = await WM.getSettings();
  const dynamicLoader = WM.resolveDynamicLoader(settings);
  const createArgs = dynamicLoader === 'window'
    ? {windowId: await ensureLoaderWindow(), url: monitor.url, active: false}
    : dynamicLoader === 'htab'
      ? {url: monitor.url, active: false}
      : {url: monitor.url, active: false, pinned: true};
  const tab = await browser.tabs.create(createArgs);
  busyTabs.add(tab.id);
  if (dynamicLoader === 'htab') {
    browser.tabs.hide(tab.id).catch(() => {}); // async: the tab may close again right away
  }
  reconcileLoaderTab(tab); // async and do best effort
  await Promise.all([
    waitForReady(tab, {delay}),
    ...(keep ? [setLiveTab(monitor.id, {tabId: tab.id, url: monitor.url})] : []),
  ]);
  return {tabId: tab.id, temporary: !keep};
}

async function closeLiveTab(monitorId) {
  await loadLiveTabs();
  const entry = liveTabs[monitorId];
  if (!entry) { return; }
  await setLiveTab(monitorId, null);
  try {
    await browser.tabs.remove(entry.tabId);
  } catch {
    // tab may already be gone
  }
}

/**
 * Read the monitor's live tab — nothing is reloaded, only what the page
 * currently shows is read. `keep` (default: enabled monitors only) decides
 * whether a tab opened here stays open; a tab the monitor already owns is never
 * closed by this call.
 * @param {object} monitor
 * @param {object} [opts]
 * @param {boolean} [opts.keep]
 * @returns {Promise<{found: boolean, text?: string, error?: string}>}
 */
async function liveRead(monitor, {keep = !!monitor.enabled} = {}) {
  const {tabId, temporary} = await ensureLiveTab(monitor, {keep});
  try {
    const timeout = Math.max(0, Number(monitor.dynamicReadTimeout) || 0) * 1000;
    return await readTab(tabId, monitor, {timeout});
  } finally {
    if (temporary) {
      try {
        await browser.tabs.remove(tabId);
      } catch {
        // tab may already be gone
      }
    }
  }
}

// The user can close a live tab at any time; dropping the entry here lets the
// next check open (or adopt) a new one instead of failing on a dead id.
browser.tabs.onRemoved.addListener((tabId) => {
  busyTabs.delete(tabId);
  if (!liveTabsLoaded) { return; }
  const monitorId = Object.keys(liveTabs).find((id) => liveTabs[id].tabId === tabId);
  if (monitorId) { setLiveTab(monitorId, null); }
});

async function readMonitor(monitor, opts) {
  // `opts` carries the live-mode read options (see liveRead); other modes ignore it.
  if (monitor.mode === 'dynamic') { return dynamicRead(monitor); }
  if (monitor.mode === 'live') { return liveRead(monitor, opts); }
  return staticRead(monitor);
}

// ---------------------------------------------------------------------------
// Change handling
// ---------------------------------------------------------------------------

async function updateBadge() {
  try {
    const monitors = await WM.getAllMonitors();
    const count = monitors.filter((m) => m.updated).length;
    await browser.action.setBadgeText({text: count ? String(count) : ''});
    await browser.action.setBadgeBackgroundColor({color: '#e11d48'});
  } catch (e) {
    console.error('[web-monitor] badge update failed:', e);
  }
}

// Notification ids are monitor ids (see the notify action), so a click can
// resolve the monitor and open its page.
browser.notifications.onClicked.addListener(async (id) => {
  const monitor = await WM.getMonitor(id);
  if (monitor?.url && /^https?:\/\//i.test(monitor.url)) {
    await browser.tabs.create({url: monitor.url});
  }
  if (monitor?.updated) {
    const settings = await WM.getSettings();
    if (settings.autoClearUpdated !== false) {
      await WM.updateMonitor(id, {updated: false});
      await updateBadge();
    }
  }
});

async function runCheck(monitor) {
  const scannedAt = Date.now();

  let result;
  try {
    result = await readMonitor(monitor);
    if (!result || !result.found) {
      throw new Error(result?.error || 'element not found');
    }
  } catch (e) {
    await WM.updateMonitor(monitor.id, {lastError: e.message, lastScanned: scannedAt});
    await updateBadge();
    return;
  }

  const text = WM.normalizeText(result.text);
  const hash = WM.cyrb53(text);
  // A stored `content` is the baseline; if its hash is missing (imported or
  // older records) recompute it from the stored content so the comparison works.
  const isFirst = monitor.content == null;
  const prevContent = monitor.content;
  const prevHash = (isFirst || monitor.contentHash != null) ? monitor.contentHash : WM.cyrb53(monitor.content);
  const changed = !isFirst && hash !== prevHash;

  const settings = await WM.getSettings();
  const max = WM.snipLength(settings);
  const prevMax = WM.snipLength(settings, 'prevLength', WM.PREV_SNIPPET);
  const content = WM.snip(text, max);
  const prev = prevContent != null ? WM.snip(prevContent, prevMax) : undefined;
  const fields = {
    lastScanned: scannedAt,
    lastError: undefined,
    content,
    contentHash: hash,
  };

  if (isFirst || changed) {
    fields.lastUpdated = scannedAt;
  }

  if (changed) {
    for (const a of monitor.actions || []) {
      const type = a?.type;
      if (!type) { continue; }
      switch (type) {
        case 'mark': {
          fields.updated = true;
          break;
        }
        case 'notify': {
          try {
            await browser.notifications.create(monitor.id, {
              type: 'basic',
              title: monitor.name,
              message: content,
              iconUrl: browser.runtime.getURL('icons/128.png'),
              eventTime: scannedAt,
            });
          } catch (e) {
            console.error('[web-monitor] notification failed:', e.message);
          }
          break;
        }
        case 'log': {
          await WM.addLog({
            time: scannedAt,
            monitorId: monitor.id,
            name: monitor.name,
            url: monitor.url,
            content,
            prev,
            message: a?.message || undefined,
          });
          break;
        }
        case 'post': {
          if (!a.url) { break; }
          // send asynchronously to prevent blocking
          (async () => {
            try {
              const response = await fetch(a.url, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                  cmd: 'wm:update',
                  time: scannedAt,
                  monitorId: monitor.id,
                  name: monitor.name,
                  url: monitor.url,
                  content,
                  prev,
                }),
              });
              if (!response.ok) {
                throw new Error(`${response.status}${response.statusText ? ' ' + response.statusText : ''}`);
              }
            } catch (e) {
              console.error('[web-monitor] failed to POST to "%s": %s', a.url, e.message);
            }
          })();
          break;
        }
        case 'message': {
          if (!a.extensionId) { break; }
          // send message asynchronously to prevent blocking
          (async () => {
            try {
              await browser.runtime.sendMessage(a.extensionId, {
                cmd: 'wm:update',
                time: scannedAt,
                monitorId: monitor.id,
                name: monitor.name,
                url: monitor.url,
                content,
                prev,
              });
            } catch (e) {
              console.error('[web-monitor] failed to send message to extension "%s": %s', a.extensionId, e.message);
            }
          })();
          break;
        }
      }
    }
  }

  await WM.updateMonitor(monitor.id, fields);
  await updateBadge();
}

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

let accessoryTimer = null;

function clearAccessoryTimer() {
  if (!accessoryTimer) { return; }
  clearTimeout(accessoryTimer);
  accessoryTimer = null;
}

/**
 * Enqueue every due monitor (soonest first) and (re)arm the single-shot
 * timer at the earliest future check time. `monitors` may be a subset (the
 * changed records from onChanged); the existing alarm's scheduledTime is
 * then carried over as a candidate since the subset cannot see the other
 * monitors' schedules. Pass null to evaluate all monitors.
 * @param {object[]|null} monitors
 * @param {number} [now]
 * @returns {Promise<void>}
 */
async function reconcileSchedule(monitors, now = Date.now()) {
  try {
    const partial = monitors != null;
    const list = partial ? monitors : await WM.getAllMonitors();
    const sched = list.map((m) => ({m, at: WM.getNextScanTime(m)}));

    const due = sched
      .filter(({at}) => at != null && at <= now)
      .sort((a, b) => a.at - b.at);
    for (const {m} of due) { enqueueCheck(m.id); }

    let earliest = null;
    if (partial) {
      const prevSchedule = (await browser.alarms.get(TIMER_ALARM))?.scheduledTime;
      if (prevSchedule > now) { earliest = prevSchedule; }
    }
    for (const {at} of sched) {
      // Skip unschedulable monitors (at == null) and those with no future scan
      // time — the latter were enqueued above and re-arm via storage.onChanged
      // when their checks complete.
      if (at == null || at <= now) { continue; }
      if (earliest == null || at < earliest) { earliest = at; }
    }

    clearAccessoryTimer();
    await browser.alarms.clear(TIMER_ALARM);
    fireTimer.elapsed = false;

    if (earliest == null) {
      // No future due time to arm. Keep a watchdog alarm when there are
      // schedulable monitors, so a worker restart can still recover.
      if (sched.some(({at}) => at != null)) {
        await browser.alarms.create(TIMER_ALARM, {when: Date.now() + ALARM_MIN_DELAY_MS});
      }
      return;
    }

    await browser.alarms.create(TIMER_ALARM, {when: earliest});
    const delay = earliest - now;
    // Below this delay browsers may clamp alarm firing. Set up accessoryTimer to
    // cover the gap while the worker is alive. The alarm remains as a backstop.
    if (delay < ALARM_MIN_DELAY_MS) {
      accessoryTimer = setTimeout(fireTimer, Math.max(0, delay));
    }
  } catch (ex) {
    console.error('[web-monitor] schedule reconcile failed:', ex);
  }
}

async function fireTimer() {
  if (fireTimer.elapsed) { return; }
  fireTimer.elapsed = true;
  reconcileSchedule();
}

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== TIMER_ALARM) { return; }
  fireTimer();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') { return; }
  if (changes[WM.SETTINGS_KEY]) { applyToolbarPopup(); }
  const keys = Object.keys(changes);
  // Group edits (rate limits, deletion) can unblock checks parked on a
  // rate-limit timer, so re-evaluate the queue right away.
  if (keys.some((k) => WM.isGroupStorageKey(k))) { requestRepump(); }
  if (keys.some((k) => WM.isMonitorStorageKey(k))) {
    // Enqueue newly-due monitors and re-arm the timer for the changed set.
    // Ignore a removed monitor even if it's the source of the current
    // schedule to prevent a large rechecking; the alarm fires without due
    // monitors and gets properly rescheduled at last.
    const monitors = Object.entries(changes).reduce((list, [key, {newValue}]) => {
      if (key.startsWith(WM.MON_PREFIX) && newValue) {
        list.push(newValue);
      }
      return list;
    }, []);
    // Leaving live mode (or disabling/deleting the monitor) releases its tab.
    for (const [key, {oldValue, newValue}] of Object.entries(changes)) {
      if (key.startsWith(WM.MON_PREFIX) && oldValue?.mode === 'live' && !wantsLiveTab(newValue)) {
        closeLiveTab(newValue?.id || key.slice(WM.MON_PREFIX.length));
      }
    }
    reconcileSchedule(monitors);
    updateBadge();
  }
});

// ---------------------------------------------------------------------------
// Context menu: pick an element on the page -> options add-monitor flow
// ---------------------------------------------------------------------------

const MENU_PICK_ID = 'wm-pick-element';

async function setupContextMenu() {
  if (!browser.contextMenus) { return; }
  await browser.contextMenus.removeAll();
  await browser.contextMenus.create({
    id: MENU_PICK_ID,
    title: t('menuPickElement'),
    contexts: ['all'],
    documentUrlPatterns: ['http://*/*', 'https://*/*'],
  });
}

if (browser.contextMenus) {
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_PICK_ID || !tab || tab.id == null) { return; }
    if (!/^https?:\/\//i.test(String(info.pageUrl || ''))) { return; }
    WM.injectPicker(tab.id).catch((e) => {
      console.error('[web-monitor] picker injection failed:', e);
    });
  });
}

browser.runtime.onInstalled.addListener(() => {
  setupContextMenu().catch(() => {});
});

// ---------------------------------------------------------------------------
// Toolbar action: monitor/log popup, or straight to the options page
// ---------------------------------------------------------------------------

async function applyToolbarPopup() {
  try {
    const settings = await WM.getSettings();
    await browser.action.setPopup({popup: settings.toolbarBehavior === 'options' ? '' : 'popup.html'});
  } catch (e) {
    console.error('[web-monitor] toolbar popup setup failed:', e.message);
  }
}

// Only fires while the popup is disabled (toolbarBehavior === 'options').
browser.action.onClicked.addListener(() => {
  browser.runtime.openOptionsPage();
});

const TOOLBAR_INIT_KEY = 'wm.toolbarInited';

// Chromium: The toolbar button configs (e.g., popup, badge) is reset on worker
// session start (e.g., install, re-enable, and browser restart) but not on an
// awake after shutdown.
// Firefox: The toolbar button configs are persistent. Currently do the same
// for simplicity.
async function initToolbar() {
  const {[TOOLBAR_INIT_KEY]: inited} = await browser.storage.session.get(TOOLBAR_INIT_KEY);
  if (inited) { return; }
  browser.storage.session.set({[TOOLBAR_INIT_KEY]: true});
  applyToolbarPopup();
  updateBadge();
}

// Top-level init runs on every worker/event-page load, so the timer and a
// catch-up scan are re-established even after an unexpected teardown.
fireTimer();
initToolbar();

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function handleTest(monitor) {
  try {
    // monitor may be a partial record from the editor form
    const pseudo = WM.newMonitor(monitor);
    // A dry run never keeps a live tab open, but it does reuse the monitor's
    // existing one when there is any.
    const result = await readMonitor(pseudo, {keep: false});
    if (!result || !result.found) {
      return {
        ok: false,
        found: false,
        error: result?.error || 'element not found',
      };
    }
    const text = WM.normalizeText(result.text);
    const hash = WM.cyrb53(text);
    let changed = null;
    if (monitor.id) {
      const stored = await WM.getMonitor(monitor.id);
      if (stored?.content != null) {
        const baselineHash = stored.contentHash ?? WM.cyrb53(stored.content);
        changed = hash !== baselineHash;
      }
    }
    return {
      ok: true,
      found: true,
      preview: WM.snip(text, WM.snipLength(await WM.getSettings())),
      hash,
      changed,
    };
  } catch (e) {
    return {ok: false, found: false, error: e.message};
  }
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
  await browser.runtime.openOptionsPage();
}

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') { return false; }
  switch (msg.type) {
    case 'wm:test':
      handleTest(msg.monitor || {}).then(sendResponse);
      return true;
    case 'wm:checkNow': {
      // fire-and-forget: the check may take a while (dynamic/live modes); UI
      // refreshes via storage.onChanged when the monitor record is written.
      // `id` accepts a single id or an array of ids.
      const ids = Array.isArray(msg.id) ? msg.id : [msg.id];
      for (const id of ids) { enqueueCheck(id); }
      sendResponse({ok: true});
      return false;
    }
    case 'wm:elementPicked':
      handleElementPicked(msg)
        .then(() => sendResponse({ok: true}))
        .catch((e) => sendResponse({ok: false, error: e.message}));
      return true;
    default:
      return false;
  }
});

browser.runtime.onSuspend.addListener(() => {
  browser.storage.local.set({'wm.suspend': {time: Date.now(), message: 'wtf'}});
});

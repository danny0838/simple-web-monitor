/**
 * Integration tests against the live background worker.
 *
 * The suite runs inside an extension page, so browser.* reaches the real event
 * page and storage writes trigger its actual listeners (due-scan, queue pump,
 * rate limiter).
 *
 * NOTE: Run these tests with a clean profile, as there is a side effect of
 * clearing the extension storage. Note the background's in-memory rate-window
 * cache is not reset by session.clear() — use unique group ids per test.
 */

import {expect} from './lib/chai.js';

import {sleep, getMonitor, putMonitor, putGroup, saveSettings, deleteMonitor, cyrb53, supportsHiddenTab} from '../api.mjs';

function pageUrl(text) {
  const html = `<html><body><div id="x">${text}</div></body></html>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function makeMonitor(id, over = {}) {
  return {
    id,
    name: 'test-' + id,
    url: pageUrl('hello'),
    mode: 'static',
    selectorMode: 'first',
    selector: '#x',
    interval: 86400,
    enabled: true,
    actions: [{type: 'mark'}],
    lastScanned: Date.now(),
    createdAt: Date.now(),
    ...over,
  };
}

async function checkNow(id) {
  await browser.runtime.sendMessage({type: 'wm:checkNow', id});
}

async function waitFor(fn, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) { return v; }
    if (Date.now() - start > timeout) { throw new Error('waitFor timed out'); }
    await sleep(50);
  }
}

const waitContent = (id) => waitFor(async () => {
  const m = await getMonitor(id);
  return m?.content != null ? m : null;
});

/**
 * Close whatever a tab-based check may have left open: a failing test skips its
 * own cleanup, and nothing else closes the loader window — the storage clear
 * below only releases tracked live tabs (through the background's
 * storage.onChanged handler). Runs first, while `wm.loaderWindow` is readable.
 */
async function closeLoaderTabs() {
  for (const tab of await browser.tabs.query({pinned: true})) {
    await browser.tabs.remove(tab.id).catch(() => {});
  }
  const {['wm.loaderWindow']: windowId} = await browser.storage.session.get('wm.loaderWindow');
  if (windowId) {
    await browser.windows.remove(windowId).catch(() => {});
  }
}

describe('background.js (integration)', function () {
  this.timeout(20000);
  this.slow(10000);

  afterEach(async () => {
    // Clear the alarm before storage: the sync.clear() onChanged reconcile
    // carries the armed scheduledTime over as a candidate, so clearing
    // afterwards could leave a re-armed alarm behind for the next test.
    await browser.alarms.clear('wm-timer');
    await browser.storage.sync.clear();
    await browser.storage.local.clear();
    await browser.storage.session.clear();
  });

  describe('monitors handling', function () {
    context('checking', function () {
      it('should check and store the baseline content when checkNow requested', async function () {
        const id = 'it-baseline';
        await putMonitor(makeMonitor(id));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('hello');
        expect(m.contentHash).to.be.a('string');
        expect(m.lastScanned).to.be.a('number');
        expect(m.lastUpdated).to.be.a('number');
        expect(m.lastError).to.equal(undefined);
      });

      it('should update lastScanned if content not changed', async function () {
        const id = 'it-nochange';
        await putMonitor(makeMonitor(id, {actions: [{type: 'mark'}, {type: 'log', message: 'it changed'}]}));

        await checkNow(id);
        await waitContent(id);

        const cur = await getMonitor(id);
        await checkNow(id);

        const m = await waitFor(async () => {
          const c = await getMonitor(id);
          return c?.lastScanned > cur.lastScanned ? c : null;
        });
        expect(m.content).to.equal('hello');
        expect(m.contentHash).to.equal(cur.contentHash);
        expect(m.lastScanned).to.be.above(cur.lastScanned);
        expect(m.lastUpdated).to.equal(cur.lastUpdated);
        expect(m.lastError).to.equal(undefined);
        expect(m.updated).to.equal(undefined);

        const {['wm.logs']: logs} = await browser.storage.local.get('wm.logs');
        expect(logs).to.equal(undefined);
      });

      it('should run actions if content changed', async function () {
        const id = 'it-change';
        await putMonitor(makeMonitor(id, {actions: [{type: 'mark'}, {type: 'log', message: 'it changed'}]}));

        await checkNow(id);
        await waitContent(id);

        const cur = await getMonitor(id);
        cur.url = pageUrl('world');
        await putMonitor(cur);
        await checkNow(id);

        const m = await waitFor(async () => {
          const c = await getMonitor(id);
          return c?.lastScanned > cur.lastScanned ? c : null;
        });
        expect(m.content).to.equal('world');
        expect(m.contentHash).to.not.equal(cur.contentHash);
        expect(m.lastScanned).to.be.above(cur.lastScanned);
        expect(m.lastUpdated).to.be.above(cur.lastUpdated);
        expect(m.lastError).to.equal(undefined);
        expect(m.updated).to.equal(true);

        const {['wm.logs']: logs} = await browser.storage.local.get('wm.logs');
        const entry = (logs || []).find((l) => l.monitorId === id);
        expect(entry.name).to.equal(m.name);
        expect(entry.url).to.equal(m.url);
        expect(entry.content).to.equal('world');
        expect(entry.prev).to.equal('hello');
        expect(entry.message).to.equal('it changed');
      });

      it('should record lastError when the URL is invalid', async function () {
        const id = 'it-badurl';
        await putMonitor(makeMonitor(id, {url: 'http://exam[ple.com/'}));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.lastError ? cur : null;
        });

        expect(m.lastError).to.contain('URL');
        expect(m.content).to.equal(undefined);
      });

      it('should record lastError when the request failed', async function () {
        const id = 'it-badrequest';
        // RFC 2606: .invalid domain is never resolved
        await putMonitor(makeMonitor(id, {url: 'http://nonexistent.invalid/'}));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.lastError ? cur : null;
        });

        expect(m.lastError).to.contain('fetch');
        expect(m.content).to.equal(undefined);
      });

      it('should record lastError when the selector matches nothing', async function () {
        const id = 'it-noelem';
        await putMonitor(makeMonitor(id, {selector: '#missing'}));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.lastError ? cur : null;
        });

        expect(m.lastError).to.contain('not found');
        expect(m.content).to.equal(undefined);
      });

      it('should run disabled monitors on manual check', async function () {
        const id = 'it-disabled';
        const preset = Date.now() - 1000;
        await putMonitor(makeMonitor(id, {enabled: false, lastScanned: preset}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('hello');
        expect(m.lastScanned).to.be.above(preset);
      });

      it('should ignore intervalRandomDelay on manual check', async function () {
        const id = 'it-nodelay';
        // Jitter lives in scheduling (getNextScanTime); a manual check must
        // not wait it out — a 1 h delay would time out waitContent otherwise.
        await putMonitor(makeMonitor(id, {intervalRandomDelay: 3600}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('hello');
      });

      it('should mark a disabled monitor updated when a manual check detects a change', async function () {
        const id = 'it-disabled-updated';
        await putMonitor(makeMonitor(id, {
          enabled: false,
          content: 'old',
          contentHash: cyrb53('old'),
        }));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.updated ? cur : null;
        });

        expect(m.updated).to.equal(true);
        expect(m.content).to.equal('hello');
      });
    });

    context('testing', function () {
      it('should test the requested new monitor (no id)', async function () {
        const monitor = makeMonitor();
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('hello');
        expect(r.hash).to.equal(cyrb53('hello'));
        expect(r.changed).to.equal(null);
      });

      it('should test the requested unchecked monitor', async function () {
        const id = 'it-test-nobase';
        const monitor = makeMonitor(id);
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('hello');
        expect(r.hash).to.equal(cyrb53('hello'));
        expect(r.changed).to.equal(null);
      });

      it('should response change=true if content changed', async function () {
        const id = 'it-test-changed';
        await putMonitor(makeMonitor(id, {
          content: 'old',
          contentHash: cyrb53('old'),
        }));

        const monitor = makeMonitor(id, {
          url: pageUrl('world'),
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('world');
        expect(r.hash).to.equal(cyrb53('world'));
        expect(r.changed).to.equal(true);
      });

      it('should response change=false if content not changed', async function () {
        const id = 'it-test-nochange';
        await putMonitor(makeMonitor(id, {
          content: 'hello',
          contentHash: cyrb53('hello'),
        }));

        const monitor = makeMonitor(id);
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('hello');
        expect(r.hash).to.equal(cyrb53('hello'));
        expect(r.changed).to.equal(false);
      });

      it('should response not ok if url not exist', async function () {
        const id = 'it-test-badurl';
        const monitor = makeMonitor(id, {url: 'http://nonexistent.invalid/'});
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(false);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.not.empty;
      });
    });

    $(context).skipIf($.noFixtures)('dynamic mode', function () {
      // served by the runner's fixture server (see test/browser-runner.js);
      // its #x element only exists after JavaScript has run
      const dynamicUrl = () => globalThis.__FIXTURE_URL__('dynamic.html');
      const pinnedTabs = () => browser.tabs.query({pinned: true});
      // poll until the page script adds the element
      const dynamicReadTimeout = 3;

      afterEach(closeLoaderTabs);

      it('should read the rendered element and close the tab again', async function () {
        const id = 'it-dyn-read';
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicReadTimeout}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('rendered');
        expect(m.lastError).to.equal(undefined);

        // the loader tab is closed once the check is done
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should record lastError on a single attempt while the element is missing', async function () {
        const id = 'it-dyn-timeout';
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicReadTimeout: 0}));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.lastError ? cur : null;
        });

        expect(m.lastError).to.contain('not found');
        expect(m.content).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should read after the specified delay', async function () {
        const id = 'it-dyn-delay';
        const now = Date.now();
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicDelay: 1, dynamicReadTimeout: 0}));

        await checkNow(id);
        // a single attempt, so wait for the check to settle either way and let
        // a miss report its lastError instead of a bare waitFor timeout
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.content != null || cur?.lastError ? cur : null;
        });

        expect(Date.now()).to.be.above(now + 1000);
        expect(m.lastError).to.equal(undefined);
        expect(m.content).to.equal('rendered');
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should find nothing on the same page in static mode', async function () {
        const id = 'it-dyn-static';
        await putMonitor(makeMonitor(id, {mode: 'static', url: dynamicUrl()}));

        await checkNow(id);
        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.lastError ? cur : null;
        });

        expect(m.lastError).to.contain('not found');
        expect(m.content).to.equal(undefined);
      });

      it('should read inside the loader window when dynamicLoader is "window"', async function () {
        const id = 'it-dyn-window';
        await saveSettings({dynamicLoader: 'window'});
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicReadTimeout}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('rendered');
        expect(m.lastError).to.equal(undefined);

        const {['wm.loaderWindow']: windowId} = await browser.storage.session.get('wm.loaderWindow');
        expect(windowId).to.be.a('number');
        // the check tab is closed again, only the placeholder page is left
        expect(await browser.tabs.query({windowId})).to.have.lengthOf(1);
      });

      // query({url}) needs the "tabs" permission in Firefox and silently
      // returns nothing without it, so filter the full list by URL manually
      const urlTabs = async () => (await browser.tabs.query({})).filter((t) => t.url === dynamicUrl());

      $(it).skipIf(!supportsHiddenTab(), 'hidden tabs not supported')('should read as a hidden tab when dynamicLoader is "htab"', async function () {
        const id = 'it-dyn-htab';
        await saveSettings({dynamicLoader: 'htab'});
        // the 2 s dynamic delay keeps the hidden tab open long enough to observe
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicDelay: 2, dynamicReadTimeout}));

        await checkNow(id);
        const tabs = await waitFor(async () => {
          const t = await urlTabs();
          return t.length ? t : null;
        });
        expect(tabs).to.have.lengthOf(1);
        expect(tabs[0].hidden).to.equal(true);
        expect(tabs[0].pinned).to.equal(false);

        const m = await waitContent(id);
        expect(m.content).to.equal('rendered');
        expect(m.lastError).to.equal(undefined);
        // no leftover tab from the check, pinned or otherwise
        expect(await urlTabs()).to.have.lengthOf(0);
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should preserve settings edited during a delayed check', async function () {
        const id = 'it-dyn-clobber';
        await putMonitor(makeMonitor(id, {
          mode: 'dynamic',
          url: dynamicUrl(),
          dynamicDelay: 1,
          dynamicReadTimeout: 0,
          name: 'before',
          interval: 10,
        }));

        await checkNow(id);
        // edit the settings while the delayed dynamic read is still in flight
        await sleep(200);
        const mid = await getMonitor(id);
        mid.name = 'after';
        mid.interval = 999;
        await putMonitor(mid);

        const m = await waitFor(async () => {
          const cur = await getMonitor(id);
          return cur?.content != null ? cur : null;
        });

        expect(m.content).to.equal('rendered');
        // the settings changed mid-check must survive the result write-back
        expect(m.name).to.equal('after');
        expect(m.interval).to.equal(999);
      });

      it('should not resurrect a monitor deleted during a delayed check', async function () {
        const id = 'it-dyn-delete';
        await putMonitor(makeMonitor(id, {
          mode: 'dynamic',
          url: dynamicUrl(),
          dynamicDelay: 1,
          dynamicReadTimeout: 0,
        }));

        await checkNow(id);
        await sleep(200);
        await deleteMonitor(id);

        // let the in-flight check finish so any (wrong) write-back can land
        await sleep(2000);
        expect(await getMonitor(id)).to.equal(null);
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });
    });

    context('scheduling', function () {
      it('should run a baseline check for a newly added monitor', async function () {
        const id = 'it-new';
        await putMonitor(makeMonitor(id, {lastScanned: undefined}));

        const m = await waitContent(id);
        const now = Date.now();

        expect(m.content).to.equal('hello');
        expect(m.contentHash).to.be.a('string');
        expect(m.lastScanned).to.be.below(now);
        expect(m.lastUpdated).to.be.a('number');
        expect(m.lastError).to.equal(undefined);
      });

      it('should re-check for due monitors', async function () {
        const a = 'it-recheck-a';
        const b = 'it-recheck-b';
        await putMonitor([
          makeMonitor(a, {interval: 86400}),
          makeMonitor(b, {interval: 1}),
        ]);

        await waitContent(b);

        const a2 = await getMonitor(a);
        const b2 = await getMonitor(b);
        expect(a2.content).to.equal(undefined);
        expect(b2.content).to.equal('hello');
      });

      it('should check due monitors in scheduled-time order', async function () {
        const now = Date.now();
        const x = 'it-dueorder-x';
        const y = 'it-dueorder-y';
        await putMonitor([
          // Older lastScanned but later scheduled time — must run second.
          makeMonitor(x, {interval: 90, lastScanned: now - 100000}),
          makeMonitor(y, {interval: 10, lastScanned: now - 90000}),
        ]);

        await waitContent(x);
        await waitContent(y);

        const mx = await getMonitor(x);
        const my = await getMonitor(y);
        expect(my.lastScanned).to.be.below(mx.lastScanned);
      });

      it('should not schedule disabled monitors', async function () {
        const id = 'it-disabled-sched';
        const preset = Date.now() - 10000;
        await putMonitor(makeMonitor(id, {enabled: false, interval: 1, lastScanned: preset}));

        await sleep(2000);

        const m = await getMonitor(id);
        expect(m.lastScanned).to.equal(preset);
        expect(m.content).to.equal(undefined);
      });
    });

    context('group rate-limiting', function () {
      it('should rate-limit a group, then unblock parked checks when the limit is removed', async function () {
        const gid = 'it-group';
        await putGroup({id: gid, name: gid, rateWindow: 3600, rateLimit: 1, createdAt: Date.now()});

        const a = 'it-rate-a';
        const b = 'it-rate-b';
        await putMonitor([
          makeMonitor(a, {groupId: gid}),
          makeMonitor(b, {groupId: gid}),
        ]);

        // First check consumes the single slot.
        // The second is denied and parks.
        await checkNow([a, b]);
        await sleep(500);
        expect((await getMonitor(a)).content).to.equal('hello');
        expect((await getMonitor(b)).content).to.equal(undefined);

        // The consumed slot is persisted in session storage.
        const {['wm.rateWindows']: rateWindows} = await browser.storage.session.get('wm.rateWindows');
        expect(rateWindows?.[gid]?.count).to.be.at.least(1);

        // Removing the rate limit fires storage.onChanged -> requestRepump, so the
        // parked check runs immediately instead of waiting out the 1 h window.
        await putGroup({id: gid, name: gid, createdAt: Date.now()});
        const mb = await waitContent(b);
        expect(mb.content).to.equal('hello');
      });

      it('should rate-limit a group without blocking unlimited monitors', async function () {
        const gid = 'it-group-cross';
        await putGroup({id: gid, name: gid, rateWindow: 3600, rateLimit: 1, createdAt: Date.now()});

        const a = 'it-cross-a';
        const b = 'it-cross-b';
        const c = 'it-cross-c';
        await putMonitor([
          makeMonitor(a, {groupId: gid}),
          makeMonitor(b, {groupId: gid}),
          makeMonitor(c, {url: pageUrl('world')}),
        ]);

        await checkNow([a, b, c]);
        await sleep(500);
        expect((await getMonitor(a)).content).to.equal('hello');
        expect((await getMonitor(b)).content).to.equal(undefined);
        expect((await getMonitor(c)).content).to.equal('world');
      });

      it('should rate-limit groups with their own rate limits', async function () {
        const gid = 'it-group-multi';
        const gid2 = 'it-group-multi2';
        await putGroup([
          {id: gid, name: gid, rateWindow: 3600, rateLimit: 1, createdAt: Date.now()},
          {id: gid2, name: gid2, rateWindow: 2, rateLimit: 1, createdAt: Date.now()},
        ]);

        const a = 'it-multi-a';
        const b = 'it-multi-b';
        const c = 'it-multi-c';
        const d = 'it-multi-d';
        await putMonitor([
          makeMonitor(a, {groupId: gid}),
          makeMonitor(b, {groupId: gid}),
          makeMonitor(c, {groupId: gid2}),
          makeMonitor(d, {groupId: gid2}),
        ]);

        await checkNow([a, b, c, d]);
        await sleep(500);
        expect((await getMonitor(a)).content).to.equal('hello');
        expect((await getMonitor(b)).content).to.equal(undefined);
        expect((await getMonitor(c)).content).to.equal('hello');
        expect((await getMonitor(d)).content).to.equal(undefined);

        // The rate window for gid2 should be 2s instead of 1h.
        const md = await waitContent(d);
        expect(md.content).to.equal('hello');
      });
    });
  });
});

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
import {MochaQuery as $} from './helpers.mjs';

import {
  sleep,
  getMonitor,
  putMonitor,
  putGroup,
  saveSettings,
  deleteMonitor,
  cyrb64s,
  supportsHiddenTab,
  getLogs,
} from '../api.mjs';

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

async function waitFor(fn, timeout = 10000) {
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
  return m?.lastError || m?.content != null ? m : null;
});

/**
 * Close whatever a tab-based check may have left open: a failing test skips its
 * own cleanup, and nothing else closes the loader window — the storage clear
 * below only releases tracked live tabs (through the background's
 * storage.onChanged handler). Runs first, while `wm.loaderWindow` is readable.
 * A live tab is pinned, or hidden in `htab` mode (`hidden` is undefined where
 * the platform has no hidden tabs).
 */
async function closeLoaderTabs() {
  const tabIds = (await browser.tabs.query({}))
    .filter(({pinned, hidden}) => pinned || hidden)
    .map(({id}) => id);
  if (tabIds.length) {
    // a tab closed in the meantime fails the batch, but the others still close
    await browser.tabs.remove(tabIds).catch(() => {});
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
    // Clear the alarm before storage: the storageArea.clear() triggers an
    // onChanged reconcile that carries the armed scheduledTime over as a
    // candidate, so clearing afterwards could leave a re-armed alarm behind
    // for the next test.
    await browser.alarms.clear('wm-timer');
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

        expect(await getLogs()).to.eql([]);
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

        const entry = (await getLogs()).find((l) => l.monitorId === id);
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
        const m = await waitContent(id);

        expect(m.lastError).to.contain('URL');
        expect(m.content).to.equal(undefined);
      });

      it('should record lastError when the request failed', async function () {
        const id = 'it-badrequest';
        // RFC 2606: .invalid domain is never resolved
        await putMonitor(makeMonitor(id, {url: 'http://nonexistent.invalid/'}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.lastError).to.contain('fetch');
        expect(m.content).to.equal(undefined);
      });

      it('should record lastError when the selector matches nothing', async function () {
        const id = 'it-noelem';
        await putMonitor(makeMonitor(id, {selector: '#missing'}));

        await checkNow(id);
        const m = await waitContent(id);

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
          contentHash: cyrb64s('old'),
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
        expect(r.hash).to.equal(cyrb64s('hello'));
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
        expect(r.hash).to.equal(cyrb64s('hello'));
        expect(r.changed).to.equal(null);
      });

      it('should response change=true if content changed', async function () {
        const id = 'it-test-changed';
        await putMonitor(makeMonitor(id, {
          content: 'old',
          contentHash: cyrb64s('old'),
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
        expect(r.hash).to.equal(cyrb64s('world'));
        expect(r.changed).to.equal(true);
      });

      it('should response change=false if content not changed', async function () {
        const id = 'it-test-nochange';
        await putMonitor(makeMonitor(id, {
          content: 'hello',
          contentHash: cyrb64s('hello'),
        }));

        const monitor = makeMonitor(id);
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('hello');
        expect(r.hash).to.equal(cyrb64s('hello'));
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

      it('should read a json body with a json selector', async function () {
        const id = 'it-test-json';
        const monitor = makeMonitor(id, {
          url: 'data:application/json;charset=utf-8,' + encodeURIComponent('{"title": " v2 ", "n": 7}'),
          selector: {type: 'json', expr: '$.title'},
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('v2');
        expect(r.hash).to.equal(cyrb64s('v2'));
      });

      it('should read a text-typed selector as the whole body', async function () {
        const id = 'it-test-text';
        const monitor = makeMonitor(id, {
          url: 'data:text/plain;charset=utf-8,' + encodeURIComponent('line one\nline two'),
          selector: {type: 'text', expr: ''},
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('line one line two');
      });

      it('should parse an unknown content type as xml', async function () {
        const id = 'it-test-xml-fallback';
        const monitor = makeMonitor(id, {
          url: 'data:application/octet-stream;charset=utf-8,' + encodeURIComponent('<doc><b id="x">deep</b></doc>'),
          selector: '#x',
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(true);
        expect(r.found).to.equal(true);
        expect(r.preview).to.equal('deep');
      });

      it('should not find an element in a well-formed xml body that lacks it', async function () {
        const id = 'it-test-xmlnomatch';
        const monitor = makeMonitor(id, {
          url: 'data:application/octet-stream;charset=utf-8,' + encodeURIComponent('<doc></doc>'),
          selector: '#x',
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(false);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('element not found');
      });

      it('should report a body that is not well-formed xml', async function () {
        const id = 'it-test-notmarkup';
        const monitor = makeMonitor(id, {
          url: 'data:image/png;base64,AAAA',
          selector: '#x',
        });
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor,
        });
        expect(r.ok).to.equal(false);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('not well-formed');
      });
    });

    $(context).skipIf($.noFixtures)('dynamic mode', function () {
      // served by the runner's fixture server (see test/browser-runner.js);
      // its #x element is created by the page script as soon as the page runs
      const dynamicUrl = () => globalThis.__FIXTURE_URL__('dynamic.html');
      // same page, but #x only arrives 600 ms later
      const lateUrl = () => globalThis.__FIXTURE_URL__('late.html');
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

        // the loader tab is closed once the check is done and never tracked
        expect(await pinnedTabs()).to.have.lengthOf(0);
        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(liveTabs?.[id]).to.equal(undefined);
      });

      it('should record lastError on a single attempt while the element is missing', async function () {
        const id = 'it-dyn-timeout';
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: lateUrl(), dynamicReadTimeout: 0}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.lastError).to.contain('not found');
        expect(m.content).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should read after the specified delay', async function () {
        const id = 'it-dyn-delay';
        const now = Date.now();
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), dynamicDelay: 1, dynamicReadTimeout: 0}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(Date.now()).to.be.above(now + 1000);
        expect(m.lastError).to.equal(undefined);
        expect(m.content).to.equal('rendered');
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should find nothing on the same page in static mode', async function () {
        const id = 'it-dyn-static';
        await putMonitor(makeMonitor(id, {mode: 'static', url: dynamicUrl()}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.lastError).to.contain('not found');
        expect(m.content).to.equal(undefined);
      });

      it('should record lastError for a text typed selector', async function () {
        const id = 'it-dyn-texttype';
        await putMonitor(makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), selector: {type: 'text', expr: ''}, dynamicReadTimeout: 0}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.lastError).to.contain('bad selector type');
        expect(m.content).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should report a json typed selector as an error on a dry run', async function () {
        const id = 'it-dyn-jsontype';
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor(id, {mode: 'dynamic', url: dynamicUrl(), selector: {type: 'json', expr: '$.x'}, dynamicReadTimeout: 0}),
        });

        expect(r.ok).to.equal(false);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('bad selector type');
        expect(await pinnedTabs()).to.have.lengthOf(0);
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

        const m = await waitContent(id);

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

    $(context).skipIf($.noFixtures)('live mode', function () {
      // served by the runner's fixture server (see test/browser-runner.js)
      const urlA = () => globalThis.__FIXTURE_URL__('live-a.html');
      const urlB = () => globalThis.__FIXTURE_URL__('live-b.html');
      const pinnedTabs = () => browser.tabs.query({pinned: true});
      // poll a little so a check that catches the tab mid-load recovers
      const dynamicReadTimeout = 3;

      // tabs.query({url}) treats the value as a match pattern, which cannot
      // carry the fixture server's port, so filter by hand
      const tabsOnUrl = async (url) => (await browser.tabs.query({})).filter((tab) => tab.url === url);

      // waitContent only proves the first read; a later round has to wait for the
      // next check to complete, because content is already set
      const recheck = async (id, prev) => {
        await checkNow(id);
        return waitFor(async () => {
          const m = await getMonitor(id);
          return m.lastScanned > prev.lastScanned ? m : null;
        });
      };

      afterEach(closeLoaderTabs);

      it('should not keep a tab open for a dry run', async function () {
        const id = 'it-live-test';
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}),
        });

        expect(r.ok).to.equal(true);
        expect(r.preview).to.equal('live A');
        expect(await pinnedTabs()).to.have.lengthOf(0);
        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(liveTabs?.[id]).to.equal(undefined);
      });

      it('should report a text typed selector as an error on a dry run', async function () {
        const id = 'it-live-texttype';
        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor(id, {mode: 'live', url: urlA(), selector: {type: 'text', expr: ''}, dynamicReadTimeout: 0}),
        });

        expect(r.ok).to.equal(false);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('bad selector type');
        expect(await pinnedTabs()).to.have.lengthOf(0);
      });

      it('should reuse an existing live tab for a dry run without closing it', async function () {
        const id = 'it-live-test-keep';
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        const first = await waitContent(id);

        expect(first.content).to.equal('live A');
        const {['wm.liveTabs']: before} = await browser.storage.session.get('wm.liveTabs');
        const tabId = before?.[id]?.tabId;
        expect(tabId).to.be.a('number');

        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}),
        });

        expect(r.ok).to.equal(true);
        expect(r.preview).to.equal('live A');

        // the dry run reads the tab the monitor already owns and leaves it open
        expect(await pinnedTabs()).to.have.lengthOf(1);
        const {['wm.liveTabs']: after} = await browser.storage.session.get('wm.liveTabs');
        expect(after?.[id]?.tabId).to.equal(tabId);
      });

      it('should preview another URL in a temporary tab', async function () {
        const id = 'it-live-test-temp';
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        const first = await waitContent(id);

        expect(first.content).to.equal('live A');
        const {['wm.liveTabs']: before} = await browser.storage.session.get('wm.liveTabs');
        const tabId = before?.[id]?.tabId;
        expect(tabId).to.be.a('number');

        const r = await browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor(id, {mode: 'live', url: urlB(), dynamicReadTimeout}),
        });

        expect(r.ok).to.equal(true);
        expect(r.preview).to.equal('live B');

        // the monitor's own tab was not navigated and the temporary one is gone
        expect((await browser.tabs.get(tabId)).url).to.equal(urlA());
        expect(await pinnedTabs()).to.have.lengthOf(1);
        const {['wm.liveTabs']: after} = await browser.storage.session.get('wm.liveTabs');
        expect(after?.[id]?.tabId).to.equal(tabId);
        expect(after?.[id]?.url).to.equal(urlA());

        // the next check still reads the live page
        await browser.scripting.executeScript({
          target: {tabId},
          func: () => document.getElementById('x').textContent = 'live A mod',
          injectImmediately: true,
        });
        await checkNow(id);
        const again = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > first.lastScanned ? c : null;
        });

        expect(again.content).to.equal('live A mod');
        expect(again.lastError).to.equal(undefined);
      });

      it('should not keep a tab open when the monitor is disabled', async function () {
        const id = 'it-live-off';
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout, enabled: false}));

        await checkNow(id);
        const m = await waitContent(id);

        expect(m.content).to.equal('live A');
        expect(m.lastError).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(0);
        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(liveTabs?.[id]).to.equal(undefined);
      });

      it('should keep the tab open, re-read it, and close it when leaving live mode', async function () {
        const id = 'it-live';
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        const first = await waitContent(id);
        expect(first.content).to.equal('live A');
        expect(first.lastError).to.equal(undefined);

        // the tab stays open after the check and is tracked in session storage
        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        const tabId = liveTabs?.[id]?.tabId;
        expect(tabId).to.be.a('number');
        expect(await pinnedTabs()).to.have.lengthOf(1);

        // the next check reads the same tab without reloading it
        await browser.scripting.executeScript({
          target: {tabId},
          func: () => document.getElementById('x').textContent = 'live A mod',
          injectImmediately: true,
        });
        await checkNow(id);
        const again = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > first.lastScanned ? c : null;
        });
        expect(again.content).to.equal('live A mod');
        expect(again.lastError).to.equal(undefined);

        // an edited URL navigates the same tab instead of opening another one
        await putMonitor(Object.assign({}, again, {url: urlB()}));
        await checkNow(id);
        const moved = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.content === 'live B' ? c : null;
        });
        expect(moved.lastError).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(1);

        // a tab the user closed is forgotten and opened again on the next check
        await browser.tabs.remove(tabId);
        await checkNow(id);
        const reopened = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > moved.lastScanned ? c : null;
        });
        expect(reopened.content).to.equal('live B');
        expect(reopened.lastError).to.equal(undefined);
        expect(await pinnedTabs()).to.have.lengthOf(1);

        // switching the monitor out of live mode releases its tab
        await putMonitor(Object.assign({}, reopened, {mode: 'static'}));
        await waitFor(async () => ((await pinnedTabs()).length === 0 ? true : null));
        const {['wm.liveTabs']: releasedTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(releasedTabs?.[id]).to.equal(undefined);
      });

      it('should reload a discarded live tab before reading it', async function () {
        const id = 'it-live-discarded';
        // one read attempt, so the check only passes once the reload has settled
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout: 0}));

        await checkNow(id);
        const first = await waitContent(id);

        expect(first.content).to.equal('live A');
        const {['wm.liveTabs']: tracked} = await browser.storage.session.get('wm.liveTabs');
        expect(tracked?.[id]?.tabId).to.be.a('number');
        // the check must not have left a second tab on the page behind
        expect(await tabsOnUrl(urlA())).to.have.lengthOf(1);

        // the browser can suspend the tab between checks
        await browser.tabs.discard(tracked[id].tabId);

        await checkNow(id);
        const again = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > first.lastScanned ? c : null;
        });

        expect(again.lastError).to.equal(undefined);
        expect(again.content).to.equal('live A');

        // still exactly one tab for that page, reloaded and still tracked
        const onUrl = await tabsOnUrl(urlA());
        expect(onUrl).to.have.lengthOf(1);
        expect(onUrl[0].discarded).to.equal(false);
        const {['wm.liveTabs']: after} = await browser.storage.session.get('wm.liveTabs');
        expect(after?.[id]?.tabId).to.equal(onUrl[0].id);
      });

      it('should adopt a pinned tab using priority extensionId > muted > autoDiscardable', async function () {
        const id = 'it-live-adopt';

        const tabs = await Promise.all([
          (async () => {
            const tab = await browser.tabs.create({url: urlA(), pinned: true, active: false});
            await browser.tabs.update(tab.id, {muted: true, autoDiscardable: false});
            return tab;
          })(),
          (async () => {
            const tab = await browser.tabs.create({url: urlA(), pinned: true, active: false});
            await browser.tabs.update(tab.id, {muted: true});
            await browser.tabs.update(tab.id, {muted: false});
            return tab;
          })(),
          (async () => {
            const tab = await browser.tabs.create({url: urlA(), pinned: true, active: false});
            await browser.tabs.update(tab.id, {autoDiscardable: false});
            return tab;
          })(),
          (async () => {
            const tab = await browser.tabs.create({url: urlA(), pinned: true, active: false});
            return tab;
          })(),
        ]);
        await sleep(300);
        await Promise.all(tabs.map((tab, i) => {
          return browser.scripting.executeScript({
            target: {tabId: tab.id},
            func: (label) => { document.getElementById('x').textContent = label; },
            args: [`tab${i}`],
            injectImmediately: true,
          });
        }));

        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        let prev = await waitContent(id);
        expect(prev.content).to.equal('tab0');
        await browser.tabs.remove(tabs[0].id);

        prev = await recheck(id, prev);
        expect(prev.content).to.equal('tab1');
        await browser.tabs.remove(tabs[1].id);

        prev = await recheck(id, prev);
        expect(prev.content).to.equal('tab2');
        await browser.tabs.remove(tabs[2].id);

        prev = await recheck(id, prev);
        expect(prev.content).to.equal('tab3');
        await browser.tabs.remove(tabs[3].id);

        // no tab for that page
        const onUrl = await tabsOnUrl(urlA());
        expect(onUrl).to.have.lengthOf(0);
      });

      $(it).skipIf(!supportsHiddenTab(), 'hidden tabs not supported')('should adopt a hidden tab using priority extensionId > hidden > autoDiscardable', async function () {
        const id = 'it-live-adopt-hidden';
        // the hidden (htab) tab outranks a pinned tab that only opts out of auto
        // discard, but not a pinned tab this extension has muted
        const tabExt = await browser.tabs.create({url: urlA(), pinned: true, active: false});
        await browser.tabs.update(tabExt.id, {muted: true});
        const tabHidden = await browser.tabs.create({url: urlA(), active: false});
        await browser.tabs.hide(tabHidden.id);
        const tabAd = await browser.tabs.create({url: urlA(), pinned: true, active: false});
        await browser.tabs.update(tabAd.id, {autoDiscardable: false});
        const tabs = [tabExt, tabHidden, tabAd];

        await waitFor(async () => {
          const loaded = await Promise.all(tabs.map((tab) => browser.tabs.get(tab.id)));
          return loaded.every((tab) => tab.status === 'complete') ? true : null;
        });
        await Promise.all(tabs.map((tab, i) => {
          return browser.scripting.executeScript({
            target: {tabId: tab.id},
            func: (label) => { document.getElementById('x').textContent = label; },
            args: [`tab${i}`],
            injectImmediately: true,
          });
        }));

        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        let prev = await waitContent(id);
        expect(prev.content).to.equal('tab0');
        await browser.tabs.remove(tabExt.id);

        prev = await recheck(id, prev);
        expect(prev.content).to.equal('tab1');
        // the hidden tab was adopted and stays hidden
        const {['wm.liveTabs']: tracked} = await browser.storage.session.get('wm.liveTabs');
        expect(tracked?.[id]?.tabId).to.equal(tabHidden.id);
        const adopted = await browser.tabs.get(tabHidden.id);
        expect(adopted.pinned).to.equal(false);
        expect(adopted.hidden).to.equal(true);
        await browser.tabs.remove(tabHidden.id);

        prev = await recheck(id, prev);
        expect(prev.content).to.equal('tab2');
        await browser.tabs.remove(tabAd.id);

        // no tab for that page
        expect(await tabsOnUrl(urlA())).to.have.lengthOf(0);
      });

      it('should not adopt a tab another check is still using', async function () {
        const liveId = 'it-live-adopt-busy';
        // a dry run is not queued behind the pump, so this delayed dynamic one
        // keeps a tab on the same URL while the live check runs
        const dryRun = browser.runtime.sendMessage({
          type: 'wm:test',
          monitor: makeMonitor('it-live-adopt-busy-dyn', {mode: 'dynamic', url: urlA(), dynamicDelay: 4, dynamicReadTimeout}),
        });
        const held = await waitFor(async () => {
          const tabs = await tabsOnUrl(urlA());
          return tabs.length ? tabs : null;
        });
        expect(held).to.have.lengthOf(1);

        await putMonitor(makeMonitor(liveId, {mode: 'live', url: urlA(), dynamicReadTimeout}));
        await checkNow(liveId);
        const m = await waitContent(liveId);

        expect(m.content).to.equal('live A');
        expect(m.lastError).to.equal(undefined);
        const {['wm.liveTabs']: tracked} = await browser.storage.session.get('wm.liveTabs');
        const tabId = tracked?.[liveId]?.tabId;
        expect(tabId).to.be.a('number');
        // the live check opened its own tab instead of taking the busy one
        expect(tabId).to.not.equal(held[0].id);
        expect(await tabsOnUrl(urlA())).to.have.lengthOf(2);

        const r = await dryRun;
        expect(r.ok).to.equal(true);
        expect(r.preview).to.equal('live A');

        // the dry run closes its own tab and leaves the live one alone
        const left = await waitFor(async () => {
          const tabs = await tabsOnUrl(urlA());
          return tabs.length === 1 ? tabs : null;
        }, 9000);
        expect(left[0].id).to.equal(tabId);
        expect(left[0].pinned).to.equal(true);
      });

      it('should keep the tab in the loader window when dynamicLoader is "window"', async function () {
        const id = 'it-live-window';
        await saveSettings({dynamicLoader: 'window'});
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        const first = await waitContent(id);

        expect(first.content).to.equal('live A');
        expect(first.lastError).to.equal(undefined);

        const {['wm.loaderWindow']: windowId} = await browser.storage.session.get('wm.loaderWindow');
        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        const tabId = liveTabs?.[id]?.tabId;
        expect(windowId).to.be.a('number');
        expect(tabId).to.be.a('number');

        // the live tab stays open inside the loader window instead of as a pinned tab
        expect((await browser.tabs.get(tabId)).windowId).to.equal(windowId);
        expect(await pinnedTabs()).to.have.lengthOf(0);

        // the next check reads the same tab again
        await browser.scripting.executeScript({
          target: {tabId},
          func: () => document.getElementById('x').textContent = 'live A mod',
          injectImmediately: true,
        });
        await checkNow(id);
        const again = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > first.lastScanned ? c : null;
        });

        expect(again.content).to.equal('live A mod');
        expect(again.lastError).to.equal(undefined);
        const {['wm.liveTabs']: sameTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(sameTabs?.[id]?.tabId).to.equal(tabId);
      });

      $(it).skipIf(!supportsHiddenTab(), 'hidden tabs not supported')('should keep a hidden tab open when dynamicLoader is "htab"', async function () {
        const id = 'it-live-htab';
        await saveSettings({dynamicLoader: 'htab'});
        await putMonitor(makeMonitor(id, {mode: 'live', url: urlA(), dynamicReadTimeout}));

        await checkNow(id);
        const first = await waitContent(id);

        expect(first.content).to.equal('live A');
        expect(first.lastError).to.equal(undefined);

        const {['wm.liveTabs']: liveTabs} = await browser.storage.session.get('wm.liveTabs');
        const tabId = liveTabs?.[id]?.tabId;
        expect(tabId).to.be.a('number');

        // hidden instead of pinned, and tabs.hide() is fired best effort
        const tab = await waitFor(async () => {
          const t = await browser.tabs.get(tabId);
          return t.hidden ? t : null;
        });
        expect(tab.pinned).to.equal(false);
        expect(await pinnedTabs()).to.have.lengthOf(0);
        // the check must not have left a second tab on the page behind
        expect(await tabsOnUrl(urlA())).to.have.lengthOf(1);

        // the next check reads the same hidden tab again
        await browser.scripting.executeScript({
          target: {tabId},
          func: () => document.getElementById('x').textContent = 'live A mod',
          injectImmediately: true,
        });
        await checkNow(id);
        const again = await waitFor(async () => {
          const c = await getMonitor(id);
          return c.lastScanned > first.lastScanned ? c : null;
        });

        expect(again.content).to.equal('live A mod');
        expect(again.lastError).to.equal(undefined);
        const {['wm.liveTabs']: sameTabs} = await browser.storage.session.get('wm.liveTabs');
        expect(sameTabs?.[id]?.tabId).to.equal(tabId);
        // still only the live tab on the page, which afterEach recycles
        expect(await tabsOnUrl(urlA())).to.have.lengthOf(1);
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

        // The consumed slots are persisted in session storage as sliding-window
        // logs of check timestamps.
        const {['wm.rateWindows']: rateWindows} = await browser.storage.session.get('wm.rateWindows');
        expect(rateWindows?.[gid]?.length).to.be.at.least(1);
        expect(rateWindows[gid].every(Number.isFinite)).to.be.true;

        // Removing the rate limit fires storage.onChanged -> requestRepump, so the
        // parked check runs immediately instead of waiting out the 1 h window.
        await putGroup({id: gid, name: gid, createdAt: Date.now()});
        const mb = await waitContent(b);
        expect(mb.content).to.equal('hello');
      });

      it('should release a parked check when the logged check ages out of the window', async function () {
        const gid = 'it-group-slide';
        await putGroup({id: gid, name: gid, rateWindow: 2, rateLimit: 1, createdAt: Date.now()});

        const a = 'it-slide-a';
        const b = 'it-slide-b';
        await putMonitor([
          makeMonitor(a, {groupId: gid}),
          makeMonitor(b, {groupId: gid}),
        ]);

        const started = Date.now();
        await checkNow([a, b]);
        await sleep(300);
        expect((await getMonitor(a)).content).to.equal('hello');
        expect((await getMonitor(b)).content).to.equal(undefined);

        // No group edit here: b runs on the pump timer once a's timestamp ages
        // out of the rolling window, not at a fixed window boundary.
        const mb = await waitContent(b);
        expect(mb.content).to.equal('hello');
        expect(Date.now() - started).to.be.at.least(2000);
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

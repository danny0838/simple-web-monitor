import {expect} from './lib/chai.js';
import sinon from './lib/sinon-esm.js';

import * as api from "../api.mjs";

const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// In-memory fake of a browser.storage area covering the call shapes used
// by api.mjs: get(string|array|null), set(object), remove(string|array).
class StubStorageArea {
  constructor() {
    this.data = new Map();
  }

  async get(keys) {
    if (keys == null) {
      return Object.fromEntries(this.data.entries());
    }

    if (typeof keys === "string") {
      const value = this.data.get(keys);
      if (value === undefined) {
        return {};
      }
      return {[keys]: value};
    }

    if (Array.isArray(keys)) {
      const result = {};
      for (const k of keys) {
        const value = this.data.get(k);
        if (value === undefined) { continue; }
        result[k] = value;
      }
      return result;
    }

    const result = {};
    for (const [k, v] of Object.entries(keys)) {
      let value = this.data.get(k);
      if (value === undefined) { value = v; }
      if (value === undefined) { continue; }
      result[k] = value;
    }
    return result;
  }

  async getKeys() {
    return Array.from(this.data.keys());
  }

  async set(items) {
    for (const [k, v] of Object.entries(items)) {
      this.data.set(k, v);
    }
  }

  async remove(keys) {
    if (typeof keys === 'string') {
      keys = [keys];
    }
    for (const k of keys) {
      this.data.delete(k);
    }
  }

  async clear() {
    this.data.clear();
  }
}

describe('api.mjs', function () {
  let sync, local;

  beforeEach(function () {
    sync = new StubStorageArea();
    local = new StubStorageArea();
    sinon.stub(browser.storage, 'sync').value(sync);
    sinon.stub(browser.storage, 'local').value(local);
  });

  afterEach(function () {
    sinon.restore();
  });

  describe('newMonitor()', function () {
    it('should return a new monitor object when passing no preset', function () {
      const now = Date.now();

      for (const preset of [undefined, null, false, 0, 'x']) {
        expect(api.newMonitor(preset))
          .to.be.an('object')
          .that.satisfies((monitor) => {
            expect(monitor).to.have.property('id')
              .that.matches(REGEX_UUID);

            expect(monitor).to.have.property('createdAt')
              .that.closeTo(now, 500);

            return true;
          })
          .and.deep.includes({
            name: '',
            url: '',
            mode: 'static',
            selectorMode: 'first',
            selector: '',
            interval: 86400,
            intervalRandomDelay: 0,
            dynamicDelay: 0,
            dynamicReadTimeout: 0,
            actions: [{type: 'mark'}],
            enabled: true,
            groupId: '',
            content: null,
            contentHash: null,
            lastScanned: null,
            lastUpdated: null,
            lastError: null,
            updated: false,
          });
      }
    });

    context('.id', function () {
      it('should keep a provided id', function () {
        expect(api.newMonitor({id: 'fixed-id'}).id).to.equal('fixed-id');
      });

      it('should generate an id for missing or invalid id', function () {
        for (const preset of [{}, {id: ''}, {id: 42}, null, 'x']) {
          expect(api.newMonitor(preset).id).to.match(REGEX_UUID);
        }
      });
    });

    context('.createdAt', function () {
      it('should keep a provided createdAt', function () {
        expect(api.newMonitor({createdAt: 1234567890}).createdAt).to.equal(1234567890);
      });

      it('should default to now', function () {
        expect(api.newMonitor({}).createdAt).to.be.closeTo(Date.now(), 500);
      });
    });

    context('.name', function () {
      it('should coerce to string', function () {
        expect(api.newMonitor({name: 123}).name).to.equal('123');
      });
    });

    context('.url', function () {
      it('should coerce to string', function () {
        expect(api.newMonitor({url: 456}).url).to.equal('456');
      });
    });

    context('.selector', function () {
      it('should coerce to string', function () {
        expect(api.newMonitor({selector: 789}).selector).to.equal('789');
      });
    });

    context('.groupId', function () {
      it('should coerce to string', function () {
        expect(api.newMonitor({groupId: 1}).groupId).to.equal('1');
      });
    });

    context('.mode', function () {
      it('should only accept dynamic', function () {
        expect(api.newMonitor({mode: 'dynamic'}).mode).to.equal('dynamic');
        for (const mode of ['bogus', undefined, 'static']) {
          expect(api.newMonitor({mode}).mode).to.equal('static');
        }
      });
    });

    context('.selectorMode', function () {
      it('should only accept all', function () {
        expect(api.newMonitor({selectorMode: 'all'}).selectorMode).to.equal('all');
        for (const selectorMode of ['bogus', undefined, 'first']) {
          expect(api.newMonitor({selectorMode}).selectorMode).to.equal('first');
        }
      });
    });

    context('.interval', function () {
      it('should parse int and default to 86400', function () {
        expect(api.newMonitor({interval: '60'}).interval).to.equal(60);
        expect(api.newMonitor({interval: 'abc'}).interval).to.equal(86400);
        expect(api.newMonitor({interval: 0}).interval).to.equal(86400);
        expect(api.newMonitor({}).interval).to.equal(86400);
      });
    });

    context('.intervalRandomDelay', function () {
      it('should clamp to a non-negative integer', function () {
        expect(api.newMonitor({intervalRandomDelay: -5}).intervalRandomDelay).to.equal(0);
        expect(api.newMonitor({intervalRandomDelay: 'x'}).intervalRandomDelay).to.equal(0);
        expect(api.newMonitor({intervalRandomDelay: 12.9}).intervalRandomDelay).to.equal(12);
      });
    });

    context('.dynamicDelay', function () {
      it('should clamp to a non-negative integer', function () {
        expect(api.newMonitor({dynamicDelay: -5}).dynamicDelay).to.equal(0);
        expect(api.newMonitor({dynamicDelay: 'x'}).dynamicDelay).to.equal(0);
        expect(api.newMonitor({dynamicDelay: 3}).dynamicDelay).to.equal(3);
      });
    });

    context('.dynamicReadTimeout', function () {
      it('should clamp to a non-negative integer', function () {
        expect(api.newMonitor({dynamicReadTimeout: -3}).dynamicReadTimeout).to.equal(0);
        expect(api.newMonitor({dynamicReadTimeout: 'x'}).dynamicReadTimeout).to.equal(0);
        expect(api.newMonitor({dynamicReadTimeout: '7'}).dynamicReadTimeout).to.equal(7);
      });
    });

    context('.actions', function () {
      it('should default to mark', function () {
        expect(api.newMonitor({}).actions).to.eql([{type: 'mark'}]);
        expect(api.newMonitor({actions: 'bogus'}).actions).to.eql([{type: 'mark'}]);
      });

      it('should normalize to mark/log objects', function () {
        expect(api.newMonitor({actions: []}).actions).to.eql([]);
        expect(api.newMonitor({
          actions: ['mark', 'log', 'bogus', {type: 'log'}, null, {type: 'mark'}],
        }).actions).to.eql([{type: 'mark'}, {type: 'log'}, {type: 'log'}, {type: 'mark'}]);
      });
    });

    context('.enabled', function () {
      it('should keep false and default true', function () {
        expect(api.newMonitor({enabled: false}).enabled).to.equal(false);
        expect(api.newMonitor({}).enabled).to.equal(true);
        expect(api.newMonitor({enabled: 0}).enabled).to.equal(true);
      });
    });

    context('.content', function () {
      it('should preserve value and default null', function () {
        expect(api.newMonitor({content: 'abc'}).content).to.equal('abc');
        expect(api.newMonitor({content: undefined}).content).to.equal(null);
      });
    });

    context('.contentHash', function () {
      it('should preserve value and default null', function () {
        expect(api.newMonitor({contentHash: 'h1'}).contentHash).to.equal('h1');
        expect(api.newMonitor({}).contentHash).to.equal(null);
      });
    });

    context('.lastScanned', function () {
      it('should preserve value and default null', function () {
        expect(api.newMonitor({lastScanned: 111}).lastScanned).to.equal(111);
        expect(api.newMonitor({}).lastScanned).to.equal(null);
      });
    });

    context('.lastUpdated', function () {
      it('should preserve value and default null', function () {
        expect(api.newMonitor({lastUpdated: 222}).lastUpdated).to.equal(222);
        expect(api.newMonitor({}).lastUpdated).to.equal(null);
      });
    });

    context('.lastError', function () {
      it('should preserve value and default null', function () {
        expect(api.newMonitor({lastError: 'err'}).lastError).to.equal('err');
        expect(api.newMonitor({}).lastError).to.equal(null);
      });
    });

    context('.updated', function () {
      it('should coerce to boolean', function () {
        expect(api.newMonitor({updated: 1}).updated).to.equal(true);
        expect(api.newMonitor({updated: 'x'}).updated).to.equal(true);
        expect(api.newMonitor({}).updated).to.equal(false);
      });
    });
  });

  describe('newGroup()', function () {
    it('should return a group with defaults', function () {
      const now = Date.now();
      const g = api.newGroup();
      expect(g.name).to.equal('');
      expect(g.parentId).to.equal('');
      expect(g.order).to.equal(null);
      expect(g.createdAt).to.be.closeTo(now, 500);
      expect(g).to.not.have.property('rateWindow');
      expect(g).to.not.have.property('rateLimit');
    });

    context('.id', function () {
      it('should keep a provided id', function () {
        expect(api.newGroup({id: 'g1'}).id).to.equal('g1');
      });

      it('should generate an id for missing or invalid id', function () {
        expect(api.newGroup({}).id).to.match(REGEX_UUID);
        expect(api.newGroup({id: ''}).id).to.match(REGEX_UUID);
      });
    });

    context('.name', function () {
      it('should coerce to string', function () {
        expect(api.newGroup({name: 'Group'}).name).to.equal('Group');
        expect(api.newGroup({name: 123}).name).to.equal('123');
      });
    });

    context('.parentId', function () {
      it('should coerce to string', function () {
        expect(api.newGroup({parentId: 'p1'}).parentId).to.equal('p1');
        expect(api.newGroup({parentId: 7}).parentId).to.equal('7');
      });
    });

    context('.order', function () {
      it('should keep a numeric order', function () {
        expect(api.newGroup({order: 2.5}).order).to.equal(2.5);
      });

      it('should null out non-numeric order', function () {
        expect(api.newGroup({order: 'abc'}).order).to.equal(null);
        expect(api.newGroup({order: undefined}).order).to.equal(null);
      });
    });

    context('.rateWindow', function () {
      it('should keep a positive int when rateLimit is also positive', function () {
        expect(api.newGroup({rateWindow: 60.7, rateLimit: 5}).rateWindow).to.equal(60);
      });

      it('should be omitted unless both rate fields are positive', function () {
        for (const preset of [
          {rateWindow: 60},
          {rateWindow: 0, rateLimit: 5},
          {rateWindow: -1, rateLimit: -2},
        ]) {
          expect(api.newGroup(preset)).to.not.have.any.keys('rateWindow', 'rateLimit');
        }
      });
    });

    context('.rateLimit', function () {
      it('should keep a positive int when rateWindow is also positive', function () {
        expect(api.newGroup({rateWindow: 60, rateLimit: 5}).rateLimit).to.equal(5);
      });

      it('should be omitted without a positive rateWindow', function () {
        for (const preset of [{rateLimit: 5}, {rateWindow: 0, rateLimit: 5}]) {
          expect(api.newGroup(preset)).to.not.have.any.keys('rateWindow', 'rateLimit');
        }
      });
    });

    context('.createdAt', function () {
      it('should keep a provided createdAt', function () {
        expect(api.newGroup({createdAt: 42}).createdAt).to.equal(42);
      });

      it('should default to now', function () {
        expect(api.newGroup({}).createdAt).to.be.closeTo(Date.now(), 500);
      });
    });
  });

  describe('newLog()', function () {
    it('should return a log entry with defaults', function () {
      const e = api.newLog();
      expect(e).to.deep.include({
        monitorId: '',
        name: '',
        url: '',
        mode: '',
        content: '',
        prev: '',
      });
    });

    context('.time', function () {
      it('should keep a provided time', function () {
        expect(api.newLog({time: 1234}).time).to.equal(1234);
      });

      it('should default to now', function () {
        expect(api.newLog({}).time).to.be.closeTo(Date.now(), 500);
        expect(api.newLog({time: 'abc'}).time).to.be.closeTo(Date.now(), 500);
      });
    });

    context('.monitorId', function () {
      it('should coerce to string', function () {
        expect(api.newLog({monitorId: 'm1'}).monitorId).to.equal('m1');
        expect(api.newLog({monitorId: 7}).monitorId).to.equal('7');
      });
    });

    context('.name', function () {
      it('should coerce to string', function () {
        expect(api.newLog({name: 'Mon'}).name).to.equal('Mon');
        expect(api.newLog({name: null}).name).to.equal('');
      });
    });

    context('.url', function () {
      it('should coerce to string', function () {
        expect(api.newLog({url: 'https://x'}).url).to.equal('https://x');
      });
    });

    context('.mode', function () {
      it('should whitelist mode', function () {
        expect(api.newLog({mode: 'static'}).mode).to.equal('static');
        expect(api.newLog({mode: 'dynamic'}).mode).to.equal('dynamic');
        expect(api.newLog({mode: 'bogus'}).mode).to.equal('');
        expect(api.newLog({mode: undefined}).mode).to.equal('');
      });
    });

    context('.content', function () {
      it('should coerce to string', function () {
        expect(api.newLog({content: 'new'}).content).to.equal('new');
        expect(api.newLog({content: 42}).content).to.equal('42');
      });
    });

    context('.prev', function () {
      it('should coerce to string', function () {
        expect(api.newLog({prev: 'old'}).prev).to.equal('old');
      });
    });
  });

  describe('uid()', function () {
    it('should return a uuid', function () {
      expect(api.uid()).to.match(REGEX_UUID);
      expect(api.uid()).to.match(REGEX_UUID);
    });

    it('should return unique ids', function () {
      expect(api.uid()).to.not.equal(api.uid());
    });

    it('should fall back to a wm- id when crypto.randomUUID is unavailable', function () {
      sinon.stub(crypto, 'randomUUID').value(undefined);
      expect(api.uid()).to.match(/^wm-[a-z0-9]+-[a-z0-9]+$/);
    });
  });

  describe('cyrb53()', function () {
    it('should be deterministic', function () {
      expect(api.cyrb53('hello')).to.equal(api.cyrb53('hello'));
      expect(api.cyrb53('hello', 42)).to.equal(api.cyrb53('hello', 42));
    });

    it('should return a 16-char hex string', function () {
      expect(api.cyrb53('hello')).to.match(/^[0-9a-f]{16}$/);
    });

    it('should differ for different input or seed', function () {
      expect(api.cyrb53('hello')).to.not.equal(api.cyrb53('world'));
      expect(api.cyrb53('hello')).to.not.equal(api.cyrb53('hello', 1));
    });
  });

  describe('normalizeText()', function () {
    it('should collapse whitespace and trim', function () {
      expect(api.normalizeText('  a \n\t b   c  ')).to.equal('a b c');
      expect(api.normalizeText('x')).to.equal('x');
    });

    it('should handle nullish input', function () {
      expect(api.normalizeText(null)).to.equal('');
      expect(api.normalizeText(undefined)).to.equal('');
      expect(api.normalizeText('')).to.equal('');
    });
  });

  describe('snip()', function () {
    it('should return normalized text under the limit unchanged', function () {
      expect(api.snip('  hello   world  ', 100)).to.equal('hello world');
    });

    it('should truncate with ellipsis over the limit', function () {
      expect(api.snip('abcdefghij', 5)).to.equal('abcde…');
    });

    it('should use CONTENT_SNIPPET as default limit', function () {
      const long = 'x'.repeat(api.CONTENT_SNIPPET + 10);
      const out = api.snip(long);
      expect(out).to.have.lengthOf(api.CONTENT_SNIPPET + 1);
      expect(out.endsWith('…')).to.equal(true);
    });
  });

  describe('snipLength()', function () {
    it('should read the requested settings key', function () {
      expect(api.snipLength({contentLength: 123})).to.equal(123);
      expect(api.snipLength({prevLength: 77}, 'prevLength')).to.equal(77);
    });

    it('should floor non-integer values', function () {
      expect(api.snipLength({contentLength: 12.9})).to.equal(12);
    });

    it('should fall back on missing, zero, or invalid values', function () {
      expect(api.snipLength({}, 'contentLength', 500)).to.equal(500);
      expect(api.snipLength({contentLength: 0}, 'contentLength', 500)).to.equal(500);
      expect(api.snipLength({contentLength: -3}, 'contentLength', 500)).to.equal(500);
      expect(api.snipLength({contentLength: 'abc'}, 'contentLength', 500)).to.equal(500);
      expect(api.snipLength(null, 'contentLength', 500)).to.equal(500);
      expect(api.snipLength({contentLength: 'abc'})).to.equal(api.CONTENT_SNIPPET);
    });
  });

  describe('escapeHtml()', function () {
    it('should escape special characters', function () {
      expect(api.escapeHtml(`<a href="x">&'</a>`))
        .to.equal('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
    });

    it('should handle nullish input', function () {
      expect(api.escapeHtml(null)).to.equal('');
      expect(api.escapeHtml(undefined)).to.equal('');
      expect(api.escapeHtml(42)).to.equal('42');
    });
  });

  describe('actionTypes()', function () {
    it('should map action objects and strings to type names', function () {
      expect(api.actionTypes({actions: [{type: 'mark'}, {type: 'log'}, 'mark', null]}))
        .to.eql(['mark', 'log', 'mark']);
    });

    it('should return empty array for missing or non-array actions', function () {
      expect(api.actionTypes({})).to.eql([]);
      expect(api.actionTypes({actions: 'bogus'})).to.eql([]);
      expect(api.actionTypes({actions: null})).to.eql([]);
    });
  });

  describe('parseSelector()', function () {
    it('should strip xpath: prefix', function () {
      expect(api.parseSelector('xpath://div/span')).to.eql({type: 'xpath', selector: '//div/span'});
      expect(api.parseSelector('xpath:  //a  ')).to.eql({type: 'xpath', selector: '//a'});
    });

    it('should strip css: prefix', function () {
      expect(api.parseSelector('css:.cls')).to.eql({type: 'css', selector: '.cls'});
      expect(api.parseSelector('css:  .cls  ')).to.eql({type: 'css', selector: '.cls'});
    });

    it('should default to css without prefix', function () {
      expect(api.parseSelector('.cls')).to.eql({type: 'css', selector: '.cls'});
      expect(api.parseSelector('')).to.eql({type: 'css', selector: ''});
      expect(api.parseSelector(null)).to.eql({type: 'css', selector: ''});
    });
  });

  describe('extractFromDocument()', function () {
    function doc(html) {
      return new DOMParser().parseFromString(html, 'text/html');
    }

    it('should extract css first match normalized', function () {
      const d = doc('<div class="a">  hello   <b>world</b> </div><div class="a">other</div>');
      expect(api.extractFromDocument(d, '.a', 'first'))
        .to.eql({found: true, text: 'hello world'});
    });

    it('should extract css all matches joined with comma', function () {
      const d = doc('<p class="x">one</p><p class="x">two</p>');
      expect(api.extractFromDocument(d, '.x', 'all'))
        .to.eql({found: true, text: 'one, two'});
    });

    it('should extract xpath matches', function () {
      const d = doc('<ul><li>i1</li><li>i2</li></ul>');
      expect(api.extractFromDocument(d, 'xpath://li', 'all'))
        .to.eql({found: true, text: 'i1, i2'});
      expect(api.extractFromDocument(d, 'xpath://li', 'first'))
        .to.eql({found: true, text: 'i1'});
    });

    it('should return found:false for no match', function () {
      const d = doc('<div>nothing</div>');
      expect(api.extractFromDocument(d, '.missing', 'first')).to.eql({found: false});
      expect(api.extractFromDocument(d, 'xpath://missing', 'all')).to.eql({found: false});
    });

    it('should return an error for invalid selector', function () {
      const d = doc('<div>x</div>');
      const r = api.extractFromDocument(d, 'css:[[[', 'first');
      expect(r.found).to.equal(false);
      expect(r.error).to.be.a('string').and.contain('Invalid selector');
    });

    it('should include form control values', function () {
      const d = doc('<input class="f" value="typed text">');
      expect(api.extractFromDocument(d, '.f', 'first'))
        .to.eql({found: true, text: 'typed text'});
    });
  });

  describe('groupRateConfig()', function () {
    it('should return null for missing group or non-positive values', function () {
      expect(api.groupRateConfig(null)).to.equal(null);
      expect(api.groupRateConfig({})).to.equal(null);
      expect(api.groupRateConfig({rateWindow: 0, rateLimit: 5})).to.equal(null);
      expect(api.groupRateConfig({rateWindow: 60, rateLimit: 0})).to.equal(null);
      expect(api.groupRateConfig({rateWindow: -1, rateLimit: -2})).to.equal(null);
    });

    it('should return windowMs and limit for valid values', function () {
      expect(api.groupRateConfig({rateWindow: 60, rateLimit: 5}))
        .to.eql({windowMs: 60000, limit: 5});
    });
  });

  describe('isMonitorStorageKey()', function () {
    it('should match index, settings, and monitor keys', function () {
      expect(api.isMonitorStorageKey('wm.index')).to.equal(true);
      expect(api.isMonitorStorageKey('wm.settings')).to.equal(true);
      expect(api.isMonitorStorageKey('wm.m.abc')).to.equal(true);
    });

    it('should not match group, log, or other keys', function () {
      expect(api.isMonitorStorageKey('wm.gindex')).to.equal(false);
      expect(api.isMonitorStorageKey('wm.g.abc')).to.equal(false);
      expect(api.isMonitorStorageKey('wm.logs')).to.equal(false);
      expect(api.isMonitorStorageKey('other')).to.equal(false);
    });
  });

  describe('isGroupStorageKey()', function () {
    it('should match group index and group keys', function () {
      expect(api.isGroupStorageKey('wm.gindex')).to.equal(true);
      expect(api.isGroupStorageKey('wm.g.abc')).to.equal(true);
    });

    it('should not match monitor, log, or other keys', function () {
      expect(api.isGroupStorageKey('wm.index')).to.equal(false);
      expect(api.isGroupStorageKey('wm.m.abc')).to.equal(false);
      expect(api.isGroupStorageKey('wm.settings')).to.equal(false);
      expect(api.isGroupStorageKey('wm.logs')).to.equal(false);
      expect(api.isGroupStorageKey('other')).to.equal(false);
    });
  });

  describe('getIndex()', function () {
    it('should return [] when unset and the stored array otherwise', async function () {
      expect(await api.getIndex()).to.eql([]);
      sync.data.set('wm.index', ['a', 'b']);
      expect(await api.getIndex()).to.eql(['a', 'b']);
    });
  });

  describe('getAllMonitors()', function () {
    it('should map index ids to records in order', async function () {
      expect(await api.getAllMonitors()).to.eql([]);
      sync.data.set('wm.index', ['a', 'b', 'missing']);
      sync.data.set('wm.m.a', {id: 'a'});
      sync.data.set('wm.m.b', {id: 'b'});
      expect(await api.getAllMonitors()).to.eql([{id: 'a'}, {id: 'b'}]);
    });
  });

  describe('getMonitor()', function () {
    it('should return the record or null', async function () {
      expect(await api.getMonitor('x')).to.equal(null);
      sync.data.set('wm.m.x', {id: 'x', name: 'n'});
      expect(await api.getMonitor('x')).to.eql({id: 'x', name: 'n'});
    });
  });

  describe('putMonitor()', function () {
    it('should append new ids to the index once', async function () {
      const m = api.newMonitor({id: 'm1'});
      await api.putMonitor(m);
      await api.putMonitor(m);
      expect(sync.data.get('wm.index')).to.eql(['m1']);
      expect(sync.data.get('wm.m.m1')).to.equal(m);
    });
  });

  describe('saveMonitors()', function () {
    it('should rewrite index and records and drop stale monitor keys', async function () {
      sync.data.set('wm.m.old', {id: 'old'});
      sync.data.set('wm.g.keep', {id: 'keep'});
      sync.data.set('wm.settings', {k: 1});
      await api.saveMonitors([api.newMonitor({id: 'n1'}), api.newMonitor({id: 'n2'})]);
      expect(sync.data.get('wm.index')).to.eql(['n1', 'n2']);
      expect(sync.data.get('wm.m.n1').id).to.equal('n1');
      expect(sync.data.get('wm.m.n2').id).to.equal('n2');
      expect(sync.data.has('wm.m.old')).to.equal(false);
      expect(sync.data.get('wm.g.keep')).to.eql({id: 'keep'});
      expect(sync.data.get('wm.settings')).to.eql({k: 1});
    });
  });

  describe('deleteMonitor()', function () {
    it('should remove the id and its record', async function () {
      sync.data.set('wm.index', ['a', 'b']);
      sync.data.set('wm.m.a', {id: 'a'});
      sync.data.set('wm.m.b', {id: 'b'});
      await api.deleteMonitor('a');
      expect(sync.data.get('wm.index')).to.eql(['b']);
      expect(sync.data.has('wm.m.a')).to.equal(false);
      expect(sync.data.get('wm.m.b')).to.eql({id: 'b'});
    });
  });

  describe('getGroupIndex()', function () {
    it('should return [] when unset and the stored array otherwise', async function () {
      expect(await api.getGroupIndex()).to.eql([]);
      sync.data.set('wm.gindex', ['g1']);
      expect(await api.getGroupIndex()).to.eql(['g1']);
    });
  });

  describe('getAllGroups()', function () {
    it('should map index ids to records in order', async function () {
      expect(await api.getAllGroups()).to.eql([]);
      sync.data.set('wm.gindex', ['g1', 'missing']);
      sync.data.set('wm.g.g1', {id: 'g1', name: 'G'});
      expect(await api.getAllGroups()).to.eql([{id: 'g1', name: 'G'}]);
    });
  });

  describe('getGroup()', function () {
    it('should return the record or null', async function () {
      expect(await api.getGroup('g1')).to.equal(null);
      sync.data.set('wm.g.g1', {id: 'g1', name: 'G'});
      expect(await api.getGroup('g1')).to.eql({id: 'g1', name: 'G'});
    });
  });

  describe('putGroup()', function () {
    it('should append new ids to the index once', async function () {
      const g = api.newGroup({id: 'g1'});
      await api.putGroup(g);
      await api.putGroup(g);
      expect(sync.data.get('wm.gindex')).to.eql(['g1']);
      expect(sync.data.get('wm.g.g1')).to.equal(g);
    });
  });

  describe('saveGroups()', function () {
    it('should rewrite index and records and drop stale group keys', async function () {
      sync.data.set('wm.g.old', {id: 'old'});
      sync.data.set('wm.m.keep', {id: 'keep'});
      await api.saveGroups([api.newGroup({id: 'n1'})]);
      expect(sync.data.get('wm.gindex')).to.eql(['n1']);
      expect(sync.data.get('wm.g.n1').id).to.equal('n1');
      expect(sync.data.has('wm.g.old')).to.equal(false);
      expect(sync.data.get('wm.m.keep')).to.eql({id: 'keep'});
    });
  });

  describe('deleteGroup()', function () {
    it('should remove the id and its record', async function () {
      sync.data.set('wm.gindex', ['a', 'b']);
      sync.data.set('wm.g.a', {id: 'a'});
      sync.data.set('wm.g.b', {id: 'b'});
      await api.deleteGroup('a');
      expect(sync.data.get('wm.gindex')).to.eql(['b']);
      expect(sync.data.has('wm.g.a')).to.equal(false);
      expect(sync.data.get('wm.g.b')).to.eql({id: 'b'});
    });
  });

  describe('getSettings()', function () {
    it('should return {} when unset and the stored object otherwise', async function () {
      expect(await api.getSettings()).to.eql({});
      sync.data.set('wm.settings', {dynamicLoader: 'window'});
      expect(await api.getSettings()).to.eql({dynamicLoader: 'window'});
    });
  });

  describe('saveSettings()', function () {
    it('should store the object under wm.settings', async function () {
      await api.saveSettings({contentLength: 100});
      expect(sync.data.get('wm.settings')).to.eql({contentLength: 100});
    });
  });

  describe('getLogs()', function () {
    it('should return [] when unset and the stored array otherwise', async function () {
      expect(await api.getLogs()).to.eql([]);
      local.data.set('wm.logs', [{time: 1}]);
      expect(await api.getLogs()).to.eql([{time: 1}]);
    });
  });

  describe('setLogs()', function () {
    it('should cap entries at LOG_CAP', async function () {
      const logs = Array.from({length: api.LOG_CAP + 5}, (_, i) => ({i}));
      await api.setLogs(logs);
      expect(local.data.get('wm.logs')).to.have.lengthOf(api.LOG_CAP);
      expect(local.data.get('wm.logs')[0]).to.eql({i: 0});
    });
  });

  describe('addLog()', function () {
    it('should prepend a normalized entry and respect the cap', async function () {
      local.data.set('wm.logs', [{time: 1, marker: true}]);
      await api.addLog({monitorId: 'm1', mode: 'dynamic', content: 'new'});
      const logs = local.data.get('wm.logs');
      expect(logs).to.have.lengthOf(2);
      expect(logs[0]).to.include({monitorId: 'm1', mode: 'dynamic', content: 'new'});
      expect(logs[1]).to.eql({time: 1, marker: true});
    });
  });

  describe('i18n', function () {
    // browser.i18n.getMessage is an accessor property; stub the getter.
    function stubGetMessage(impl) {
      sinon.stub(browser.i18n, 'getMessage').value(impl);
    }

    describe('.t()', function () {
      it('should return the localized message', function () {
        stubGetMessage(() => 'Hello');
        expect(api.i18n.t('greeting')).to.equal('Hello');
      });

      it('should pass substitutions to getMessage', function () {
        const impl = sinon.spy(() => '5 minutes');
        stubGetMessage(impl);
        expect(api.i18n.t('relMinAgo', ['5'])).to.equal('5 minutes');
        sinon.assert.calledWith(impl, 'relMinAgo', ['5']);
      });

      it('should return the key when the message is missing', function () {
        stubGetMessage(() => '');
        expect(api.i18n.t('missingKey')).to.equal('missingKey');
      });

      it('should return the key when getMessage throws', function () {
        stubGetMessage(() => {
          throw new Error('no i18n');
        });
        expect(api.i18n.t('someKey')).to.equal('someKey');
      });
    });

    describe('.fmtTime()', function () {
      const NOW = 1_000_000_000_000;

      beforeEach(function () {
        sinon.useFakeTimers({now: NOW, toFake: ['Date']});
      });

      function stubMessages(map) {
        sinon.stub(browser.i18n, 'getMessage').value((key, subs) => {
          const s = map[key];
          return typeof s === 'function' ? s(subs) : (s || key);
        });
      }

      it('should return "never" message for falsy timestamp', function () {
        stubMessages({never: 'Never'});
        expect(api.i18n.fmtTime(0)).to.equal('Never');
        expect(api.i18n.fmtTime(null)).to.equal('Never');
      });

      it('should return just-now for under a minute', function () {
        stubMessages({relJustNow: 'just now'});
        expect(api.i18n.fmtTime(NOW - 30 * 1000)).to.equal('just now');
      });

      it('should return minutes ago', function () {
        stubMessages({relMinAgo: (subs) => `${subs[0]} min ago`});
        expect(api.i18n.fmtTime(NOW - 5 * 60 * 1000)).to.equal('5 min ago');
      });

      it('should return hours ago', function () {
        stubMessages({relHourAgo: (subs) => `${subs[0]} hours ago`});
        expect(api.i18n.fmtTime(NOW - 3 * 3600 * 1000)).to.equal('3 hours ago');
      });

      it('should return days ago under a week', function () {
        stubMessages({relDayAgo: (subs) => `${subs[0]} days ago`});
        expect(api.i18n.fmtTime(NOW - 2 * 86400 * 1000)).to.equal('2 days ago');
      });

      it('should return a locale date string for a week or older', function () {
        stubMessages({});
        const ts = NOW - 8 * 86400 * 1000;
        expect(api.i18n.fmtTime(ts)).to.equal(new Date(ts).toLocaleString());
      });
    });

    describe('.applyI18n()', function () {
      function stubMessages(map) {
        sinon.stub(browser.i18n, 'getMessage').value((key) => map[key] || '');
      }

      it('should replace __MSG_key__ placeholders in text nodes', function () {
        stubMessages({hello: 'Hello', name: 'World'});
        const el = document.createElement('div');
        el.innerHTML = '<span>__MSG_hello__, __MSG_name__!</span>';
        api.i18n.applyI18n(el);
        expect(el.textContent).to.equal('Hello, World!');
      });

      it('should replace placeholders in attributes', function () {
        stubMessages({tip: 'Tooltip'});
        const el = document.createElement('div');
        el.innerHTML = '<span title="__MSG_tip__">x</span>';
        api.i18n.applyI18n(el);
        expect(el.querySelector('span').getAttribute('title')).to.equal('Tooltip');
      });

      it('should support @@ built-in message keys', function () {
        stubMessages({'@@bidi_dir': 'ltr'});
        const el = document.createElement('div');
        el.innerHTML = '<b>__MSG_@@bidi_dir__</b>';
        api.i18n.applyI18n(el);
        expect(el.textContent).to.equal('ltr');
      });

      it('should keep the placeholder when the message is missing', function () {
        stubMessages({});
        const el = document.createElement('div');
        el.innerHTML = '<span>__MSG_missing__</span>';
        api.i18n.applyI18n(el);
        expect(el.textContent).to.equal('__MSG_missing__');
      });

      it('should leave text without placeholders untouched', function () {
        const el = document.createElement('div');
        el.innerHTML = '<span>plain __ text</span>';
        api.i18n.applyI18n(el);
        expect(el.textContent).to.equal('plain __ text');
      });
    });
  });
});

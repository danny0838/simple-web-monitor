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
  let store;

  beforeEach(function () {
    store = new StubStorageArea();
    sinon.stub(browser.storage, 'local').value(store);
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
            selector: '',
            interval: 86400,
            intervalRandomDelay: undefined,
            dynamicDelay: undefined,
            dynamicReadTimeout: undefined,
            actions: [{type: 'mark'}],
            enabled: true,
            groupId: undefined,
            content: undefined,
            contentHash: undefined,
            lastScanned: undefined,
            lastUpdated: undefined,
            lastError: undefined,
            updated: undefined,
          });
      }
    });

    context('.id', function () {
      it('should keep a provided id as a string', function () {
        expect(api.newMonitor({id: 'fixed-id'}).id).to.equal('fixed-id');
        expect(api.newMonitor({id: 42}).id).to.equal('42');
      });

      it('should generate an id for missing or empty id', function () {
        for (const preset of [{}, {id: ''}, {id: 0}, null, 'x']) {
          expect(api.newMonitor(preset).id).to.match(REGEX_UUID);
        }
      });
    });

    context('.createdAt', function () {
      it('should keep a provided createdAt as-is', function () {
        expect(api.newMonitor({createdAt: 1234.9}).createdAt).to.equal(1234.9);
        expect(api.newMonitor({createdAt: 0}).createdAt).to.equal(0);
      });

      it('should default to now when nullish', function () {
        expect(api.newMonitor({}).createdAt).to.be.closeTo(Date.now(), 500);
        expect(api.newMonitor({createdAt: null}).createdAt).to.be.closeTo(Date.now(), 500);
      });
    });

    context('.name', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newMonitor({name: 123}).name).to.equal(123);
        expect(api.newMonitor({name: null}).name).to.equal('');
      });
    });

    context('.url', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newMonitor({url: 456}).url).to.equal(456);
        expect(api.newMonitor({url: null}).url).to.equal('');
      });
    });

    context('.selector', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newMonitor({selector: 789}).selector).to.equal(789);
        expect(api.newMonitor({selector: null}).selector).to.equal('');
      });
    });

    context('.groupId', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newMonitor({groupId: 1}).groupId).to.equal(1);
        expect(api.newMonitor({groupId: null}).groupId).to.equal(undefined);
      });
    });

    context('.mode', function () {
      it('should keep the provided value and default to static', function () {
        expect(api.newMonitor({mode: 'dynamic'}).mode).to.equal('dynamic');
        expect(api.newMonitor({mode: 'bogus'}).mode).to.equal('bogus');
        expect(api.newMonitor({}).mode).to.equal('static');
      });
    });

    context('.interval', function () {
      it('should keep the provided value and default to 86400', function () {
        expect(api.newMonitor({interval: '60'}).interval).to.equal('60');
        expect(api.newMonitor({interval: -5}).interval).to.equal(-5);
        expect(api.newMonitor({interval: 0}).interval).to.equal(0);
        expect(api.newMonitor({}).interval).to.equal(86400);
      });
    });

    context('.intervalRandomDelay', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({intervalRandomDelay: -5}).intervalRandomDelay).to.equal(-5);
        expect(api.newMonitor({intervalRandomDelay: 'x'}).intervalRandomDelay).to.equal('x');
        expect(api.newMonitor({}).intervalRandomDelay).to.equal(undefined);
      });
    });

    context('.dynamicDelay', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({dynamicDelay: -5}).dynamicDelay).to.equal(-5);
        expect(api.newMonitor({dynamicDelay: 'x'}).dynamicDelay).to.equal('x');
        expect(api.newMonitor({}).dynamicDelay).to.equal(undefined);
      });
    });

    context('.dynamicReadTimeout', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({dynamicReadTimeout: -3}).dynamicReadTimeout).to.equal(-3);
        expect(api.newMonitor({dynamicReadTimeout: 'x'}).dynamicReadTimeout).to.equal('x');
        expect(api.newMonitor({}).dynamicReadTimeout).to.equal(undefined);
      });
    });

    context('.actions', function () {
      it('should keep the provided value and default to mark', function () {
        expect(api.newMonitor({}).actions).to.eql([{type: 'mark'}]);
        expect(api.newMonitor({actions: 'bogus'}).actions).to.equal('bogus');
        expect(api.newMonitor({actions: []}).actions).to.eql([]);
      });
    });

    context('.enabled', function () {
      it('should keep the provided value and default true', function () {
        expect(api.newMonitor({enabled: false}).enabled).to.equal(false);
        expect(api.newMonitor({enabled: 0}).enabled).to.equal(0);
        expect(api.newMonitor({}).enabled).to.equal(true);
      });
    });

    context('.content', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({content: 'abc'}).content).to.equal('abc');
        expect(api.newMonitor({content: ''}).content).to.equal('');
        expect(api.newMonitor({content: undefined}).content).to.equal(undefined);
      });
    });

    context('.contentHash', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({contentHash: 'h1'}).contentHash).to.equal('h1');
        expect(api.newMonitor({}).contentHash).to.equal(undefined);
      });
    });

    context('.lastScanned', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({lastScanned: 111}).lastScanned).to.equal(111);
        expect(api.newMonitor({}).lastScanned).to.equal(undefined);
      });
    });

    context('.lastUpdated', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({lastUpdated: 222}).lastUpdated).to.equal(222);
        expect(api.newMonitor({}).lastUpdated).to.equal(undefined);
      });
    });

    context('.lastError', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({lastError: 'err'}).lastError).to.equal('err');
        expect(api.newMonitor({}).lastError).to.equal(undefined);
      });
    });

    context('.updated', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newMonitor({updated: 1}).updated).to.equal(1);
        expect(api.newMonitor({updated: 'x'}).updated).to.equal('x');
        expect(api.newMonitor({}).updated).to.equal(undefined);
      });
    });
  });

  describe('newGroup()', function () {
    it('should return a group with defaults', function () {
      const now = Date.now();
      const g = api.newGroup();
      expect(g.name).to.equal('');
      expect(g.parentId).to.equal('');
      expect(g.order).to.equal(undefined);
      expect(g.createdAt).to.be.closeTo(now, 500);
      expect(g.rateWindow).to.equal(undefined);
      expect(g.rateLimit).to.equal(undefined);
    });

    context('.id', function () {
      it('should keep a provided id as a string', function () {
        expect(api.newGroup({id: 'g1'}).id).to.equal('g1');
        expect(api.newGroup({id: 7}).id).to.equal('7');
      });

      it('should generate an id for missing or empty id', function () {
        expect(api.newGroup({}).id).to.match(REGEX_UUID);
        expect(api.newGroup({id: ''}).id).to.match(REGEX_UUID);
      });
    });

    context('.name', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newGroup({name: 'Group'}).name).to.equal('Group');
        expect(api.newGroup({name: 123}).name).to.equal(123);
        expect(api.newGroup({name: null}).name).to.equal('');
      });
    });

    context('.parentId', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newGroup({parentId: 'p1'}).parentId).to.equal('p1');
        expect(api.newGroup({parentId: 7}).parentId).to.equal(7);
        expect(api.newGroup({parentId: null}).parentId).to.equal('');
      });
    });

    context('.order', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newGroup({order: 2.5}).order).to.equal(2.5);
        expect(api.newGroup({order: '3'}).order).to.equal('3');
        expect(api.newGroup({order: 'abc'}).order).to.equal('abc');
        expect(api.newGroup({order: null}).order).to.equal(undefined);
      });
    });

    context('.rateWindow', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newGroup({rateWindow: 60.7, rateLimit: 5}).rateWindow).to.equal(60.7);
        expect(api.newGroup({rateWindow: -1, rateLimit: 5}).rateWindow).to.equal(-1);
        expect(api.newGroup({rateWindow: 'x'}).rateWindow).to.equal('x');
        expect(api.newGroup({}).rateWindow).to.equal(undefined);
      });
    });

    context('.rateLimit', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newGroup({rateWindow: 60, rateLimit: 5.9}).rateLimit).to.equal(5.9);
        expect(api.newGroup({rateWindow: 60, rateLimit: -2}).rateLimit).to.equal(-2);
        expect(api.newGroup({rateWindow: 60, rateLimit: 'x'}).rateLimit).to.equal('x');
        expect(api.newGroup({}).rateLimit).to.equal(undefined);
      });
    });

    context('.createdAt', function () {
      it('should keep a provided createdAt as-is', function () {
        expect(api.newGroup({createdAt: 42}).createdAt).to.equal(42);
      });

      it('should default to now when nullish', function () {
        expect(api.newGroup({}).createdAt).to.be.closeTo(Date.now(), 500);
        expect(api.newGroup({createdAt: null}).createdAt).to.be.closeTo(Date.now(), 500);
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
        content: '',
      });
      expect(e.prev).to.equal(undefined);
    });

    context('.time', function () {
      it('should keep a provided time as-is', function () {
        expect(api.newLog({time: 1234}).time).to.equal(1234);
        expect(api.newLog({time: 'abc'}).time).to.equal('abc');
      });

      it('should default to now when nullish', function () {
        expect(api.newLog({}).time).to.be.closeTo(Date.now(), 500);
        expect(api.newLog({time: null}).time).to.be.closeTo(Date.now(), 500);
      });
    });

    context('.monitorId', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newLog({monitorId: 'm1'}).monitorId).to.equal('m1');
        expect(api.newLog({monitorId: 7}).monitorId).to.equal(7);
        expect(api.newLog({monitorId: null}).monitorId).to.equal('');
      });
    });

    context('.name', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newLog({name: 'Mon'}).name).to.equal('Mon');
        expect(api.newLog({name: 42}).name).to.equal(42);
        expect(api.newLog({name: null}).name).to.equal('');
      });
    });

    context('.url', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newLog({url: 'https://x'}).url).to.equal('https://x');
        expect(api.newLog({url: null}).url).to.equal('');
      });
    });

    context('.content', function () {
      it('should keep the provided value and default to empty', function () {
        expect(api.newLog({content: 'new'}).content).to.equal('new');
        expect(api.newLog({content: 42}).content).to.equal(42);
        expect(api.newLog({content: null}).content).to.equal('');
      });
    });

    context('.message', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newLog({message: 'hello'}).message).to.equal('hello');
        expect(api.newLog({message: null}).message).to.equal(undefined);
      });
    });

    context('.prev', function () {
      it('should keep the provided value and default undefined', function () {
        expect(api.newLog({prev: 'old'}).prev).to.equal('old');
        expect(api.newLog({prev: null}).prev).to.equal(undefined);
      });
    });
  });

  describe('sanitizeMonitor()', function () {
    const valid = {name: 'Mon', url: 'https://example.com', selector: '#x'};

    it('should return null for non-objects', function () {
      expect(api.sanitizeMonitor(null)).to.equal(null);
      expect(api.sanitizeMonitor('x')).to.equal(null);
      expect(api.sanitizeMonitor(42)).to.equal(null);
    });

    it('should return null when name, url or selector is missing', function () {
      expect(api.sanitizeMonitor({...valid, name: ''})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, url: ''})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, selector: ''})).to.equal(null);
      expect(api.sanitizeMonitor({})).to.equal(null);
    });

    it('should return null when interval is not a positive number', function () {
      expect(api.sanitizeMonitor({...valid, interval: 0})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: -5})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: 'abc'})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: null})).to.not.equal(null); // defaults to 86400
    });

    it('should accept valid schedule spec objects', function () {
      expect(api.sanitizeMonitor({...valid, interval: {interval: 60}})).to.not.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: {cron: '0 9 * * *'}})).to.not.equal(null);
    });

    it('should return null for invalid schedule spec objects', function () {
      expect(api.sanitizeMonitor({...valid, interval: {interval: 0}})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: {cron: 'bogus'}})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, interval: {}})).to.equal(null);
    });

    it('should return null for non-http(s) urls', function () {
      expect(api.sanitizeMonitor({...valid, url: 'ftp://x'})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, url: 'file:///x'})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, url: 'data:text/plain,foo'})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, url: 'about:blank'})).to.equal(null);
      expect(api.sanitizeMonitor({...valid, url: 'not a url'})).to.equal(null);
    });

    it('should accept http and https urls case-insensitively', function () {
      expect(api.sanitizeMonitor({...valid, url: 'http://x'})).to.not.equal(null);
      expect(api.sanitizeMonitor({...valid, url: 'HTTPS://x'})).to.not.equal(null);
    });

    it('should return a full monitor record for valid input', function () {
      const m = api.sanitizeMonitor(valid);
      expect(m.name).to.equal('Mon');
      expect(m.url).to.equal('https://example.com');
      expect(m.selector).to.equal('#x');
      expect(m.interval).to.equal(86400);
      expect(m.id).to.match(REGEX_UUID);
    });
  });

  describe('sanitizeGroup()', function () {
    it('should return null for non-objects', function () {
      expect(api.sanitizeGroup(null)).to.equal(null);
      expect(api.sanitizeGroup('x')).to.equal(null);
    });

    it('should return null when name is missing or falsy', function () {
      expect(api.sanitizeGroup({})).to.equal(null);
      expect(api.sanitizeGroup({name: ''})).to.equal(null);
      expect(api.sanitizeGroup({name: null})).to.equal(null);
      expect(api.sanitizeGroup({name: 0})).to.equal(null);
    });

    it('should return a full group record for valid input', function () {
      const g = api.sanitizeGroup({name: 'G', parentId: 'p1'});
      expect(g.name).to.equal('G');
      expect(g.parentId).to.equal('p1');
      expect(g.id).to.match(REGEX_UUID);
    });
  });

  describe('sanitizeLog()', function () {
    it('should return null for non-objects', function () {
      expect(api.sanitizeLog(null)).to.equal(null);
      expect(api.sanitizeLog('x')).to.equal(null);
    });

    it('should return null when time is missing or not a finite number', function () {
      expect(api.sanitizeLog({})).to.equal(null);
      expect(api.sanitizeLog({time: '1234'})).to.equal(null);
      expect(api.sanitizeLog({time: 'abc'})).to.equal(null);
      expect(api.sanitizeLog({time: null})).to.equal(null);
      expect(api.sanitizeLog({time: NaN})).to.equal(null);
      expect(api.sanitizeLog({time: Infinity})).to.equal(null);
    });

    it('should return a full log record for valid input', function () {
      const e = api.sanitizeLog({time: 1234, content: 'c', message: 'm'});
      expect(e.time).to.equal(1234);
      expect(e.content).to.equal('c');
      expect(e.message).to.equal('m');
    });

    it('should accept a zero or float time', function () {
      expect(api.sanitizeLog({time: 0})).to.be.an('object')
        .that.has.property('time', 0);
      expect(api.sanitizeLog({time: 1000.5})).to.be.an('object')
        .that.has.property('time', 1000.5);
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

    it('should return a non-negative safe integer', function () {
      const h = api.cyrb53('hello');
      expect(Number.isInteger(h)).to.be.true;
      expect(h).to.be.at.least(0);
      expect(h).to.be.at.most(Number.MAX_SAFE_INTEGER);
    });

    it('should differ for different input or seed', function () {
      expect(api.cyrb53('hello')).to.not.equal(api.cyrb53('world'));
      expect(api.cyrb53('hello')).to.not.equal(api.cyrb53('hello', 1));
    });
  });

  describe('cyrb64()', function () {
    it('should return uint32 halves matching the wrappers', function () {
      const [a, b] = api.cyrb64('hello');
      expect(a).to.within(0, 4294967295);
      expect(b).to.within(0, 4294967295);
      expect(api.cyrb53('hello')).to.equal(4294967296 * (2097151 & b) + a);
      expect(api.cyrb64s('hello')).to.equal(b.toString(16).padStart(8, '0') + a.toString(16).padStart(8, '0'));
    });
  });

  describe('cyrb64s()', function () {
    it('should be deterministic', function () {
      expect(api.cyrb64s('hello')).to.equal(api.cyrb64s('hello'));
      expect(api.cyrb64s('hello', 42)).to.equal(api.cyrb64s('hello', 42));
    });

    it('should return a 16-char hex string', function () {
      expect(api.cyrb64s('hello')).to.match(/^[0-9a-f]{16}$/);
    });

    it('should differ for different input or seed', function () {
      expect(api.cyrb64s('hello')).to.not.equal(api.cyrb64s('world'));
      expect(api.cyrb64s('hello')).to.not.equal(api.cyrb64s('hello', 1));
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

  describe('debounce()', function () {
    it('should coalesce rapid calls into one trailing invocation with the last args', async function () {
      const spy = sinon.spy();
      const fn = api.debounce(spy, {timeout: 10});
      fn(1);
      fn(2);
      fn(3);
      expect(spy.called).to.equal(false);
      await api.sleep(30);
      expect(spy.calledOnce).to.equal(true);
      expect(spy.firstCall.args).to.deep.equal([3]);
    });

    it('should invoke again on calls after the quiet period', async function () {
      const spy = sinon.spy();
      const fn = api.debounce(spy, {timeout: 10});
      fn();
      await api.sleep(30);
      fn();
      await api.sleep(30);
      expect(spy.calledTwice).to.equal(true);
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

  describe('parseSelector()', function () {
    it('should return an input string as expr', function () {
      expect(api.parseSelector('html p')).to.eql({expr: 'html p'});
    });

    it('should return the input object', function () {
      expect(api.parseSelector({type: 'css', expr: 'html p'})).to.eql({type: 'css', expr: 'html p'});
    });

    it('should return a dummy object for a bad input type', function () {
      for (const bad of [123, true, null, undefined]) {
        expect(api.parseSelector(bad)).to.eql({expr: ''});
      }
    });
  });

  describe('extractFromSource()', function () {
    context('document', function () {
      it('should parse document mimes and extract through a selector', async function () {
        const html = '<html><body><div id="x">hello</div><p>one</p><p>two</p></body></html>';
        expect(await api.extractFromSource(html, 'text/html', {expr: '#x'}))
          .to.eql({found: true, text: 'hello'});
        expect(await api.extractFromSource(html, 'application/xhtml+xml', {expr: 'p', query: 'all', field: {type: 'property', value: 'textContent'}}))
          .to.eql({found: true, text: 'one, two'});
      });

      it('should select in xml and svg documents with textContent fields', async function () {
        const xml = '<feed><title>Head</title><title>Tail</title></feed>';
        const xmlSel = {type: 'xpath', expr: '/feed/title', query: 'last', field: {type: 'property', value: 'textContent'}};
        expect(await api.extractFromSource(xml, 'application/xml', xmlSel)).to.eql({found: true, text: 'Tail'});
        expect(await api.extractFromSource(xml, 'application/atom+xml', xmlSel)).to.eql({found: true, text: 'Tail'});
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>t1</text></svg>';
        expect(await api.extractFromSource(svg, 'image/svg+xml', {expr: 'text', field: {type: 'property', value: 'textContent'}}))
          .to.eql({found: true, text: 't1'});
      });

      it('should return found:false with an error for an invalid XML document', async function () {
        const xmlSel = {expr: '#x', field: {type: 'property', value: 'textContent'}};
        const r = await api.extractFromSource('<doc><b id="x">deep</b>', 'text/xml', xmlSel);
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('not well-formed');
        // text/html is parsed leniently and never reports the error
        expect(await api.extractFromSource('<html><body><div id="x">hi</div>', 'text/html', {expr: '#x'}))
          .to.eql({found: true, text: 'hi'});
      });

      it('should return a plain found:false for a well-formed document with no match', async function () {
        const xmlSel = {expr: '#x', field: {type: 'property', value: 'textContent'}};
        expect(await api.extractFromSource('<doc></doc>', 'text/xml', xmlSel)).to.eql({found: false});
        expect(await api.extractFromSource('<doc></doc>', 'application/octet-stream', xmlSel)).to.eql({found: false});
      });

      it('should parse unknown mimes as xml', async function () {
        const xmlSel = {expr: '#x', field: {type: 'property', value: 'textContent'}};
        expect(await api.extractFromSource('<doc><b id="x">deep</b></doc>', 'application/octet-stream', xmlSel))
          .to.eql({found: true, text: 'deep'});
        // the default property reads textContent outside html documents
        expect(await api.extractFromSource('<doc><b id="x">deep</b></doc>', 'application/octet-stream', {expr: '#x'}))
          .to.eql({found: true, text: 'deep'});
        expect(await api.extractFromSource('<doc></doc>', 'application/octet-stream', xmlSel))
          .to.eql({found: false});
        const r = await api.extractFromSource('PNG', 'image/png', {expr: '#x'});
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('not well-formed');
      });
    });

    context('type = text', function () {
      it('should return the normalize content when the selector type is text', async function () {
        expect(await api.extractFromSource('  a\n  b  ', 'text/plain', {type: 'text', expr: ''}))
          .to.eql({found: true, text: 'a b'});
        // the selector type wins over the mime: a json body kept whole as text
        expect(await api.extractFromSource('{"msg": "x"}', 'application/json', {type: 'text', expr: ''}))
          .to.eql({found: true, text: '{"msg": "x"}'});
      });

      it('should return the raw content when normalize is falsy', async function () {
        expect(await api.extractFromSource('  a\n  b  ', 'text/plain', {type: 'text', expr: '', normalize: false}))
          .to.eql({found: true, text: '  a\n  b  '});
      });
    });

    context('type = json', function () {
      it('should extract from json mimes with a json selector', async function () {
        const body = '{"msg": "  changed  "}';
        expect(await api.extractFromSource(body, 'application/json', {type: 'json', expr: '$.msg'}))
          .to.eql({found: true, text: 'changed'});
        expect(await api.extractFromSource(body, 'application/vnd.api+json', {type: 'json', expr: 'msg'}))
          .to.eql({found: true, text: 'changed'});
        // the selector type wins over the mime: json path on a text body
        expect(await api.extractFromSource(body, 'text/plain', {type: 'json', expr: 'msg'}))
          .to.eql({found: true, text: 'changed'});
      });

      it('should return found:false with an error for invalid json bodies', async function () {
        const r = await api.extractFromSource('{oops', 'application/json', {type: 'json', expr: '$'});
        expect(r.found).to.equal(false);
        expect(r.error).to.be.a('string').and.contain('Invalid JSON');
      });
    });
  });

  describe('extractFromDocumentSource()', function () {
    it('should parse and extract a valid source document', function () {
      expect(api.extractFromDocumentSource('<feed><title>Head</title></feed>', 'application/xml', {expr: 'title'}))
        .to.eql({found: true, text: 'Head'});
    });

    it('should report a not well-formed XML source', function () {
      const r = api.extractFromDocumentSource('<doc><b></b>', 'text/xml', {expr: 'b'});
      expect(r.found).to.equal(false);
      expect(r.error).to.be.a('string').and.contain('not well-formed');
    });

    it('should parse text/html leniently', function () {
      expect(api.extractFromDocumentSource('<html><body><div id="x">hi</div>', 'text/html', {expr: '#x'}))
        .to.eql({found: true, text: 'hi'});
    });
  });

  describe('extractFromDocument()', function () {
    function doc(html) {
      return new DOMParser().parseFromString(html, 'text/html');
    }

    context('.type', function () {
      const d = doc('<div>hello</div><p class="a">world</p>');

      it('should select with css if type not specified', function () {
        expect(api.extractFromDocument(d, {expr: 'div'}))
          .to.eql({found: true, text: 'hello'});
        expect(api.extractFromDocument(d, {expr: '.a'}))
          .to.eql({found: true, text: 'world'});
      });

      it('should select with css if type = css', function () {
        expect(api.extractFromDocument(d, {type: 'css', expr: 'div'}))
          .to.eql({found: true, text: 'hello'});
        expect(api.extractFromDocument(d, {type: 'css', expr: '.a'}))
          .to.eql({found: true, text: 'world'});
      });

      it('should select with xpath if type = xpath', function () {
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div'}))
          .to.eql({found: true, text: 'hello'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//*[@class="a"]'}))
          .to.eql({found: true, text: 'world'});
      });

      it('should select with css for unknown type', function () {
        expect(api.extractFromDocument(d, {type: 'bogus', expr: 'div'}))
          .to.eql({found: true, text: 'hello'});
      });

      it('should return an error for json or text type', function () {
        for (const type of ['json', 'text']) {
          const r = api.extractFromDocument(d, {type, expr: '$.a'});
          expect(r.found).to.equal(false);
          expect(r.error).to.be.a('string').and.contain('bad selector type');
        }
      });
    });

    context('.query', function () {
      const d = doc('<div>hello</div><div>hello2</div><div>hello3</div>');

      it('should select first element if query not specified', function () {
        expect(api.extractFromDocument(d, {expr: 'div'}))
          .to.eql({found: true, text: 'hello'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div'}))
          .to.eql({found: true, text: 'hello'});
      });

      it('should select first element if query = first', function () {
        expect(api.extractFromDocument(d, {expr: 'div', query: 'first'}))
          .to.eql({found: true, text: 'hello'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div', query: 'first'}))
          .to.eql({found: true, text: 'hello'});
      });

      it('should select last element if query = last', function () {
        expect(api.extractFromDocument(d, {expr: 'div', query: 'last'}))
          .to.eql({found: true, text: 'hello3'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div', query: 'last'}))
          .to.eql({found: true, text: 'hello3'});
      });

      it('should select all elements if query = all', function () {
        expect(api.extractFromDocument(d, {expr: 'div', query: 'all'}))
          .to.eql({found: true, text: 'hello, hello2, hello3'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div', query: 'all'}))
          .to.eql({found: true, text: 'hello, hello2, hello3'});
      });

      it('should select all elements with the specified join string', function () {
        expect(api.extractFromDocument(d, {expr: 'div', query: 'all', join: '-'}))
          .to.eql({found: true, text: 'hello-hello2-hello3'});
        expect(api.extractFromDocument(d, {type: 'xpath', expr: '//div', query: 'all', join: '-'}))
          .to.eql({found: true, text: 'hello-hello2-hello3'});
      });
    });

    context('.normalize', function () {
      const d = doc('<div class="a">  hello   <b>world</b> </div><div class="a">  other  </div>');

      it('should normalize the extracted text if normalize not specified', function () {
        expect(api.extractFromDocument(d, {expr: '.a'}))
          .to.eql({found: true, text: 'hello world'});
      });

      it('should normalize the extracted text if normalize = true', function () {
        expect(api.extractFromDocument(d, {expr: '.a', normalize: true}))
          .to.eql({found: true, text: 'hello world'});
      });

      it('should return the original extracted text if normalize = false', function () {
        expect(api.extractFromDocument(d, {expr: '.a', normalize: false}))
          .to.eql({found: true, text: '  hello   world '});
      });

      it('should normalize each extracted text when query = all', function () {
        expect(api.extractFromDocument(d, {expr: '.a', query: 'all'}))
          .to.eql({found: true, text: 'hello world, other'});
      });
    });

    context('.field', function () {
      const d = doc('<a href="https://example.com/x" data-v="7">Link</a><span>Other</span>');

      it('should extract the specified property', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'property', value: 'href'}}))
          .to.eql({found: true, text: 'https://example.com/x'});
      });

      it('should keep the raw output for a missing property', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'property', value: 'nope'}}))
          .to.eql({found: true, text: ''});
        expect(api.extractFromDocument(d, {expr: 'a, span', query: 'all', field: {type: 'property', value: 'nope'}}))
          .to.eql({found: true, text: ', '});
      });

      it('should extract the innerText property for a property field without value', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'property'}}))
          .to.eql({found: true, text: 'Link'});
      });

      it('should extract the specified attribute', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'attribute', value: 'data-v'}}))
          .to.eql({found: true, text: '7'});
      });

      it('should extract an empty string for a missing attribute', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'attribute', value: 'nope'}}))
          .to.eql({found: true, text: ''});
        expect(api.extractFromDocument(d, {expr: 'a, span', query: 'all', field: {type: 'attribute', value: 'data-v'}}))
          .to.eql({found: true, text: '7, '});
      });

      it('should extract the innerText property for unknown field type', function () {
        expect(api.extractFromDocument(d, {expr: 'a', field: {type: 'foo', value: 'bar'}}))
          .to.eql({found: true, text: 'Link'});
      });

      it('should extract the innerText property if field not specified', function () {
        expect(api.extractFromDocument(d, {expr: 'a'}))
          .to.eql({found: true, text: 'Link'});
      });

      it('should extract textContent from an xml document for unknown field type', function () {
        const x = new DOMParser().parseFromString('<feed><title>Head</title></feed>', 'application/xml');
        expect(api.extractFromDocument(x, {expr: 'title', field: {type: 'foo', value: 'bar'}}))
          .to.eql({found: true, text: 'Head'});
      });

      it('should extract textContent from an xml document if field not specified', function () {
        const x = new DOMParser().parseFromString('<feed><title>Head</title></feed>', 'application/xml');
        expect(api.extractFromDocument(x, {expr: 'title'}))
          .to.eql({found: true, text: 'Head'});
        // property field without a value falls to the same default
        expect(api.extractFromDocument(x, {expr: 'title', field: {type: 'property'}}))
          .to.eql({found: true, text: 'Head'});
        const s = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg"><text>t1</text></svg>', 'image/svg+xml');
        expect(api.extractFromDocument(s, {expr: 'text', query: 'all'}))
          .to.eql({found: true, text: 't1'});
      });

      it('should extract the innerText property if field is an invalid type', function () {
        for (const field of [undefined, null, false, true, 123]) {
          expect(api.extractFromDocument(d, {expr: 'a', field}))
            .to.eql({found: true, text: 'Link'});
        }
      });
    });

    it('should return found:false for no match', function () {
      const d = doc('<div>nothing</div>');
      expect(api.extractFromDocument(d, {expr: '.missing', query: 'first'})).to.eql({found: false});
      expect(api.extractFromDocument(d, {expr: '.missing', query: 'last'})).to.eql({found: false});
      expect(api.extractFromDocument(d, {type: 'xpath', expr: '//missing', query: 'all'})).to.eql({found: false});
    });

    it('should return an error for invalid selector', function () {
      const d = doc('<div>x</div>');
      const r = api.extractFromDocument(d, {expr: '[[[', query: 'first'});
      expect(r.found).to.equal(false);
      expect(r.error).to.be.a('string').and.contain('Invalid selector');
      const r2 = api.extractFromDocument(d, {type: 'xpath', expr: '[', query: 'first'});
      expect(r2.found).to.equal(false);
      expect(r2.error).to.be.a('string').and.contain('Invalid selector');
    });
  });

  describe('extractFromJson()', function () {
    const data = {
      title: '  Post   One ',
      count: 42,
      flag: true,
      items: [{name: 'a'}, {name: 'b'}, {name: 'c'}],
    };

    it('should extract the first match of a json path', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.title'}))
        .to.eql({found: true, text: 'Post One'});
    });

    it('should accept a path without the $ prefix', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: 'count'}))
        .to.eql({found: true, text: '42'});
    });

    it('should honor query first/last/all with join', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.items[*].name', query: 'first'}))
        .to.eql({found: true, text: 'a'});
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.items[*].name', query: 'last'}))
        .to.eql({found: true, text: 'c'});
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.items[*].name', query: 'all'}))
        .to.eql({found: true, text: 'a, b, c'});
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.items[*].name', query: 'all', join: '|'}))
        .to.eql({found: true, text: 'a|b|c'});
    });

    it('should convert non-string values to text', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.count'}))
        .to.eql({found: true, text: '42'});
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.flag'}))
        .to.eql({found: true, text: 'true'});
    });

    it('should keep the raw text when normalize is false', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.title', normalize: false}))
        .to.eql({found: true, text: '  Post   One '});
    });

    it('should return found:false when the path matches nothing', async function () {
      expect(await api.extractFromJson(data, {type: 'json', expr: '$.nope'})).to.eql({found: false});
    });

    it('should return an error when the selector type is not json', async function () {
      const r = await api.extractFromJson(data, {expr: '.title'});
      expect(r.found).to.equal(false);
      expect(r.error).to.be.a('string').and.contain('json');
    });

    it('should return an error for an invalid json path', async function () {
      const r = await api.extractFromJson(data, {type: 'json', expr: '$[?(@.a'});
      expect(r.found).to.equal(false);
      expect(r.error).to.be.a('string').and.contain('Invalid JSONPath');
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
    it('should match monitor keys', function () {
      expect(api.isMonitorStorageKey('wm.m.abc')).to.equal(true);
    });

    it('should not match settings, group, log, or other keys', function () {
      expect(api.isMonitorStorageKey('wm.settings')).to.equal(false);
      expect(api.isMonitorStorageKey('wm.g.abc')).to.equal(false);
      expect(api.isMonitorStorageKey('wm.l.0000000000000001.1a2b3c4d')).to.equal(false);
      expect(api.isMonitorStorageKey('other')).to.equal(false);
    });
  });

  describe('isGroupStorageKey()', function () {
    it('should match group keys', function () {
      expect(api.isGroupStorageKey('wm.g.abc')).to.equal(true);
    });

    it('should not match monitor, log, or other keys', function () {
      expect(api.isGroupStorageKey('wm.m.abc')).to.equal(false);
      expect(api.isGroupStorageKey('wm.settings')).to.equal(false);
      expect(api.isGroupStorageKey('wm.l.0000000000000001.1a2b3c4d')).to.equal(false);
      expect(api.isGroupStorageKey('other')).to.equal(false);
    });
  });

  describe('isLogStorageKey()', function () {
    it('should match log keys', function () {
      expect(api.isLogStorageKey('wm.l.0000000000000001.1a2b3c4d')).to.equal(true);
    });

    it('should not match monitor, group, or other keys', function () {
      expect(api.isLogStorageKey('wm.m.abc')).to.equal(false);
      expect(api.isLogStorageKey('wm.g.abc')).to.equal(false);
      expect(api.isLogStorageKey('wm.settings')).to.equal(false);
      expect(api.isLogStorageKey('other')).to.equal(false);
    });
  });

  describe('getMonitorKeys()', function () {
    it('should return only the monitor keys', async function () {
      expect(await api.getMonitorKeys()).to.eql([]);
      store.data.set('wm.m.a', {id: 'a'});
      store.data.set('wm.g.a', {id: 'a'});
      store.data.set('wm.settings', {});
      expect(await api.getMonitorKeys()).to.eql(['wm.m.a']);
    });
  });

  describe('getAllMonitors()', function () {
    it('should return every stored record and skip other keys', async function () {
      expect(await api.getAllMonitors()).to.eql([]);
      store.data.set('wm.m.a', {id: 'a'});
      store.data.set('wm.settings', {});
      store.data.set('wm.m.b', {id: 'b'});
      expect(await api.getAllMonitors()).to.eql([{id: 'a'}, {id: 'b'}]);
    });
  });

  describe('getMonitor()', function () {
    it('should return the record or null', async function () {
      expect(await api.getMonitor('x')).to.equal(null);
      store.data.set('wm.m.x', {id: 'x', name: 'n'});
      expect(await api.getMonitor('x')).to.eql({id: 'x', name: 'n'});
    });
  });

  describe('putMonitor()', function () {
    it('should append new ids to the record once', async function () {
      const m = api.newMonitor({id: 'm1'});
      await api.putMonitor(m);
      await api.putMonitor(m);
      expect(store.data.get('wm.m.m1')).to.equal(m);
      expect(await api.getMonitorKeys()).to.eql(['wm.m.m1']);
    });

    it('should accept an array and write every record', async function () {
      store.data.set('wm.m.old', {id: 'old'});
      await api.putMonitor([
        api.newMonitor({id: 'old', name: 'updated'}),
        api.newMonitor({id: 'n1'}),
        api.newMonitor({id: 'n2'}),
      ]);
      expect(store.data.get('wm.m.old').name).to.equal('updated');
      expect(store.data.get('wm.m.n1').id).to.equal('n1');
      expect(store.data.get('wm.m.n2').id).to.equal('n2');
    });

    it('should do nothing for an empty array', async function () {
      await api.putMonitor([]);
      expect(store.data.size).to.equal(0);
    });
  });

  describe('updateMonitor()', function () {
    it('should update specified monitor properties', async function () {
      const m = api.newMonitor({id: 'm1', interval: 123, lastScanned: 1});
      await api.putMonitor(m);
      await api.updateMonitor(m.id, {lastScanned: 2, lastUpdated: 3});
      const u = store.data.get('wm.m.m1');
      expect(u.interval).to.equal(123);
      expect(u.lastScanned).to.equal(2);
      expect(u.lastUpdated).to.equal(3);
    });

    it('should skip non-existent monitor', async function () {
      await api.updateMonitor('m1', {p2: 'prop-2', p3: 'prop-3'});
      expect(store.data.size).to.equal(0);
      expect(store.data.get('wm.m.m1')).to.equal(undefined);
    });
  });

  describe('saveMonitors()', function () {
    it('should write the records and drop stale monitor keys', async function () {
      store.data.set('wm.m.old', {id: 'old'});
      store.data.set('wm.g.keep', {id: 'keep'});
      store.data.set('wm.settings', {k: 1});
      await api.saveMonitors([api.newMonitor({id: 'n1'}), api.newMonitor({id: 'n2'})]);
      expect(await api.getMonitorKeys()).to.eql(['wm.m.n1', 'wm.m.n2']);
      expect(store.data.get('wm.m.n1').id).to.equal('n1');
      expect(store.data.get('wm.m.n2').id).to.equal('n2');
      expect(store.data.has('wm.m.old')).to.equal(false);
      expect(store.data.get('wm.g.keep')).to.eql({id: 'keep'});
      expect(store.data.get('wm.settings')).to.eql({k: 1});
    });

    it('should drop every monitor key for an empty list', async function () {
      store.data.set('wm.m.a', {id: 'a'});
      await api.saveMonitors([]);
      expect(store.data.has('wm.m.a')).to.equal(false);
    });
  });

  describe('deleteMonitor()', function () {
    it('should remove the record', async function () {
      store.data.set('wm.m.a', {id: 'a'});
      store.data.set('wm.m.b', {id: 'b'});
      await api.deleteMonitor('a');
      expect(store.data.has('wm.m.a')).to.equal(false);
      expect(store.data.get('wm.m.b')).to.eql({id: 'b'});
    });
  });

  describe('trash', function () {
    it('should move a deleted monitor into the trash', async function () {
      store.data.set('wm.m.a', {id: 'a', name: 'A'});
      await api.deleteMonitor('a');
      const trash = await api.getTrash();
      expect(trash).to.have.length(1);
      expect(trash[0].id).to.equal('a');
      expect(trash[0].name).to.equal('A');
      expect(trash[0].deletedAt).to.be.a('number');
    });

    it('should restore a trashed monitor without deletedAt', async function () {
      store.data.set('wm.m.a', {id: 'a', name: 'A'});
      await api.deleteMonitor('a');
      await api.restoreMonitor('a');
      expect(await api.getMonitor('a')).to.eql({id: 'a', name: 'A'});
      expect(await api.getTrash()).to.eql([]);
    });

    it('should ignore restore of unknown ids', async function () {
      await api.restoreMonitor('nope');
      expect(await api.getTrash()).to.eql([]);
    });

    it('should purge a trashed monitor permanently', async function () {
      store.data.set('wm.m.a', {id: 'a'});
      await api.deleteMonitor('a');
      await api.purgeMonitor('a');
      expect(await api.getTrash()).to.eql([]);
      expect(await api.getMonitor('a')).to.equal(null);
    });

    it('should empty the trash', async function () {
      store.data.set('wm.trash', [{id: 'x'}]);
      await api.emptyTrash();
      expect(await api.getTrash()).to.eql([]);
    });

    it('should set the trash list capped at 1000 entries', async function () {
      await api.setTrash(Array.from({length: 1001}, (_, i) => ({id: 't' + i})));
      const trash = await api.getTrash();
      expect(trash).to.have.length(1000);
      expect(trash[0].id).to.equal('t0');
      expect(trash[999].id).to.equal('t999');
    });

    it('should cap the trash at 1000 entries, dropping the oldest', async function () {
      store.data.set('wm.trash', Array.from({length: 1000}, (_, i) => ({id: 't' + i})));
      store.data.set('wm.m.a', {id: 'a'});
      await api.deleteMonitor('a');
      const trash = await api.getTrash();
      expect(trash).to.have.length(1000);
      expect(trash[0].id).to.equal('a');
      expect(trash[999].id).to.equal('t998');
    });
  });

  describe('parseInterval()', function () {
    it('should parse number and {interval} specs', function () {
      expect(api.parseInterval(60)).to.deep.equal({type: 'interval', value: 60});
      expect(api.parseInterval({interval: 60})).to.deep.equal({type: 'interval', value: 60});
    });

    it('should parse {cron} specs', function () {
      expect(api.parseInterval({cron: '0 9 * * *'}))
        .to.deep.equal({type: 'cron', value: '0 9 * * *'});
    });

    it('should prefer cron when both keys exist', function () {
      expect(api.parseInterval({interval: 60, cron: '0 9 * * *'}).type).to.equal('cron');
    });

    it('should return null for invalid cron', function () {
      for (const cron of ['', 'wtf', '* * *']) {
        expect(api.parseInterval({cron})).to.equal(null);
      }
    });

    it('should return null for invalid specs', function () {
      for (const spec of [0, -5, Infinity, NaN, 'abc', {}, null, undefined]) {
        expect(api.parseInterval(spec)).to.equal(null);
        expect(api.parseInterval({interval: spec})).to.equal(null);
      }
    });
  });

  describe('getNextScanTime()', function () {
    const base = {enabled: true, interval: 60, lastScanned: 100000};

    it('should return null for disabled monitors', function () {
      expect(api.getNextScanTime({...base, enabled: false})).to.equal(null);
    });

    it('should return null for invalid intervals', function () {
      for (const interval of [0, -5, 'abc', undefined]) {
        expect(api.getNextScanTime({...base, interval})).to.equal(null);
      }
    });

    it('should return 0 for never-scanned monitors', function () {
      expect(api.getNextScanTime({...base, lastScanned: undefined})).to.equal(0);
      expect(api.getNextScanTime({...base, lastScanned: 0})).to.equal(0);
      expect(api.getNextScanTime({...base, lastScanned: null})).to.equal(0);
    });

    it('should return lastScanned plus interval (seconds) for schedulable monitors', function () {
      expect(api.getNextScanTime(base)).to.equal(160000);
      expect(api.getNextScanTime({...base, interval: 3600})).to.equal(3700000);
    });

    it('should add a deterministic jitter within intervalRandomDelay', function () {
      const m = {...base, id: 'j1', intervalRandomDelay: 60};
      const at = api.getNextScanTime(m);
      const baseAt = 160000;
      expect(at).to.be.at.least(baseAt);
      expect(at).to.be.below(baseAt + 60000);
      // stable across calls (same lastScanned → same jitter)
      expect(api.getNextScanTime(m)).to.equal(at);
    });

    it('should vary the jitter across cycles', function () {
      const offsets = new Set();
      for (const lastScanned of [100000, 200000, 300000, 400000, 500000]) {
        const at = api.getNextScanTime({
          ...base,
          id: 'j2',
          intervalRandomDelay: 3600,
          lastScanned,
        });
        offsets.add(at - (lastScanned + 60000));
      }
      expect(offsets.size).to.be.above(1);
    });

    it('should not jitter without a positive intervalRandomDelay', function () {
      for (const intervalRandomDelay of [undefined, 0, -5, 'abc']) {
        expect(api.getNextScanTime({...base, id: 'j3', intervalRandomDelay})).to.equal(160000);
      }
    });

    it('should return the next cron occurrence for {cron} specs', function () {
      const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
      const m = {
        enabled: true,
        interval: {cron: '0 9 * * *'},
        lastScanned: at(2024, 1, 1, 10),
      };
      expect(api.getNextScanTime(m)).to.equal(at(2024, 1, 2, 9));
    });

    it('should apply intervalRandomDelay jitter to cron specs', function () {
      const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
      const m = {
        id: 'c1',
        enabled: true,
        interval: {cron: '0 9 * * *'},
        intervalRandomDelay: 600,
        lastScanned: at(2024, 1, 1, 10),
      };
      const next = at(2024, 1, 2, 9);
      const at1 = api.getNextScanTime(m);
      expect(at1).to.be.at.least(next);
      expect(at1).to.be.below(next + 600 * 1000);
      expect(api.getNextScanTime(m)).to.equal(at1); // deterministic per lastScanned
    });

    it('should return 0 for never-scanned cron monitors', function () {
      const m = {enabled: true, interval: {cron: '0 9 * * *'}, lastScanned: undefined};
      expect(api.getNextScanTime(m)).to.equal(0);
    });

    it('should return null for invalid cron expressions', function () {
      const m = {enabled: true, interval: {cron: 'bogus'}, lastScanned: 100000};
      expect(api.getNextScanTime(m)).to.equal(null);
    });

    it('should accept {interval} object specs', function () {
      expect(api.getNextScanTime({...base, interval: {interval: 60}})).to.equal(160000);
      expect(api.getNextScanTime({...base, interval: {interval: 0}})).to.equal(null);
      expect(api.getNextScanTime({...base, interval: {}})).to.equal(null);
    });
  });

  describe('parseCron()', function () {
    it('should accept valid expressions, aliases and names', function () {
      for (const expr of [
        '*/15 9-17 1,15 2 1-5',
        '5/10 * * * *',
        '0 9 * JAN MON',
        '30 0 9 * * *', // 6-part with seconds
        '* * * * * *',
        '@daily',
        '@hourly',
        '@weekly',
        '@monthly',
        '@yearly',
      ]) {
        expect(api.parseCron(expr)).to.not.equal(null);
      }
    });

    it('should reject malformed expressions', function () {
      for (const expr of [
        '',
        '* * * *',
        '61 * * * *',
        '0 24 * * *',
        '0 0 0 * *',
        '0 0 * 13 *',
        '0 0 * * 8',
        '*/0 * * * *',
        '5-3 * * * *',
        'MON * * * *', // names only valid in month/dow fields
        '0 9 * * 1-7x',
        '1,,2 * * * *',
        '@reboot',
      ]) {
        expect(api.parseCron(expr)).to.equal(null);
      }
    });
  });

  describe('nextCronTime()', function () {
    const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();

    it('should find the next matching minute', function () {
      expect(api.nextCronTime('*/15 * * * *', at(2024, 1, 1, 10, 7))).to.equal(at(2024, 1, 1, 10, 15));
      expect(api.nextCronTime('5/10 * * * *', at(2024, 1, 1, 10, 6))).to.equal(at(2024, 1, 1, 10, 15));
    });

    it('should roll over to the next day when today has no match', function () {
      expect(api.nextCronTime('0 9 * * *', at(2024, 1, 1, 8, 59))).to.equal(at(2024, 1, 1, 9, 0));
      expect(api.nextCronTime('0 9 * * *', at(2024, 1, 1, 10, 0))).to.equal(at(2024, 1, 2, 9, 0));
    });

    it('should find Feb 29 occurrences', function () {
      expect(api.nextCronTime('0 0 29 2 *', at(2023, 3, 1))).to.equal(at(2024, 2, 29));
    });

    it('should match dom OR dow when both are restricted', function () {
      // '0 0 2 * 3' = 2nd of month OR Wednesday (Jan 2024: Jan 1 = Monday)
      expect(api.nextCronTime('0 0 2 * 3', at(2024, 1, 1, 12))).to.equal(at(2024, 1, 2));
      expect(api.nextCronTime('0 0 2 * 3', at(2024, 1, 2, 12))).to.equal(at(2024, 1, 3));
    });

    it('should treat day-of-week 7 as Sunday', function () {
      // Jan 6 2024 is Saturday; next Sunday is Jan 7
      expect(api.nextCronTime('0 0 * * 7', at(2024, 1, 6, 12))).to.equal(at(2024, 1, 7));
    });

    it('should support @aliases', function () {
      expect(api.nextCronTime('@daily', at(2024, 1, 1, 12))).to.equal(at(2024, 1, 2));
    });

    it('should support an optional seconds field (6-part)', function () {
      expect(api.nextCronTime('30 0 9 * * *', at(2024, 1, 1, 8, 59, 59))).to.equal(at(2024, 1, 1, 9, 0, 30));
      expect(api.nextCronTime('30 0 9 * * *', at(2024, 1, 1, 9, 0, 30))).to.equal(at(2024, 1, 2, 9, 0, 30));
      expect(api.nextCronTime('* * * * * *', at(2024, 1, 1, 0, 0, 0))).to.equal(at(2024, 1, 1, 0, 0, 1));
    });

    it('should return null for impossible dates and bad expressions', function () {
      expect(api.nextCronTime('0 0 30 2 *', at(2024, 1, 1))).to.equal(null);
      expect(api.nextCronTime('bogus', at(2024, 1, 1))).to.equal(null);
    });

    it('should accept a parsed Cron job in place of an expression', function () {
      expect(api.nextCronTime(api.parseCron('*/15 * * * *'), at(2024, 1, 1, 10, 7)))
        .to.equal(at(2024, 1, 1, 10, 15));
      expect(api.nextCronTime(null, at(2024, 1, 1))).to.equal(null);
    });
  });

  describe('getGroupKeys()', function () {
    it('should return only the group keys', async function () {
      expect(await api.getGroupKeys()).to.eql([]);
      store.data.set('wm.g.g1', {id: 'g1'});
      store.data.set('wm.m.g1', {id: 'g1'});
      expect(await api.getGroupKeys()).to.eql(['wm.g.g1']);
    });
  });

  describe('getAllGroups()', function () {
    it('should return every stored record and skip other keys', async function () {
      expect(await api.getAllGroups()).to.eql([]);
      store.data.set('wm.g.g1', {id: 'g1', name: 'G'});
      store.data.set('wm.m.other', {id: 'other'});
      expect(await api.getAllGroups()).to.eql([{id: 'g1', name: 'G'}]);
    });
  });

  describe('getGroup()', function () {
    it('should return the record or null', async function () {
      expect(await api.getGroup('g1')).to.equal(null);
      store.data.set('wm.g.g1', {id: 'g1', name: 'G'});
      expect(await api.getGroup('g1')).to.eql({id: 'g1', name: 'G'});
    });
  });

  describe('putGroup()', function () {
    it('should append new ids to the record once', async function () {
      const g = api.newGroup({id: 'g1'});
      await api.putGroup(g);
      await api.putGroup(g);
      expect(store.data.get('wm.g.g1')).to.equal(g);
      expect(await api.getGroupKeys()).to.eql(['wm.g.g1']);
    });

    it('should accept an array and write every record', async function () {
      store.data.set('wm.g.old', {id: 'old'});
      await api.putGroup([
        api.newGroup({id: 'old', name: 'updated'}),
        api.newGroup({id: 'n1'}),
        api.newGroup({id: 'n2'}),
      ]);
      expect(store.data.get('wm.g.old').name).to.equal('updated');
      expect(store.data.get('wm.g.n1').id).to.equal('n1');
      expect(store.data.get('wm.g.n2').id).to.equal('n2');
    });

    it('should do nothing for an empty array', async function () {
      await api.putGroup([]);
      expect(store.data.size).to.equal(0);
    });
  });

  describe('saveGroups()', function () {
    it('should write the records and drop stale group keys', async function () {
      store.data.set('wm.g.old', {id: 'old'});
      store.data.set('wm.m.keep', {id: 'keep'});
      await api.saveGroups([api.newGroup({id: 'n1'})]);
      expect(await api.getGroupKeys()).to.eql(['wm.g.n1']);
      expect(store.data.get('wm.g.n1').id).to.equal('n1');
      expect(store.data.has('wm.g.old')).to.equal(false);
      expect(store.data.get('wm.m.keep')).to.eql({id: 'keep'});
    });

    it('should drop every group key for an empty list', async function () {
      store.data.set('wm.g.a', {id: 'a'});
      store.data.set('wm.m.a', {id: 'a'});
      await api.saveGroups([]);
      expect(store.data.has('wm.g.a')).to.equal(false);
      expect(store.data.has('wm.m.a')).to.equal(true);
    });
  });

  describe('deleteGroup()', function () {
    it('should remove the record', async function () {
      store.data.set('wm.g.a', {id: 'a'});
      store.data.set('wm.g.b', {id: 'b'});
      await api.deleteGroup('a');
      expect(store.data.has('wm.g.a')).to.equal(false);
      expect(store.data.get('wm.g.b')).to.eql({id: 'b'});
    });
  });

  describe('getSettings()', function () {
    it('should return {} when unset and the stored object otherwise', async function () {
      expect(await api.getSettings()).to.eql({});
      store.data.set('wm.settings', {dynamicLoader: 'window'});
      expect(await api.getSettings()).to.eql({dynamicLoader: 'window'});
    });
  });

  describe('saveSettings()', function () {
    it('should store the object under wm.settings', async function () {
      await api.saveSettings({contentLength: 100});
      expect(store.data.get('wm.settings')).to.eql({contentLength: 100});
    });
  });

  describe('getExportSections()', function () {
    it('should fall back to the defaults when unset', async function () {
      expect(await api.getExportSections()).to.eql({settings: true, monitors: true, groups: true, logs: false, trash: false});
    });

    it('should fill unknown or partial stored members from the defaults', async function () {
      store.data.set('wm.exportSections', {logs: true, bogus: 1});
      expect(await api.getExportSections()).to.eql({settings: true, monitors: true, groups: true, logs: true, trash: false});
    });
  });

  describe('saveExportSections()', function () {
    it('should store one boolean per section', async function () {
      await api.saveExportSections({settings: 1, monitors: 0, groups: true, logs: 'yes', trash: null});
      expect(store.data.get('wm.exportSections')).to.eql({settings: true, monitors: false, groups: true, logs: true, trash: false});
      expect(await api.getExportSections()).to.eql({settings: true, monitors: false, groups: true, logs: true, trash: false});
    });

    it('should treat a missing argument as all off', async function () {
      await api.saveExportSections();
      expect(store.data.get('wm.exportSections')).to.eql({settings: false, monitors: false, groups: false, logs: false, trash: false});
    });

    it('should drop keys outside the sections', async function () {
      await api.saveExportSections({settings: true, monitors: true, groups: true, logs: false, trash: false, kind: 'logs'});
      expect(Object.keys(store.data.get('wm.exportSections'))).to.have.members(['settings', 'monitors', 'groups', 'logs', 'trash']);
    });
  });

  describe('buildExportEnvelope()', function () {
    beforeEach(function () {
      store.data.set('wm.settings', {contentLength: 10});
      store.data.set('wm.m.a', {id: 'a', name: 'A', createdAt: 1});
      store.data.set('wm.g.g1', {id: 'g1', name: 'G', createdAt: 1});
      store.data.set('wm.l.00000000001.aaaaaaaaaaaaa', {monitorId: 'a', time: 1});
      store.data.set('wm.trash', [{id: 't'}]);
    });

    it('should include only the ticked sections', async function () {
      const data = await api.buildExportEnvelope({settings: true, monitors: false, groups: true, logs: false, trash: true});
      expect(Object.keys(data)).to.eql(['app', 'version', 'exportedAt', 'settings', 'groups', 'trash']);
      expect(data.app).to.equal('web-monitor');
      expect(data.version).to.equal(1);
      expect(data.settings).to.eql({contentLength: 10});
      expect(data.groups).to.eql([{id: 'g1', name: 'G', createdAt: 1}]);
      expect(data.trash).to.eql([{id: 't'}]);
    });

    it('should default to DEFAULT_EXPORT_SECTIONS', async function () {
      const data = await api.buildExportEnvelope();
      expect(Object.keys(data)).to.eql(['app', 'version', 'exportedAt', 'settings', 'monitors', 'groups']);
      expect(data.monitors).to.eql([{id: 'a', name: 'A', createdAt: 1}]);
    });

    it('should take cached data when provided', async function () {
      const data = await api.buildExportEnvelope(
        {settings: true, monitors: true, groups: true, logs: true, trash: true},
        {
          settings: {contentLength: 20},
          monitors: [{id: 'b', name: 'B', createdAt: 2}],
          groups: [{id: 'g2', name: 'G2', createdAt: 2}],
          logs: [{monitorId: 'b', time: 2}],
          trash: [{id: 't2'}],
        },
      );
      expect(Object.keys(data)).to.eql(['app', 'version', 'exportedAt', 'settings', 'monitors', 'groups', 'logs', 'trash']);
      expect(data.app).to.equal('web-monitor');
      expect(data.version).to.equal(1);
      expect(data.settings).to.eql({contentLength: 20});
      expect(data.monitors).to.eql([{id: 'b', name: 'B', createdAt: 2}]);
      expect(data.groups).to.eql([{id: 'g2', name: 'G2', createdAt: 2}]);
      expect(data.logs).to.eql([{monitorId: 'b', time: 2}]);
      expect(data.trash).to.eql([{id: 't2'}]);
    });

    it('should return only the envelope header when every section is off', async function () {
      const data = await api.buildExportEnvelope({});
      expect(Object.keys(data)).to.eql(['app', 'version', 'exportedAt']);
    });
  });

  describe('resolveDynamicLoader()', function () {
    it('should resolve "window" only when set and windows.create exists', function () {
      expect(api.supportsLoaderWindow()).to.equal(true);
      expect(api.resolveDynamicLoader({dynamicLoader: 'window'})).to.equal('window');
    });

    it('should resolve "tab" for unset or other values', function () {
      expect(api.resolveDynamicLoader({})).to.equal('tab');
      expect(api.resolveDynamicLoader({dynamicLoader: 'tab'})).to.equal('tab');
      expect(api.resolveDynamicLoader({dynamicLoader: 'bogus'})).to.equal('tab');
    });

    it('should resolve "tab" when windows.create is unavailable', function () {
      sinon.stub(browser.windows, 'create').value(undefined);
      expect(api.supportsLoaderWindow()).to.equal(false);
      expect(api.resolveDynamicLoader({dynamicLoader: 'window'})).to.equal('tab');
    });

    it('should resolve "htab" only when set and tabs.hide exists', function () {
      if (!browser?.tabs?.hide) {
        sinon.define(browser.tabs, 'hide', () => Promise.resolve([]));
      }
      expect(api.supportsHiddenTab()).to.equal(true);
      expect(api.resolveDynamicLoader({dynamicLoader: 'htab'})).to.equal('htab');
    });

    it('should resolve "tab" for "htab" when tabs.hide is unavailable', function () {
      if (browser?.tabs?.hide) {
        sinon.stub(browser.tabs, 'hide').value(undefined);
      }
      expect(api.supportsHiddenTab()).to.equal(false);
      expect(api.resolveDynamicLoader({dynamicLoader: 'htab'})).to.equal('tab');
    });
  });

  function storedLogKeys() {
    return Array.from(store.data.keys()).filter((k) => k.startsWith('wm.l.')).sort();
  }

  describe('logUniqueKey()', function () {
    const base = {time: 1, monitorId: 'm', content: 'c', message: 's'};

    it('should return a 13-char base36 string', function () {
      expect(api.logUniqueKey(base)).to.match(/^[0-9a-z]{13}$/);
    });

    it('should be deterministic', function () {
      expect(api.logUniqueKey(base)).to.equal(api.logUniqueKey({time: 1, monitorId: 'm', content: 'c', message: 's'}));
    });

    it('should fold empty or missing message to nullish', function () {
      const logEmpty = {time: 1, monitorId: 'm', content: 'c', message: ''};
      const logNull = {time: 1, monitorId: 'm', content: 'c', message: null};
      const logUndefined = {time: 1, monitorId: 'm', content: 'c', message: undefined};
      const logNoexist = {time: 1, monitorId: 'm', content: 'c'};
      expect(api.logUniqueKey(logEmpty)).to.equal(api.logUniqueKey(logNull));
      expect(api.logUniqueKey(logEmpty)).to.equal(api.logUniqueKey(logUndefined));
      expect(api.logUniqueKey(logEmpty)).to.equal(api.logUniqueKey(logNoexist));
    });

    it('should differ for different time, monitorId, content or message', function () {
      expect(api.logUniqueKey(base)).to.not.equal(api.logUniqueKey({...base, time: 2}));
      expect(api.logUniqueKey(base)).to.not.equal(api.logUniqueKey({...base, monitorId: 'x'}));
      expect(api.logUniqueKey(base)).to.not.equal(api.logUniqueKey({...base, content: 'd'}));
      expect(api.logUniqueKey(base)).to.not.equal(api.logUniqueKey({...base, message: 't'}));
    });

    it('should distinguish negative times', function () {
      expect(api.logUniqueKey({...base, time: -5})).to.not.equal(api.logUniqueKey(base));
      expect(api.logUniqueKey({...base, time: -5})).to.not.equal(api.logUniqueKey({...base, time: -9}));
    });

    it('should treat undefined members as absent', function () {
      expect(api.logUniqueKey({time: 1, monitorId: undefined, content: undefined, message: undefined}))
        .to.equal(api.logUniqueKey({time: 1}));
      expect(api.logUniqueKey({time: 1, monitorId: undefined, message: ''}))
        .to.equal(api.logUniqueKey({time: 1}));
    });

    it('should ignore fields outside the identity', function () {
      expect(api.logUniqueKey({...base, timeStr: 'x', foo: 1})).to.equal(api.logUniqueKey(base));
    });
  });

  describe('logStorageKey()', function () {
    const prefixOf = (entry) => api.logStorageKey(entry).slice(0, 5 + 11);

    it('should build a fixed-shape key', function () {
      expect(api.logStorageKey({time: 1, monitorId: 'm', content: 'c'}))
        .to.match(/^wm\.l\.[0-9a-z]{11}\.[0-9a-z]{13}$/);
    });

    it('should be stable for the same entry', function () {
      expect(api.logStorageKey({time: 5, monitorId: 'm', content: 'c'}))
        .to.equal(api.logStorageKey({time: 5, monitorId: 'm', content: 'c'}));
    });

    it('should keep the same time in the same 11-char prefix', function () {
      expect(prefixOf({time: 1765612800000, monitorId: 'm', content: 'c'}))
        .to.equal(prefixOf({time: 1765612800000, monitorId: 'x', content: 'z'}));
    });

    it('should sort keys by time across negative values', function () {
      const k = (t) => api.logStorageKey({time: t, monitorId: 'm', content: 'c'});
      expect(k(-1000) < k(-1)).to.be.true;
      expect(k(-1) < k(0)).to.be.true;
      expect(k(0) < k(999)).to.be.true;
      expect(k(999) < k(1765612800000)).to.be.true;
    });

    it('should floor fractional times', function () {
      expect(prefixOf({time: 1.4, monitorId: 'm', content: 'c'}))
        .to.equal(prefixOf({time: 1.9, monitorId: 'm', content: 'c'}));
    });
  });

  describe('getLogs()', function () {
    it('should return [] when unset and entries newest-first otherwise', async function () {
      expect(await api.getLogs()).to.eql([]);
      store.data.set('wm.l.0000000000000001.aaaaaaaa', {time: 1, marker: 'old'});
      store.data.set('wm.l.0000000000000002.bbbbbbbb', {time: 2, marker: 'new'});
      expect((await api.getLogs()).map((l) => l.marker)).to.eql(['new', 'old']);
    });

    it('should order by the padded time, not by key insertion order', async function () {
      store.data.set('wm.l.0000000000000010.aaaaaaaa', {time: 10});
      store.data.set('wm.l.0000000000000002.bbbbbbbb', {time: 2});
      expect((await api.getLogs()).map((l) => l.time)).to.eql([10, 2]);
    });
  });

  describe('saveLogs()', function () {
    it('should write one key per entry, cap at LOG_CAP and drop stale keys', async function () {
      store.data.set('wm.l.0000000000000001.dddddddd', {time: 1, marker: 'stale'});
      const logs = Array.from({length: api.LOG_CAP + 5}, (_, i) => ({time: 100000 - i, i}));
      await api.saveLogs(logs);
      const keys = storedLogKeys();
      expect(keys).to.have.lengthOf(api.LOG_CAP);
      expect(keys[keys.length - 1]).to.match(/^wm\.l\.[0-9a-z]{11}\.[0-9a-z]{13}$/);
      const kept = await api.getLogs();
      expect(kept.map((l) => l.i)).to.eql(Array.from({length: api.LOG_CAP}, (_, i) => i));
    });

    it('should clear every log key when given an empty list', async function () {
      store.data.set('wm.l.0000000000000001.dddddddd', {time: 1});
      await api.saveLogs([]);
      expect(storedLogKeys()).to.eql([]);
    });

    it('should keep the same keys when the list is unchanged', async function () {
      const entries = [{time: 2, monitorId: 'm', content: 'b'}, {time: 1, monitorId: 'm', content: 'a'}];
      await api.saveLogs(entries);
      const before = storedLogKeys();
      await api.saveLogs(entries.slice());
      expect(storedLogKeys()).to.eql(before);
      expect(await api.getLogs()).to.eql(entries);
    });

    it('should overwrite the stored entry when only non-identity props change', async function () {
      const v1 = {time: 1, monitorId: 'm', content: 'c', updated: true};
      const v2 = {time: 1, monitorId: 'm', content: 'c', updated: false, extra: 2};
      await api.saveLogs([v1]);
      const key = storedLogKeys()[0];
      await api.saveLogs([v2]);
      expect(storedLogKeys()).to.eql([key]);
      expect(await api.getLogs()).to.eql([v2]);
    });
  });

  describe('removeLog()', function () {
    it('should remove only the entry key', async function () {
      const keep = {time: 2, monitorId: 'm', content: 'b'};
      const drop = {time: 1, monitorId: 'm', content: 'a'};
      await api.saveLogs([keep, drop]);
      expect(storedLogKeys()).to.have.lengthOf(2);
      await api.removeLog(drop);
      const logs = await api.getLogs();
      expect(logs).to.eql([keep]);
    });
  });

  describe('addLog()', function () {
    it('should write one normalized entry under its own key', async function () {
      store.data.set('wm.l.0000000000000001.dddddddd', {time: 1, marker: 'old'});
      await api.addLog({monitorId: 'm1', content: 'new'});
      const keys = storedLogKeys();
      expect(keys).to.have.lengthOf(2);
      expect(keys[keys.length - 1]).to.match(/^wm\.l\.[0-9a-z]{11}\.[0-9a-z]{13}$/);
      const logs = await api.getLogs();
      expect(logs).to.have.lengthOf(2);
      expect(logs[0]).to.include({monitorId: 'm1', content: 'new'});
      expect(logs[1]).to.eql({time: 1, marker: 'old'});
    });

    it('should respect the cap by dropping the oldest entries', async function () {
      for (let i = 1; i <= api.LOG_CAP; i++) {
        store.data.set('wm.l.' + String(i).padStart(16, '0') + '.dddddddd', {time: i});
      }
      await api.addLog({time: api.LOG_CAP + 1, monitorId: 'm1', content: 'new'});
      const logs = await api.getLogs();
      expect(logs).to.have.lengthOf(api.LOG_CAP);
      expect(logs[0].time).to.equal(api.LOG_CAP + 1);
      expect(logs[api.LOG_CAP - 1].time).to.equal(2);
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

      it('should return "never" message for non-numeric timestamps', function () {
        stubMessages({never: 'Never'});
        expect(api.i18n.fmtTime(null)).to.equal('Never');
        expect(api.i18n.fmtTime(undefined)).to.equal('Never');
        expect(api.i18n.fmtTime(NaN)).to.equal('Never');
      });

      it('should treat epoch as a real timestamp', function () {
        stubMessages({});
        expect(api.i18n.fmtTime(0)).to.equal(api.i18n.fmtLocalTs(0));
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

      it('should fall back to the datetime format for a week or older', function () {
        stubMessages({});
        const ts = NOW - 8 * 86400 * 1000;
        expect(api.i18n.fmtTime(ts)).to.equal(api.i18n.fmtLocalTs(ts));
      });
    });

    describe('.fmtLocalTs()', function () {
      it('should format a Date as local YYYY-mm-dd HH:MM:SS', function () {
        expect(api.i18n.fmtLocalTs(new Date(2026, 0, 5, 9, 8, 7)))
          .to.equal('2026-01-05 09:08:07');
      });

      it('should pad all fields of a numeric timestamp', function () {
        expect(api.i18n.fmtLocalTs(new Date(2026, 11, 31, 23, 59, 59).getTime()))
          .to.equal('2026-12-31 23:59:59');
      });

      it('should render epoch as a local-time string', function () {
        const d = new Date(0);
        const p = (n) => String(n).padStart(2, '0');
        expect(api.i18n.fmtLocalTs(0)).to.equal(
          `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
          `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
        );
      });
    });

    describe('.apply()', function () {
      function stubMessages(map) {
        sinon.stub(browser.i18n, 'getMessage').value((key) => map[key] || '');
      }

      it('should replace __MSG_key__ placeholders in text nodes', function () {
        stubMessages({hello: 'Hello', name: 'World'});
        const el = document.createElement('div');
        el.innerHTML = '<span>__MSG_hello__, __MSG_name__!</span>';
        api.i18n.apply(el);
        expect(el.textContent).to.equal('Hello, World!');
      });

      it('should replace placeholders in attributes', function () {
        stubMessages({tip: 'Tooltip'});
        const el = document.createElement('div');
        el.innerHTML = '<span title="__MSG_tip__">x</span>';
        api.i18n.apply(el);
        expect(el.querySelector('span').getAttribute('title')).to.equal('Tooltip');
      });

      it('should support @@ built-in message keys', function () {
        stubMessages({'@@bidi_dir': 'ltr'});
        const el = document.createElement('div');
        el.innerHTML = '<b>__MSG_@@bidi_dir__</b>';
        api.i18n.apply(el);
        expect(el.textContent).to.equal('ltr');
      });

      it('should keep the placeholder when the message is missing', function () {
        stubMessages({});
        const el = document.createElement('div');
        el.innerHTML = '<span>__MSG_missing__</span>';
        api.i18n.apply(el);
        expect(el.textContent).to.equal('__MSG_missing__');
      });

      it('should leave text without placeholders untouched', function () {
        const el = document.createElement('div');
        el.innerHTML = '<span>plain __ text</span>';
        api.i18n.apply(el);
        expect(el.textContent).to.equal('plain __ text');
      });
    });
  });
});

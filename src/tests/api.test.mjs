import {expect} from './lib/chai.js';

import * as api from "../api.mjs";

const REGEX_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('api.mjs', function () {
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

    it('should keep a provided id and createdAt', function () {
      const m = api.newMonitor({id: 'fixed-id', createdAt: 1234567890});
      expect(m.id).to.equal('fixed-id');
      expect(m.createdAt).to.equal(1234567890);
    });

    it('should generate an id for missing or invalid id', function () {
      for (const preset of [{}, {id: ''}, {id: 42}, null, 'x']) {
        expect(api.newMonitor(preset).id).to.match(REGEX_UUID);
      }
    });

    it('should coerce string fields', function () {
      const m = api.newMonitor({name: 123, url: 456, selector: 789, groupId: 1});
      expect(m.name).to.equal('123');
      expect(m.url).to.equal('456');
      expect(m.selector).to.equal('789');
      expect(m.groupId).to.equal('1');
    });

    it('should normalize mode and selectorMode', function () {
      expect(api.newMonitor({mode: 'dynamic'}).mode).to.equal('dynamic');
      expect(api.newMonitor({mode: 'bogus'}).mode).to.equal('static');
      expect(api.newMonitor({mode: undefined}).mode).to.equal('static');
      expect(api.newMonitor({selectorMode: 'all'}).selectorMode).to.equal('all');
      expect(api.newMonitor({selectorMode: 'bogus'}).selectorMode).to.equal('first');
    });

    it('should clamp interval to minimum 30 and default 86400', function () {
      expect(api.newMonitor({interval: 10}).interval).to.equal(30);
      expect(api.newMonitor({interval: 60}).interval).to.equal(60);
      expect(api.newMonitor({interval: 'abc'}).interval).to.equal(86400);
      expect(api.newMonitor({}).interval).to.equal(86400);
    });

    it('should clamp delays to non-negative integers', function () {
      const m = api.newMonitor({intervalRandomDelay: -5, dynamicDelay: 'x'});
      expect(m.intervalRandomDelay).to.equal(0);
      expect(m.dynamicDelay).to.equal(0);
      const m2 = api.newMonitor({intervalRandomDelay: 12.9, dynamicDelay: 3});
      expect(m2.intervalRandomDelay).to.equal(12);
      expect(m2.dynamicDelay).to.equal(3);
    });

    it('should normalize actions to mark/log objects', function () {
      expect(api.newMonitor({}).actions).to.eql([{type: 'mark'}]);
      expect(api.newMonitor({actions: 'bogus'}).actions).to.eql([{type: 'mark'}]);
      expect(api.newMonitor({actions: []}).actions).to.eql([]);
      expect(api.newMonitor({
        actions: ['mark', 'log', 'bogus', {type: 'log'}, null, {type: 'mark'}],
      }).actions).to.eql([{type: 'mark'}, {type: 'log'}, {type: 'log'}, {type: 'mark'}]);
    });

    it('should keep enabled false and default true', function () {
      expect(api.newMonitor({enabled: false}).enabled).to.equal(false);
      expect(api.newMonitor({}).enabled).to.equal(true);
      expect(api.newMonitor({enabled: 0}).enabled).to.equal(true);
    });

    it('should preserve state fields and coerce updated', function () {
      const m = api.newMonitor({
        content: 'abc',
        contentHash: 'h1',
        lastScanned: 111,
        lastUpdated: 222,
        lastError: 'err',
        updated: 1,
      });
      expect(m.content).to.equal('abc');
      expect(m.contentHash).to.equal('h1');
      expect(m.lastScanned).to.equal(111);
      expect(m.lastUpdated).to.equal(222);
      expect(m.lastError).to.equal('err');
      expect(m.updated).to.equal(true);
      expect(api.newMonitor({content: undefined}).content).to.equal(null);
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

    it('should keep provided values', function () {
      const g = api.newGroup({
        id: 'g1',
        name: 'Group',
        parentId: 'p1',
        order: 2.5,
        createdAt: 42,
      });
      expect(g.id).to.equal('g1');
      expect(g.name).to.equal('Group');
      expect(g.parentId).to.equal('p1');
      expect(g.order).to.equal(2.5);
      expect(g.createdAt).to.equal(42);
    });

    it('should generate id for missing id', function () {
      expect(api.newGroup({}).id).to.match(REGEX_UUID);
      expect(api.newGroup({id: ''}).id).to.match(REGEX_UUID);
    });

    it('should null out non-numeric order', function () {
      expect(api.newGroup({order: 'abc'}).order).to.equal(null);
      expect(api.newGroup({order: undefined}).order).to.equal(null);
    });

    it('should keep rateWindow/rateLimit only when both are positive', function () {
      const both = api.newGroup({rateWindow: 60.7, rateLimit: 5});
      expect(both.rateWindow).to.equal(60);
      expect(both.rateLimit).to.equal(5);

      expect(api.newGroup({rateWindow: 60})).to.not.have.any.keys('rateLimit', 'rateWindow');
      expect(api.newGroup({rateLimit: 5})).to.not.have.any.keys('rateLimit', 'rateWindow');
      expect(api.newGroup({rateWindow: 0, rateLimit: 5})).to.not.have.any.keys('rateLimit', 'rateWindow');
      expect(api.newGroup({rateWindow: -1, rateLimit: -2})).to.not.have.any.keys('rateLimit', 'rateWindow');
    });
  });

  describe('newLog()', function () {
    it('should return a log entry with defaults', function () {
      const now = Date.now();
      const e = api.newLog();
      expect(e.time).to.be.closeTo(now, 500);
      expect(e.monitorId).to.equal('');
      expect(e.name).to.equal('');
      expect(e.url).to.equal('');
      expect(e.mode).to.equal('');
      expect(e.content).to.equal('');
      expect(e.prev).to.equal('');
    });

    it('should keep provided values', function () {
      const e = api.newLog({
        time: 1234,
        monitorId: 'm1',
        name: 'Mon',
        url: 'https://x',
        mode: 'dynamic',
        content: 'new',
        prev: 'old',
      });
      expect(e.time).to.equal(1234);
      expect(e.monitorId).to.equal('m1');
      expect(e.name).to.equal('Mon');
      expect(e.url).to.equal('https://x');
      expect(e.mode).to.equal('dynamic');
      expect(e.content).to.equal('new');
      expect(e.prev).to.equal('old');
    });

    it('should whitelist mode', function () {
      expect(api.newLog({mode: 'static'}).mode).to.equal('static');
      expect(api.newLog({mode: 'bogus'}).mode).to.equal('');
      expect(api.newLog({mode: undefined}).mode).to.equal('');
    });

    it('should coerce fields to strings', function () {
      const e = api.newLog({monitorId: 7, name: null, content: 42});
      expect(e.monitorId).to.equal('7');
      expect(e.name).to.equal('');
      expect(e.content).to.equal('42');
    });
  });
});

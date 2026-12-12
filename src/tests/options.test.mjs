import {expect} from './lib/chai.js';

import {
  UNGROUPED_FILTER,
  applyGroupLayout,
  cascadeDeleteGroup,
  childGroups,
  compareMonitors,
  computeGroupMove,
  cronRunPreview,
  descendantGroupIds,
  dedupeById,
  dropDanglingGroupRefs,
  filterMonitors,
  flattenGroups,
  fmtInterval,
  fmtIntervalInput,
  fmtLocalTs,
  fmtSelectorInput,
  groupComparator,
  groupPath,
  layoutEntries,
  logUniqueKey,
  mergeObjects,
  parseIntervalInput,
  parseSelectorInput,
  sortedGroups,
  validateImport,
  validateImportLogs,
} from '../options.mjs';

describe('options.mjs', function () {
  const g = (id, parentId = '', order, name = id) => ({id, name, parentId, order});

  describe('groupComparator()', function () {
    it('should sort by order first, then name', function () {
      const a = {id: 'a', name: 'b', order: 2};
      const b = {id: 'b', name: 'a', order: 1};
      const c = {id: 'c', name: 'a'}; // no order -> last
      expect(groupComparator(a, b)).to.be.above(0);
      expect(groupComparator(b, a)).to.be.below(0);
      expect(groupComparator(c, a)).to.be.above(0);
      expect(groupComparator({name: 'b'}, {name: 'a'})).to.be.above(0);
      expect(groupComparator({name: 'a'}, {name: 'b'})).to.be.below(0);
    });
  });

  describe('childGroups()', function () {
    it('should return direct children only', function () {
      const groups = [g('r'), g('c1', 'r'), g('c2', 'r'), g('gc', 'c1')];
      expect(childGroups(groups, 'r').map((x) => x.id)).to.eql(['c1', 'c2']);
      expect(childGroups(groups, 'c1').map((x) => x.id)).to.eql(['gc']);
      expect(childGroups(groups, '').map((x) => x.id)).to.eql(['r']);
      expect(childGroups(groups, undefined).map((x) => x.id)).to.eql(['r']);
    });
  });

  describe('sortedGroups()', function () {
    it('should return a sorted copy without mutating input', function () {
      const groups = [g('b', '', 2), g('a', '', 1)];
      expect(sortedGroups(groups).map((x) => x.id)).to.eql(['a', 'b']);
      expect(groups.map((x) => x.id)).to.eql(['b', 'a']);
    });
  });

  describe('descendantGroupIds()', function () {
    it('should include root and all descendants', function () {
      const groups = [g('r'), g('c', 'r'), g('gc', 'c'), g('x')];
      expect([...descendantGroupIds(groups, 'r')].sort()).to.eql(['c', 'gc', 'r']);
      expect([...descendantGroupIds(groups, 'x')]).to.eql(['x']);
    });

    it('should return an empty set for empty rootId', function () {
      expect(descendantGroupIds([g('r')], '')).to.eql(new Set());
    });

    it('should terminate on parent cycles', function () {
      const groups = [g('a', 'b'), g('b', 'a'), g('r')];
      expect(descendantGroupIds(groups, 'a')).to.eql(new Set(['a', 'b']));
    });
  });

  describe('groupPath()', function () {
    it('should join ancestor names with slashes', function () {
      const groups = [g('r', '', 0, 'Root'), g('c', 'r', 0, 'Child')];
      expect(groupPath(groups, groups[1])).to.equal('Root / Child');
    });

    it('should fall back to (unnamed) and stop on missing parents', function () {
      const orphan = {id: 'o', name: '', parentId: 'missing'};
      expect(groupPath([], orphan)).to.equal('(unnamed)');
      const groups = [g('p', '', 0, 'P'), {id: 'q', parentId: 'p'}];
      expect(groupPath(groups, groups[1])).to.equal('P / (unnamed)');
    });
  });

  describe('flattenGroups()', function () {
    it('should depth-first flatten the tree with depths', function () {
      const groups = [
        g('r2', '', 2, 'R2'),
        g('c1', 'r1', 0, 'C1'),
        g('r1', '', 1, 'R1'),
        g('gc', 'c1', 0, 'GC'),
      ];
      const flat = flattenGroups(groups);
      expect(flat.map((x) => x.group.id)).to.eql(['r1', 'c1', 'gc', 'r2']);
      expect(flat.map((x) => x.depth)).to.eql([0, 1, 2, 0]);
    });

    it('should exclude unreachable groups (cycles, missing parents)', function () {
      const groups = [g('r'), g('a', 'b'), g('b', 'a'), g('orphan', 'missing')];
      expect(flattenGroups(groups).map((x) => x.group.id)).to.eql(['r']);
    });
  });

  describe('compareMonitors()', function () {
    const a = {name: 'alpha', url: 'https://a', createdAt: 5, lastUpdated: 10, lastScanned: 100};
    const b = {name: 'beta', url: 'https://b', createdAt: 15, lastUpdated: 20, lastScanned: 50};

    it('should compare name/url ascending and descending', function () {
      expect(compareMonitors('name:asc', a, b)).to.be.below(0);
      expect(compareMonitors('name:desc', a, b)).to.be.above(0);
      expect(compareMonitors('url:asc', a, b)).to.be.below(0);
      expect(compareMonitors('url:desc', a, b)).to.be.above(0);
    });

    it('should compare timestamps with desc default direction', function () {
      expect(compareMonitors('createdAt:asc', a, b)).to.be.below(0);
      expect(compareMonitors('createdAt:desc', a, b)).to.be.above(0);
      expect(compareMonitors('lastUpdated:asc', a, b)).to.be.below(0);
      expect(compareMonitors('lastUpdated:desc', a, b)).to.be.above(0);
      expect(compareMonitors('lastScanned:desc', a, b)).to.be.below(0); // a(100) before b(50)
    });

    it('should return 0 for unknown keys and handle missing fields', function () {
      expect(compareMonitors('bogus', a, b)).to.equal(0);
      expect(compareMonitors('name:asc', {}, {name: 'x'})).to.be.below(0);
      expect(compareMonitors('createdAt:asc', {}, {createdAt: 1})).to.be.below(0);
    });

    it('should break equal values by createdAt then id, regardless of direction', function () {
      const x = {id: 'x', name: 'same', createdAt: 1};
      const y = {id: 'y', name: 'same', createdAt: 2};
      expect(compareMonitors('name:asc', x, y)).to.be.below(0);
      expect(compareMonitors('name:desc', x, y)).to.be.below(0); // the tiebreak never flips
      const p = {id: 'p', name: 'same', createdAt: 1};
      const q = {id: 'q', name: 'same', createdAt: 1};
      expect(compareMonitors('createdAt:desc', p, q)).to.be.below(0); // id breaks the tie
    });
  });

  describe('filterMonitors()', function () {
    const groups = [g('r'), g('c', 'r')];
    const monitors = [
      {id: 'm1'},
      {id: 'm2', groupId: 'r'},
      {id: 'm3', groupId: 'c'},
      {id: 'm4', groupId: 'x'},
    ];

    it('should filter by group selection', function () {
      expect(filterMonitors(monitors, groups, '', false).map((m) => m.id))
        .to.eql(['m1', 'm2', 'm3', 'm4']);
      expect(filterMonitors(monitors, groups, 'r', false).map((m) => m.id))
        .to.eql(['m2']);
      expect(filterMonitors(monitors, groups, UNGROUPED_FILTER, false).map((m) => m.id))
        .to.eql(['m1']);
    });

    it('should include subgroups only when asked', function () {
      expect(filterMonitors(monitors, groups, 'r', true).map((m) => m.id))
        .to.eql(['m2', 'm3']);
      expect(filterMonitors(monitors, groups, 'r', false).map((m) => m.id))
        .to.eql(['m2']);
    });
  });

  describe('fmtInterval()', function () {
    it('should format seconds into compact units', function () {
      expect(fmtInterval(30)).to.equal('30s');
      expect(fmtInterval(90)).to.equal('1.5m');
      expect(fmtInterval(3600)).to.equal('1h');
      expect(fmtInterval(7200)).to.equal('2h');
      expect(fmtInterval(86400)).to.equal('1d');
      expect(fmtInterval(90000)).to.equal('1d');
      expect(fmtInterval(259200)).to.equal('3d');
    });

    it('should format schedule specs', function () {
      expect(fmtInterval({interval: 90})).to.equal('1.5m');
      expect(fmtInterval({cron: '0 8 * * 1'})).to.equal('cron: 0 8 * * 1');
    });
  });

  describe('parseIntervalInput()', function () {
    it('should parse plain integers as seconds', function () {
      expect(parseIntervalInput('3600')).to.equal(3600);
      expect(parseIntervalInput(' 60 ')).to.equal(60);
    });

    it('should parse unit combinations in any order, spaces optional', function () {
      expect(parseIntervalInput('1d 2h 30m')).to.equal(95400);
      expect(parseIntervalInput('30m 2h 1d')).to.equal(95400);
      expect(parseIntervalInput('1h30m')).to.equal(5400);
      expect(parseIntervalInput('1d2h30m40s')).to.equal(95440);
      expect(parseIntervalInput('1D 2H')).to.equal(93600);
      expect(parseIntervalInput('2d 5s')).to.equal(172805);
    });

    it('should return null for malformed input', function () {
      for (const s of ['', 'abc', '1x', '1.5h', 'd', '1d,2h', '-5', '1h -30m']) {
        expect(parseIntervalInput(s)).to.equal(null);
      }
    });

    it('should parse cron: prefixed input into a cron spec', function () {
      expect(parseIntervalInput('cron:0 8 * * 1')).to.eql({cron: '0 8 * * 1'});
      expect(parseIntervalInput('cron: 0 8 * * * *')).to.eql({cron: '0 8 * * * *'});
      expect(parseIntervalInput(' CRON: */5 * * * * ')).to.eql({cron: '*/5 * * * *'});
    });

    it('should return null for cron: input with an invalid expression', function () {
      for (const s of ['cron:', 'cron:   ', 'cron:abc', 'cron:* * * * 8']) {
        expect(parseIntervalInput(s)).to.equal(null);
      }
    });

    it('should not treat a bare cron expression as valid', function () {
      expect(parseIntervalInput('* * * * *')).to.equal(null);
    });
  });

  describe('fmtIntervalInput()', function () {
    it('should format seconds as greedy d/h/m/s breakdown', function () {
      expect(fmtIntervalInput(86400)).to.equal('1d');
      expect(fmtIntervalInput(90000)).to.equal('1d 1h');
      expect(fmtIntervalInput(3661)).to.equal('1h 1m 1s');
      expect(fmtIntervalInput(3601)).to.equal('1h 1s');
      expect(fmtIntervalInput(120)).to.equal('2m');
      expect(fmtIntervalInput(59)).to.equal('59s');
      expect(fmtIntervalInput(0)).to.equal('0s');
    });

    it('should format schedule specs', function () {
      expect(fmtIntervalInput({interval: 90000})).to.equal('1d 1h');
      expect(fmtIntervalInput({cron: '0 8 * * 1'})).to.equal('cron: 0 8 * * 1');
    });

    it('should return 0s for invalid specs', function () {
      expect(fmtIntervalInput(-1)).to.equal('0s');
      expect(fmtIntervalInput({interval: -1})).to.equal('0s');
      expect(fmtIntervalInput({cron: 'bad'})).to.equal('0s');
      expect(fmtIntervalInput({})).to.equal('0s');
    });

    it('should round seconds', function () {
      expect(fmtIntervalInput(66.5)).to.equal('1m 6s');
    });
  });

  describe('fmtLocalTs()', function () {
    it('should format a Date as local YYYY-MM-DD HH:MM:SS', function () {
      const d = new Date(2026, 0, 5, 9, 8, 7); // local time
      expect(fmtLocalTs(d)).to.equal('2026-01-05 09:08:07');
    });

    it('should accept a numeric timestamp', function () {
      expect(fmtLocalTs(new Date(2026, 11, 7, 8, 0, 0).getTime()))
        .to.equal('2026-12-07 08:00:00');
    });
  });

  describe('parseSelectorInput()', function () {
    it('should keep a bare css expr as a plain string', function () {
      expect(parseSelectorInput('#a')).to.equal('#a');
      expect(parseSelectorInput('  input:not(:disabled) ')).to.equal('input:not(:disabled)');
    });

    it('should strip only the xpath:/css: prefixes into type', function () {
      expect(parseSelectorInput('xpath://div')).to.eql({type: 'xpath', expr: '//div', query: undefined});
      expect(parseSelectorInput('css:#a')).to.equal('#a');
    });

    it('should include query only when not first', function () {
      expect(parseSelectorInput('#a', 'all')).to.eql({type: undefined, expr: '#a', query: 'all'});
      expect(parseSelectorInput('#a', 'first')).to.equal('#a');
      expect(parseSelectorInput('xpath://div', 'last')).to.eql({type: 'xpath', expr: '//div', query: 'last'});
    });
  });

  describe('fmtSelectorInput()', function () {
    it('should format the canonical spec as the editor input', function () {
      expect(fmtSelectorInput({expr: '#a'})).to.eql({selector: '#a', selectorMode: 'first'});
      expect(fmtSelectorInput({expr: '#a', query: 'all'})).to.eql({selector: '#a', selectorMode: 'all'});
      expect(fmtSelectorInput({type: 'xpath', expr: '//div'})).to.eql({selector: 'xpath: //div', selectorMode: 'first'});
    });

    it('should prefix a css expr that could read as a type prefix', function () {
      expect(fmtSelectorInput({expr: 'foo:bar'})).to.eql({selector: 'css: foo:bar', selectorMode: 'first'});
    });

    it('should round-trip through parseSelectorInput', function () {
      for (const spec of [
        {expr: '#a'},
        {expr: 'input:not(:disabled)'},
        {expr: 'foo:bar', query: 'last'},
        {type: 'xpath', expr: '//div'},
        {type: 'xpath', expr: '//div', query: 'all'},
      ]) {
        const {selector, selectorMode} = fmtSelectorInput(spec);
        const back = parseSelectorInput(selector, selectorMode);
        const canon = typeof back === 'string' ? {type: undefined, expr: back, query: undefined} : back;
        expect(canon).to.eql({type: spec.type, expr: spec.expr, query: spec.query});
      }
    });
  });

  describe('cronRunPreview()', function () {
    it('should list upcoming runs as local timestamps', function () {
      const runs = cronRunPreview('0 8 * * 1');
      expect(runs).to.have.lengthOf(5);
      for (const r of runs) {
        expect(r).to.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        expect(new Date(r.replace(' ', 'T')).getTime()).to.be.at.least(Date.now() - 1000);
      }
      // strictly increasing (fixed-width format sorts lexicographically)
      for (let i = 1; i < runs.length; i++) {
        expect(runs[i].localeCompare(runs[i - 1])).to.be.above(0);
      }
    });

    it('should honour the count argument', function () {
      expect(cronRunPreview('* * * * *', 3)).to.have.lengthOf(3);
    });

    it('should return empty for invalid or never-firing expressions', function () {
      expect(cronRunPreview('abc')).to.eql([]);
      expect(cronRunPreview('0 0 30 2 *')).to.eql([]); // Feb 30
    });
  });

  describe('layoutEntries() / applyGroupLayout()', function () {
    it('should assign sibling order indices', function () {
      expect(layoutEntries('p', ['a', 'b'])).to.eql([
        {id: 'a', parentId: 'p', order: 0},
        {id: 'b', parentId: 'p', order: 1},
      ]);
    });

    it('should apply parentId/order onto matching groups only', function () {
      const groups = [{id: 'a', name: 'A', parentId: ''}, {id: 'b', name: 'B'}];
      const next = applyGroupLayout(groups, [{id: 'a', parentId: 'p', order: 3}]);
      expect(next[0]).to.eql({id: 'a', name: 'A', parentId: 'p', order: 3});
      expect(next[1]).to.equal(groups[1]); // untouched -> same reference
    });
  });

  describe('computeGroupMove()', function () {
    const groups = [
      g('r1', '', 0),
      g('r2', '', 1),
      g('c1', 'r1', 0),
      g('c2', 'r1', 1),
    ];

    it('should return null for unknown ids', function () {
      expect(computeGroupMove(groups, 'x', 'r1', 'into')).to.equal(null);
      expect(computeGroupMove(groups, 'r1', 'x', 'into')).to.equal(null);
    });

    it('should compute before/after moves within the same parent', function () {
      const before = computeGroupMove(groups, 'c2', 'c1', 'before');
      expect(before).to.eql({parentId: 'r1', orderedIds: ['c2', 'c1']});
      const after = computeGroupMove(groups, 'c1', 'c2', 'after');
      expect(after).to.eql({parentId: 'r1', orderedIds: ['c2', 'c1']});
    });

    it('should move a group into another as last child', function () {
      const move = computeGroupMove(groups, 'r2', 'r1', 'into');
      expect(move).to.eql({parentId: 'r1', orderedIds: ['c1', 'c2', 'r2']});
    });

    it('should reject moves into own descendants', function () {
      expect(computeGroupMove(groups, 'r1', 'c1', 'into')).to.equal(null);
      // reparenting r1 under its descendant via sibling-of-descendant path
      expect(computeGroupMove(groups, 'r1', 'c1', 'after')).to.equal(null);
    });
  });

  describe('cascadeDeleteGroup()', function () {
    it('should reparent children and ungroup member monitors', function () {
      const groups = [g('gp', '', 0), g('p', 'gp'), g('c', 'p'), g('other')];
      const monitors = [
        {id: 'm1', groupId: 'p'},
        {id: 'm2', groupId: 'c'},
        {id: 'm3', groupId: 'other'},
      ];
      const next = cascadeDeleteGroup(groups, monitors, groups[1]);
      expect(next.groups.map((x) => x.id)).to.eql(['gp', 'c', 'other']);
      expect(next.groups[1].parentId).to.equal('gp'); // child reparented to deleted group's parent
      expect(next.groups[2].parentId).to.equal(''); // unrelated group untouched
      expect(next.monitors[0].groupId).to.equal(undefined);
      expect(next.monitors[1].groupId).to.equal('c'); // only direct members ungrouped
      expect(next.monitors[2].groupId).to.equal('other');
    });
  });

  describe('validateImport()', function () {
    it('should return the payload for a settings export', function () {
      const data = {app: 'web-monitor', version: 1, monitors: []};
      expect(validateImport(data)).to.equal(data);
      const full = {app: 'web-monitor', version: 1, settings: {}, groups: [], monitors: [{id: 'a'}], trash: []};
      expect(validateImport(full)).to.equal(full);
    });

    it('should reject a foreign app or unsupported version', function () {
      expect(() => validateImport({app: 'other', version: 1, monitors: []})).to.throw(/unsupported app/);
      expect(() => validateImport({version: 1, monitors: []})).to.throw(/unsupported app/);
      expect(() => validateImport(null)).to.throw(/unsupported app/);
      expect(() => validateImport({app: 'web-monitor', version: 2, monitors: []})).to.throw(/unsupported version/);
    });

    it('should reject a malformed settings section', function () {
      expect(() => validateImport({app: 'web-monitor', version: 1, settings: 'x', monitors: []})).to.throw(/bad format: settings/);
      expect(() => validateImport({app: 'web-monitor', version: 1, settings: 3, monitors: []})).to.throw(/bad format: settings/);
      expect(validateImport({app: 'web-monitor', version: 1, settings: {dynamicLoader: 'tab'}, monitors: []})).to.be.an('object');
    });

    it('should reject a missing or malformed section', function () {
      expect(() => validateImport({app: 'web-monitor', version: 1})).to.throw(/bad format: monitors/);
      expect(() => validateImport({app: 'web-monitor', version: 1, monitors: {}})).to.throw(/bad format: monitors/);
      expect(() => validateImport({app: 'web-monitor', version: 1, monitors: [], groups: 'x'})).to.throw(/bad format: groups/);
      expect(() => validateImport({app: 'web-monitor', version: 1, monitors: [], trash: 3})).to.throw(/bad format: trash/);
    });
  });

  describe('validateImportLogs()', function () {
    it('should return the payload for a log export', function () {
      const data = {app: 'web-monitor', version: 1, kind: 'logs', logs: [{time: 1}]};
      expect(validateImportLogs(data)).to.equal(data);
      expect(validateImportLogs(data).logs).to.have.lengthOf(1);
    });

    it('should reject other kinds before the payload check', function () {
      expect(() => validateImportLogs({app: 'web-monitor', version: 1, logs: []})).to.throw(/unsupported kind/);
      expect(() => validateImportLogs({app: 'web-monitor', version: 1, kind: 'settings'})).to.throw(/unsupported kind/);
      expect(() => validateImportLogs({app: 'web-monitor', version: 1, monitors: []})).to.throw(/unsupported kind/);
      expect(() => validateImportLogs({app: 'other', version: 1, kind: 'logs', logs: []})).to.throw(/unsupported app/);
    });

    it('should reject a missing or malformed logs section', function () {
      expect(() => validateImportLogs({app: 'web-monitor', version: 1, kind: 'logs'})).to.throw(/bad format/);
      expect(() => validateImportLogs({app: 'web-monitor', version: 1, kind: 'logs', logs: {}})).to.throw(/bad format/);
    });
  });

  describe('logUniqueKey()', function () {
    it('should build a composite key', function () {
      expect(logUniqueKey({time: 1, monitorId: 'm', content: 'c', message: 's'})).to.equal('[1,"m","c","s"]');
    });

    it('should treat empty or missing string as nullish', function () {
      const logEmpty = {time: 1, monitorId: 'm', content: 'c', message: ''};
      const logNull = {time: 1, monitorId: 'm', content: 'c', message: null};
      const logUndefined = {time: 1, monitorId: 'm', content: 'c', message: undefined};
      const logNoexist = {time: 1, monitorId: 'm', content: 'c'};
      expect(logUniqueKey(logEmpty)).to.equal(logUniqueKey(logNull));
      expect(logUniqueKey(logEmpty)).to.equal(logUniqueKey(logUndefined));
      expect(logUniqueKey(logEmpty)).to.equal(logUniqueKey(logNoexist));
    });
  });

  describe('dedupeById()', function () {
    it('should keep the last occurrence per id', function () {
      const list = [{id: 'a', v: 1}, {id: 'b'}, {id: 'a', v: 2}];
      const out = dedupeById(list);
      expect(out).to.have.length(2);
      expect(out.find((x) => x.id === 'a').v).to.equal(2);
    });
  });

  describe('mergeObjects()', function () {
    const byId = (x) => x.id;
    const existing = [{id: 'a', v: 'old'}];
    const incoming = [{id: 'a', v: 'new'}, {id: 'b', v: 'new'}];

    it('should replace in replace mode', function () {
      expect(mergeObjects(existing, incoming, byId, 'replace')).to.eql(incoming);
    });

    it('should keep existing on conflicts in merge mode', function () {
      const out = mergeObjects(existing, incoming, byId, 'merge');
      expect(out).to.eql([{id: 'a', v: 'old'}, {id: 'b', v: 'new'}]);
    });

    it('should collapse duplicates within incoming to the first', function () {
      const dup = [{id: 'x', v: 1}, {id: 'x', v: 2}];
      expect(mergeObjects([], dup, byId, 'merge')).to.eql([{id: 'x', v: 1}]);
    });

    it('should merge logs by logUniqueKey', function () {
      const e1 = {time: 1, monitorId: 'm', content: 'c'};
      const e2 = {time: 2, monitorId: 'm', content: 'd'};
      expect(mergeObjects([e1], [e1, e2], logUniqueKey, 'merge')).to.eql([e1, e2]);
      expect(mergeObjects([e1], [e2], logUniqueKey, 'replace')).to.eql([e2]);
    });
  });

  describe('dropDanglingGroupRefs()', function () {
    it('should clear references to missing groups', function () {
      const groups = [{id: 'g1', parentId: 'missing'}];
      const monitors = [
        {id: 'm1', groupId: 'missing'},
        {id: 'm2', groupId: 'g1'},
        {id: 'm3'},
      ];
      const out = dropDanglingGroupRefs(groups, monitors);
      expect(out.groups[0].parentId).to.equal('');
      expect(out.monitors[0].groupId).to.equal(undefined);
      expect(out.monitors[1].groupId).to.equal('g1');
      expect(out.monitors[2]).to.equal(monitors[2]); // untouched -> same reference
    });
  });
});

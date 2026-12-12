import * as WM from './api.mjs';

// ---- group hierarchy ------------------------------------------------------

/**
 * Group sort order: explicit `order` first, then name.
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
function groupComparator(a, b) {
  const ao = a.order == null ? Number.MAX_SAFE_INTEGER : a.order;
  const bo = b.order == null ? Number.MAX_SAFE_INTEGER : b.order;
  if (ao !== bo) { return ao - bo; }
  return (a.name || '').localeCompare(b.name || '');
}

/**
 * Direct children of a group ('' parentId = roots).
 * @param {object[]} groups
 * @param {string} parentId
 * @returns {object[]}
 */
function childGroups(groups, parentId) {
  return groups.filter((g) => (g.parentId || '') === (parentId || ''));
}

/**
 * @param {object[]} groups
 * @returns {object[]} groups sorted by groupComparator
 */
function sortedGroups(groups) {
  return groups.slice().sort(groupComparator);
}

/**
 * Ids of `rootId` plus all descendant groups (cycle-safe via fixpoint).
 * @param {object[]} groups
 * @param {string} rootId
 * @returns {Set<string>}
 */
function descendantGroupIds(groups, rootId) {
  const ids = new Set(rootId ? [rootId] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of groups) {
      if (ids.has(g.parentId) && !ids.has(g.id)) {
        ids.add(g.id);
        changed = true;
      }
    }
  }
  return ids;
}

/**
 * 'Ancestor / … / name' display path for a group.
 * @param {object[]} groups
 * @param {object} g
 * @returns {string}
 */
function groupPath(groups, g) {
  const names = [];
  const seen = new Set();
  let cur = g;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    names.unshift(cur.name || '(unnamed)');
    cur = groups.find((x) => x.id === cur.parentId);
  }
  return names.join(' / ');
}

/**
 * Depth-first flatten of the group tree: [{group, depth}] in display order.
 * @param {object[]} groups
 * @returns {{group: object, depth: number}[]}
 */
function flattenGroups(groups) {
  const out = [];
  const seen = new Set();
  const walk = (pid, depth) => {
    for (const g of childGroups(groups, pid).sort(groupComparator)) {
      if (seen.has(g.id)) { continue; }
      seen.add(g.id);
      out.push({group: g, depth});
      walk(g.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

// ---- monitor list ---------------------------------------------------------

// Sentinel value of the group filter select for "monitors without a group".
const UNGROUPED_FILTER = '__none__';

/**
 * Comparator for the monitor sort select ('key:dir' values). Equal values fall
 * back to creation time and id, because records are enumerated by storage key
 * and have no inherent order.
 * @param {string} sortValue
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
function compareMonitors(sortValue, a, b) {
  const [key, dir] = sortValue.split(':');
  let c;
  switch (key) {
    case 'name': c = (a.name || '').localeCompare(b.name || ''); break;
    case 'url': c = (a.url || '').localeCompare(b.url || ''); break;
    case 'lastUpdated': c = (a.lastUpdated || 0) - (b.lastUpdated || 0); break;
    case 'lastScanned': c = (a.lastScanned || 0) - (b.lastScanned || 0); break;
    case 'createdAt': c = (a.createdAt || 0) - (b.createdAt || 0); break;
    default: return 0;
  }
  if (c) { return dir === 'desc' ? -c : c; }
  return (a.createdAt || 0) - (b.createdAt || 0) || (a.id || '').localeCompare(b.id || '');
}

/**
 * Apply the group filter selection to a monitor list.
 * @param {object[]} monitors
 * @param {object[]} groups
 * @param {string} groupFilterId - group id, '' for all, UNGROUPED_FILTER for ungrouped
 * @param {boolean} includeSubgroups
 * @returns {object[]}
 */
function filterMonitors(monitors, groups, groupFilterId, includeSubgroups) {
  if (groupFilterId === UNGROUPED_FILTER) {
    return monitors.filter((m) => !m.groupId);
  }
  if (groupFilterId && includeSubgroups) {
    const ids = descendantGroupIds(groups, groupFilterId);
    return monitors.filter((m) => ids.has(m.groupId));
  }
  if (groupFilterId) {
    return monitors.filter((m) => m.groupId === groupFilterId);
  }
  return monitors;
}

/**
 * Parse the selector input and return a simplified monitorSelector.
 * @param {string} expr
 * @param {string} [query]
 * @returns {monitorSelector}
 */
function parseSelectorInput(expr, query) {
  let type = 'css';
  expr = expr.trim();
  const m = expr.match(/^(xpath|css):(.*)$/);
  if (m) {
    type = m[1];
    expr = m[2].trim();
  }
  const result = {
    type: type && type !== 'css' ? type : undefined,
    expr,
    query: query && query !== 'first' ? query : undefined,
  };
  return (result.type == null && result.query == null) ? expr : result;
}

/**
 * Format a monitorSelector as the canonical input.
 * @param {monitorSelectorObject} spec
 * @returns {{selector: string, selectorMode: string}}
 */
function fmtSelectorInput(spec) {
  const {type, expr, query = 'first'} = spec;
  switch (type) {
    case 'xpath':
      return {
        selector: `xpath: ${expr}`,
        selectorMode: query,
      };
    case 'css':
    default:
      return {
        selector: expr.match(/^\w+:/) ? `css: ${expr}` : expr,
        selectorMode: query,
      };
  }
}

const INTERVAL_UNIT_SECONDS = {d: 86400, h: 3600, m: 60, s: 1};

// A `cron:` prefix on the interval input distinguishes a cron expression
// from duration text and keeps the stored spec unambiguous: input
// 'cron: 0 8 * * 1' <-> spec {cron: '0 8 * * 1'}.
const CRON_PREFIX = 'cron:';

/**
 * Human-readable interval: 90 -> '1.5m', 7200 -> '2h', fallback 'Ns'.
 * Cron specs render as 'cron: <expr>'.
 * @param {monitorInterval} spec
 * @returns {string}
 */
function fmtInterval(spec) {
  const s = WM.parseInterval(spec);
  if (s?.type === 'cron') { return `${CRON_PREFIX} ${s.value}`; }
  const sec = s ? s.value : spec;
  for (const [suffix, size] of Object.entries(INTERVAL_UNIT_SECONDS)) {
    if (sec >= size) {
      return `${Math.round(sec / size * 10) / 10}${suffix}`;
    }
  }
  return `${sec}s`;
}

/**
 * Parse the interval input: a `cron:<expr>` prefix yields a `{cron}` spec
 * (validated with WM.parseCron); otherwise a plain integer (seconds) or
 * `Nd Nh Nm Ns` unit tokens in any order and quantity — whitespace is
 * ignored entirely ('1d 2h' and '1d2h' both work).
 * @param {string} text
 * @returns {monitorInterval|null} monitorInterval or null when malformed
 */
function parseIntervalInput(text) {
  const raw = String(text || '').trim();
  if (raw.toLowerCase().startsWith(CRON_PREFIX)) {
    const expr = raw.slice(CRON_PREFIX.length).trim();
    return expr && WM.parseCron(expr) ? {cron: expr} : null;
  }
  const s = raw.replace(/\s+/g, '');
  if (!s) { return null; }
  if (/^\d+$/.test(s)) { return Number(s); }
  let total = 0;
  let covered = 0;
  const re = /(\d+)([dhms])/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    covered += m[0].length;
    total += Number(m[1]) * INTERVAL_UNIT_SECONDS[m[2].toLowerCase()];
  }
  return covered === s.length ? total : null;
}

/**
 * Format a monitorInterval as the canonical interval input: cron specs become
 * 'cron: <expr>', otherwise a greedy d/h/m/s breakdown with zero components
 * omitted (90000 -> '1d 1h', 59 -> '59s').
 * @param {monitorInterval} spec
 * @returns {string}
 */
function fmtIntervalInput(spec) {
  const s = WM.parseInterval(spec);
  switch (s?.type) {
    case 'cron': {
      return `${CRON_PREFIX} ${s.value}`;
    }
    case 'interval': {
      let rest = s.value;
      const parts = [];
      for (const [suffix, size] of Object.entries(INTERVAL_UNIT_SECONDS)) {
        const n = Math.floor(rest / size);
        if (n) {
          parts.push(`${n}${suffix}`);
          rest -= n * size;
        }
      }
      return parts.join(' ') || '0s';
    }
    default: {
      return '0s';
    }
  }
}

/**
 * Format a timestamp as a local-time 'YYYY-MM-DD HH:MM:SS' string.
 * @param {Date|number} when
 * @returns {string}
 */
function fmtLocalTs(when) {
  const d = when instanceof Date ? when : new Date(when);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * Upcoming cron occurrences for the editor hint, as local 'YYYY-MM-DD HH:MM:SS'
 * strings from now. Empty when the expression is invalid or never fires.
 * @param {string} expr - cron expression (validated separately)
 * @param {number} [count=5]
 * @returns {string[]}
 */
function cronRunPreview(expr, count = 5) {
  const job = WM.parseCron(expr);
  if (!job) { return []; }
  try {
    return (job.nextRuns(count) || []).map(fmtLocalTs);
  } catch {
    return [];
  }
}

// ---- group layout / mutation ----------------------------------------------

/**
 * @param {string} parentId
 * @param {string[]} orderedIds - sibling ids in display order
 * @returns {{id: string, parentId: string, order: number}[]}
 */
function layoutEntries(parentId, orderedIds) {
  return orderedIds.map((id, i) => ({id, parentId, order: i}));
}

/**
 * Apply layout entries ({id, parentId, order}) onto a group list.
 * @param {object[]} groups
 * @param {{id: string, parentId: string, order: number}[]} entries
 * @returns {object[]}
 */
function applyGroupLayout(groups, entries) {
  const byId = new Map(entries.map((x) => [x.id, x]));
  return groups.map((g) => {
    const u = byId.get(g.id);
    return u ? Object.assign({}, g, {parentId: u.parentId, order: u.order}) : g;
  });
}

/**
 * Resolve a drag & drop move into a new parent + ordered sibling ids.
 * @param {object[]} groups
 * @param {string} dragId
 * @param {string} targetId
 * @param {string} zone - 'before' | 'after' | 'into'
 * @returns {{parentId: string, orderedIds: string[]}|null} null when the move is invalid
 */
function computeGroupMove(groups, dragId, targetId, zone) {
  const drag = groups.find((g) => g.id === dragId);
  const target = groups.find((g) => g.id === targetId);
  if (!drag || !target) { return null; }
  const descendants = descendantGroupIds(groups, dragId);

  let newParent;
  let siblings;
  let idx;
  if (zone === 'into') {
    newParent = targetId;
    if (descendants.has(newParent)) { return null; }
    siblings = childGroups(groups, newParent).filter((g) => g.id !== dragId).sort(groupComparator);
    idx = siblings.length;
  } else {
    newParent = target.parentId || '';
    if (descendants.has(newParent)) { return null; }
    siblings = childGroups(groups, newParent).filter((g) => g.id !== dragId).sort(groupComparator);
    const ti = siblings.findIndex((g) => g.id === targetId);
    idx = ti < 0 ? siblings.length : ti + (zone === 'after' ? 1 : 0);
  }
  siblings.splice(idx, 0, drag);
  return {parentId: newParent, orderedIds: siblings.map((g) => g.id)};
}

/**
 * Records produced by deleting a group: children reparent to the deleted
 * group's parent, member monitors become ungrouped.
 * @param {object[]} groups
 * @param {object[]} monitors
 * @param {object} group - the group being deleted
 * @returns {{groups: object[], monitors: object[]}}
 */
function cascadeDeleteGroup(groups, monitors, group) {
  const parentId = group.parentId || '';
  const nextGroups = groups
    .filter((x) => x.id !== group.id)
    .map((x) => (x.parentId === group.id ? Object.assign({}, x, {parentId}) : x));
  const nextMonitors = monitors.map((m) =>
    (m.groupId === group.id ? Object.assign({}, m, {groupId: undefined}) : m));
  return {groups: nextGroups, monitors: nextMonitors};
}

// ---- import validation ----------------------------------------------------

/**
 * Check the fields both import files share, before their own payload checks.
 * @param {object} data parsed JSON
 * @returns {object} data
 * @throws {Error} when the file is not a web-monitor v1 export
 */
function validateEnvelope(data) {
  if (data?.app !== 'web-monitor') { throw new Error(`unsupported app: ${data?.app}`); }
  if (data.version !== 1) { throw new Error(`unsupported version: ${data.version}`); }
  return data;
}

/**
 * Validate a settings export (`{settings, groups, monitors, trash}`).
 * @param {object} data parsed JSON
 * @returns {object} the same payload, for the caller to hold as pending import
 * @throws {Error} when the file cannot be imported
 */
function validateImport(data) {
  validateEnvelope(data);
  if (data.settings != null && typeof data.settings !== 'object') {
    throw new Error('bad format: settings');
  }
  if (!Array.isArray(data.monitors)) {
    throw new Error('bad format: monitors');
  }
  if (data.groups != null && !Array.isArray(data.groups)) {
    throw new Error('bad format: groups');
  }
  if (data.trash != null && !Array.isArray(data.trash)) {
    throw new Error('bad format: trash');
  }
  return data;
}

/**
 * Validate a change-log export (`{kind:'logs', logs}`).
 * @param {object} data parsed JSON
 * @returns {object} the same payload, for the caller to hold as pending import
 * @throws {Error} when the file cannot be imported
 */
function validateImportLogs(data) {
  validateEnvelope(data);
  if (data.kind !== 'logs') { throw new Error(`unsupported kind: ${data.kind}`); }
  if (!Array.isArray(data.logs)) { throw new Error('bad format: logs'); }
  return data;
}

// ---- import merge ---------------------------------------------------------

/**
 * Dedupe key for log entries.
 * @param {object} e
 * @returns {string}
 */
function logUniqueKey(e) {
  return JSON.stringify([e.time, e.monitorId, e.content, e.message || null]);
}

/**
 * Dedupe a list by `id`, last occurrence wins.
 * @param {object[]} list
 * @returns {object[]}
 */
function dedupeById(list) {
  return [...new Map(list.map((x) => [x.id, x])).values()];
}

/**
 * Merge imported records: 'replace' takes incoming as-is; 'merge' appends
 * incoming entries whose key is not already present — existing wins on
 * conflicts, and duplicates within incoming collapse to the first.
 * @param {object[]} existing
 * @param {object[]} incoming
 * @param {(x: object) => string} keyFunc
 * @param {string} [mode] - 'replace' | 'merge' (default; anything but 'replace' merges)
 * @returns {object[]} unsorted; caller sorts when order matters
 */
function mergeObjects(existing, incoming, keyFunc, mode) {
  if (mode === 'replace') { return incoming.slice(); }
  const seen = new Set(existing.map(keyFunc));
  const list = existing.slice();
  for (const e of incoming) {
    const k = keyFunc(e);
    if (seen.has(k)) { continue; }
    seen.add(k);
    list.push(e);
  }
  return list;
}

/**
 * Clear parentId/groupId references that point outside the final group set.
 * @param {object[]} groups
 * @param {object[]} monitors
 * @returns {{groups: object[], monitors: object[]}}
 */
function dropDanglingGroupRefs(groups, monitors) {
  const validGroupIds = new Set(groups.map((g) => g.id));
  return {
    groups: groups.map((g) =>
      (g.parentId && !validGroupIds.has(g.parentId)
        ? Object.assign({}, g, {parentId: ''})
        : g)),
    monitors: monitors.map((m) =>
      (m.groupId && !validGroupIds.has(m.groupId)
        ? Object.assign({}, m, {groupId: undefined})
        : m)),
  };
}

export {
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
  logUniqueKey,
  groupComparator,
  groupPath,
  layoutEntries,
  mergeObjects,
  parseSelectorInput,
  fmtSelectorInput,
  parseIntervalInput,
  sortedGroups,
  validateImport,
  validateImportLogs,
};

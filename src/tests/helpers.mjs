/**
 * A jQuery-style extension of describe or it for chainable and conditional
 * skip or xfail.
 *
 * Also globally exposed as:
 *   - $(it) = MochaQuery(it)
 *   - $(describe) = MochaQuery(describe)
 *
 * Usage:
 *   .skip([reason])           // skip (if not yet skipped)
 *   .skipIf(cond [, reason])  // skip if cond (and not yet skipped)
 *   .xfail([reason])          // expect fail (if not yet skipped/xfailed)
 *   .xfailIf(cond, [reason])  // expect fail if cond (and not yet skipped/xfailed)
 *
 *   $(it)
 *     .skipIf(cond1, skipReason1)
 *     .skipIf(cond2, skipReason2)
 *     .xfail(xfailReason)
 *     (title, callback)
 *
 *   $(describe)
 *     .skipIf(cond1, skipReason1)
 *     .skipIf(cond2, skipReason2)
 *     (title, callback)
 */
function MochaQuery(func, data = {}) {
  return data.proxy = new Proxy(func, Object.entries(MochaQuery.handler).reduce((obj, [key, value]) => {
    obj[key] = value.bind(this, data);
    return obj;
  }, {}));
}

MochaQuery.handler = {
  get(data, func, prop) {
    if (prop in MochaQuery.methods) {
      return MochaQuery(func, Object.assign({}, data, {method: prop}));
    }
    return Reflect.get(func, prop);
  },
  apply(data, func, thisArg, args) {
    const methods = MochaQuery.methods, method = methods[data.method];
    if (method) {
      const d = Object.assign({}, data, {method: null});
      method.call(methods, d, ...args);
      return MochaQuery(func, d);
    }

    const [title, callback] = args;
    switch (data.mode) {
      case 'skip': {
        const reason = data.reason ? ` (${data.reason})` : '';
        const titleNew = `${title} - skipped${reason}`;
        return func.skip.call(thisArg, titleNew, callback);
      }
      case 'xfail': {
        const reason = data.reason ? ` (${data.reason})` : '';
        const titleNew = `${title} - expected failure${reason}`;
        const callbackNew = async function (...args) {
          try {
            await callback.apply(this, args);
          } catch {
            return;
          }
          throw new Error('unexpected success');
        };
        callbackNew.toString = () => callback.toString();
        return func.call(thisArg, titleNew, callbackNew);
      }
    }

    return Reflect.apply(func, thisArg, args);
  },
};

MochaQuery.methods = {
  skip(data, reason) {
    if (data.mode === 'skip') { return; }
    data.mode = 'skip';
    data.reason = reason;
  },
  skipIf(data, condition, reason) {
    if (data.mode === 'skip') { return; }
    if (condition instanceof MochaQuery.Query) {
      [condition, reason] = [condition.condition, reason || condition.reason];
    }
    if (!condition) { return; }
    data.mode = 'skip';
    data.reason = reason;
  },
  xfail(data, reason) {
    if (data.mode) { return; }
    data.mode = 'xfail';
    data.reason = reason;
  },
  xfailIf(data, condition, reason) {
    if (data.mode) { return; }
    if (condition instanceof MochaQuery.Query) {
      [condition, reason] = [condition.condition, reason || condition.reason];
    }
    if (!condition) { return; }
    data.mode = 'xfail';
    data.reason = reason;
  },
};

MochaQuery.Query = class Query {
  constructor(condition, reason) {
    this.condition = condition;
    this.reason = reason;
  }
};

Object.defineProperties(MochaQuery, Object.getOwnPropertyDescriptors({
  get noFixtures() {
    const value = new MochaQuery.Query(
      globalThis.__FIXTURE_URL__('dummy') === 'dummy',
      'no fixtures server',
    );
    Object.defineProperty(this, 'noFixtures', {value});
    return value;
  },
}));

// In-memory fake of a browser.storage area covering the call shapes used by the
// tests: get(string|array|object|null), set(object), remove(string|array),
// getKeys() and clear(). The backing Map is exposed as `data`.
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

export {
  MochaQuery,
  StubStorageArea,
};

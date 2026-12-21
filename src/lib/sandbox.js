import vm from 'vm';

/**
 * Executes one block (function) of an ingested repository inside a locked-down vm context.
 *
 * isolated:   only the target function is real. Every other repo function, import and top-level
 *             client (db, stripe, ...) is replaced by a recording stub that returns a mock value.
 * integrated: the target and everything it can reach through repo call edges runs for real.
 *             Only third-party imports and top-level clients stay stubbed.
 *
 * No host object is ever handed into the context and string code generation is disabled, so repo
 * code cannot reach the host realm through constructor chains. vm is still not a hard security
 * boundary: run untrusted repositories only in a disposable environment.
 */

const PRELUDE = `
var __calls = [], __logs = [], __impl = {}, __next = [], __uid = 0;
var __mocks = __MOCKS__;
var __NS = __NSMAP__;
function __safe(v) {
  try {
    var seen = new WeakSet();
    var s = JSON.stringify(v, function (k, x) {
      if (typeof x === 'function') return '[function]';
      if (typeof x === 'bigint') return String(x);
      if (x === undefined) return '[undefined]';
      if (typeof x === 'number' && !isFinite(x)) return '[' + String(x) + ']';
      if (x && typeof x === 'object') { if (seen.has(x)) return '[circular]'; seen.add(x); }
      return x;
    });
    return s === undefined ? '[undefined]' : JSON.parse(s);
  } catch (e) { return String(v); }
}
function __mockValue(path) {
  var short = String(path).split(/[.:#]/).filter(Boolean).pop() || '';
  var full = String(path);
  if (Object.prototype.hasOwnProperty.call(__mocks, full)) return __mocks[full];
  var fshort = full.split('::').pop();
  if (Object.prototype.hasOwnProperty.call(__mocks, fshort)) return __mocks[fshort];
  if (Object.prototype.hasOwnProperty.call(__mocks, short)) return __mocks[short];
  if (/^(is|has|can|should)[A-Z_]/.test(short)) return true;
  var m = Object.assign(new Number(100), { ok: true, valid: true, isValid: true, success: true, id: 'mock-id', insertedId: 'mock-id', status: 'succeeded', total: 100, subtotal: 100, data: {}, items: [], result: {} });
  return m;
}
function __ext(name) {
  var mk = function (path, base) {
    var f = function () {};
    return new Proxy(f, {
      get: function (t, p) {
        if (p === Symbol.toPrimitive) return function () { return base && typeof base.valueOf === 'function' ? base.valueOf() : 0; };
        if (p === 'then' || p === 'toJSON' || typeof p === 'symbol') return undefined;
        if (base && p in base) return base[p];
        return mk(path + '.' + String(p));
      },
      apply: function (t, thisArg, a) {
        var r = __mockValue(path);
        __calls.push({ target: path, args: __safe(a), returned: __safe(r), stub: 'external' });
        return r !== null && typeof r === 'object' ? mk(path + '()', r) : r;
      },
      construct: function (t, a) {
        __calls.push({ target: 'new ' + path, args: __safe(a), stub: 'external' });
        return mk(path + '#instance');
      }
    });
  };
  return mk(name);
}
function __stubcall(id, a) {
  var r = __mockValue(id);
  __calls.push({ target: id, args: __safe(a), returned: __safe(r), stub: 'repo' });
  return r;
}
function __fn(id) { return function () { var a = Array.prototype.slice.call(arguments); return __impl[id] ? __impl[id].apply(this, a) : __stubcall(id, a); }; }
function __ns(file) { var o = {}; var m = __NS[file] || {}; Object.keys(m).forEach(function (k) { o[k] = __fn(m[k]); }); return o; }
function __wrap(id, fn) {
  return function () {
    var a = Array.prototype.slice.call(arguments);
    var rec = { target: id, args: __safe(a), stub: false };
    __calls.push(rec);
    var r;
    try { r = fn.apply(this, a); } catch (e) { rec.threw = String(e && e.message || e); throw e; }
    if (r && typeof r.then === 'function') {
      return r.then(function (v) { rec.returned = __safe(v); return v; }, function (e) { rec.threw = String(e && e.message || e); throw e; });
    }
    rec.returned = __safe(r);
    return r;
  };
}
var console = { log: function () { if (__logs.length < 20) __logs.push(Array.prototype.map.call(arguments, function (x) { return typeof x === 'string' ? x : JSON.stringify(__safe(x)); }).join(' ')); } };
console.info = console.warn = console.error = console.debug = console.log;
var process = { env: {}, version: 'v22.0.0', platform: 'sandbox', nextTick: function (f) { var a = Array.prototype.slice.call(arguments, 1); Promise.resolve().then(function () { f.apply(null, a); }); } };
var setTimeout = function (f) { var a = Array.prototype.slice.call(arguments, 2); Promise.resolve().then(function () { f.apply(null, a); }); return 0; };
var setImmediate = setTimeout, setInterval = function () { return 0; }, clearTimeout = function () {}, clearInterval = clearTimeout;
var queueMicrotask = function (f) { Promise.resolve().then(f); };
var structuredClone = function (v) { return JSON.parse(JSON.stringify(v)); };
var crypto = { randomUUID: function () { return 'mock-uuid-' + (++__uid); }, getRandomValues: function (a) { return a; } };
var fetch = __ext('fetch');
var require = function (n) { return __ext('require(' + n + ')'); };
var module = { exports: {} }; var exports = module.exports;
function __mkRes() {
  var r = { _status: 200, _body: undefined, _sent: false, _headers: {}, locals: {} };
  r.status = function (c) { r._status = c; return r; };
  r.sendStatus = function (c) { r._status = c; r._sent = true; return r; };
  r.json = function (b) { r._body = b; r._sent = true; return r; };
  r.send = function (b) { r._body = b; r._sent = true; return r; };
  r.end = function () { r._sent = true; return r; };
  r.set = r.header = r.setHeader = function (k, v) { r._headers[k] = v; return r; };
  r.cookie = r.type = r.vary = function () { return r; };
  r.redirect = function (u) { r._status = 302; r._body = { redirect: u }; r._sent = true; return r; };
  return r;
}
async function __run(id, args, paramNames) {
  var res = __mkRes();
  var nextFn = function (e) { __next.push(__safe(e)); };
  var call = [];
  for (var i = 0; i < Math.max(paramNames.length, args.length); i++) {
    var n = paramNames[i] || '';
    if (/^(res|response)$/i.test(n)) call.push(res);
    else if (/^(next|cb|callback|done)$/i.test(n)) call.push(nextFn);
    else call.push(args[i] === '__MOCK__' ? undefined : args[i]);
  }
  var out = { outcome: 'returned' };
  try {
    var v = await __impl[id].apply({}, call);
    out.value = __safe(v);
  } catch (e) {
    out.outcome = 'threw';
    out.error = { name: (e && e.name) || typeof e, message: String((e && e.message) || e), crash: (e instanceof TypeError) || (e instanceof ReferenceError) || (e instanceof RangeError) || (e instanceof SyntaxError) };
  }
  out.res = (res._sent || res._status !== 200) ? { status: res._status, body: __safe(res._body) } : null;
  out.next = __next;
  out.calls = __calls;
  out.logs = __logs;
  return JSON.stringify(out);
}
`;

function bindName(f) {
  return f.implName || f.name;
}

function computeRealSet(fnMeta, targetId, mode) {
  const real = new Set([targetId]);
  if (mode !== 'integrated') return real;
  const queue = [[targetId, 0]];
  while (queue.length && real.size < 40) {
    const [id, depth] = queue.shift();
    if (depth >= 8) continue;
    for (const c of fnMeta[id]?.callIds || []) {
      if (!real.has(c) && fnMeta[c] && fnMeta[c].decl && fnMeta[c].runnable !== false) {
        real.add(c);
        queue.push([c, depth + 1]);
      }
    }
  }
  return real;
}

function buildScript({ fnMeta, fileMeta }, targetId, mode, mocks, args) {
  const real = computeRealSet(fnMeta, targetId, mode);
  const files = [...new Set([...real].map((id) => fnMeta[id].file))];
  const nsMap = {};
  const modules = [];

  for (const file of files) {
    const meta = fileMeta[file];
    const lines = [];
    const declared = new Set();
    const declare = (name, line) => {
      if (declared.has(name)) return;
      declared.add(name);
      lines.push(line);
    };
    for (const imp of meta.imports) {
      if (imp.kind === 'fn') declare(imp.local, `const ${imp.local} = __fn(${JSON.stringify(imp.id)});`);
      else if (imp.kind === 'ns') {
        if (!nsMap[imp.file]) {
          nsMap[imp.file] = {};
          for (const f of Object.values(fnMeta)) if (f.file === imp.file && f.kind !== 'method') nsMap[imp.file][f.name] = f.id;
        }
        declare(imp.local, `const ${imp.local} = __ns(${JSON.stringify(imp.file)});`);
      } else declare(imp.local, `const ${imp.local} = __ext(${JSON.stringify(imp.source + ':' + imp.local)});`);
    }
    for (const n of meta.stubNames) declare(n, `const ${n} = __ext(${JSON.stringify(n)});`);
    for (const c of meta.consts) lines.push(c);

    const fileFns = Object.values(fnMeta).filter((f) => f.file === file);
    const classesDone = new Set();
    for (const f of fileFns) {
      if (f.kind === 'method') {
        if (real.has(f.id) && !classesDone.has(f.className)) {
          classesDone.add(f.className);
          lines.push(meta.classes[f.className]);
        }
        continue;
      }
      const bn = bindName(f);
      if (real.has(f.id)) lines.push(f.decl);
      else declare(bn, `const ${bn} = __fn(${JSON.stringify(f.id)});`);
    }
    for (const f of fileFns) {
      if (!real.has(f.id)) continue;
      if (f.kind === 'method') {
        const call = f.isStatic ? `${f.className}.${f.methodName}(...a)` : `(new ${f.className}()).${f.methodName}(...a)`;
        lines.push(`__impl[${JSON.stringify(f.id)}] = (...a) => ${call};`);
        if (f.id !== targetId) lines.push(`__impl[${JSON.stringify(f.id)}] = __wrap(${JSON.stringify(f.id)}, __impl[${JSON.stringify(f.id)}]);`);
      } else {
        const bn = bindName(f);
        if (f.id !== targetId) lines.push(`${bn} = __wrap(${JSON.stringify(f.id)}, ${bn});`);
        lines.push(`__impl[${JSON.stringify(f.id)}] = ${bn};`);
      }
    }
    modules.push(`(function () {\n${lines.join('\n')}\n})();`);
  }

  const target = fnMeta[targetId];
  const prelude = PRELUDE.replace('__MOCKS__', () => JSON.stringify(mocks || {})).replace('__NSMAP__', () => JSON.stringify(nsMap));
  const call = `__run(${JSON.stringify(targetId)}, ${JSON.stringify(args || [])}, ${JSON.stringify(target.params)})`;
  return { source: `${prelude}\n${modules.join('\n')}\n${call};`, realCount: real.size, realIds: [...real] };
}

export async function runBlock(graphData, targetId, { args = [], mode = 'isolated', mocks = {}, timeoutMs = 1500 } = {}) {
  const started = Date.now();
  const target = graphData.fnMeta[targetId];
  if (!target) return { outcome: 'unrunnable', error: { name: 'NotFound', message: 'Unknown block', crash: false }, calls: [], logs: [], durationMs: 0 };
  if (!target.decl) return { outcome: 'unrunnable', error: { name: 'TooLarge', message: 'Function source too large to execute', crash: false }, calls: [], logs: [], durationMs: 0 };

  let built;
  try {
    built = buildScript(graphData, targetId, mode, mocks, args);
  } catch (e) {
    return { outcome: 'unrunnable', error: { name: 'BuildError', message: String(e.message || e), crash: false }, calls: [], logs: [], durationMs: Date.now() - started };
  }

  let ctx;
  try {
    ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
    const script = new vm.Script(built.source, { filename: `block:${targetId}` });
    const promise = script.runInContext(ctx, { timeout: timeoutMs });
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve('__TIMEOUT__'), timeoutMs + 1500);
    });
    const json = await Promise.race([promise, timeout]);
    clearTimeout(timer);
    if (json === '__TIMEOUT__') {
      return { outcome: 'timeout', error: { name: 'Timeout', message: `Block did not finish within ${timeoutMs + 1500}ms`, crash: true }, calls: [], logs: [], durationMs: Date.now() - started, mode, realCount: built.realCount };
    }
    const out = JSON.parse(json);
    out.durationMs = Date.now() - started;
    out.mode = mode;
    out.realCount = built.realCount;
    out.realIds = built.realIds;
    return out;
  } catch (e) {
    const isTimeout = e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    return {
      outcome: isTimeout ? 'timeout' : 'unrunnable',
      error: { name: isTimeout ? 'Timeout' : e.name || 'Error', message: String(e.message || e).slice(0, 300), crash: isTimeout },
      calls: [],
      logs: [],
      durationMs: Date.now() - started,
      mode
    };
  }
}

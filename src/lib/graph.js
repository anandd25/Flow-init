import { parseFile } from './parser.js';
import { parsePolyglot, isJsLike, languageOf } from './polyglot.js';

const EXTS = ['', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '/index.js', '/index.ts', '/index.mjs'];

function normalize(parts) {
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function resolveImport(fromFile, spec, fileSet) {
  if (!spec.startsWith('.')) return null;
  const base = fromFile.split('/').slice(0, -1);
  const joined = normalize([...base, ...spec.split('/')]);
  for (const ext of EXTS) if (fileSet.has(joined + ext)) return joined + ext;
  // ts projects import './x.js' for './x.ts'
  const noExt = joined.replace(/\.(m|c)?js$/, '');
  for (const ext of EXTS) if (fileSet.has(noExt + ext)) return noExt + ext;
  return null;
}

const KIND_RULES = [
  ['route', /(route|router|controller|endpoint|handler|api\/|pages\/api)/i],
  ['auth', /(auth|login|logout|token|jwt|session|permission|password|oauth)/i],
  ['validation', /(valid|verify|sanitiz|schema|assert|guard|check)/i],
  ['external', /(stripe|payment|charge|paypal|twilio|sendgrid|email|mail|sms|webhook|notify|http|axios|request)/i],
  ['data', /(db|database|repo|repository|store|model|query|save|insert|persist|order[s]?-?db|dao|storage|cache)/i]
];

function classify(f, externalCalls) {
  if (f.kind === 'route') return 'route';
  const hay = `${f.name} ${f.file}`;
  for (const [kind, re] of KIND_RULES) {
    if (kind === 'route') continue;
    if (re.test(f.name)) return kind;
  }
  for (const [kind, re] of KIND_RULES) {
    if (kind === 'route') continue;
    if (re.test(hay)) return kind;
  }
  const ext = externalCalls.join(' ');
  if (/(db|mongo|prisma|sequelize|knex|pg|sql|redis|collection|insert|find|query)/i.test(ext)) return 'data';
  if (/(stripe|axios|fetch|http|request|twilio|sendgrid|mail)/i.test(ext)) return 'external';
  return 'logic';
}

const isRunnable = (f) => !f.noSandbox && (!f.lang || f.lang === 'javascript' || f.lang === 'typescript');
const isAst = (f) => !f.noSandbox && (!f.lang || f.lang === 'javascript' || f.lang === 'typescript');

// Calls that change state outside the function: database writes, payments, messages, files.
const WRITE_VERB = /^(insert\w*|save\w*|update\w*|upsert\w*|delete\w*|remove\w*|destroy\w*|drop\w*|create\w*|put\w*|post|patch|write\w*|send\w*|publish\w*|emit|commit|execute|exec|set|setex|hset|hmset|del|lpush|rpush|incr\w*|charge\w*|bulk\w*|persist|flush\w*|truncate|enqueue|add_all|merge|refund\w*|transfer\w*)$/i;
// Member calls that are database writes even when the client object is not resolvable (e.g. db.collection('x').insertOne()).
const DB_WRITE_METHOD = /^(insertOne|insertMany|insert_one|insert_many|updateOne|updateMany|update_one|update_many|replaceOne|deleteOne|deleteMany|delete_one|delete_many|findOneAndUpdate|findOneAndDelete|findOneAndReplace|bulkWrite|bulk_write|executemany|commit)$/;

/**
 * value  – returns something worth checking (or is a route handler that responds)
 * write  – its job is a write to a database / external system and it has no logic of its own
 *          (no guards, no repo calls, no deliberate errors); the only "output" is the write itself
 * void   – returns nothing and writes nothing that can be observed
 */
function classifyTestability(f) {
  const ext = (f.externalCalls || []).map((e) => String(e).split(':').pop());
  const writes = ext.filter((e) => WRITE_VERB.test(e.replace(/\(\)/g, '').split('.').pop()));
  for (const c of f.calls || []) {
    const m = c.startsWith('.') ? c.slice(1) : null;
    if (m && DB_WRITE_METHOD.test(m) && !writes.some((w) => w.endsWith(m))) writes.push(`${m}()`);
  }
  const returnsValue = f.kind === 'route' || (f.returns || []).some((r) => r !== 'null' && r !== 'undefined');
  const hasLogic = (f.guards || []).length > 0 || (f.callIds || []).length > 0 || !!f.throws;
  f.writes = [...new Set(writes)].slice(0, 4);
  if (f.writes.length && !hasLogic) f.testability = 'write';
  else if (!returnsValue && !f.writes.length) f.testability = 'void';
  else f.testability = 'value';
}

const UTILITY_NAME = /(err|error|log|print|db|database|config|conf|util|helper|format|json|render|abort|fail|respond|response|serialize|env|getenv)/i;

/**
 * Picks the blocks to show. Workflows come first: the highest scoring functions that call other repo
 * functions are added together with what they call (up to 3 levels). Shared utilities that everything
 * calls (error builders, DB getters, loggers) are left out so they do not drown the real flow.
 */
function selectBlocks(all, ranked, funcs, fanIn, maxBlocks) {
  if (all.length <= maxBlocks) return new Set(all.map((f) => f.id));
  const hub = Math.max(4, Math.ceil(all.length * 0.06));
  const utility = (f) => (fanIn[f.id] || 0) >= hub && f.callIds.length <= 1 && UTILITY_NAME.test(f.methodName || f.name);
  const useful = (id) => funcs[id] && !utility(funcs[id]);
  const valuable = (f) => f && f.testability === 'value';
  const keep = new Set();
  // write-only / void functions are shown only as direct callees of a workflow (to show where data ends up)
  const add = (id, depth = 0) => {
    if (keep.size >= maxBlocks || !useful(id)) return;
    if (!valuable(funcs[id]) && depth !== 1) return;
    keep.add(id);
  };
  const seeds = ranked.filter((f) => !utility(f) && valuable(f) && f.callIds.some(useful));
  const perSeed = Math.max(3, Math.ceil(maxBlocks / 3));
  for (const s of seeds) {
    if (keep.size >= maxBlocks) break;
    if (keep.has(s.id)) continue;
    const before = keep.size;
    add(s.id);
    const queue = s.callIds.map((id) => [id, 1]);
    const seen = new Set([s.id]);
    while (queue.length && keep.size < maxBlocks && keep.size - before < perSeed) {
      const [id, depth] = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      add(id, depth);
      if (depth < 3 && valuable(funcs[id])) for (const c of funcs[id]?.callIds || []) queue.push([c, depth + 1]);
    }
  }
  for (const f of ranked) {
    if (keep.size >= maxBlocks) break;
    add(f.id);
  }
  return keep;
}

export function buildGraph(files, opts = {}) {
  const maxBlocks = opts.maxBlocks || 14;
  const fileSet = new Set(files.map((f) => f.path));
  const parsed = files.map((f) => {
    if (isJsLike(f.path)) {
      const p = parseFile(f.path, f.content);
      const lang = languageOf(f.path);
      if (!p.ok) {
        const fb = parsePolyglot(f.path, f.content, { jsFallback: true });
        if (fb.ok && fb.functions.length) {
          for (const fn of fb.functions) fn.lang = lang;
          fb.fallbackReason = p.error;
          return fb;
        }
      }
      for (const fn of p.functions) fn.lang = lang;
      return p;
    }
    return parsePolyglot(f.path, f.content);
  });
  const parseErrors = parsed.filter((p) => !p.ok).map((p) => ({ file: p.path, error: p.error }));
  const fallbackFiles = parsed.filter((p) => p.fallbackReason).map((p) => ({ file: p.path, reason: p.fallbackReason }));
  const ok = parsed.filter((p) => p.ok);

  const funcs = {};
  const byFileName = new Map();
  const globalByName = new Map();
  for (const p of ok) {
    const m = new Map();
    byFileName.set(p.path, m);
    for (const f of p.functions) {
      funcs[f.id] = f;
      m.set(f.name, f.id);
      const arr = globalByName.get(f.name) || [];
      arr.push(f.id);
      globalByName.set(f.name, arr);
    }
  }

  // per-file import resolution
  const fileMeta = {};
  for (const p of ok) {
    const imports = [];
    for (const imp of p.imports) {
      const target = resolveImport(p.path, imp.source, fileSet);
      if (target && byFileName.has(target)) {
        if (imp.imported === '*' || imp.imported === 'default') {
          const dm = byFileName.get(target);
          // default import of a function: match by local name or the only exported function
          const named = imp.imported === 'default' && dm.get(imp.local);
          if (named) imports.push({ local: imp.local, kind: 'fn', id: named });
          else imports.push({ local: imp.local, kind: 'ns', file: target });
        } else {
          const id = byFileName.get(target).get(imp.imported);
          if (id) imports.push({ local: imp.local, kind: 'fn', id });
          else imports.push({ local: imp.local, kind: 'ext', source: imp.source });
        }
      } else imports.push({ local: imp.local, kind: 'ext', source: imp.source });
    }
    fileMeta[p.path] = { imports, consts: p.consts, stubNames: p.stubNames, classes: p.classes };
  }

  // Non-JS languages: calls are bare names. Resolve them to a function of the same language, preferring
  // the same file, then the same class, then a unique match anywhere in the repo.
  const byLangName = new Map();
  for (const f of Object.values(funcs)) {
    if (isAst(f)) continue;
    const bare = f.methodName || f.name;
    const k = `${f.lang}|${bare}`;
    if (!byLangName.has(k)) byLangName.set(k, []);
    byLangName.get(k).push(f);
  }
  for (const f of Object.values(funcs)) {
    if (isAst(f)) continue;
    const callIds = new Set();
    for (const c of f.calls) {
      const cands = (byLangName.get(`${f.lang}|${c}`) || []).filter((x) => x.id !== f.id);
      if (!cands.length) continue;
      const pick = cands.find((x) => x.file === f.file && x.className === f.className) || cands.find((x) => x.file === f.file) || (cands.length === 1 ? cands[0] : cands.find((x) => !x.className));
      if (pick) callIds.add(pick.id);
    }
    f.callIds = [...callIds];
    f.callResolved = {};
    const resolvedNames = new Set(f.callIds.map((id) => funcs[id].methodName || funcs[id].name));
    f.externalCalls = (f.externalCalls || []).filter((e) => !resolvedNames.has(e.split('.').pop()));
  }

  // call edges at function level
  for (const f of Object.values(funcs)) {
    if (!isAst(f)) continue;
    const meta = fileMeta[f.file];
    const importByLocal = new Map(meta.imports.map((i) => [i.local, i]));
    const stubSet = new Set(meta.stubNames);
    const callIds = new Set();
    const externals = new Set();
    const resolved = {};
    f.callResolved = resolved;
    for (const c of f.calls) {
      if (c.startsWith('.')) continue;
      if (c.startsWith('this.')) {
        if (f.className) {
          const id = byFileName.get(f.file).get(`${f.className}.${c.slice(5)}`);
          if (id && id !== f.id) callIds.add(id);
        }
        continue;
      }
      const segs = c.split('.');
      const root = segs[0];
      if (segs.length === 1) {
        const same = byFileName.get(f.file).get(root);
        if (same && same !== f.id) {
          callIds.add(same);
          resolved[root] = same;
          continue;
        }
        const imp = importByLocal.get(root);
        if (imp && imp.kind === 'fn') {
          callIds.add(imp.id);
          resolved[root] = imp.id;
          continue;
        }
        if (imp && imp.kind === 'ext') {
          externals.add(`${imp.source}${imp.local ? ':' + imp.local : ''}`);
          continue;
        }
        if (!imp && !stubSet.has(root)) {
          const g = globalByName.get(root);
          if (g && g.length === 1 && g[0] !== f.id) {
            callIds.add(g[0]);
            resolved[root] = g[0];
          }
        }
      } else {
        const imp = importByLocal.get(root);
        if (imp && imp.kind === 'ns') {
          const id = byFileName.get(imp.file).get(segs[1]);
          if (id) callIds.add(id);
        } else if (imp && imp.kind === 'ext') {
          externals.add(`${imp.source}:${segs.join('.')}`);
        } else if (stubSet.has(root)) {
          externals.add(segs.join('.'));
        } else if (imp && imp.kind === 'fn') {
          callIds.add(imp.id);
        }
      }
    }
    f.callIds = [...callIds];
    f.externalCalls = [...externals];
  }

  // Propagate the fields that callees read back to the arguments their callers pass in. This lets a
  // route handler know it must supply req.body.email, because validateOrder(order) reads order.email.
  const pkey = (p) => (p.destructured ? '#' + p.name : p.name);
  for (let pass = 0; pass < 3; pass++) {
    for (const f of Object.values(funcs)) {
      for (const site of f.callSites || []) {
        const callee = funcs[f.callResolved[site.name]];
        if (!callee) continue;
        callee.params.forEach((p, i) => {
          const arg = site.args[i];
          if (!arg) return;
          for (const acc of callee.accessed) {
            if (acc.root !== pkey(p)) continue;
            const path = [...arg.path, ...acc.path];
            if (!path.length) continue;
            if (!f.accessed.some((x) => x.root === arg.root && x.path.join('|') === path.join('|'))) f.accessed.push({ root: arg.root, path, via: true });
          }
        });
      }
    }
  }

  const fanIn = {};
  for (const f of Object.values(funcs)) for (const id of f.callIds) fanIn[id] = (fanIn[id] || 0) + 1;

  const all = Object.values(funcs);
  for (const f of all) classifyTestability(f);
  for (const f of all) {
    f.blockKind = classify(f, f.externalCalls);
    f.score =
      (f.kind === 'route' ? 6 : 0) +
      (f.exported ? 2 : 0) +
      (fanIn[f.id] || 0) +
      f.callIds.length +
      (f.guards.length ? 2 : 0) +
      (f.throws ? 1 : 0) +
      (f.testability === 'value' ? 4 : f.testability === 'write' ? -6 : -4);
  }
  const ranked = [...all].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const keep = selectBlocks(all, ranked, funcs, fanIn, maxBlocks);

  // collapse edges through dropped functions
  const edges = [];
  const seenEdge = new Set();
  for (const f of all) {
    if (!keep.has(f.id)) continue;
    const stack = [...f.callIds];
    const visited = new Set([f.id]);
    while (stack.length) {
      const id = stack.pop();
      if (visited.has(id)) continue;
      visited.add(id);
      if (keep.has(id)) {
        const k = `${f.id}->${id}`;
        if (!seenEdge.has(k)) {
          seenEdge.add(k);
          edges.push({ id: k, from: f.id, to: id });
        }
      } else stack.push(...(funcs[id]?.callIds || []));
    }
  }

  const blocks = all
    .filter((f) => keep.has(f.id))
    .map((f) => ({
      id: f.id,
      name: f.name,
      kind: f.blockKind,
      file: f.file,
      line: f.line,
      exported: f.exported,
      route: f.routeInfo || null,
      testability: f.testability,
      writes: f.writes,
      lang: f.lang || 'javascript',
      execution: isRunnable(f) ? 'sandbox' : 'simulated',
      params: f.params.map((p) => p.name),
      code: f.decl.length > 3500 ? f.decl.slice(0, 3500) + '\n// ... truncated' : f.decl,
      io: { inputs: f.params.map((p) => p.name), returns: f.returns.length ? f.returns.join(' | ') : 'void', throws: f.throws, async: f.isAsync },
      sideEffects: f.externalCalls.slice(0, 6),
      guards: f.guards.length,
      calls: edges.filter((e) => e.from === f.id).map((e) => e.to),
      analysis: { accessed: f.accessed, guards: f.guards, params: f.params, returns: f.returns }
    }));

  // sandbox metadata for all functions (kept, even if not shown as blocks)
  const fnMeta = {};
  for (const f of all) {
    fnMeta[f.id] = {
      id: f.id,
      name: f.name,
      file: f.file,
      kind: f.kind,
      className: f.className || null,
      methodName: f.methodName || null,
      isStatic: !!f.isStatic,
      implName: f.implName || null,
      decl: f.decl.length > 20000 ? null : f.decl,
      params: f.params.map((p) => p.name),
      callIds: f.callIds,
      lang: f.lang || 'javascript',
      // fallback-extracted JS/TS is simulated, so sandbox metadata must not treat it as a class member
      ...(f.noSandbox ? { kind: 'function', className: null } : {}),
      runnable: isRunnable(f),
      moduleContext: f.moduleContext || null
    };
  }
  const languages = {};
  for (const f of all) languages[f.lang || 'javascript'] = (languages[f.lang || 'javascript'] || 0) + 1;

  const hasEntry = new Set(blocks.map((b) => b.id));
  for (const e of edges) hasEntry.delete(e.to);
  return {
    blocks,
    edges,
    fnMeta,
    fileMeta,
    stats: { files: files.length, parsed: ok.length, functions: all.length, blocks: blocks.length, edges: edges.length, entryBlocks: [...hasEntry], languages, fallbackFiles: fallbackFiles.length, testability: all.reduce((m, f) => ((m[f.testability] = (m[f.testability] || 0) + 1), m), {}) },
    parseErrors,
    fallbackFiles
  };
}

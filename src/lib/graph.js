import { parseFile } from './parser.js';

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

export function buildGraph(files, opts = {}) {
  const maxBlocks = opts.maxBlocks || 14;
  const fileSet = new Set(files.map((f) => f.path));
  const parsed = files.map((f) => parseFile(f.path, f.content));
  const parseErrors = parsed.filter((p) => !p.ok).map((p) => ({ file: p.path, error: p.error }));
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

  // call edges at function level
  for (const f of Object.values(funcs)) {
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
  for (const f of all) {
    f.blockKind = classify(f, f.externalCalls);
    f.score = (f.kind === 'route' ? 6 : 0) + (f.exported ? 2 : 0) + (fanIn[f.id] || 0) + f.callIds.length + (f.externalCalls.length ? 2 : 0) + (f.guards.length ? 1 : 0) + (f.throws ? 1 : 0);
  }
  const ranked = [...all].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const keep = new Set(ranked.slice(0, maxBlocks).map((f) => f.id));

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
      callIds: f.callIds
    };
  }

  const hasEntry = new Set(blocks.map((b) => b.id));
  for (const e of edges) hasEntry.delete(e.to);
  return {
    blocks,
    edges,
    fnMeta,
    fileMeta,
    stats: { files: files.length, parsed: ok.length, functions: all.length, blocks: blocks.length, edges: edges.length, entryBlocks: [...hasEntry] },
    parseErrors
  };
}

// Deterministic ("static analysis") test generator and result evaluator.
// It reads the guards, accessed fields and numeric leaves found by the parser and derives
// happy-path, boundary, business-rule, malformed-input and security cases. The LLM generator in
// llm.js produces the same case shape and is used when an API key is configured.

const STOP = new Set(['the', 'and', 'for', 'with', 'must', 'should', 'can', 'cannot', 'never', 'not', 'before', 'after', 'any', 'all', 'from', 'that', 'this', 'than', 'into', 'are', 'was', 'has', 'have', 'its', 'valid', 'least', 'one', 'need', 'needs', 'when', 'then', 'given', 'user', 'users', 'shall', 'will', 'may', 'only', 'each', 'every', 'also', 'but', 'new', 'get', 'set', 'exceed', 'reject', 'rejected', 'attempt', 'attempted', 'customer']);

function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -1);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  return String(text || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map(stem);
}

function blockTokens(block) {
  const set = new Set();
  const add = (s) => tokenize(s).forEach((t) => set.add(t));
  add(block.name);
  add(block.file.split('/').pop().replace(/\.\w+$/, ''));
  block.params.forEach(add);
  for (const a of block.analysis?.accessed || []) a.path.forEach((p) => p !== '[]' && add(p));
  (block.sideEffects || []).forEach(add);
  return set;
}

/** Maps free text (for example from an LLM) back to the closest known requirement, or returns it unchanged. */
export function closestRequirement(text, requirements) {
  const t = new Set(tokenize(text));
  let best = null;
  let bestScore = 0;
  for (const r of requirements) {
    const score = tokenize(r).filter((x) => t.has(x)).length;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best && bestScore >= 2 ? best : text;
}

/** Attaches requirement text to the blocks that implement it. Returns per-requirement block ids. */
export function mapRequirements(blocks, requirements) {
  for (const b of blocks) b.requirements = [];
  const tokenSets = blocks.map((b) => [b, blockTokens(b)]);
  const out = [];
  for (const text of requirements) {
    const rt = new Set(tokenize(text));
    const scored = tokenSets.map(([b, bt]) => ({ b, score: [...rt].filter((t) => bt.has(t)).length })).filter((x) => x.score > 0);
    const best = Math.max(0, ...scored.map((x) => x.score));
    const picked = scored.filter((x) => x.score >= Math.max(1, Math.ceil(best * 0.6)));
    for (const x of picked) x.b.requirements.push({ text, score: x.score });
    out.push({ text, blockIds: picked.map((x) => x.b.id) });
  }
  return out;
}

const ARRAY_METHODS = new Set(['map', 'reduce', 'filter', 'find', 'some', 'every', 'forEach', 'join', 'slice', 'push', 'flatMap', 'findIndex', 'reduceRight']);
const STRING_METHODS = new Set(['includes', 'toUpperCase', 'toLowerCase', 'trim', 'split', 'startsWith', 'endsWith', 'match', 'replace', 'indexOf', 'substring', 'charAt', 'padStart', 'localeCompare']);

function normalizePath(path) {
  const segs = [...path];
  let kind = null;
  const last = segs[segs.length - 1];
  if (last === 'length') {
    segs.pop();
    kind = 'sized';
  } else if (ARRAY_METHODS.has(last)) {
    segs.pop();
    kind = 'array';
  } else if (STRING_METHODS.has(last)) {
    segs.pop();
    kind = 'string';
  }
  return { segs, kind };
}

function leafName(segs) {
  for (let i = segs.length - 1; i >= 0; i--) if (segs[i] !== '[]') return segs[i];
  return '';
}

function valueForName(name, hint) {
  const n = String(name).toLowerCase();
  if (hint === 'array') return n.match(/item|product|line|cart|row|entry|entries/) ? [{ id: 'sku-1', price: 50, quantity: 2 }] : ['sample'];
  if (/email/.test(n)) return 'user@example.com';
  if (/password|passwd/.test(n)) return 'Str0ng!Passw0rd';
  if (/phone|mobile/.test(n)) return '+15551234567';
  if (/(^|_)(url|uri|link|href)$|url$/.test(n)) return 'https://example.com';
  if (/token|secret|apikey|key$/.test(n)) return 'tok_test_123';
  if (/currency/.test(n)) return 'USD';
  if (/percent|pct|rate|ratio|discount/.test(n)) return 10;
  if (/price|amount|total|cost|balance|fee|salary|sum/.test(n)) return 100;
  if (/quantity|qty|count|age|limit|size|num|page|index|offset|length|years|days/.test(n)) return 2;
  if (/coupon|code/.test(n)) return 'SAVE10';
  if (/name|title|label|description|text|message|comment/.test(n)) return 'Test User';
  if (/date|time|expires|expiry|at$/.test(n)) return '2030-01-01';
  if (/^(is|has|can|should)|enabled|active|flag/.test(n)) return true;
  if (/(^|[a-z])id$|^id$|uuid/.test(n)) return 'abc123';
  if (/items|products|lines|rows|entries|list|array|cart|ids$/.test(n)) return [{ id: 'sku-1', price: 50, quantity: 2 }];
  return 'sample';
}

function isObjectName(n) {
  return /^(order|body|data|payload|input|options|opts|config|user|params|args|ctx|context|event|record|entity|request|req|dto|form|state|item|product|customer|account|cart|invoice|payment)$/i.test(n);
}

function setIn(holder, segs, value) {
  let cur = holder;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const last = i === segs.length - 1;
    const next = segs[i + 1];
    if (seg === '[]') {
      if (!Array.isArray(cur)) return;
      if (last) {
        if (cur.length === 0) cur.push(value);
        return;
      }
      if (cur.length === 0) cur.push(next === '[]' ? [] : {});
      cur = cur[0];
      continue;
    }
    if (last) {
      if (!(seg in cur)) cur[seg] = clone(value);
      return;
    }
    if (!(seg in cur) || typeof cur[seg] !== 'object' || cur[seg] === null) cur[seg] = next === '[]' ? [] : {};
    cur = cur[seg];
  }
}

function getIn(holder, segs) {
  let cur = holder;
  for (const seg of segs) {
    if (cur === undefined || cur === null) return undefined;
    cur = seg === '[]' ? cur[0] : cur[seg];
  }
  return cur;
}

const isMockParam = (n) => /^(res|response|next|cb|callback|done)$/i.test(n);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function paramKey(p) {
  return p.destructured ? '#' + p.name : p.name;
}

/** Builds a valid-looking argument list from what the function reads. */
function buildBaseArgs(block) {
  const { accessed, params, guards } = block.analysis;
  const leaves = [];
  const args = params.map((p, idx) => {
    if (isMockParam(p.name)) return '__MOCK__';
    const key = paramKey(p);
    const paths = accessed.filter((a) => a.root === key && a.path.length).map((a) => ({ ...normalizePath(a.path), via: !!a.via }));
    const guardTypes = guards.filter((g) => g.root === key && g.path.length === 0 && g.op === 'typeof!==').map((g) => g.value);
    const structural = paths.filter((x) => x.segs.length);
    if (!structural.length && paths.length) {
      // only methods / .length are used on the parameter itself, e.g. code.toUpperCase()
      const kind = paths[0].kind;
      let v = valueForName(p.name, kind === 'array' ? 'array' : undefined);
      if (kind === 'string' && typeof v !== 'string') v = 'sample text';
      if (kind === 'sized' && typeof v !== 'string' && !Array.isArray(v)) v = 'sample';
      leaves.push({ paramIndex: idx, segs: [], name: p.name, value: v });
      return v;
    }
    if (!paths.length) {
      if (guardTypes[0] === 'number') return valueForName(p.name) === 'sample' ? 10 : typeof valueForName(p.name) === 'number' ? valueForName(p.name) : 10;
      if (guardTypes[0] === 'string') return 'sample';
      if (guardTypes[0] === 'object') return {};
      if (isObjectName(p.name)) return {};
      const v = valueForName(p.name);
      leaves.push({ paramIndex: idx, segs: [], name: p.name, value: v });
      return v;
    }
    const startsArr = paths.some((x) => x.segs[0] === '[]');
    const holder = startsArr ? [] : {};
    const seenSegs = new Map();
    for (const x of paths.sort((a, b) => a.segs.length - b.segs.length || Number(a.via) - Number(b.via))) {
      if (x.segs.length === 0) continue;
      const sk = x.segs.join('|');
      if (seenSegs.has(sk)) continue;
      seenSegs.set(sk, true);
      const name = leafName(x.segs);
      const hint = x.kind === 'array' ? 'array' : x.kind === 'sized' ? 'array' : undefined;
      let value;
      if (x.kind === 'string') value = 'sample text';
      else if (x.kind === 'sized' && !/item|product|line|cart|row|entry|list|array|s$/i.test(name)) value = 'sample';
      else value = valueForName(name, hint);
      setIn(holder, x.segs, value);
      leaves.push({ paramIndex: idx, segs: x.segs, name, value: getIn(holder, x.segs), via: x.via });
    }
    return holder;
  });
  return { args, leaves };
}

function withValue(base, leaf, value, op = 'set') {
  const args = clone(base);
  if (leaf.segs.length === 0) {
    args[leaf.paramIndex] = op === 'delete' ? undefined : value;
    return args;
  }
  const parent = getIn(args[leaf.paramIndex], leaf.segs.slice(0, -1));
  const key = leaf.segs[leaf.segs.length - 1];
  if (parent === undefined || parent === null) return args;
  if (op === 'delete') {
    if (key === '[]') parent.length = 0;
    else delete parent[key];
  } else if (key === '[]') parent[0] = value;
  else parent[key] = value;
  return args;
}

function djb2(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const fmt = (v) => {
  const s = JSON.stringify(v);
  return s === undefined ? 'undefined' : s.length > 40 ? s.slice(0, 37) + '...' : s;
};

function numericRules(text) {
  const rules = [];
  const t = text.toLowerCase();
  const exceed = t.match(/(?:cannot|can't|must not|may not|should not|never)\s+(?:exceed|be (?:more|greater|higher) than|go (?:above|over))\s+(\d+(?:\.\d+)?)\s*(%?)/);
  if (exceed) rules.push({ kind: 'max', value: Number(exceed[1]), percent: exceed[2] === '%' });
  const atMost = t.match(/(?:at most|no more than|maximum(?: of)?|max(?:imum)?)\s+(\d+(?:\.\d+)?)\s*(%?)/);
  if (atMost && !exceed) rules.push({ kind: 'max', value: Number(atMost[1]), percent: atMost[2] === '%' });
  if (/(negative|non-positive|nonpositive|below zero|less than (zero|0)|zero or less|greater than (zero|0)|must be positive)/.test(t)) {
    rules.push({ kind: 'negative', includeZero: /(non-positive|nonpositive|zero or less|greater than (zero|0)|must be positive)/.test(t) });
  }
  return rules;
}

export function heuristicTests(block, opts = {}) {
  if (!block.analysis) return [];
  const cases = [];
  const seen = new Set();
  const { args: base, leaves } = buildBaseArgs(block);
  const guards = block.analysis.guards;
  const params = block.analysis.params;
  const keyToIndex = new Map(params.map((p, i) => [paramKey(p), i]));

  const add = (c) => {
    const sig = `${c.expect.type}|${c.mode || (c.via ? 'integrated' : 'isolated')}|${JSON.stringify(c.args)}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    cases.push({
      id: 't' + djb2(block.id + sig + c.title + (c.mode || '')),
      source: 'heuristic',
      severity: 'medium',
      mocks: {},
      mode: c.via ? 'integrated' : 'isolated',
      ...c
    });
  };

  add({
    title: 'Happy path with valid input',
    category: 'happy_path',
    args: base,
    expect: { type: 'accepts' },
    rationale: 'Inputs are synthesized from the fields this function reads. A valid call must not be rejected or crash.',
    severity: 'high'
  });

  if (block.calls && block.calls.length) {
    add({
      title: `Flows through ${block.calls.length} downstream block${block.calls.length > 1 ? 's' : ''} (integrated)`,
      category: 'happy_path',
      args: base,
      mode: 'integrated',
      expect: { type: 'accepts' },
      rationale: 'The same valid input is sent through the real downstream blocks. Only third-party clients (database, payment API) stay mocked.',
      severity: 'high'
    });
  }

  // 1. guard-derived boundaries
  const done = new Set();
  let boundary = 0;
  for (const g of guards) {
    if (boundary >= 6) break;
    const idx = keyToIndex.get(g.root);
    if (idx === undefined) continue;
    const norm = normalizePath(g.path);
    const sig = `${g.root}.${g.path.join('.')}${g.op}${g.value}`;
    if (done.has(sig)) continue;
    done.add(sig);
    const leaf = { paramIndex: idx, segs: norm.segs, name: leafName(norm.segs) || params[idx].name };
    const label = [params[idx].name.replace(/[{}]/g, ''), ...norm.segs].filter((x) => x !== '[]').join('.') || params[idx].name;
    const pathLabel = g.path.length ? label : params[idx].name;
    if (g.op === 'falsy') {
      add({ title: `${pathLabel} is missing`, category: 'boundary', args: withValue(base, leaf, undefined, 'delete'), expect: { type: 'rejects' }, rationale: `The code rejects a falsy ${pathLabel}; verify that omitting it is rejected rather than crashing.`, severity: 'high', leaf: leaf.name });
      boundary++;
      continue;
    }
    if (g.op === 'typeof!==') {
      const wrong = g.value === 'number' ? 'not-a-number' : g.value === 'string' ? 12345 : 'wrong-type';
      add({ title: `${pathLabel} has the wrong type (${fmt(wrong)})`, category: 'malformed', args: withValue(base, leaf, wrong), expect: { type: 'rejects' }, rationale: `The code expects ${pathLabel} to be a ${g.value}.`, severity: 'high', leaf: leaf.name });
      boundary++;
      continue;
    }
    if (typeof g.value === 'number') {
      const v = g.value;
      const table = {
        '<': [v - 1, v],
        '<=': [v, v + 1],
        '>': [v + 1, v],
        '>=': [v, v - 1],
        '===': [v, v + 1],
        '==': [v, v + 1],
        '!==': [v + 1, v],
        '!=': [v + 1, v]
      }[g.op];
      if (!table) continue;
      const [violate, ok] = table;
      const build = (n) => {
        if (norm.kind === 'sized') {
          const parent = getIn(base[idx], norm.segs);
          const asArray = Array.isArray(parent) || /item|product|line|cart|row|entry|list/i.test(leaf.name);
          const next = clone(base);
          const container = norm.segs.length ? getIn(next[idx], norm.segs.slice(0, -1)) : null;
          const key = norm.segs[norm.segs.length - 1];
          const tpl = asArray ? (Array.isArray(parent) && parent.length ? parent[0] : { id: 'sku-1', price: 50, quantity: 2 }) : 'x';
          const val = asArray ? Array.from({ length: Math.max(0, n) }, () => clone(tpl)) : 'x'.repeat(Math.max(0, n));
          if (container && key !== undefined) container[key] = val;
          else if (!norm.segs.length) next[idx] = val;
          return next;
        }
        return withValue(base, leaf, n);
      };
      const what = norm.kind === 'sized' ? `${pathLabel} length` : pathLabel;
      add({ title: `${what} = ${violate} (violates ${g.op} ${v})`, category: 'boundary', args: build(violate), expect: { type: 'rejects' }, rationale: `The code has a guard on ${what} (${g.op} ${v}) that rejects the input. The value just past the limit must be rejected.`, severity: 'high', leaf: leaf.name });
      if (boundary < 3) add({ title: `${what} = ${ok} (valid edge of ${g.op} ${v})`, category: 'boundary', args: build(ok), expect: { type: 'accepts' }, rationale: `The nearest allowed value must still be accepted.`, severity: 'medium', leaf: leaf.name });
      boundary++;
    } else if (typeof g.value === 'string' && (g.op === '===' || g.op === '==')) {
      add({ title: `${pathLabel} = ${fmt(g.value)} (guarded value)`, category: 'boundary', args: withValue(base, leaf, g.value), expect: { type: 'rejects' }, rationale: `The code rejects ${pathLabel} equal to ${fmt(g.value)}.`, severity: 'medium', leaf: leaf.name });
      boundary++;
    }
  }

  // 2. requirement-derived business rules
  const numericLeaves = leaves.filter((l) => typeof l.value === 'number');
  for (const req of block.requirements || []) {
    const rt = new Set(tokenize(req.text));
    for (const rule of numericRules(req.text)) {
      let targets = numericLeaves;
      if (rule.kind === 'max' && rule.percent) targets = numericLeaves.filter((l) => /percent|pct|rate|discount|ratio/i.test(l.name));
      else {
        const inter = numericLeaves.filter((l) => tokenize(l.name).some((t) => rt.has(t)));
        if (inter.length) targets = inter;
      }
      for (const leaf of targets.slice(0, 3)) {
        const display = leaf.name || params[leaf.paramIndex].name;
        if (rule.kind === 'max') {
          add({ title: `${display} = ${rule.value + 1} (exceeds ${rule.value}${rule.percent ? '%' : ''})`, category: 'business_rule', args: withValue(base, leaf, rule.value + 1), expect: { type: 'rejects' }, rationale: `Requirement: "${req.text}"`, requirement: req.text, severity: 'high', leaf: leaf.name, via: leaf.via });
          add({ title: `${display} = ${rule.value} (at the limit)`, category: 'business_rule', args: withValue(base, leaf, rule.value), expect: { type: 'accepts' }, rationale: `Requirement: "${req.text}". The limit itself is allowed.`, requirement: req.text, severity: 'medium', leaf: leaf.name, via: leaf.via });
        } else {
          const values = rule.includeZero ? [-1, 0] : [-1];
          for (const v of values) add({ title: `${display} = ${v} (${v === 0 ? 'zero' : 'negative'})`, category: 'business_rule', args: withValue(base, leaf, v), expect: { type: 'rejects' }, rationale: `Requirement: "${req.text}"`, requirement: req.text, severity: 'high', leaf: leaf.name, via: leaf.via });
        }
      }
    }
  }

  // 3. generic negative probes for money / count style inputs
  const probe = numericLeaves
    .filter((l) => /(amount|price|total|quantity|qty|discount|percent|cost|balance|fee|count)/i.test(l.name))
    .slice(0, 2);
  for (const leaf of probe) {
    add({ title: `${leaf.name || params[leaf.paramIndex].name} = -1 (negative number)`, category: 'malformed', args: withValue(base, leaf, -1), expect: { type: 'rejects' }, rationale: 'Money and quantity inputs should never be negative. Negative values can reverse charges or inflate refunds.', severity: 'medium', leaf: leaf.name, via: leaf.via });
  }

  // 4. null / missing inputs
  const realParams = params.map((p, i) => ({ p, i })).filter(({ p }) => !isMockParam(p.name));
  if (realParams.length) {
    const nulls = base.map((a, i) => (isMockParam(params[i].name) ? '__MOCK__' : null));
    add({ title: 'All inputs are null', category: 'malformed', args: nulls, expect: { type: 'handles' }, rationale: 'A null input must be rejected deliberately, not crash with a TypeError.', severity: 'medium' });
    const empty = base.map((a, i) => (isMockParam(params[i].name) ? '__MOCK__' : typeof a === 'object' && a !== null ? (Array.isArray(a) ? [] : {}) : a));
    add({ title: 'Empty objects / arrays', category: 'malformed', args: empty, expect: { type: 'handles' }, rationale: 'Empty containers should be handled without crashing.', severity: 'medium' });
  }
  const strLeaf = leaves.find((l) => typeof l.value === 'string');
  if (strLeaf) {
    add({ title: `${strLeaf.name || 'input'} contains an injection payload`, category: 'security', args: withValue(base, strLeaf, "'; DROP TABLE users;--<script>alert(1)</script>"), expect: { type: 'handles' }, rationale: 'Untrusted strings must not crash the block or reach downstream calls unescaped.', severity: 'medium', leaf: strLeaf.name });
  }

  // 5. tag cases with requirements they relate to (field name overlap)
  for (const c of cases) {
    if (c.requirement || !c.leaf) continue;
    const lt = new Set(tokenize(c.leaf));
    const hit = (block.requirements || []).find((r) => tokenize(r.text).some((t) => lt.has(t)));
    if (hit) c.requirement = hit.text;
  }

  const order = { happy_path: 0, business_rule: 1, boundary: 2, malformed: 3, security: 4 };
  cases.sort((a, b) => order[a.category] - order[b.category]);
  return cases.slice(0, opts.max || 12);
}

// ---------- evaluation ----------

export function isRejectedValue(v) {
  if (v === false || v === null) return true;
  if (typeof v === 'string') return /^error/i.test(v);
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (v.error || (Array.isArray(v.errors) && v.errors.length) || v.err) return true;
    for (const k of ['valid', 'isValid', 'ok', 'success', 'allowed']) if (v[k] === false) return true;
  }
  return false;
}

function subset(actual, expected) {
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return false;
    return Object.keys(expected).every((k) => subset(actual[k], expected[k]));
  }
  return actual === expected;
}

export function evaluate(expect, run) {
  if (run.outcome === 'unrunnable') return { status: 'error', message: `Could not execute block: ${run.error?.message || 'unknown error'}` };
  const crashed = run.outcome === 'timeout' || (run.outcome === 'threw' && run.error?.crash);
  const deliberate = run.outcome === 'threw' && !run.error?.crash;
  const httpBad = run.res && run.res.status >= 400;
  const valueRejected = run.outcome === 'returned' && isRejectedValue(run.value);
  const nextErr = run.next && run.next.some((e) => e && e !== '[undefined]');
  const rejected = deliberate || httpBad || valueRejected || nextErr;
  const describeOut = () => {
    if (run.outcome === 'timeout') return 'timed out';
    if (run.outcome === 'threw') return `threw ${run.error.name}: ${run.error.message}`;
    if (run.res) return `responded ${run.res.status} ${JSON.stringify(run.res.body)}`;
    return `returned ${JSON.stringify(run.value)}`;
  };
  switch (expect.type) {
    case 'handles':
      return crashed ? { status: 'failed', message: `Crashed instead of handling the input: ${describeOut()}` } : { status: 'passed', message: `Handled gracefully (${describeOut()})` };
    case 'rejects':
      if (crashed) return { status: 'failed', message: `Crashed instead of rejecting cleanly: ${describeOut()}` };
      return rejected ? { status: 'passed', message: `Rejected as expected (${describeOut()})` } : { status: 'failed', message: `Expected rejection but it was accepted: ${describeOut()}` };
    case 'accepts':
      if (crashed) return { status: 'failed', message: `Crashed on valid input: ${describeOut()}` };
      return rejected ? { status: 'failed', message: `Valid input was rejected: ${describeOut()}` } : { status: 'passed', message: `Accepted (${describeOut()})` };
    case 'equals':
      return JSON.stringify(run.value) === JSON.stringify(expect.value) ? { status: 'passed', message: 'Output equals expected value' } : { status: 'failed', message: `Expected ${JSON.stringify(expect.value)} but ${describeOut()}` };
    case 'subset': {
      const target = run.res ? run.res.body : run.value;
      return run.outcome === 'returned' && subset(target, expect.value) ? { status: 'passed', message: 'Output contains expected fields' } : { status: 'failed', message: `Expected output to contain ${JSON.stringify(expect.value)} but ${describeOut()}` };
    }
    default:
      return { status: 'error', message: `Unknown expectation ${expect.type}` };
  }
}

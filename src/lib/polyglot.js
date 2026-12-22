// Language-agnostic function extractor for everything that is not JavaScript/TypeScript.
// It does not build a full AST. It finds function declarations by language-specific patterns, measures
// their bodies (indentation, braces or `end`), and reads calls, accessed fields and simple guard
// clauses from the text. That is enough to draw the call graph and to generate and simulate tests.

const KEYWORDS = new Set(
  ('if else elif elsif unless while until for foreach switch case when catch except finally try with return yield await async new delete typeof sizeof ' +
    'def fn func fun function class struct enum interface trait impl lambda print println printf puts echo len range str int float bool list dict set tuple ' +
    'super self this cls and or not in is lock using match select go defer panic raise throw throws assert require import from as do end then begin rescue ensure ' +
    'Some None Ok Err true false null nil void int32 int64 uint String Object Array Map List Vec Box Arc').split(/\s+/)
);

const TYPED_PREFIX_BLOCK = new Set(['return', 'new', 'throw', 'else', 'case', 'yield', 'await', 'delete', 'typeof', 'goto', 'in', 'is', 'as']);

const LANGS = {
  py: { lang: 'python', style: 'indent' },
  rb: { lang: 'ruby', style: 'end' },
  go: { lang: 'go', style: 'brace' },
  rs: { lang: 'rust', style: 'brace' },
  kt: { lang: 'kotlin', style: 'brace' },
  kts: { lang: 'kotlin', style: 'brace' },
  swift: { lang: 'swift', style: 'brace' },
  php: { lang: 'php', style: 'brace' },
  scala: { lang: 'scala', style: 'brace' },
  lua: { lang: 'lua', style: 'end' },
  ex: { lang: 'elixir', style: 'end' },
  exs: { lang: 'elixir', style: 'end' },
  java: { lang: 'java', style: 'brace', typed: true },
  cs: { lang: 'csharp', style: 'brace', typed: true },
  c: { lang: 'c', style: 'brace', typed: true },
  h: { lang: 'c', style: 'brace', typed: true },
  cpp: { lang: 'cpp', style: 'brace', typed: true },
  cc: { lang: 'cpp', style: 'brace', typed: true },
  hpp: { lang: 'cpp', style: 'brace', typed: true },
  dart: { lang: 'dart', style: 'brace', typed: true }
};
// Used when the JS/TS AST parser rejects a file (decorators, new syntax): text extraction, LLM-simulated runs.
const JS_FALLBACK = { lang: 'typescript', style: 'brace', key: 'jsfallback' };

export const POLYGLOT_EXTENSIONS = Object.keys(LANGS);

export function languageOf(path) {
  const m = String(path).match(/\.([A-Za-z0-9]+)$/);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (/^(m|c)?[jt]sx?$/.test(ext)) return /^(ts|tsx|mts|cts)$/.test(ext) ? 'typescript' : 'javascript';
  return LANGS[ext]?.lang || null;
}

export const isJsLike = (path) => /\.(m|c)?[jt]sx?$/i.test(path);

// ---------------------------------------------------------------- declarations

const KW_RE = {
  python: { re: /^([ \t]*)(?:async[ \t]+)?def[ \t]+([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  ruby: { re: /^([ \t]*)def[ \t]+(?:self\.)?([A-Za-z_]\w*[?!]?)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  go: { re: /^()func[ \t]+(?:\(\s*(?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\s*\)[ \t]*)?([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: '', name: m[3], owner: m[2] }) },
  rust: { re: /^([ \t]*)(?:pub(?:\([^)]*\))?[ \t]+)?(?:const[ \t]+)?(?:async[ \t]+)?(?:unsafe[ \t]+)?fn[ \t]+([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  kotlin: { re: /^([ \t]*)(?:(?:public|private|protected|internal|override|suspend|inline|open|abstract|operator|tailrec)[ \t]+)*fun[ \t]+(?:<[^>]*>[ \t]*)?(?:[\w.<>?]+\.)?([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  swift: { re: /^([ \t]*)(?:(?:public|private|fileprivate|internal|open|static|class|override|mutating|final)[ \t]+)*func[ \t]+([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  php: { re: /^([ \t]*)(?:(?:public|private|protected|static|final|abstract)[ \t]+)*function[ \t]+&?([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  scala: { re: /^([ \t]*)(?:(?:private|protected|override|final|implicit)[ \t]+)*def[ \t]+([A-Za-z_]\w*)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  lua: { re: /^([ \t]*)(?:local[ \t]+)?function[ \t]+([A-Za-z_][\w.:]*)/gm, pick: (m) => ({ indent: m[1], name: m[2].split(/[.:]/).pop() }) },
  elixir: { re: /^([ \t]*)defp?[ \t]+([a-z_]\w*[?!]?)/gm, pick: (m) => ({ indent: m[1], name: m[2] }) },
  jsfallback: {
    re: /^([ \t]*)(?:(?:export|default|async|public|private|protected|static|readonly|override)[ \t]+)*(?:function[ \t]*\*?[ \t]*([A-Za-z_$][\w$]*)|(?:const|let)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*(?:async[ \t]+)?\(|([A-Za-z_$][\w$]*)[ \t]*(?:<[^>]*>)?\((?=[^;]*\)[ \t]*(?::[^{;=]+)?\{))/gm,
    pick: (m) => ({ indent: m[1], name: m[2] || m[3] || m[4] })
  }
};

const TYPED_RE = /^([ \t]*)((?:(?:public|private|protected|internal|static|final|abstract|synchronized|override|virtual|async|extern|inline|unsafe|sealed|readonly|native|default|export|const|constexpr)[ \t]+)*(?:[A-Za-z_][\w<>\[\],.?*&:]*[ \t]+)+\**)([A-Za-z_]\w*)[ \t]*\(/gm;

function skipCommentsAndStrings(text, i, lang) {
  const c = text[i];
  const n = text[i + 1];
  if (c === '/' && n === '/') return text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
  if (c === '/' && n === '*') {
    const e = text.indexOf('*/', i + 2);
    return e === -1 ? text.length : e + 1;
  }
  if (c === '#' && (lang === 'php' || lang === 'ruby' || lang === 'python' || lang === 'elixir')) return text.indexOf('\n', i) === -1 ? text.length : text.indexOf('\n', i);
  if (c === '"') {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') {
      if (text[j] === '\\') j++;
      j++;
    }
    return j;
  }
  if (c === '`') {
    const e = text.indexOf('`', i + 1);
    return e === -1 ? text.length : e;
  }
  if (c === "'") {
    const m = /^'(?:\\.|[^'\\\n])*'/.exec(text.slice(i, i + 300));
    if (m) return i + m[0].length - 1;
  }
  return i;
}

function matchBrace(text, openIdx, lang) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const skip = skipCommentsAndStrings(text, i, lang);
    if (skip !== i) {
      i = skip;
      continue;
    }
    const c = text[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return text.length - 1;
}

function matchParen(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      const e = text.indexOf(c, i + 1);
      if (e !== -1 && e - i < 200) {
        i = e;
        continue;
      }
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const indentOf = (s) => s.replace(/\t/g, '    ').length;

function indentEnd(lines, startLine, baseIndent) {
  let last = startLine;
  for (let i = startLine + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (indentOf(l.match(/^[ \t]*/)[0]) <= baseIndent) break;
    last = i;
  }
  return last;
}

const END_OPEN = /^\s*(?:def|defp|defmodule|class|module|if|unless|while|until|case|for|begin|function|repeat|fn)\b|\bdo\s*(?:\|[^|]*\|)?\s*$/;
function endEnd(lines, startLine, lang) {
  let depth = 0;
  for (let i = startLine; i < lines.length; i++) {
    const l = lines[i].replace(/#.*$/, '').replace(/--.*$/, '');
    if (END_OPEN.test(l) && !/\bend\b\s*$/.test(l)) depth++;
    if (/^\s*end\b|\bend\s*[);,]?\s*$/.test(l) && i !== startLine) depth--;
    else if (/^\s*until\b/.test(l) && lang === 'lua') depth--;
    if (i > startLine && depth <= 0) return i;
  }
  return lines.length - 1;
}

// ---------------------------------------------------------------- body analysis

function splitTop(s) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if ('([{<'.includes(c)) depth++;
    if (')]}>'.includes(c)) depth--;
    if (c === ',' && depth <= 0) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function paramName(raw, lang, typed) {
  let p = raw.replace(/=.*$/s, '').replace(/^\s*(?:final|const|val|var|let|mut|ref|out|in|inout|vararg|readonly|@\w+(?:\([^)]*\))?)\s+/g, '').trim();
  if (!p) return null;
  if (lang === 'go') {
    const toks = p.split(/\s+/);
    return toks[0].replace(/[^\w]/g, '') || null;
  }
  if (p.includes(':')) {
    const left = p.split(':')[0].trim().split(/\s+/);
    p = left[left.length - 1];
  } else {
    const toks = p.split(/\s+/);
    p = typed ? toks[toks.length - 1] : toks[0];
  }
  p = p.replace(/^[*&$@]+/, '').replace(/[?!]$/, '').replace(/\[\]$/, '');
  return /^[A-Za-z_]\w*$/.test(p) ? p : null;
}

function stripNoise(body, lang, keepStrings) {
  let s = body.replace(/\/\*[\s\S]*?\*\//g, ' ');
  if (!keepStrings) s = s.replace(/"(?:\\.|[^"\\\n])*"/g, '""').replace(/'(?:\\.|[^'\\\n]){2,}'/g, "''");
  if (['python', 'ruby', 'php', 'elixir'].includes(lang)) s = s.replace(/(^|\s)#.*$/gm, '$1');
  s = s.replace(/(^|[^:"'])\/\/.*$/gm, '$1');
  if (lang === 'lua') s = s.replace(/--.*$/gm, '');
  return s;
}

const COMMON_MEMBER = new Set('append push pop get set add put len keys values items join split format strip lower upper replace startswith endswith extend remove insert sort map filter reduce toString equals hashCode size length contains isEmpty then catch'.split(' '));

function analyseBody(body, params, lang, importedNames, consts = {}) {
  const clean = stripNoise(body, lang, false);
  const keep = stripNoise(body, lang, true);
  const calls = new Set();
  const callSites = [];
  const ext = new Set();
  const re = /(\.\s*)?\b([A-Za-z_]\w*)\s*\(/g;
  let m;
  while ((m = re.exec(clean))) {
    const name = m[2];
    if (KEYWORDS.has(name)) continue;
    if (m[1]) {
      // member call: receiver.method(
      const before = clean.slice(Math.max(0, m.index - 80), m.index);
      const rm = before.match(/([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*$/);
      const chain = rm ? rm[1].replace(/\s+/g, '') : '';
      const root = chain.split('.')[0];
      // `crud.create_user(...)` may be a repo function or a library call; the graph builder decides
      // by checking whether a repo function with that name exists.
      if (root && importedNames.has(root)) ext.add(`${chain}.${name}`);
      if (!COMMON_MEMBER.has(name)) calls.add(name);
    } else calls.add(name);
  }
  void callSites;

  const operand = '([A-Za-z_][\\w]*(?:(?:\\.|->)[A-Za-z_]\\w*|\\[\\s*[\'":][\\w]+[\'"]?\\s*\\])*)';
  const toPath = (expr) => {
    const parts = expr.replace(/\[\s*['":](\w+)['"]?\s*\]/g, '.$1').replace(/->/g, '.').split('.');
    return { root: parts[0], path: parts.slice(1) };
  };

  // loop variables and local aliases that point into a parameter, e.g. `for item in order["items"]:`
  const aliases = {};
  const resolve = (expr) => {
    const t = toPath(expr);
    if (params.includes(t.root)) return t;
    const a = aliases[t.root];
    return a ? { root: a.root, path: [...a.path, ...t.path] } : null;
  };
  const loopRes = [
    new RegExp(`\\bfor\\s+(\\w+)\\s+in\\s+&?${operand}(?:\\.iter\\(\\))?\\s*[:{]`, 'g'),
    new RegExp(`\\bfor\\s+(?:\\w+\\s*,\\s*)?(\\w+)\\s*:=\\s*range\\s+${operand}`, 'g'),
    new RegExp(`\\bfor(?:each)?\\s*\\(\\s*(?:final\\s+|var\\s+|let\\s+|val\\s+)?(?:[\\w<>?\\[\\]]+\\s+)?(\\w+)\\s*(?::|\\bin\\b)\\s*${operand}\\s*\\)`, 'g'),
    new RegExp(`${operand}\\.(?:each|map|select|forEach)\\s*(?:do)?\\s*\\{?\\s*\\|(\\w+)\\|`, 'g')
  ];
  for (let pass = 0; pass < 2; pass++) {
    loopRes.forEach((re, idx) => {
      re.lastIndex = 0;
      let lm;
      while ((lm = re.exec(keep))) {
        const [name, expr] = idx === 3 ? [lm[2], lm[1]] : [lm[1], lm[2]];
        const r = resolve(expr);
        if (r && !params.includes(name)) aliases[name] = { root: r.root, path: [...r.path, '[]'] };
      }
    });
    const assignRe = new RegExp(`^\\s*(?:(?:const|let|var|val|final|auto)\\s+)?(?:[\\w<>]+\\s+)?(\\w+)\\s*:?=\\s*${operand}\\s*;?\\s*$`, 'gm');
    let am;
    while ((am = assignRe.exec(keep))) {
      const r = resolve(am[2]);
      if (r && r.path.length && !params.includes(am[1])) aliases[am[1]] = r;
    }
  }

  // fields read from parameters (or their aliases): p.x, p["x"], p['x'], p[:x], p.get("x"), p->x
  const accessed = [];
  const seen = new Set();
  for (const p of [...params, ...Object.keys(aliases)]) {
    const pat = new RegExp(`\\b${p}\\s*(?:\\.|->|::)\\s*([A-Za-z_]\\w*)\\b(?!\\s*\\()|\\b${p}\\s*\\[\\s*['":]([A-Za-z_]\\w*)['"]?\\s*\\]|\\b${p}\\s*\\.\\s*(?:get|fetch|Get|getOrDefault)\\s*\\(\\s*['":]([A-Za-z_]\\w*)['"]?`, 'g');
    let a;
    while ((a = pat.exec(keep))) {
      const key = a[1] || a[2] || a[3];
      const base = params.includes(p) ? { root: p, path: [] } : aliases[p];
      if (!key || !base) continue;
      const path = [...base.path, key];
      const sig = base.root + '.' + path.join('.');
      if (!seen.has(sig)) {
        seen.add(sig);
        accessed.push({ root: base.root, path });
      }
    }
  }

  // guard clauses: `if x < 0 ... raise/return/throw`
  const guards = [];
  const lines = keep.split('\n');
  const valueRe = '(-?\\d+(?:\\.\\d+)?|[A-Z_][A-Z0-9_]*)';
  const toValue = (v) => (/^-?\d/.test(v) ? Number(v) : Object.prototype.hasOwnProperty.call(consts, v) ? consts[v] : undefined);
  const normOp = (op) => (op === '==' ? '===' : op === '!=' ? '!==' : op);
  const lenForms = [`len\\(\\s*${operand}\\s*\\)`, `${operand}\\s*\\.\\s*(?:length|size|count|len)(?:\\(\\))?`];
  const rejectWord = /\b(raise|throw|return|abort|panic|fail|Err|error|exit|bail)\b/i;
  lines.forEach((line, i) => {
    const im = line.match(/^\s*(?:\}?\s*)?(?:else\s+)?(?:if|elif|elsif|unless|when)\b\s*\(?(.*)$/) || line.match(/^\s*(?:raise|return|throw)\b.*\bif\s+(.*)$/);
    if (!im) return;
    const window = [line, lines[i + 1] || '', lines[i + 2] || '', lines[i + 3] || ''].join(' ');
    if (!rejectWord.test(window)) return;
    const cond = im[1].split(/\)\s*\{|\bthen\b|:\s*$|\{\s*$/)[0];
    const atoms = cond.split(/\s*(?:\|\||&&|\bor\b|\band\b)\s*/);
    for (const atom of atoms) {
      const a = atom.trim().replace(/^\(+|\)+$/g, '');
      let mm = null;
      for (const lf of lenForms) {
        mm = a.match(new RegExp(`^${lf}\\s*(<=|>=|<|>|===|==|!==|!=)\\s*${valueRe}$`));
        if (mm) break;
      }
      if (mm) {
        const t = resolve(mm[1]);
        const v = toValue(mm[3]);
        if (t && v !== undefined) guards.push({ root: t.root, path: [...t.path, 'length'], op: normOp(mm[2]), value: v });
        continue;
      }
      mm = a.match(new RegExp(`^${operand}\\s*(<=|>=|<|>|===|==|!==|!=)\\s*${valueRe}$`));
      if (mm) {
        const t = resolve(mm[1]);
        const v = toValue(mm[3]);
        if (t && v !== undefined) guards.push({ root: t.root, path: t.path, op: normOp(mm[2]), value: v });
        continue;
      }
      mm = a.match(new RegExp(`^(?:not\\s+|!\\s*|unless\\s+)\\(?\\s*${operand}(?:\\.get\\(\\s*['"](\\w+)['"]\\s*\\))?\\s*\\)?$`)) || a.match(new RegExp(`^${operand}\\s*(?:is\\s+None|==\\s*(?:nil|null|None)|===\\s*null|\\.nil\\?)$`));
      if (mm) {
        const t = resolve(mm[1]);
        if (t) guards.push({ root: t.root, path: mm[2] ? [...t.path, mm[2]] : t.path, op: 'falsy' });
      }
    }
  });
  // Does the function hand back a value? Explicit `return x`, or the implicit last expression in
  // Ruby/Elixir/Scala/Kotlin-style bodies. Rust returns a value only when the signature has `->`.
  const head = body.split('\n')[0];
  let returnsValue = /\breturn\s+[^\s;}]/.test(clean);
  if (!returnsValue && ['ruby', 'elixir', 'scala'].includes(lang)) returnsValue = true;
  if (!returnsValue && lang === 'rust') returnsValue = /->/.test(head);
  if (!returnsValue && lang === 'kotlin') returnsValue = /\)\s*(:\s*\w|=)/.test(head);
  if (returnsValue && /\bvoid\s+\w+\s*\(/.test(head)) returnsValue = false;

  return {
    calls: [...calls],
    callSites: [],
    externalCalls: [...ext],
    accessed,
    guards,
    returns: returnsValue ? ['value'] : [],
    throws: /\b(raise|throw|panic!?|abort)\b/.test(clean),
    isAsync: /\b(async|await)\b/.test(clean)
  };
}

// ---------------------------------------------------------------- route detection

function routeFromDecorators(lines, defLine, lang) {
  const deco = [];
  for (let i = defLine - 1; i >= 0 && defLine - i <= 6; i--) {
    const t = lines[i].trim();
    if (/^(@|\[)/.test(t)) deco.push(t);
    else if (t && !/^(\/\/|#|\*|\/\*)/.test(t)) break;
  }
  for (const d of deco) {
    let m = d.match(/@\w+(?:\.\w+)*\.(get|post|put|delete|patch)\(\s*['"]([^'"]*)['"]/i);
    if (m) return { method: m[1].toUpperCase(), path: m[2] };
    m = d.match(/@\w+(?:\.\w+)*\.route\(\s*['"]([^'"]*)['"](?:[^)]*methods\s*=\s*\[\s*['"](\w+)['"])?/i);
    if (m) return { method: (m[2] || 'GET').toUpperCase(), path: m[1] };
    m = d.match(/@(Get|Post|Put|Delete|Patch|Request)Mapping(?:\(\s*(?:value\s*=\s*)?["']([^"']*)["'])?/);
    if (m) return { method: m[1] === 'Request' ? 'ANY' : m[1].toUpperCase(), path: m[2] || '/' };
    m = d.match(/\[Http(Get|Post|Put|Delete|Patch)(?:\(\s*"([^"]*)")?/);
    if (m) return { method: m[1].toUpperCase(), path: m[2] || '/' };
    m = d.match(/^@(Get|Post|Put|Delete|Patch)\(\s*(?:['"]([^'"]*)['"])?\s*\)/); // NestJS
    if (m) return { method: m[1].toUpperCase(), path: '/' + (m[2] || '').replace(/^\//, '') };
  }
  void lang;
  return null;
}

const ROUTE_CALL = /\.(?:GET|POST|PUT|DELETE|PATCH|Get|Post|Put|Delete|Patch|get|post|put|delete|patch|HandleFunc|Handle)\(\s*["']([^"']+)["']\s*,\s*(?:[\w.&]*[.&])?(\w+)\s*\)/g;

// ---------------------------------------------------------------- main entry

function importedNamesOf(text) {
  const names = new Set();
  const re = /^\s*(?:import|from|use|using|require|require_relative|include|extern crate|const\s+\w+\s*=\s*require)\b.*$/gm;
  let m;
  while ((m = re.exec(text))) {
    for (const id of m[0].match(/[A-Za-z_]\w*/g) || []) if (!KEYWORDS.has(id) && !['import', 'from', 'use', 'using', 'package', 'static', 'extern', 'crate', 'require_relative'].includes(id)) names.add(id);
  }
  return names;
}

export function parsePolyglot(path, source, { jsFallback = false } = {}) {
  const ext = (path.match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase();
  const cfg = jsFallback ? JS_FALLBACK : LANGS[ext];
  const result = { path, ok: false, functions: [], imports: [], consts: [], stubNames: [], classes: {}, error: null };
  if (!cfg) {
    result.error = 'unsupported language';
    return result;
  }
  const text = source.replace(/\r\n/g, '\n');
  const lines = text.split('\n');
  const lineStarts = [];
  let off = 0;
  for (const l of lines) {
    lineStarts.push(off);
    off += l.length + 1;
  }
  const lineOf = (idx) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= idx) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const imported = importedNamesOf(text);

  // numeric constants (MAX_ITEMS = 50, const MaxItems = 50, static final int MAX = 50) used in guards
  const consts = {};
  const constRe = /^[ \t]*(?:(?:public|private|protected|internal|static|final|const|val|let|var|readonly|export|pub)[ \t]+)*(?:[A-Za-z_][\w<>]*[ \t]+)?([A-Za-z_]\w*)[ \t]*(?::[ \t]*[\w:<>]+)?[ \t]*:?=[ \t]*(-?\d+(?:\.\d+)?)[ \t]*;?[ \t]*(?:#.*|\/\/.*)?$/gm;
  let km;
  while ((km = constRe.exec(text))) if (/^[A-Z]/.test(km[1])) consts[km[1]] = Number(km[2]);

  // class ranges
  const classes = [];
  const classRe = /^([ \t]*)(?:(?:public|private|protected|internal|abstract|final|static|open|data|sealed|partial|export)[ \t]+)*(?:class|struct|object|interface|trait|enum|module)[ \t]+([A-Za-z_]\w*)|^([ \t]*)impl(?:<[^>]*>)?[ \t]+(?:[\w:<>]+[ \t]+for[ \t]+)?([A-Za-z_]\w*)/gm;
  let cm;
  while ((cm = classRe.exec(text))) {
    const name = cm[2] || cm[4];
    const startLine = lineOf(cm.index);
    let endLine = startLine;
    if (cfg.style === 'indent') endLine = indentEnd(lines, startLine, indentOf(cm[1] || cm[3] || ''));
    else if (cfg.style === 'end') endLine = endEnd(lines, startLine, cfg.lang);
    else {
      const open = text.indexOf('{', cm.index);
      if (open !== -1 && lineOf(open) <= startLine + 3) endLine = lineOf(matchBrace(text, open, cfg.lang));
    }
    classes.push({ name, startLine, endLine });
  }
  const classAt = (line) => {
    let best = null;
    for (const c of classes) if (line > c.startLine && line <= c.endLine && (!best || c.startLine > best.startLine)) best = c;
    return best;
  };

  const found = [];
  const covered = [];
  const cfgRe = cfg.typed ? null : KW_RE[cfg.key || cfg.lang];
  const iterate = (re, handle) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) handle(m);
  };

  const onMatch = (name, owner, indent, nameIdx, m) => {
    const line = lineOf(m.index);
    const open = text.indexOf('(', nameIdx + name.length - 1 >= 0 ? nameIdx + name.length : nameIdx);
    // elixir/ruby allow no parens
    let paramsText = '';
    let sigEnd = nameIdx + name.length;
    if (open !== -1 && lineOf(open) <= line + 1 && !(cfg.style === 'end' && /^[ \t]+[^(\s]/.test(text.slice(nameIdx + name.length, open)))) {
      const close = matchParen(text, open);
      if (close !== -1) {
        paramsText = text.slice(open + 1, close);
        sigEnd = close;
      }
    } else if (cfg.lang === 'ruby') {
      paramsText = (lines[line].split(name)[1] || '').trim();
    }
    let endLine = line;
    if (cfg.style === 'indent') endLine = indentEnd(lines, lineOf(sigEnd), indentOf(indent));
    else if (cfg.style === 'end') endLine = endEnd(lines, line, cfg.lang);
    else {
      const rest = text.slice(sigEnd);
      const braceRel = rest.search(/\{|;|=>|=\s/);
      if (braceRel !== -1 && rest[braceRel] === '{') endLine = lineOf(matchBrace(text, sigEnd + braceRel, cfg.lang));
      else if (cfg.typed || braceRel === -1 || rest[braceRel] === ';') return; // declaration without body
      else endLine = lineOf(sigEnd + braceRel); // expression-bodied function
    }
    if (['indent', 'end'].includes(cfg.style) && indentOf(indent) > 0 && !classAt(line)) return; // nested helper
    if (endLine - line > 400) endLine = line + 400;
    covered.push([line, endLine]);
    // include preceding decorators / annotations
    let declStart = line;
    while (declStart > 0 && /^\s*(@|\[[A-Z])/.test(lines[declStart - 1])) declStart--;
    const decl = lines.slice(declStart, endLine + 1).join('\n');
    const bodyText = lines.slice(line, endLine + 1).join('\n');
    const params = splitTop(paramsText).map((p) => paramName(p, cfg.lang, !!cfg.typed)).filter((p) => p && !['self', 'cls', 'this', 'ctx', 'context', 'ctx.Context'].includes(p));
    const info = analyseBody(bodyText, params, cfg.lang, imported, consts);
    const cls = owner ? { name: owner } : classAt(line);
    const route = routeFromDecorators(lines, line, cfg.lang);
    found.push({
      line,
      name,
      className: cls?.name || null,
      params: params.map((p) => ({ name: p })),
      decl,
      route,
      info,
      exported: cfg.lang === 'python' ? !name.startsWith('_') : cfg.lang === 'go' ? /^[A-Z]/.test(name) : true
    });
  };

  if (cfg.typed) {
    iterate(TYPED_RE, (m) => {
      const name = m[3];
      if (KEYWORDS.has(name) || ['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'using', 'lock', 'foreach', 'sizeof'].includes(name)) return;
      const prefixTokens = m[2].trim().split(/\s+/);
      if (TYPED_PREFIX_BLOCK.has(prefixTokens[0])) return;
      if (prefixTokens.some((t) => ['=', 'return', 'new', 'else'].includes(t))) return;
      const nameIdx = m.index + m[0].lastIndexOf(name);
      onMatch(name, null, m[1], nameIdx, m);
    });
  } else if (cfgRe) {
    iterate(cfgRe.re, (m) => {
      const p = cfgRe.pick(m);
      if (!p.name || KEYWORDS.has(p.name) || ['constructor', 'if', 'for', 'while', 'switch', 'catch'].includes(p.name)) return;
      const nameIdx = m.index + m[0].lastIndexOf(p.name);
      onMatch(p.name, p.owner || null, p.indent || '', nameIdx, m);
    });
  }

  // handlers registered in code: router.GET("/x", handler), mux.HandleFunc("/x", handler)
  const registered = new Map();
  iterate(ROUTE_CALL, (m) => {
    const method = (m[0].match(/\.(\w+)\(/) || [])[1] || 'GET';
    registered.set(m[2], { method: /^(handlefunc|handle)$/i.test(method) ? 'ANY' : method.toUpperCase(), path: m[1] });
  });

  // Module-level code outside any function (imports, constants, config). The LLM needs it to simulate
  // a block correctly, e.g. `if len(items) > MAX_ITEMS` with MAX_ITEMS defined at the top of the file.
  const inFn = (i) => covered.some(([a, b]) => i >= a && i <= b);
  let moduleContext = lines
    .filter((l, i) => !inFn(i) && l.trim() && !/^\s*(#|\/\/|\*|\/\*)/.test(l))
    .join('\n');
  if (moduleContext.length > 1500) moduleContext = moduleContext.slice(0, 1500) + '\n...';

  const seen = new Set();
  for (const f of found) {
    const display = f.className ? `${f.className}.${f.name}` : f.name;
    if (seen.has(display + f.line)) continue;
    seen.add(display + f.line);
    const route = f.route || registered.get(f.name) || null;
    result.functions.push({
      id: `${path}::${display}`,
      name: display,
      file: path,
      line: f.line + 1,
      kind: route ? 'route' : f.className ? 'method' : 'function',
      routeInfo: route || undefined,
      exported: f.exported,
      params: f.params,
      decl: f.decl,
      lang: cfg.lang,
      noSandbox: true,
      moduleContext,
      className: f.className || undefined,
      methodName: f.className ? f.name : undefined,
      ...f.info,
      // callees are resolved by bare method name
      calls: f.info.calls.filter((c) => c !== f.name)
    });
  }
  result.ok = true;
  return result;
}

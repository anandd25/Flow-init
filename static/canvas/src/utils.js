export const short = (id) => String(id).split('::').pop();

export function blockStats(tests = [], runs = {}) {
  let passed = 0;
  let failed = 0;
  let errors = 0;
  for (const c of tests) {
    const r = runs[c.id];
    if (!r) continue;
    if (r.status === 'passed') passed++;
    else if (r.status === 'failed') failed++;
    else errors++; // could not run (for example no LLM key for a simulated language)
  }
  return { total: tests.length, passed, failed, errors, notRun: tests.length - passed - failed - errors };
}

export const LANG = {
  javascript: 'JS',
  typescript: 'TS',
  python: 'Python',
  go: 'Go',
  java: 'Java',
  kotlin: 'Kotlin',
  csharp: 'C#',
  ruby: 'Ruby',
  php: 'PHP',
  rust: 'Rust',
  swift: 'Swift',
  scala: 'Scala',
  c: 'C',
  cpp: 'C++',
  dart: 'Dart',
  lua: 'Lua',
  elixir: 'Elixir'
};

export const KIND = {
  route: { label: 'Route', color: '#0C66E4', bg: '#E9F2FF' },
  validation: { label: 'Validation', color: '#5E4DB2', bg: '#F3F0FF' },
  auth: { label: 'Auth', color: '#A54800', bg: '#FFF4E5' },
  logic: { label: 'Logic', color: '#1F845A', bg: '#DCFFF1' },
  data: { label: 'Data', color: '#AE2E24', bg: '#FFECEB' },
  external: { label: 'External', color: '#206A83', bg: '#E7F9FF' }
};

export const pretty = (v) => {
  if (v === undefined) return 'undefined';
  try {
    return JSON.stringify(v, null, 2);
  } catch (e) {
    return String(v);
  }
};

export const CATEGORY = {
  happy_path: 'Happy path',
  boundary: 'Boundary',
  business_rule: 'Business rule',
  malformed: 'Malformed input',
  security: 'Security'
};

export function touchedFromRun(blockId, run) {
  const ids = [blockId];
  for (const c of run?.calls || []) if (String(c.target).includes('::')) ids.push(c.target);
  return [...new Set(ids)];
}

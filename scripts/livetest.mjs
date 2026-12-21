// Pre-deploy check against the REAL Groq / Gemini / GitHub APIs using keys from .env.
// Prints only whether each key is set, never the values. Usage: node --no-warnings scripts/livetest.mjs
import fs from 'node:fs';

process.env.CONTEXTFLOW_DEV = '1';
if (!fs.existsSync('.env')) {
  console.log('No .env file. Copy .env.example to .env and add your keys.');
  process.exit(1);
}
process.loadEnvFile('.env');
for (const k of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'GITHUB_TOKEN', 'GROQ_MODEL', 'GEMINI_MODEL']) console.log(`${k.padEnd(15)} ${process.env[k] ? 'set' : 'not set'}`);

const llm = await import('../src/lib/llm.js');
const service = await import('../src/lib/service.js');

let failures = 0;
const ok = (cond, msg) => {
  console.log((cond ? 'OK   ' : 'FAIL ') + msg);
  if (!cond) failures++;
};
const t0 = () => Date.now();

// 1. each provider on its own, with a tiny prompt
const keys = { GROQ_API_KEY: process.env.GROQ_API_KEY, GEMINI_API_KEY: process.env.GEMINI_API_KEY };
async function only(name) {
  process.env.GROQ_API_KEY = name === 'Groq' ? keys.GROQ_API_KEY : '';
  process.env.GEMINI_API_KEY = name === 'Gemini' ? keys.GEMINI_API_KEY : '';
  const s = t0();
  try {
    const r = await llm.chatJSON('Reply with JSON only.', 'Return {"ok": true, "sum": 2+3 evaluated}', { maxTokens: 200 });
    ok(r.provider === name && r.json && r.json.ok === true, `${name} (${r.model}) answered in ${Date.now() - s} ms: ${JSON.stringify(r.json)}`);
  } catch (e) {
    ok(false, `${name}: ${e.message}`);
  }
}
if (keys.GROQ_API_KEY) await only('Groq');
else console.log('SKIP Groq (no key)');
if (keys.GEMINI_API_KEY) await only('Gemini');
else console.log('SKIP Gemini (no key)');

// 2. fallback with a real call: Groq gets a bogus model name so it fails, Gemini must answer
if (keys.GROQ_API_KEY && keys.GEMINI_API_KEY) {
  Object.assign(process.env, keys);
  const realModel = process.env.GROQ_MODEL;
  process.env.GROQ_MODEL = 'model-that-does-not-exist';
  try {
    const r = await llm.chatJSON('Reply with JSON only.', 'Return {"ok": true}', { maxTokens: 100 });
    ok(r.provider === 'Gemini', `fallback: Groq failed, ${r.provider} answered`);
  } catch (e) {
    ok(false, 'fallback: ' + e.message);
  }
  if (realModel) process.env.GROQ_MODEL = realModel;
  else delete process.env.GROQ_MODEL;
}
Object.assign(process.env, keys);
if (!llm.llmConfigured()) {
  console.log('\nNo LLM key set; stopping before LLM features.');
  process.exit(failures ? 1 : 0);
}
console.log('\nEngine label:', llm.llmLabel());

// 3. JS demo: LLM test generation, then real sandbox runs
let s = await service.ingest('live-js', { demo: true }, null);
const discount = s.graph.blocks.find((b) => b.name === 'applyDiscount');
let start = t0();
let gen = await service.generate('live-js', discount.id);
const ai = gen.tests.filter((t) => t.source === 'llm');
ok(ai.length > 0, `JS: ${ai.length} LLM tests from ${gen.engine} in ${Date.now() - start} ms${gen.warning ? ' WARNING ' + gen.warning : ''}`);
for (const t of ai.slice(0, 4)) console.log(`       - [${t.category}] ${t.title}  args=${JSON.stringify(t.args)}  expect=${t.expect.type}`);
let run = await service.runCases('live-js', discount.id);
const jsRuns = Object.values(run.runs);
ok(jsRuns.length === gen.tests.length && jsRuns.every((r) => !r.simulated), `JS: ${jsRuns.length} cases ran in the real sandbox: ${jsRuns.filter((r) => r.status === 'passed').length} passed, ${jsRuns.filter((r) => r.status === 'failed').length} failed, ${jsRuns.filter((r) => r.status === 'error').length} errors`);

// 4. Python demo: LLM generation + LLM simulation + injection
s = await service.ingest('live-py', { demo: 'python' }, null);
const calc = s.graph.blocks.find((b) => b.name === 'calculate_totals');
start = t0();
gen = await service.generate('live-py', calc.id);
ok(gen.tests.some((t) => t.source === 'llm'), `Python: ${gen.tests.filter((t) => t.source === 'llm').length} LLM tests from ${gen.engine} in ${Date.now() - start} ms${gen.warning ? ' WARNING ' + gen.warning : ''}`);
start = t0();
run = await service.runCases('live-py', calc.id);
const pyRuns = Object.values(run.runs);
ok(pyRuns.length > 0 && pyRuns.every((r) => r.simulated || r.status === 'error'), `Python: ${pyRuns.length} cases simulated in ${Date.now() - start} ms: ${pyRuns.filter((r) => r.status === 'passed').length} passed, ${pyRuns.filter((r) => r.status === 'failed').length} failed, ${pyRuns.filter((r) => r.status === 'error').length} could not run`);
for (const r of pyRuns.filter((x) => x.status === 'error').slice(0, 2)) console.log('       error:', r.message);

start = t0();
const neg = await service.inject('live-py', calc.id, { args: [{ items: [{ price: 10, quantity: -2 }], discount_percent: 0 }], mode: 'integrated', expectType: 'rejects' });
const nr = neg.injection.run;
console.log(`       inject negative quantity (integrated) -> ${nr.outcome} ${JSON.stringify(nr.value ?? nr.error)} in ${Date.now() - start} ms`);
console.log(`       downstream: ${nr.calls.map((c) => c.target).join(', ') || '(none)'}; canvas path: ${neg.touched.map((t) => t.split('::')[1]).join(' > ')}`);
ok(nr.simulated && nr.outcome === 'returned' && neg.injection.evaluation.status === 'failed', `Python planted bug found: negative quantity accepted (${neg.injection.evaluation.message})`);

const crash = await service.inject('live-py', calc.id, { args: [null], mode: 'isolated', expectType: 'handles' });
const cr = crash.injection.run;
ok(cr.simulated && cr.outcome === 'threw' && cr.error?.crash, `Python null input -> ${cr.error ? cr.error.name + ': ' + cr.error.message : JSON.stringify(cr.value)} (crash=${cr.error?.crash})`);

// 5. run-all budget on the Python demo (resolver limit is 25 s)
start = t0();
const all = await service.runAll('live-py', {});
const ms = Date.now() - start;
ok(ms < 25000, `Python run-all: ${all.ran}/${all.total} cases in ${ms} ms${all.partial ? ' (partial, run again to continue)' : ''}`);

// 6. live GitHub ingest of a non-JS repo
start = t0();
try {
  const gh = await service.ingest('live-gh', { repoUrl: 'https://github.com/gothinkster/golang-gin-realworld-example-app' }, null);
  ok(gh.graph.edges.length > 5, `GitHub Go repo: ${gh.graph.blocks.length} blocks, ${gh.graph.edges.length} links in ${Date.now() - start} ms`);
} catch (e) {
  ok(false, 'GitHub ingest: ' + e.message);
}

console.log(failures ? `\n${failures} FAILED` : '\nALL OK');
process.exitCode = failures ? 1 : 0;

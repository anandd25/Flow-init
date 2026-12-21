// Diagnostic: shows each simulated Python case for one block (args, expectation, LLM result).
import fs from 'node:fs';
process.env.CONTEXTFLOW_DEV = '1';
process.loadEnvFile('.env');
const service = await import('../src/lib/service.js');
const blockName = process.argv[2] || 'validate_order';
const s = await service.ingest('diag', { demo: 'python' }, null);
const b = s.graph.blocks.find((x) => x.name === blockName);
const cases = s.tests[b.id];
const r = await service.runCases('diag', b.id);
for (const c of cases) {
  const x = r.runs[c.id];
  const out = x.run.outcome === 'unrunnable' ? `could not run: ${x.run.error?.message}` : x.run.outcome === 'threw' ? `threw ${x.run.error.name}: ${x.run.error.message} crash=${x.run.error.crash}` : `returned ${JSON.stringify(x.run.value)}${x.run.res ? ' res=' + JSON.stringify(x.run.res) : ''}`;
  console.log(`${x.status.toUpperCase().padEnd(6)} [${c.mode}] ${c.title}\n   args=${JSON.stringify(c.args)} expect=${c.expect.type}\n   -> ${out}`);
}
void fs;

// Ground truth for validate_order (what CPython actually returns for each generated input).
if (blockName === 'validate_order') {
  const truth = [
    [/Happy path/, { valid: true }],
    [/order is missing/, 'Order is required'],
    [/length = 0/, 'Cart is empty'],
    [/length = 51/, 'Too many items'],
    [/length = 50/, { valid: true }],
    [/quantity = -1/, 'Invalid quantity'],
    [/All inputs are null/, 'Order is required'],
    [/Empty objects/, 'Order is required'],
    [/injection/, 'A valid email is required']
  ];
  let right = 0;
  let total = 0;
  for (const [re, want] of truth) {
    const c = cases.find((x) => re.test(x.title));
    if (!c) continue;
    total++;
    const v = r.runs[c.id].run.value;
    const good = typeof want === 'string' ? v && v.valid === false && v.error === want : v && v.valid === true;
    if (good) right++;
    else console.log(`WRONG ${c.title}: got ${JSON.stringify(v)}, CPython gives ${JSON.stringify(want)}`);
  }
  console.log(`ACCURACY ${right}/${total} match real CPython behaviour`);
}

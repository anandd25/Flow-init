// Offline end-to-end check of the engine (parse -> graph -> test generation -> sandbox -> evaluation).
// Usage: npm run selftest
import { DEMO_REPO, DEMO_REQUIREMENTS } from '../src/demo/checkoutRepo.js';
import { buildGraph } from '../src/lib/graph.js';
import { heuristicTests, mapRequirements, evaluate } from '../src/lib/testgen.js';
import { runBlock } from '../src/lib/sandbox.js';

const g = buildGraph(DEMO_REPO.files);
console.log('stats', JSON.stringify(g.stats), 'errors', JSON.stringify(g.parseErrors));
console.log('edges', g.edges.map((e) => `${e.from.split('::')[1]} -> ${e.to.split('::')[1]}`).join(', '));
const reqMap = mapRequirements(g.blocks, DEMO_REQUIREMENTS);
for (const r of reqMap) console.log('REQ', r.text, '=>', r.blockIds.map((i) => i.split('::')[1]).join(', ') || '(none)');

let pass = 0;
let fail = 0;
for (const b of g.blocks) {
  const tests = heuristicTests(b);
  console.log(`\n== ${b.name} [${b.kind}] ${b.file}:${b.line}  tests=${tests.length}`);
  for (const t of tests) {
    const run = await runBlock(g, b.id, { args: t.args, mode: t.mode, mocks: t.mocks });
    const ev = evaluate(t.expect, run);
    if (ev.status === 'passed') pass++;
    else fail++;
    console.log(`  ${ev.status.toUpperCase().padEnd(6)} [${t.category}|${t.mode}] ${t.title}${t.requirement ? '  {req}' : ''}\n         ${ev.message}`);
  }
}
console.log(`\nTOTAL passed=${pass} failed=${fail}`);

const handler = g.blocks.find((b) => b.name === 'checkoutHandler');
const t = heuristicTests(handler)[0];
const run = await runBlock(g, handler.id, { args: t.args, mode: 'integrated' });
console.log('\nINTEGRATED checkoutHandler:', JSON.stringify({ outcome: run.outcome, res: run.res, calls: (run.calls || []).map((c) => `${c.target}${c.stub ? '(stub)' : ''}`), err: run.error }));

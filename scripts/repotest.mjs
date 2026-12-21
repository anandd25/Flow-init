// Robustness check on real public repositories: node scripts/repotest.mjs owner/repo [pathPrefix]
import { buildGraph } from '../src/lib/graph.js';
import { heuristicTests, mapRequirements, evaluate } from '../src/lib/testgen.js';
import { runBlock } from '../src/lib/sandbox.js';
import { POLYGLOT_EXTENSIONS } from '../src/lib/polyglot.js';

const EXT = new RegExp(`\\.(js|mjs|cjs|ts|tsx|jsx|${POLYGLOT_EXTENSIONS.join('|')})$`);

const [slug, prefix = ''] = process.argv.slice(2);
const info = await (await fetch(`https://api.github.com/repos/${slug}`)).json();
const ref = info.default_branch;
const tree = await (await fetch(`https://api.github.com/repos/${slug}/git/trees/${ref}?recursive=1`)).json();
const picks = tree.tree
  .filter((n) => n.type === 'blob' && EXT.test(n.path) && !/(node_modules|test|spec|dist|\.d\.ts|examples?|benchmarks?)/i.test(n.path) && n.size < 60000 && n.path.startsWith(prefix))
  .slice(0, 30);
const files = [];
for (const n of picks) {
  const r = await fetch(`https://raw.githubusercontent.com/${slug}/${ref}/${n.path}`);
  if (r.ok) files.push({ path: n.path, content: await r.text() });
}
console.log(slug, ref, 'files', files.length);
const t0 = Date.now();
const g = buildGraph(files);
console.log('graph in', Date.now() - t0, 'ms', JSON.stringify(g.stats), 'parseErrors', g.parseErrors.length, g.parseErrors.slice(0, 3));
mapRequirements(g.blocks, ['Input must be validated and invalid values rejected.']);
let n = 0;
let crashes = 0;
let unrunnable = 0;
const t1 = Date.now();
let generated = 0;
for (const b of g.blocks) {
  const cases = heuristicTests(b);
  generated += cases.length;
  if (b.execution !== 'sandbox') continue; // other languages need an LLM to simulate
  for (const t of cases.slice(0, 4)) {
    const run = await runBlock(g, b.id, { args: t.args, mode: t.mode });
    const ev = evaluate(t.expect, run);
    n++;
    if (ev.status === 'error') {
      unrunnable++;
      if (unrunnable <= 5) console.log('  unrunnable:', b.name, '-', ev.message);
    }
    if (run.outcome === 'timeout') crashes++;
  }
}
console.log(`ran ${n} cases in ${Date.now() - t1} ms, unrunnable=${unrunnable}, timeouts=${crashes}`);
console.log('generated test cases:', generated);
console.log('blocks:', g.blocks.map((b) => `${b.name}[${b.lang},${b.kind}${b.route ? ' ' + b.route.method + ' ' + b.route.path : ''}]`).join(', '));
console.log('edges:', g.edges.map((e) => `${e.from.split('::')[1]}>${e.to.split('::')[1]}`).join(', '));

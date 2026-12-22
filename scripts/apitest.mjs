// Exercises the resolver layer over HTTP against scripts/devserver.mjs.
const call = async (name, payload = {}) => {
  const r = await fetch('http://localhost:8787/__invoke/' + name, { method: 'POST', body: JSON.stringify({ payload }) });
  return r.json();
};
const ok = (cond, msg) => {
  console.log((cond ? 'OK   ' : 'FAIL ') + msg);
  if (!cond) process.exitCode = 1;
};

let s = await call('getState');
ok(s.graph === null, 'fresh state has no graph');

s = await call('ingest', { demo: true });
ok(s.graph && s.graph.blocks.length === 7, `demo ingest -> ${s.graph?.blocks.length} blocks`);
const handler = s.graph.blocks.find((b) => b.name === 'checkoutHandler');
const charge = s.graph.blocks.find((b) => b.name === 'chargeCard');
ok(Object.values(s.tests).flat().length > 30, `tests generated: ${Object.values(s.tests).flat().length}`);

const all = await call('runAll', {});
const results = Object.values(all.runs).flatMap((r) => Object.values(r));
ok(all.ran === all.total && !all.partial, `ran ${all.ran}/${all.total}`);
ok(results.some((r) => r.status === 'failed'), `failures found: ${results.filter((r) => r.status === 'failed').length}`);
ok(results.some((r) => r.status === 'passed'), `passes found: ${results.filter((r) => r.status === 'passed').length}`);

const inj = await call('inject', { blockId: charge.id, args: ['tok_1', -50, 'USD'], mode: 'isolated', expectType: 'rejects', save: true, title: 'negative charge' });
ok(inj.injection && inj.injection.evaluation.status === 'failed', 'injecting a negative amount into chargeCard is flagged: ' + inj.injection?.evaluation.message);
ok(inj.injection.run.calls.some((c) => c.target.includes('stripe.charges.create')), 'downstream stripe call recorded with args ' + JSON.stringify(inj.injection.run.calls[0]?.args));
ok(inj.tests.some((t) => t.title === 'negative charge' && t.source === 'custom'), 'custom test saved');

const inj2 = await call('inject', { blockId: handler.id, args: [{ body: { email: 'a@b.co', items: [{ price: 10, quantity: 1 }], paymentToken: 't', currency: 'USD', discountPercent: 80 } }, '__MOCK__'], mode: 'integrated', expectType: 'rejects' });
ok(inj2.touched.length >= 5, 'integrated injection touched blocks: ' + inj2.touched.map((t) => t.split('::')[1]).join(' > '));
ok(inj2.injection.run.res && inj2.injection.run.res.status === 201, 'discount 80% accepted end to end (spec violation): ' + JSON.stringify(inj2.injection.run.res));

const inj3 = await call('inject', { blockId: charge.id, args: ['tok', 10, 'USD'], mode: 'isolated', mocks: { 'stripe.charges.create': { status: 'failed', id: 'x' } }, expectType: 'accepts' });
ok(inj3.injection.run.value && inj3.injection.run.value.ok === false, 'mock override changes downstream result: ' + JSON.stringify(inj3.injection.run.value));

const sum = await call('getSummary');
ok(sum.totals.failed > 0 && sum.requirementsWithoutTests.some((r) => /Expired/.test(r)) && !sum.requirementsWithoutTests.some((r) => /Discount/.test(r)), `summary: ${JSON.stringify(sum.totals)} uncovered=${JSON.stringify(sum.requirementsWithoutTests)}`);

const gen = await call('generateTests', { blockId: charge.id });
ok(gen.tests.some((t) => t.source === 'custom'), 'generate keeps custom tests, engine=' + gen.engine);

const bad = await call('inject', { blockId: charge.id, args: 'nope' });
ok(!!bad.error, 'bad args produce error: ' + bad.error);
const bad2 = await call('ingest', { repoUrl: 'https://github.com/this-owner-does-not-exist-zz/nope' });
ok(/not found/i.test(bad2.error || ''), 'missing repo gives a clear error: ' + bad2.error);

// AI inject node between checkoutHandler -> validateOrder (handler calls validator, so the real call args are captured)
await call('ingest', { demo: true });
const st0 = await call('getState');
const h = st0.graph.blocks.find((b) => b.name === 'checkoutHandler');
const v = st0.graph.blocks.find((b) => b.name === 'validateOrder');
const sv = await call('saveAiNode', { node: { id: 'ai-test1', x: 10, y: 20, fromId: h.id, toId: v.id, instruction: 'try a missing email and a negative quantity' } });
ok(sv.fromId === h.id && sv.x === 10, 'AI node saved');
const ai = await call('aiInject', { id: 'ai-test1', fromId: h.id, toId: v.id, instruction: 'try a missing email and a negative quantity', count: 3 });
const up = ai.node?.result?.upstream;
ok(up && up.relation === 'args' && up.sample?.[0]?.email, `upstream captured: ${up?.relation} from ${up?.source}: ${JSON.stringify(up?.sample).slice(0, 90)}`);
const aiCases = (ai.tests || []).filter((c) => c.aiNode === 'ai-test1');
ok(aiCases.length >= 1 && aiCases.every((c) => ai.runs[c.id]), `AI node made ${aiCases.length} cases with ${ai.engine}${ai.warning ? ' (' + ai.warning + ')' : ''}: ${aiCases.map((c) => `${c.title} -> ${ai.runs[c.id].status}`).join(' | ')}`);
ok(ai.touched.includes(h.id) && ai.touched.includes(v.id), 'touched includes both ends');
const edited = await call('aiInject', { id: 'ai-test1', fromId: h.id, toId: v.id, cases: [{ title: 'edited: zero items', args: [{ email: 'a@b.co', items: [] }], expect: { type: 'rejects' } }] });
const ec = edited.tests.filter((c) => c.aiNode === 'ai-test1');
ok(ec.length === 1 && edited.runs[ec[0].id].status === 'passed', 'edited JSON replaces the node cases and runs: ' + edited.runs[ec[0].id].message);
const st1 = await call('getState');
ok(st1.aiNodes['ai-test1'] && st1.aiNodes['ai-test1'].result, 'AI node persisted in state');
const noTarget = await call('aiInject', { id: 'ai-test2' });
ok(/Connect the AI node/.test(noTarget.error || ''), 'unconnected AI node explains itself');
await call('deleteAiNode', { id: 'ai-test1' });
ok(!(await call('getState')).aiNodes['ai-test1'], 'AI node deleted');

const py = await call('ingest', { demo: 'python' });
ok(py.graph && py.graph.blocks.every((b) => b.lang === 'python' && b.execution === 'simulated'), 'python demo via resolver: ' + py.graph?.blocks.length + ' simulated blocks');

const live = await call('ingest', { repoUrl: 'https://github.com/tiangolo/full-stack-fastapi-template/tree/master/backend/app' });
if (live.error) console.log('SKIP live GitHub ingest (network or rate limit):', live.error);
else ok(live.graph.edges.length > 5 && live.graph.stats.languages.python > 10, `live FastAPI ingest: ${live.graph.blocks.length} blocks, ${live.graph.edges.length} links, ${JSON.stringify(live.graph.stats.languages)}`);

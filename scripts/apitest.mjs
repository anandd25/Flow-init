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
ok(gen.engine === 'static analysis' && gen.tests.some((t) => t.source === 'custom'), 'generate keeps custom tests, engine=' + gen.engine);

const bad = await call('inject', { blockId: charge.id, args: 'nope' });
ok(!!bad.error, 'bad args produce error: ' + bad.error);
const bad2 = await call('ingest', { repoUrl: 'https://github.com/this-owner-does-not-exist-zz/nope' });
ok(/not found/i.test(bad2.error || ''), 'missing repo gives a clear error: ' + bad2.error);

const py = await call('ingest', { demo: 'python' });
ok(py.graph && py.graph.blocks.every((b) => b.lang === 'python' && b.execution === 'simulated'), 'python demo via resolver: ' + py.graph?.blocks.length + ' simulated blocks');

const live = await call('ingest', { repoUrl: 'https://github.com/tiangolo/full-stack-fastapi-template/tree/master/backend/app' });
if (live.error) console.log('SKIP live GitHub ingest (network or rate limit):', live.error);
else ok(live.graph.edges.length > 5 && live.graph.stats.languages.python > 10, `live FastAPI ingest: ${live.graph.blocks.length} blocks, ${live.graph.edges.length} links, ${JSON.stringify(live.graph.stats.languages)}`);

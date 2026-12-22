import { buildGraph } from './graph.js';
import { heuristicTests, mapRequirements, evaluate, closestRequirement } from './testgen.js';
import { runBlock } from './sandbox.js';
import { fetchRepoFiles } from './github.js';
import { llmConfigured, llmLabel, llmTests, llmSimulate, llmBridge, llmAnalyse } from './llm.js';
import { getIssueRequirements, addIssueComment, textPara, bullets } from './jira.js';
import { getBlob, putBlob, scopeId } from './store.js';
import { DEMO_REPO, DEMO_REQUIREMENTS } from '../demo/checkoutRepo.js';
import { DEMO_PY_REPO } from '../demo/checkoutRepoPy.js';

const MAX_RUN_MS = 17000;
const MAX_BLOCKS = 36;
const short = (id) => String(id || '').split('::').pop();

const clip = (v, n = 1500) => {
  const s = JSON.stringify(v);
  if (s === undefined || s.length <= n) return v;
  return s.slice(0, n) + '…[truncated]';
};

function slimRun(run) {
  return {
    outcome: run.outcome,
    value: clip(run.value),
    error: run.error,
    res: run.res ? { status: run.res.status, body: clip(run.res.body) } : null,
    next: run.next && run.next.length ? clip(run.next) : undefined,
    calls: (run.calls || []).slice(0, 16).map((c) => ({ target: c.target, args: clip(c.args, 400), returned: clip(c.returned, 400), stub: c.stub, threw: c.threw })),
    logs: (run.logs || []).slice(0, 5),
    durationMs: run.durationMs,
    mode: run.mode,
    realCount: run.realCount,
    simulated: !!run.simulated,
    provider: run.provider
  };
}

// ---------------------------------------------------------------- execution

// Inputs per LLM simulation call. Smaller batches stay under free-tier tokens-per-minute limits.
const SIM_BATCH = 4;

function calleeContext(engine, id, mode) {
  const seen = new Set([id]);
  const out = [];
  const queue = [...(engine.fnMeta[id]?.callIds || [])];
  while (queue.length && out.length < 8) {
    const cid = queue.shift();
    if (seen.has(cid)) continue;
    seen.add(cid);
    const f = engine.fnMeta[cid];
    if (!f) continue;
    if (mode === 'integrated') {
      out.push({ name: f.name, params: f.params, code: (f.decl || '').slice(0, 2500) });
      queue.push(...(f.callIds || []));
    } else out.push({ name: f.name, params: f.params });
  }
  return out;
}

/**
 * Executes items ({ id, args, mocks, mode }) against one block.
 * JS/TS blocks run in the vm sandbox. Every other language is traced by the LLM in batches and the
 * result is marked `simulated`.
 */
async function executeItems(engine, block, items) {
  const meta = engine.fnMeta[block.id];
  const results = new Map();
  if (!meta) return results;
  if (meta.runnable !== false) {
    for (const it of items) results.set(it.id, await runBlock(engine, block.id, { args: it.args, mode: it.mode, mocks: it.mocks || {} }));
    return results;
  }
  if (!llmConfigured()) {
    for (const it of items) results.set(it.id, { outcome: 'unrunnable', error: { name: 'NoLLM', message: `${meta.lang} blocks are simulated by an LLM. Set GROQ_API_KEY or GEMINI_API_KEY to run them.`, crash: false }, calls: [], logs: [], mode: it.mode });
    return results;
  }
  const byMode = new Map();
  for (const it of items) {
    if (!byMode.has(it.mode)) byMode.set(it.mode, []);
    byMode.get(it.mode).push(it);
  }
  for (const [mode, list] of byMode) {
    const callees = calleeContext(engine, block.id, mode);
    for (let i = 0; i < list.length; i += SIM_BATCH) {
      const chunk = list.slice(i, i + SIM_BATCH);
      const started = Date.now();
      let sim;
      try {
        const source = (meta.moduleContext ? `# module-level code of ${block.file}\n${meta.moduleContext}\n\n# the function under test\n` : '') + (meta.decl || block.code).slice(0, 6000);
        sim = await llmSimulate({ ...block, lang: meta.lang }, source, callees, chunk, mode);
      } catch (e) {
        for (const it of chunk) results.set(it.id, { outcome: 'unrunnable', error: { name: 'LLMError', message: e.message, crash: false }, calls: [], logs: [], mode });
        continue;
      }
      const ms = Date.now() - started;
      for (const it of chunk) {
        const r = sim.get(it.id);
        results.set(it.id, r ? { ...r, mode, durationMs: ms } : { outcome: 'unrunnable', error: { name: 'LLMError', message: 'The LLM did not return a result for this input.', crash: false }, calls: [], logs: [], mode });
      }
    }
  }
  return results;
}

async function execCases(ctx, block, cases, modeOverride) {
  const items = cases.map((c) => ({ id: c.id, args: c.args, mocks: c.mocks || {}, mode: modeOverride || c.mode || 'isolated' }));
  const runs = await executeItems(ctx.engine, block, items);
  const out = {};
  for (const it of items) {
    const run = runs.get(it.id) || { outcome: 'unrunnable', error: { name: 'Error', message: 'not executed', crash: false }, calls: [] };
    const c = cases.find((x) => x.id === it.id);
    const ev = evaluate(c.expect, run);
    out[it.id] = { ...ev, run: slimRun(run), at: Date.now(), mode: it.mode, simulated: !!run.simulated };
  }
  return out;
}

async function load(scope) {
  const id = scopeId(scope);
  const [graph, engine, st] = await Promise.all([getBlob(`g:${id}`), getBlob(`e:${id}`), getBlob(`s:${id}`)]);
  const state = st || { tests: {}, runs: {}, injections: {} };
  state.aiNodes = state.aiNodes || {};
  return { graph, engine, st: state };
}

const saveState = (scope, st) => putBlob(`s:${scopeId(scope)}`, st);

export function engineInfo() {
  return { llm: llmConfigured(), label: llmLabel() };
}

export async function getState(scope) {
  const { graph, st } = await load(scope);
  return { scope, graph, tests: st.tests, runs: st.runs, injections: st.injections || {}, aiNodes: st.aiNodes, engine: engineInfo() };
}

export async function ingest(scope, { repoUrl, branch, demo }, issueKey) {
  let files;
  let meta;
  if (demo || !repoUrl) {
    const repo = demo === 'python' ? DEMO_PY_REPO : DEMO_REPO;
    files = repo.files;
    meta = { source: 'demo', name: repo.name, repoUrl: 'built-in sample', branch: 'main' };
  } else {
    const r = await fetchRepoFiles({ repoUrl, branch, token: process.env.GITHUB_TOKEN });
    files = r.files;
    meta = { source: 'github', name: `${r.owner}/${r.repo}`, repoUrl, branch: r.branch, scannedFiles: r.candidates };
  }
  const built = buildGraph(files, { maxBlocks: MAX_BLOCKS });
  if (!built.blocks.length) {
    const skipped = built.parseErrors.length ? ` ${built.parseErrors.length} file(s) could not be parsed (decorators and some experimental syntax are not supported yet).` : '';
    throw new Error(`No functions could be extracted from this repository.${skipped}`);
  }

  let requirements = [];
  let issueSummary = null;
  if (meta.source === 'demo') requirements = DEMO_REQUIREMENTS;
  else {
    const jira = await getIssueRequirements(issueKey);
    requirements = jira.requirements;
    issueSummary = jira.summary;
  }
  const reqMap = mapRequirements(built.blocks, requirements);

  const tests = {};
  // write-only functions (their only output is a database / external write) get no tests
  for (const b of built.blocks) tests[b.id] = b.testability === 'write' ? [] : heuristicTests(b);

  const { fnMeta, fileMeta, ...pub } = built;
  const graph = { ...pub, meta: { ...meta, builtAt: new Date().toISOString(), issueKey: issueKey || null, issueSummary }, requirements: reqMap };
  const id = scopeId(scope);
  const st = { tests, runs: {}, injections: {}, aiNodes: {} };
  await Promise.all([putBlob(`g:${id}`, graph), putBlob(`e:${id}`, { fnMeta, fileMeta }), putBlob(`s:${id}`, st)]);
  return { scope, graph, tests, runs: {}, injections: {}, aiNodes: {}, engine: engineInfo() };
}

// ---------------------------------------------------------------- AI inject nodes

const AI_FIELDS = ['id', 'x', 'y', 'ox', 'oy', 'fromId', 'toId', 'instruction', 'description', 'count', 'mode'];
const pickAi = (n) => Object.fromEntries(AI_FIELDS.filter((k) => n[k] !== undefined).map((k) => [k, n[k]]));

export async function saveAiNode(scope, node) {
  if (!node || !/^ai-[\w-]+$/.test(String(node.id || ''))) throw new Error('Invalid AI node id');
  const ctx = await load(scope);
  requireGraph(ctx);
  const prev = ctx.st.aiNodes[node.id] || {};
  ctx.st.aiNodes[node.id] = { ...prev, ...pickAi(node) };
  await saveState(scope, ctx.st);
  return ctx.st.aiNodes[node.id];
}

export async function deleteAiNode(scope, id) {
  const ctx = await load(scope);
  delete ctx.st.aiNodes[id];
  await saveState(scope, ctx.st);
  return { deleted: id };
}

const valueOf = (run) => (run && run.res ? run.res.body : run ? run.value : undefined);

/**
 * The data that flows from `from` into `to`. If `from` calls `to`, that is the argument list of the
 * call (recorded from a run of `from` where `to` is mocked); otherwise it is `from`'s output.
 */
async function upstreamSample(ctx, from, to) {
  const calls = from.calls.includes(to.id);
  const extract = (run, source) => {
    if (!run || run.outcome === 'unrunnable') return null;
    if (calls) {
      const c = (run.calls || []).find((x) => resolveTarget(ctx.graph, from, x.target) === to.id);
      return c && Array.isArray(c.args) ? { relation: 'args', sample: c.args, source } : null;
    }
    return run.outcome === 'returned' ? { relation: 'output', sample: valueOf(run), source } : null;
  };
  const recorded = [ctx.st.injections?.[from.id]?.run, ...Object.values(ctx.st.runs[from.id] || {}).filter((r) => r.status === 'passed').map((r) => r.run)];
  for (const r of recorded) {
    const hit = extract(r, 'recorded run');
    if (hit) return { ...hit, fromName: from.name };
  }
  const cases = ctx.st.tests[from.id] || [];
  const happy = cases.find((c) => c.category === 'happy_path' && (c.mode || 'isolated') === 'isolated') || cases[0];
  if (!happy) return null;
  const run = (await executeItems(ctx.engine, from, [{ id: 'up', args: happy.args, mode: 'isolated', mocks: happy.mocks || {} }])).get('up');
  const hit = extract(run, `fresh run of ${from.name} (${happy.title})`);
  return hit ? { ...hit, fromName: from.name, run: slimRun(run) } : { relation: calls ? 'args' : 'output', sample: null, fromName: from.name, source: 'none', run: run ? slimRun(run) : null };
}

/** Builds cases without an LLM: the real upstream data first, then the block's own static cases. */
function fallbackBridge(to, upstream, ctxTests, count) {
  const cases = [];
  if (upstream && upstream.sample !== null && upstream.sample !== undefined) {
    const args = upstream.relation === 'output' ? [upstream.sample, ...to.params.slice(1).map(() => '__MOCK__')] : upstream.sample;
    cases.push({ title: upstream.relation === 'example' ? 'Example payload' : `Real data from ${upstream.fromName}`, category: 'happy_path', args, expect: { type: 'handles' }, rationale: upstream.relation === 'example' ? `A valid payload derived from the fields ${to.name} reads.` : `Exactly what ${upstream.relation === 'args' ? `${upstream.fromName} passes to ${to.name}` : `${upstream.fromName} returns`}.` });
  }
  for (const c of ctxTests.filter((t) => t.source === 'heuristic')) {
    if (cases.length >= count) break;
    cases.push({ title: c.title, category: c.category, args: c.args, expect: c.expect, rationale: c.rationale, requirement: c.requirement });
  }
  return cases.map((c, i) => ({ ...c, id: `a${Date.now().toString(36)}${i}`, source: 'heuristic', mocks: {} }));
}

/**
 * Runs an AI inject node: capture the data flowing from `fromId` into `toId`, let the LLM write input
 * JSON for `toId` around it (or use `cases` supplied by the user), run `toId` and evaluate.
 */
export async function aiInject(scope, { id, fromId, toId, instruction = '', description = '', count = 3, mode = 'isolated', cases }) {
  if (!/^ai-[\w-]+$/.test(String(id || ''))) throw new Error('Invalid AI node id');
  const ctx = await load(scope);
  requireGraph(ctx);
  const to = ctx.graph.blocks.find((b) => b.id === toId);
  if (!to) throw new Error('Connect the AI node to a target block first (drag from its right handle to a block).');
  if (notTestableReason(to)) throw new Error(notTestableReason(to));
  const from = fromId ? ctx.graph.blocks.find((b) => b.id === fromId) : null;
  const n = Math.max(1, Math.min(6, Number(count) || 3));
  let upstream = from ? await upstreamSample(ctx, from, to) : null;
  if (!upstream || upstream.sample === null || upstream.sample === undefined) {
    // No caller data: use an example payload derived from the node's own code (fields it reads, guards).
    const happy = (ctx.st.tests[to.id] || []).find((c) => c.source === 'heuristic' && c.category === 'happy_path');
    if (happy) upstream = { relation: 'example', sample: happy.args, fromName: 'example payload', source: `derived from the code of ${to.name}`, ...(upstream ? { note: `${upstream.fromName} produced no data` } : {}) };
  }
  let desc = String(description || ctx.st.aiNodes[id]?.description || '').slice(0, 500);

  let engine = 'custom';
  let warning = null;
  let list;
  if (Array.isArray(cases)) {
    list = cases
      .filter((c) => c && Array.isArray(c.args))
      .slice(0, 10)
      .map((c, i) => ({ id: `c${Date.now().toString(36)}${i}`, source: 'custom', title: String(c.title || `Edited case ${i + 1}`).slice(0, 120), category: c.category || 'boundary', args: c.args, expect: { type: ['accepts', 'rejects', 'handles', 'equals', 'subset'].includes(c.expect?.type) ? c.expect.type : 'handles', value: c.expect?.value }, rationale: c.rationale || 'Edited in the AI node.', requirement: c.requirement, mocks: c.mocks || {} }));
    if (!list.length) throw new Error('Each case needs an "args" array.');
  } else {
    if (llmConfigured()) {
      try {
        const r = await llmBridge(to, { upstream, instruction, description: desc, requirements: ctx.graph.requirements.map((x) => x.text), count: n });
        list = r.cases;
        engine = r.provider;
        if (!desc && r.description) desc = r.description;
        if (!list.length) warning = `${r.provider} returned no usable cases; used static analysis.`;
      } catch (e) {
        warning = `LLM failed (${e.message}); used static analysis.`;
      }
    }
    if (!list || !list.length) {
      list = fallbackBridge(to, upstream, ctx.st.tests[to.id] || [], n);
      engine = 'static analysis';
    }
  }
  const reqs = ctx.graph.requirements.map((x) => x.text);
  list = list.map((c) => ({ ...c, aiNode: id, requirement: c.requirement ? closestRequirement(c.requirement, reqs) : undefined, mode }));

  const runs = await execCases(ctx, to, list, mode);

  // Analyse the outputs: what the target actually did with each injected input.
  let analysis = null;
  const ran = list.filter((c) => runs[c.id] && runs[c.id].status !== 'error');
  if (ran.length && llmConfigured()) {
    try {
      const items = ran.map((c) => {
        const r = runs[c.id].run;
        const actual = r.outcome === 'threw' ? { threw: r.error } : r.res ? { response: r.res } : { returned: r.value };
        if (r.calls && r.calls.length) actual.calls = r.calls.slice(0, 6).map((x) => ({ to: short(x.target), args: x.args, mocked: !!x.stub }));
        return { id: c.id, title: c.title, args: c.args, expect: c.expect, actual, check: `${runs[c.id].status}: ${runs[c.id].message}` };
      });
      analysis = await llmAnalyse(to, { items, requirements: reqs, upstream, description: desc });
    } catch (e) {
      warning = [warning, `Output analysis failed (${e.message}).`].filter(Boolean).join(' ');
    }
  }
  if (analysis) for (const id of Object.keys(analysis.verdicts)) if (runs[id]) runs[id].analysis = analysis.verdicts[id];

  ctx.st.tests[to.id] = [...(ctx.st.tests[to.id] || []).filter((c) => c.aiNode !== id), ...list];
  ctx.st.runs[to.id] = { ...(ctx.st.runs[to.id] || {}), ...runs };
  const prev = ctx.st.aiNodes[id] || {};
  ctx.st.aiNodes[id] = {
    ...prev,
    id,
    fromId: from ? from.id : null,
    toId: to.id,
    instruction,
    description: desc,
    count: n,
    mode,
    result: {
      at: Date.now(),
      engine,
      warning,
      upstream,
      caseIds: list.map((c) => c.id),
      analysis: analysis ? { provider: analysis.provider, summary: analysis.summary, fixes: analysis.fixes, bugs: Object.values(analysis.verdicts).filter((v) => v.verdict === 'bug').length, suspicious: Object.values(analysis.verdicts).filter((v) => v.verdict === 'suspicious').length } : null
    }
  };
  await saveState(scope, ctx.st);
  const touched = new Set([to.id]);
  if (from) touched.add(from.id);
  for (const r of Object.values(runs)) for (const c of r.run.calls || []) {
    const t = resolveTarget(ctx.graph, to, c.target);
    if (t) touched.add(t);
  }
  return { node: ctx.st.aiNodes[id], blockId: to.id, tests: ctx.st.tests[to.id], runs: ctx.st.runs[to.id], touched: [...touched], engine, warning };
}

/** Maps a recorded call target (a block id from the sandbox, or a plain name from the LLM) to a block id. */
function resolveTarget(graph, from, target) {
  const t = String(target || '');
  if (t.includes('::')) return graph.blocks.some((b) => b.id === t) ? t : null;
  const bare = t.replace(/\(.*$/, '').split('.').pop();
  const hit = graph.blocks.find((b) => from.calls.includes(b.id) && (b.name === t || b.name.split('.').pop() === bare)) || graph.blocks.find((b) => b.name === t);
  return hit ? hit.id : null;
}

export function notTestableReason(block) {
  if (block.testability !== 'write') return null;
  const w = (block.writes || []).join(', ');
  return `${block.name} only writes to a database or external system${w ? ` (${w})` : ''} and has no logic of its own, so its only output is the write itself. Flow-init does not test it; test the functions that prepare its data instead.`;
}

function requireGraph(ctx) {
  if (!ctx.graph || !ctx.engine) throw new Error('No repository has been mapped yet. Map a repository first.');
}

export function findBlock(graph, ref) {
  const q = String(ref || '').trim().toLowerCase();
  if (!q) return null;
  return (
    graph.blocks.find((b) => b.id.toLowerCase() === q) ||
    graph.blocks.find((b) => b.name.toLowerCase() === q) ||
    graph.blocks.find((b) => b.name.toLowerCase().includes(q) || q.includes(b.name.toLowerCase())) ||
    null
  );
}

export async function generate(scope, blockRef, { useLLM = true } = {}) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const block = findBlock(ctx.graph, blockRef);
  if (!block) throw new Error(`Unknown block "${blockRef}"`);
  if (notTestableReason(block)) throw new Error(notTestableReason(block));
  const reqs = ctx.graph.requirements.map((r) => r.text);
  const heuristic = heuristicTests(block);
  let cases = heuristic;
  let engine = 'static analysis';
  let warning = null;
  if (useLLM && llmConfigured()) {
    try {
      const { cases: ai, provider } = await llmTests(block, reqs);
      if (!ai.length) throw new Error(`${provider} returned no usable test cases`);
      for (const c of ai) if (c.requirement) c.requirement = closestRequirement(c.requirement, reqs);
      const titles = new Set(ai.map((c) => c.title.toLowerCase()));
      cases = [...ai, ...heuristic.filter((h) => !titles.has(h.title.toLowerCase()))];
      engine = provider;
    } catch (e) {
      warning = `LLM generation failed (${e.message}); used static analysis instead.`;
    }
  }
  const custom = (ctx.st.tests[block.id] || []).filter((c) => c.source === 'custom');
  ctx.st.tests[block.id] = [...cases, ...custom];
  ctx.st.runs[block.id] = {};
  await saveState(scope, ctx.st);
  return { blockId: block.id, tests: ctx.st.tests[block.id], engine, warning };
}

export async function runCases(scope, blockRef, { caseIds, mode } = {}) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const block = findBlock(ctx.graph, blockRef);
  if (!block) throw new Error(`Unknown block "${blockRef}"`);
  const cases = (ctx.st.tests[block.id] || []).filter((c) => !caseIds || caseIds.includes(c.id));
  ctx.st.runs[block.id] = { ...(ctx.st.runs[block.id] || {}), ...(await execCases(ctx, block, cases, mode)) };
  await saveState(scope, ctx.st);
  return { blockId: block.id, runs: ctx.st.runs[block.id] };
}

export async function runAll(scope, { mode } = {}) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const started = Date.now();
  let ran = 0;
  let total = 0;
  for (const b of ctx.graph.blocks) total += (ctx.st.tests[b.id] || []).length;
  for (const b of ctx.graph.blocks) {
    const elapsed = Date.now() - started;
    const simulated = ctx.engine.fnMeta[b.id]?.runnable === false;
    // LLM-simulated blocks take seconds each, so stop earlier to stay inside the 25 s resolver limit.
    if (elapsed > MAX_RUN_MS || (simulated && elapsed > MAX_RUN_MS - 8000)) continue;
    const cases = ctx.st.tests[b.id] || [];
    if (!cases.length) continue;
    ctx.st.runs[b.id] = { ...(ctx.st.runs[b.id] || {}), ...(await execCases(ctx, b, cases, mode)) };
    ran += cases.length;
  }
  await saveState(scope, ctx.st);
  return { ran, total, partial: ran < total, runs: ctx.st.runs };
}

/** Injects an arbitrary payload into one block and returns what happened, including downstream calls. */
export async function inject(scope, blockRef, { args, mode = 'isolated', mocks = {}, expectType, save, title }) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const block = findBlock(ctx.graph, blockRef);
  if (!block) throw new Error(`Unknown block "${blockRef}"`);
  if (!Array.isArray(args)) throw new Error('args must be a JSON array of positional arguments');
  const runs = await executeItems(ctx.engine, block, [{ id: 'inject', args, mode, mocks }]);
  const run = runs.get('inject') || { outcome: 'unrunnable', error: { name: 'Error', message: 'not executed', crash: false }, calls: [] };
  const expect = { type: expectType || 'handles' };
  const evaluation = evaluate(expect, run);
  const slim = slimRun(run);
  const entry = { args, mode, mocks, expect, run: slim, evaluation, at: Date.now() };
  ctx.st.injections = ctx.st.injections || {};
  ctx.st.injections[block.id] = entry;
  if (save) {
    const id = 'c' + Date.now().toString(36);
    const c = { id, source: 'custom', title: title || 'Custom injected case', category: 'boundary', args, expect, mocks, mode, rationale: 'Injected by a user from the canvas.', severity: 'medium' };
    ctx.st.tests[block.id] = [...(ctx.st.tests[block.id] || []), c];
    ctx.st.runs[block.id] = ctx.st.runs[block.id] || {};
    ctx.st.runs[block.id][id] = { ...evaluation, run: slim, at: Date.now(), mode, simulated: !!run.simulated };
  }
  await saveState(scope, ctx.st);
  const touched = [block.id, ...(run.calls || []).map((c) => resolveTarget(ctx.graph, block, c.target)).filter(Boolean)];
  return { blockId: block.id, injection: entry, tests: ctx.st.tests[block.id], runs: ctx.st.runs[block.id] || {}, touched: [...new Set(touched)] };
}

export function summarize(graph, st) {
  const blocks = graph.blocks.map((b) => {
    const cases = st.tests[b.id] || [];
    const runs = st.runs[b.id] || {};
    // status "error" means the case could not be executed (for example no LLM key); it is not a failure
    const failed = cases.filter((c) => runs[c.id] && runs[c.id].status === 'failed');
    const passed = cases.filter((c) => runs[c.id] && runs[c.id].status === 'passed');
    return {
      name: b.name,
      kind: b.kind,
      testability: b.testability,
      notTested: notTestableReason(b) || undefined,
      lang: b.lang,
      execution: b.execution,
      file: `${b.file}:${b.line}`,
      tests: cases.length,
      passed: passed.length,
      failed: failed.length,
      notRun: cases.length - passed.length - failed.length,
      failures: failed.map((c) => ({ test: c.title, category: c.category, requirement: c.requirement || null, problem: runs[c.id].message }))
    };
  });
  const allCases = Object.values(st.tests).flat();
  // Only rule-derived or LLM-derived cases count as coverage. Cases tagged merely because a field name
  // overlaps with the requirement text do not prove the rule is tested.
  const uncovered = graph.requirements.filter((r) => !allCases.some((c) => c.requirement === r.text && (c.category === 'business_rule' || c.source === 'llm'))).map((r) => r.text);
  const totals = blocks.reduce((a, b) => ({ tests: a.tests + b.tests, passed: a.passed + b.passed, failed: a.failed + b.failed }), { tests: 0, passed: 0, failed: 0 });
  return { repo: graph.meta.name, branch: graph.meta.branch, totals, blocks, requirementsWithoutTests: uncovered };
}

export async function getSummary(scope) {
  const ctx = await load(scope);
  requireGraph(ctx);
  return summarize(ctx.graph, ctx.st);
}

export async function syncReport(scope, issueKey) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const s = summarize(ctx.graph, ctx.st);
  const lines = s.blocks.map((b) => b.testability === 'write' ? `⏭ ${b.name} (${b.file}): not tested, it only writes to a database / external system` : `${b.failed ? '❌' : b.passed ? '✅' : '⚪'} ${b.name} (${b.lang}, ${b.kind}, ${b.file}${b.execution === 'simulated' ? ', LLM-simulated' : ''}): ${b.passed}/${b.tests} passed${b.failed ? `, ${b.failed} failed` : ''}`);
  const failures = s.blocks.flatMap((b) => b.failures.slice(0, 3).map((f) => `${b.name}: ${f.test} → ${f.problem}${f.requirement ? ` [requirement: ${f.requirement}]` : ''}`));
  const doc = {
    version: 1,
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: `Flow-init block test report: ${s.repo}` }] },
      textPara(`${s.totals.passed} of ${s.totals.tests} generated test cases passed, ${s.totals.failed} failed.`),
      bullets(lines),
      ...(failures.length ? [textPara('Failures', [{ type: 'strong' }]), bullets(failures.slice(0, 15))] : []),
      ...(s.requirementsWithoutTests.length ? [textPara('Requirements without a generated test', [{ type: 'strong' }]), bullets(s.requirementsWithoutTests)] : [])
    ]
  };
  let posted = false;
  if (issueKey && issueKey !== 'global') {
    await addIssueComment(issueKey, doc);
    posted = true;
  }
  return { posted, summary: s };
}

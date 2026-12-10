import { buildGraph } from './graph.js';
import { heuristicTests, mapRequirements, evaluate, closestRequirement } from './testgen.js';
import { runBlock } from './sandbox.js';
import { fetchRepoFiles } from './github.js';
import { llmConfigured, llmLabel, llmTests } from './llm.js';
import { getIssueRequirements, addIssueComment, textPara, bullets } from './jira.js';
import { getBlob, putBlob, scopeId } from './store.js';
import { DEMO_REPO, DEMO_REQUIREMENTS } from '../demo/checkoutRepo.js';

const MAX_RUN_MS = 17000;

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
    realCount: run.realCount
  };
}

async function load(scope) {
  const id = scopeId(scope);
  const [graph, engine, st] = await Promise.all([getBlob(`g:${id}`), getBlob(`e:${id}`), getBlob(`s:${id}`)]);
  return { graph, engine, st: st || { tests: {}, runs: {}, injections: {} } };
}

const saveState = (scope, st) => putBlob(`s:${scopeId(scope)}`, st);

export function engineInfo() {
  return { llm: llmConfigured(), label: llmLabel() };
}

export async function getState(scope) {
  const { graph, st } = await load(scope);
  return { scope, graph, tests: st.tests, runs: st.runs, injections: st.injections || {}, engine: engineInfo() };
}

export async function ingest(scope, { repoUrl, branch, demo }, issueKey) {
  let files;
  let meta;
  if (demo || !repoUrl) {
    files = DEMO_REPO.files;
    meta = { source: 'demo', name: DEMO_REPO.name, repoUrl: 'built-in sample', branch: 'main' };
  } else {
    const r = await fetchRepoFiles({ repoUrl, branch, token: process.env.GITHUB_TOKEN });
    files = r.files;
    meta = { source: 'github', name: `${r.owner}/${r.repo}`, repoUrl, branch: r.branch, scannedFiles: r.candidates };
  }
  const built = buildGraph(files);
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
  for (const b of built.blocks) tests[b.id] = heuristicTests(b);

  const { fnMeta, fileMeta, ...pub } = built;
  const graph = { ...pub, meta: { ...meta, builtAt: new Date().toISOString(), issueKey: issueKey || null, issueSummary }, requirements: reqMap };
  const id = scopeId(scope);
  const st = { tests, runs: {}, injections: {} };
  await Promise.all([putBlob(`g:${id}`, graph), putBlob(`e:${id}`, { fnMeta, fileMeta }), putBlob(`s:${id}`, st)]);
  return { scope, graph, tests, runs: {}, injections: {}, engine: engineInfo() };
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
  const reqs = ctx.graph.requirements.map((r) => r.text);
  const heuristic = heuristicTests(block);
  let cases = heuristic;
  let engine = 'static analysis';
  let warning = null;
  if (useLLM && llmConfigured()) {
    try {
      const ai = await llmTests(block, reqs);
      for (const c of ai) if (c.requirement) c.requirement = closestRequirement(c.requirement, reqs);
      const titles = new Set(ai.map((c) => c.title.toLowerCase()));
      cases = [...ai, ...heuristic.filter((h) => !titles.has(h.title.toLowerCase()))];
      engine = llmLabel();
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

async function execCase(ctx, block, c, modeOverride) {
  const mode = modeOverride || c.mode || 'isolated';
  const run = await runBlock(ctx.engine, block.id, { args: c.args, mode, mocks: c.mocks || {} });
  const ev = evaluate(c.expect, run);
  return { ...ev, run: slimRun(run), at: Date.now(), mode };
}

export async function runCases(scope, blockRef, { caseIds, mode } = {}) {
  const ctx = await load(scope);
  requireGraph(ctx);
  const block = findBlock(ctx.graph, blockRef);
  if (!block) throw new Error(`Unknown block "${blockRef}"`);
  const cases = (ctx.st.tests[block.id] || []).filter((c) => !caseIds || caseIds.includes(c.id));
  ctx.st.runs[block.id] = ctx.st.runs[block.id] || {};
  for (const c of cases) ctx.st.runs[block.id][c.id] = await execCase(ctx, block, c, mode);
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
  outer: for (const b of ctx.graph.blocks) {
    ctx.st.runs[b.id] = ctx.st.runs[b.id] || {};
    for (const c of ctx.st.tests[b.id] || []) {
      if (Date.now() - started > MAX_RUN_MS) break outer;
      ctx.st.runs[b.id][c.id] = await execCase(ctx, b, c, mode);
      ran++;
    }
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
  const run = await runBlock(ctx.engine, block.id, { args, mode, mocks });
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
    ctx.st.runs[block.id][id] = { ...evaluation, run: slim, at: Date.now(), mode };
  }
  await saveState(scope, ctx.st);
  const touched = [block.id, ...(run.calls || []).filter((c) => String(c.target).includes('::')).map((c) => c.target)];
  return { blockId: block.id, injection: entry, tests: ctx.st.tests[block.id], runs: ctx.st.runs[block.id] || {}, touched: [...new Set(touched)] };
}

export function summarize(graph, st) {
  const blocks = graph.blocks.map((b) => {
    const cases = st.tests[b.id] || [];
    const runs = st.runs[b.id] || {};
    const failed = cases.filter((c) => runs[c.id] && runs[c.id].status !== 'passed');
    const passed = cases.filter((c) => runs[c.id] && runs[c.id].status === 'passed');
    return {
      name: b.name,
      kind: b.kind,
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
  const lines = s.blocks.map((b) => `${b.failed ? '❌' : b.passed ? '✅' : '⚪'} ${b.name} (${b.kind}, ${b.file}): ${b.passed}/${b.tests} passed${b.failed ? `, ${b.failed} failed` : ''}`);
  const failures = s.blocks.flatMap((b) => b.failures.slice(0, 3).map((f) => `${b.name}: ${f.test} → ${f.problem}${f.requirement ? ` [requirement: ${f.requirement}]` : ''}`));
  const doc = {
    version: 1,
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: `ContextFlow block test report: ${s.repo}` }] },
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

// Forge actions. They are exposed to Rovo agents (rovo:agent) and as MCP tools (rovo:mcp).
import { ingest, generate, runCases, inject, getSummary, syncReport, getState, findBlock } from './lib/service.js';
import { engineInfo } from './lib/service.js';

const scopeOf = (payload) => payload?.context?.jira?.issueKey || 'global';

async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
}

export function ingestRepo(payload) {
  return guard(async () => {
    const state = await ingest(scopeOf(payload), { repoUrl: payload.repoUrl, branch: payload.branch, demo: payload.useDemo === true || !payload.repoUrl }, payload?.context?.jira?.issueKey);
    return {
      repo: state.graph.meta.name,
      blocks: state.graph.blocks.map((b) => ({ name: b.name, kind: b.kind, file: b.file, calls: b.calls.map((id) => id.split('::').pop()), testCases: (state.tests[b.id] || []).length })),
      requirements: state.graph.requirements,
      note: 'Blocks are on the ContextFlow canvas. Use generate-block-tests and run-block-tests next.'
    };
  });
}

export function generateBlockTests(payload) {
  return guard(async () => {
    const r = await generate(scopeOf(payload), payload.block, { useLLM: true });
    return { block: payload.block, engine: r.engine, warning: r.warning, tests: r.tests.map((t) => ({ id: t.id, title: t.title, category: t.category, expect: t.expect.type, mode: t.mode, requirement: t.requirement || null })) };
  });
}

export function runBlockTests(payload) {
  return guard(async () => {
    const scope = scopeOf(payload);
    if (payload.injectArgsJson) {
      let args;
      try {
        args = JSON.parse(payload.injectArgsJson);
      } catch (e) {
        return { error: 'injectArgsJson must be a JSON array of positional arguments, e.g. [{"amount":-5}]' };
      }
      const r = await inject(scope, payload.block, { args, mode: payload.mode === 'integrated' ? 'integrated' : 'isolated', expectType: 'handles' });
      return { block: payload.block, injected: true, outcome: r.injection.run.outcome, value: r.injection.run.value, error: r.injection.run.error || null, response: r.injection.run.res, downstreamCalls: r.injection.run.calls.map((c) => `${c.target}${c.stub ? ' (mocked)' : ''}`) };
    }
    const mode = payload.mode === 'integrated' || payload.mode === 'isolated' ? payload.mode : undefined;
    const r = await runCases(scope, payload.block, { mode });
    const state = await getState(scope);
    const block = findBlock(state.graph, payload.block);
    const cases = state.tests[block.id] || [];
    const results = cases.map((c) => ({ test: c.title, category: c.category, requirement: c.requirement || null, status: r.runs[c.id]?.status, detail: r.runs[c.id]?.message }));
    return { block: block.name, passed: results.filter((x) => x.status === 'passed').length, failed: results.filter((x) => x.status !== 'passed').length, results };
  });
}

export function canvasSummary(payload) {
  return guard(async () => ({ ...(await getSummary(scopeOf(payload))), engine: engineInfo() }));
}

export function syncTestReport(payload) {
  return guard(async () => {
    const r = await syncReport(scopeOf(payload), payload?.context?.jira?.issueKey);
    return { postedToJira: r.posted, totals: r.summary.totals, requirementsWithoutTests: r.summary.requirementsWithoutTests };
  });
}

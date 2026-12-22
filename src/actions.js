// Forge actions. They are exposed to Rovo agents (rovo:agent) and as MCP tools (rovo:mcp).
import { ingest, generate, runCases, inject, getSummary, syncReport, getState, findBlock, aiInject } from './lib/service.js';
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
    const useDemo = payload.useDemo === true || !payload.repoUrl;
    const demo = useDemo ? (String(payload.demoLanguage || '').toLowerCase().startsWith('py') ? 'python' : true) : false;
    const state = await ingest(scopeOf(payload), { repoUrl: payload.repoUrl, branch: payload.branch, demo }, payload?.context?.jira?.issueKey);
    return {
      repo: state.graph.meta.name,
      languages: state.graph.stats.languages,
      blocks: state.graph.blocks.map((b) => ({ name: b.name, language: b.lang, execution: b.execution, kind: b.kind, file: b.file, calls: b.calls.map((id) => id.split('::').pop()), testCases: (state.tests[b.id] || []).length })),
      requirements: state.graph.requirements,
      note: 'Blocks are on the Flow-init canvas. Use generate-block-tests and run-block-tests next.'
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
      return { block: payload.block, injected: true, simulated: !!r.injection.run.simulated, outcome: r.injection.run.outcome, value: r.injection.run.value, error: r.injection.run.error || null, response: r.injection.run.res, downstreamCalls: r.injection.run.calls.map((c) => `${c.target}${c.stub ? ' (mocked)' : ''}`) };
    }
    const mode = payload.mode === 'integrated' || payload.mode === 'isolated' ? payload.mode : undefined;
    const r = await runCases(scope, payload.block, { mode });
    const state = await getState(scope);
    const block = findBlock(state.graph, payload.block);
    const cases = state.tests[block.id] || [];
    const results = cases.map((c) => ({ test: c.title, category: c.category, requirement: c.requirement || null, status: r.runs[c.id]?.status, simulated: !!r.runs[c.id]?.simulated, detail: r.runs[c.id]?.message }));
    return {
      block: block.name,
      language: block.lang,
      execution: block.execution,
      passed: results.filter((x) => x.status === 'passed').length,
      failed: results.filter((x) => x.status === 'failed').length,
      couldNotRun: results.filter((x) => x.status === 'error').length,
      results
    };
  });
}

export function injectBetweenBlocks(payload) {
  return guard(async () => {
    const scope = scopeOf(payload);
    const state = await getState(scope);
    if (!state.graph) return { error: 'No repository has been mapped yet. Use ingest-repo-to-blocks first.' };
    const to = findBlock(state.graph, payload.toBlock);
    if (!to) return { error: `Unknown block "${payload.toBlock}"` };
    const from = payload.fromBlock ? findBlock(state.graph, payload.fromBlock) : null;
    if (payload.fromBlock && !from) return { error: `Unknown block "${payload.fromBlock}"` };
    const id = `ai-rovo-${(from ? from.name + '-' : '') + to.name}`.replace(/[^\w-]/g, '-').slice(0, 60);
    const r = await aiInject(scope, { id, fromId: from?.id, toId: to.id, instruction: payload.instruction || '', count: 3, mode: payload.mode === 'integrated' ? 'integrated' : 'isolated' });
    const cases = r.tests.filter((c) => c.aiNode === id);
    return {
      between: from ? `${from.name} -> ${to.name}` : to.name,
      upstreamData: r.node.result.upstream ? { relation: r.node.result.upstream.relation, sample: r.node.result.upstream.sample } : null,
      generator: r.engine,
      warning: r.warning,
      analysis: r.node.result.analysis ? { summary: r.node.result.analysis.summary, suggestedFixes: r.node.result.analysis.fixes } : null,
      results: cases.map((c) => {
        const run = r.runs[c.id];
        const out = run?.run;
        return {
          test: c.title,
          input: c.args,
          output: out ? (out.outcome === 'threw' ? { threw: out.error } : out.res || out.value) : null,
          check: run?.status,
          verdict: run?.analysis?.verdict || null,
          why: run?.analysis?.explanation || run?.message,
          simulated: !!run?.simulated
        };
      })
    };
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

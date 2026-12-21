import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ReactFlow, Background, Controls, MarkerType } from '@xyflow/react';
import BlockNode from './BlockNode.jsx';
import Drawer from './Drawer.jsx';
import { call, getContext } from './api.js';
import { layout } from './layout.js';
import { LANG, blockStats, short, touchedFromRun } from './utils.js';

const nodeTypes = { block: BlockNode };

export default function App() {
  const [ctx, setCtx] = useState(null);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState('overview');
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [touched, setTouched] = useState([]);
  const [prefill, setPrefill] = useState(null);
  const [prefillKey, setPrefillKey] = useState(0);
  const [showReqs, setShowReqs] = useState(true);
  const [showAbout, setShowAbout] = useState(false);

  const work = useCallback(async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const c = await getContext();
      setCtx(c);
      try {
        setState(await call('getState'));
      } catch (e) {
        setError(e.message);
      }
    })();
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  const graph = state?.graph;
  const tests = state?.tests || {};
  const runs = state?.runs || {};

  const positions = useMemo(() => (graph ? layout(graph.blocks, graph.edges) : {}), [graph]);

  const nodes = useMemo(
    () =>
      graph
        ? graph.blocks.map((b) => ({
            id: b.id,
            type: 'block',
            position: positions[b.id] || { x: 0, y: 0 },
            data: { block: b, stats: blockStats(tests[b.id], runs[b.id]), touched: touched.includes(b.id), selected: selected === b.id }
          }))
        : [],
    [graph, positions, tests, runs, touched, selected]
  );

  const edges = useMemo(
    () =>
      graph
        ? graph.edges.map((e) => {
            const hot = touched.includes(e.from) && touched.includes(e.to);
            return {
              id: e.id,
              source: e.from,
              target: e.to,
              animated: hot,
              markerEnd: { type: MarkerType.ArrowClosed, color: hot ? '#0C66E4' : '#8590A2' },
              style: { stroke: hot ? '#0C66E4' : '#8590A2', strokeWidth: hot ? 2.5 : 1.5 }
            };
          })
        : [],
    [graph, touched]
  );

  const totals = useMemo(() => {
    const t = { tests: 0, passed: 0, failed: 0, errors: 0 };
    if (!graph) return t;
    for (const b of graph.blocks) {
      const s = blockStats(tests[b.id], runs[b.id]);
      t.tests += s.total;
      t.passed += s.passed;
      t.failed += s.failed;
      t.errors += s.errors;
    }
    return t;
  }, [graph, tests, runs]);

  const reqStatus = useMemo(() => {
    if (!graph) return [];
    const all = graph.blocks.flatMap((b) => (tests[b.id] || []).map((c) => ({ c, r: (runs[b.id] || {})[c.id], b })));
    return graph.requirements.map((req) => {
      // only rule-based or AI cases prove a requirement; cases tagged by field-name overlap do not
      const related = all.filter((x) => x.c.requirement === req.text && (x.c.category === 'business_rule' || x.c.source === 'llm'));
      const failed = related.filter((x) => x.r && x.r.status === 'failed');
      const passed = related.filter((x) => x.r && x.r.status === 'passed');
      let tone = 'none';
      if (!related.length) tone = 'none';
      else if (failed.length) tone = 'bad';
      else if (passed.length === related.length) tone = 'good';
      else tone = 'idle';
      return { ...req, tone, count: related.length, failed: failed.length, blockId: (failed[0] || related[0])?.b.id || req.blockIds[0] };
    });
  }, [graph, tests, runs]);

  const block = graph && selected ? graph.blocks.find((b) => b.id === selected) : null;

  const openBlock = (id, nextTab = 'overview') => {
    setSelected(id);
    setTab(nextTab);
  };

  // demo: false (use repoUrl), true (JavaScript demo) or 'python'
  const ingest = (demo) =>
    work('ingest', async () => {
      const s = await call('ingest', { repoUrl: demo ? '' : repoUrl, branch, demo });
      setState(s);
      setSelected(null);
      setTouched([]);
      setToast(`Mapped ${s.graph.meta.name}: ${s.graph.blocks.length} blocks, ${Object.values(s.tests).flat().length} test cases generated.`);
    });

  const runAll = () =>
    work('runAll', async () => {
      const r = await call('runAll', {});
      setState((s) => ({ ...s, runs: r.runs }));
      setToast(r.partial ? `Ran ${r.ran} of ${r.total} cases before the time limit. Run again to continue.` : `Ran ${r.ran} test cases.`);
    });

  const generate = () =>
    work(`gen:${block.id}`, async () => {
      const r = await call('generateTests', { blockId: block.id });
      setState((s) => ({ ...s, tests: { ...s.tests, [block.id]: r.tests }, runs: { ...s.runs, [block.id]: {} } }));
      setToast(r.warning || `Generated ${r.tests.length} test cases with ${r.engine}.`);
    });

  const runBlock = (c) =>
    work(`run:${block.id}`, async () => {
      const r = await call('runTests', { blockId: block.id, caseIds: c ? [c.id] : undefined });
      setState((s) => ({ ...s, runs: { ...s.runs, [block.id]: { ...(s.runs[block.id] || {}), ...r.runs } } }));
      if (c && r.runs[c.id]) setTouched(touchedFromRun(block.id, r.runs[c.id].run));
    });

  const inject = (payload) =>
    work(`inject:${block.id}`, async () => {
      const r = await call('inject', { blockId: block.id, ...payload });
      setState((s) => ({
        ...s,
        tests: { ...s.tests, [block.id]: r.tests },
        runs: { ...s.runs, [block.id]: r.runs },
        injections: { ...s.injections, [block.id]: r.injection }
      }));
      setTouched(r.touched);
    });

  const useCase = (c) => {
    setPrefill({ args: c.args, mocks: c.mocks, mode: c.mode, expect: c.expect, note: `Loaded from “${c.title}”.` });
    setPrefillKey((k) => k + 1);
    setTab('inject');
  };

  const onEdgeClick = (_, edge) => {
    const from = state.injections?.[edge.source];
    const seen = from?.run?.calls?.find((c) => c.target === edge.target);
    setPrefill(seen ? { args: seen.args, mode: 'isolated', note: `Arguments ${short(edge.source)} last sent to ${short(edge.target)}.` } : { note: `Injecting directly into ${short(edge.target)}, the block this arrow points to.` });
    setPrefillKey((k) => k + 1);
    openBlock(edge.target, 'inject');
  };

  const sync = () =>
    work('sync', async () => {
      const r = await call('syncReport');
      setToast(r.posted ? 'Report posted as a comment on this issue.' : 'Open the canvas from a Jira issue to post a report.');
    });

  const hasIssue = !!ctx?.issueKey;

  return (
    <div className="cf-root">
      <header className="cf-bar">
        <div className="cf-brand">
          <span className="cf-logo">◈</span> ContextFlow
          {ctx?.issueKey && <span className="cf-issue">{ctx.issueKey}</span>}
        </div>
        <input className="cf-input grow" placeholder="https://github.com/owner/repo (JS, TS, Python, Go, Java, C#, Ruby, PHP, Rust…)" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && repoUrl && ingest(false)} />
        <input className="cf-input branch" placeholder="branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <button className="btn btn-primary" disabled={!!busy || !repoUrl} onClick={() => ingest(false)}>
          {busy === 'ingest' ? 'Mapping…' : 'Map repo'}
        </button>
        <button className="btn" disabled={!!busy} onClick={() => ingest(true)} title="Built-in checkout service in JavaScript (real sandbox runs)">
          Demo: JS
        </button>
        <button className="btn" disabled={!!busy} onClick={() => ingest('python')} title="Same checkout service in Python / Flask (LLM-simulated runs)">
          Demo: Python
        </button>
        {graph && (
          <>
            <button className="btn" disabled={!!busy} onClick={runAll}>
              {busy === 'runAll' ? 'Running…' : `Run all tests`}
            </button>
            <button className="btn" disabled={!!busy || !hasIssue} onClick={sync} title={hasIssue ? 'Post results as an issue comment' : 'Available when opened from a Jira issue'}>
              Post to Jira
            </button>
          </>
        )}
        <button className="btn btn-icon" onClick={() => setShowAbout(true)} aria-label="About ContextFlow" title="About">
          ⓘ
        </button>
      </header>

      {showAbout && (
        <div className="cf-modal-bg" onClick={() => setShowAbout(false)}>
          <div className="cf-modal" role="dialog" aria-label="About ContextFlow" onClick={(e) => e.stopPropagation()}>
            <div className="cf-drawer-head">
              <h3>About ContextFlow</h3>
              <button className="btn btn-icon" onClick={() => setShowAbout(false)} aria-label="Close">
                ✕
              </button>
            </div>
            <p>
              ContextFlow turns a GitHub repository into a workflow of connected blocks, one per function. You can generate test cases for any block, inject your own payload
              between blocks, and see what reaches the blocks downstream. Results are tied to the requirements in the Jira issue.
            </p>
            <div className="label">How blocks run</div>
            <ul className="cf-list">
              <li>JavaScript and TypeScript run for real in an isolated sandbox.</li>
              <li>Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust and other languages are mapped from source and their runs are simulated by an LLM. These results are marked “simulated”.</li>
            </ul>
            <div className="label">LLMs used</div>
            <p>
              Due to constrained funds, this project uses free-tier LLMs: <b>Groq</b> as the primary model and <b>Google Gemini</b> as the fallback when Groq is rate-limited or
              unavailable. Free tiers have low daily limits, so large repositories may hit them. Without any key, test generation falls back to static analysis.
            </p>
            <p className="muted">Current generator: {state?.engine?.label || 'loading…'}</p>
          </div>
        </div>
      )}

      {graph && (
        <div className="cf-sub">
          <span>
            <b>{graph.meta.name}</b> · {graph.meta.branch} · {graph.blocks.length} blocks · {graph.edges.length} links
            {graph.stats?.languages && ` · ${Object.keys(graph.stats.languages).map((l) => LANG[l] || l).join(', ')}`}
          </span>
          <span className="cf-totals">
            <span className="t-good">{totals.passed} passed</span>
            <span className="t-bad">{totals.failed} failed</span>
            {totals.errors > 0 && <span className="t-warn">{totals.errors} could not run</span>}
            <span className="t-idle">{totals.tests - totals.passed - totals.failed - totals.errors} not run</span>
          </span>
          <span className="muted">Generator: {state.engine.label}</span>
        </div>
      )}

      {error && (
        <div className="cf-error" role="alert">
          {error} <button className="btn btn-sm" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {toast && <div className="cf-toast">{toast}</div>}

      <main className="cf-main">
        {!graph ? (
          <div className="cf-empty">
            <h2>See your repository as a workflow you can test</h2>
            <p>
              ContextFlow reads a GitHub repo, turns its functions into connected blocks and generates test cases for each one. You can then inject any payload into
              any block and watch it flow through the blocks that follow.
            </p>
            <div className="row-center">
              <button className="btn btn-primary btn-lg" disabled={!!busy} onClick={() => ingest(true)}>
                {busy === 'ingest' ? 'Mapping…' : 'Demo checkout service (JavaScript)'}
              </button>
              <button className="btn btn-lg" disabled={!!busy} onClick={() => ingest('python')}>
                Same service in Python
              </button>
            </div>
            <p className="muted">
              The demos need no GitHub access. Or paste any public repository URL above. JavaScript and TypeScript run in a real sandbox; other languages are simulated by a
              free-tier LLM (Groq, with Gemini as fallback).
            </p>
            {!state && !error && <p className="muted">Loading…</p>}
          </div>
        ) : (
          <>
            <div className="cf-canvas">
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={{ padding: 0.2 }}
                nodesDraggable
                nodesConnectable={false}
                minZoom={0.3}
                onNodeClick={(_, n) => {
                  if (selected !== n.id) {
                    setPrefill(null);
                    setPrefillKey((k) => k + 1);
                  }
                  openBlock(n.id, selected === n.id ? tab : 'overview');
                }}
                onEdgeClick={onEdgeClick}
                onPaneClick={() => setSelected(null)}
              >
                <Background gap={22} color="#DFE1E6" />
                <Controls showInteractive={false} />
              </ReactFlow>
              <div className="cf-legend">Click a block to inspect it. Click an arrow to inject a payload into the block it points to.</div>
              {reqStatus.length > 0 && (
                <div className="cf-reqs">
                  <button className="cf-reqs-head" onClick={() => setShowReqs(!showReqs)}>
                    Requirements {showReqs ? '▾' : '▸'}
                  </button>
                  {showReqs &&
                    reqStatus.map((r) => (
                      <div key={r.text} className="cf-req-row" onClick={() => r.blockId && openBlock(r.blockId, 'tests')}>
                        <span className={`cf-dot dot-${r.tone === 'good' ? 'passed' : r.tone === 'bad' ? 'failed' : 'idle'}`} />
                        <div>
                          <div>{r.text}</div>
                          <div className="muted">
                            {r.tone === 'none' ? 'No test checks this rule yet. Generate with an LLM or inject a case.' : r.tone === 'bad' ? `${r.failed} of ${r.count} tests failing` : r.tone === 'good' ? `${r.count} tests passing` : `${r.count} tests, not run`}
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </div>
            {block && (
              <Drawer
                block={block}
                tests={tests[block.id] || []}
                runs={runs[block.id] || {}}
                injection={state.injections?.[block.id]}
                engine={state.engine}
                busy={busy}
                tab={tab}
                setTab={setTab}
                prefill={prefill}
                prefillKey={prefillKey}
                onClose={() => setSelected(null)}
                onGenerate={generate}
                onRun={runBlock}
                onInject={inject}
                onUse={useCase}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

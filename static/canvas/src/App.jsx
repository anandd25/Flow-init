import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, Background, Controls, MiniMap, MarkerType, useNodesState } from '@xyflow/react';
import BlockNode from './BlockNode.jsx';
import FileNode from './FileNode.jsx';
import { AiInNode, AiOutNode } from './AiNode.jsx';
import Drawer from './Drawer.jsx';
import AiDrawer from './AiDrawer.jsx';
import { call, getContext } from './api.js';
import { layoutByFile, NODE_W, FILE_W } from './layout.js';
import { LANG, blockStats, short, touchedFromRun } from './utils.js';

const nodeTypes = { block: BlockNode, file: FileNode, ai: AiInNode, aiout: AiOutNode };
// One AI test = an input node `ai-x` (left of the node under test) and an analyser node `ai-x--out` (right of it).
const isAi = (id) => String(id || '').startsWith('ai-');
const isOut = (id) => String(id || '').endsWith('--out');
const baseAi = (id) => String(id || '').replace(/--out$/, '');
const isFile = (id) => String(id || '').startsWith('file:');
const newAiId = () => `ai-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const AI_W = 230;
const EMPTY = Object.freeze({}); // stable fallback so memoised values don't change on every render
const PURPLE = '#6E5DC6';

function aiStats(ai, runs) {
  const ids = ai.result?.caseIds || [];
  const r = runs[ai.toId] || {};
  const s = { total: 0, passed: 0, failed: 0, errors: 0 };
  for (const id of ids) {
    if (!r[id]) continue;
    s.total++;
    if (r[id].status === 'passed') s.passed++;
    else if (r[id].status === 'failed') s.failed++;
    else s.errors++;
  }
  return s;
}

export default function App() {
  const [ctx, setCtx] = useState(null);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(null);
  const [aiBusy, setAiBusy] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState('overview');
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [touched, setTouched] = useState([]);
  const [prefill, setPrefill] = useState(null);
  const [prefillKey, setPrefillKey] = useState(0);
  const [hiddenFiles, setHiddenFiles] = useState(() => new Set());
  const [sidebar, setSidebar] = useState(true);
  const [showAbout, setShowAbout] = useState(false);
  const rfRef = useRef(null);
  const canvasRef = useRef(null);

  // Every state-changing call goes through one queue, so two saves never overwrite each other.
  const queue = useRef(Promise.resolve());
  const callQ = useCallback((name, payload) => {
    const p = queue.current.then(() => call(name, payload));
    queue.current = p.catch(() => {});
    return p;
  }, []);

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
      setCtx(await getContext());
      try {
        setState(await call('getState'));
      } catch (e) {
        setError(e.message);
      }
    })();
  }, []);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const graph = state?.graph;
  const tests = state?.tests || EMPTY;
  const runs = state?.runs || EMPTY;
  const aiNodes = state?.aiNodes || EMPTY;
  const aiRef = useRef(aiNodes);
  aiRef.current = aiNodes;

  const layout = useMemo(() => (graph ? layoutByFile(graph.blocks, graph.edges) : null), [graph]);
  const fileOf = useMemo(() => new Map((graph?.blocks || []).map((b) => [b.id, b.file])), [graph]);
  const hiddenId = useCallback((id) => (isAi(id) ? false : hiddenFiles.has(fileOf.get(id))), [hiddenFiles, fileOf]);
  const blockName = useCallback((id) => graph?.blocks.find((b) => b.id === id)?.name, [graph]);

  // ---------------------------------------------------------------- AI nodes
  const updateAi = useCallback(
    (id, patch) => {
      const cur = aiRef.current[id];
      if (!cur) return;
      const next = { ...cur, ...patch };
      setState((s) => ({ ...s, aiNodes: { ...s.aiNodes, [id]: next } }));
      callQ('saveAiNode', { node: next }).catch((e) => setError(e.message));
    },
    [callQ]
  );

  const addAi = useCallback(
    (partial) => {
      const node = { id: newAiId(), count: 3, mode: 'isolated', instruction: '', fromId: null, toId: null, x: 0, y: 0, ...partial };
      setState((s) => ({ ...s, aiNodes: { ...(s.aiNodes || {}), [node.id]: node } }));
      setSelected(node.id);
      callQ('saveAiNode', { node }).catch((e) => setError(e.message));
      return node;
    },
    [callQ]
  );

  const runAi = useCallback(
    (id, opts = {}) => {
      const a = aiRef.current[id];
      if (!a?.toId) {
        setToast('Connect the AI node to a target block first: drag from its right handle onto a block.');
        return;
      }
      setAiBusy(id);
      setError(null);
      const instruction = opts.instruction ?? a.instruction ?? '';
      const description = opts.description ?? a.description ?? '';
      callQ('aiInject', { id, fromId: a.fromId, toId: a.toId, instruction, description, count: a.count || 3, mode: a.mode || 'isolated', cases: opts.cases })
        .then((r) => {
          setState((s) => ({
            ...s,
            aiNodes: { ...s.aiNodes, [id]: { ...s.aiNodes[id], ...r.node, x: s.aiNodes[id]?.x, y: s.aiNodes[id]?.y } },
            tests: { ...s.tests, [r.blockId]: r.tests },
            runs: { ...s.runs, [r.blockId]: r.runs }
          }));
          setTouched(r.touched);
          const cs = r.tests.filter((c) => c.aiNode === id);
          const pass = cs.filter((c) => r.runs[c.id]?.status === 'passed').length;
          const an = r.node.result?.analysis;
          const verdict = an ? (an.bugs ? `${an.bugs} bug${an.bugs > 1 ? 's' : ''} found` : 'no bugs found') : `${pass} of ${cs.length} checks passed`;
          setToast(`${r.warning ? r.warning + ' ' : ''}Injected ${cs.length} input${cs.length === 1 ? '' : 's'} into ${short(r.blockId)} and analysed the output: ${verdict}.`);
        })
        .catch((e) => setError(e.message))
        .finally(() => setAiBusy(null));
    },
    [callQ]
  );
  const runAiRef = useRef(runAi);
  runAiRef.current = runAi;
  const onAiRun = useCallback((id) => runAiRef.current(id), []);

  const deleteAi = (id) => {
    setState((s) => {
      const next = { ...s.aiNodes };
      delete next[id];
      return { ...s, aiNodes: next };
    });
    if (selected === id) setSelected(null);
    callQ('deleteAiNode', { id }).catch((e) => setError(e.message));
  };

  // ---------------------------------------------------------------- nodes and edges
  const built = useMemo(() => {
    if (!graph || !layout) return [];
    const out = [];
    for (const g of layout.groups) {
      out.push({ id: g.id, type: 'file', position: { x: g.x, y: g.y }, style: { width: g.w, height: g.h }, data: { file: g.file, count: g.count, lang: g.lang }, dragHandle: '.cf-file-head', selectable: false, connectable: false, deletable: false, hidden: hiddenFiles.has(g.file) });
    }
    for (const b of graph.blocks) {
      out.push({
        id: b.id,
        type: 'block',
        parentId: `file:${b.file}`,
        extent: 'parent',
        position: layout.child[b.id],
        deletable: false,
        hidden: hiddenFiles.has(b.file),
        data: { block: b, stats: blockStats(tests[b.id], runs[b.id]), touched: touched.includes(b.id), selected: selected === b.id }
      });
    }
    for (const a of Object.values(aiNodes)) {
      const stats = aiStats(a, runs);
      const common = { node: a, fromName: blockName(a.fromId), toName: blockName(a.toId), stats, busy: aiBusy === a.id, selected: selected === a.id };
      out.push({ id: a.id, type: 'ai', position: { x: a.x ?? 0, y: a.y ?? 0 }, zIndex: 20, deletable: false, data: { ...common, count: a.result?.caseIds?.length || 0, onRun: onAiRun } });
      if (a.toId) {
        // default spot for the analyser: right of the tested node's file card
        let ox = a.ox;
        let oy = a.oy;
        if (ox === undefined && layout.child[a.toId]) {
          const g = layout.groups.find((x) => x.id === `file:${fileOf.get(a.toId)}`);
          ox = g.x + FILE_W + 35;
          oy = g.y + layout.child[a.toId].y;
        }
        out.push({ id: `${a.id}--out`, type: 'aiout', position: { x: ox ?? (a.x ?? 0) + 560, y: oy ?? a.y ?? 0 }, zIndex: 20, deletable: false, connectable: true, data: common });
      }
    }
    return out;
  }, [graph, layout, fileOf, tests, runs, touched, selected, aiNodes, aiBusy, hiddenFiles, blockName, onAiRun]);

  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  useEffect(() => {
    setNodes((prev) => {
      if (!built.length && !prev.length) return prev;
      const byId = new Map(prev.map((n) => [n.id, n]));
      return built.map((n) => {
        const p = byId.get(n.id);
        return p ? { ...p, ...n, position: p.position } : n;
      });
    });
  }, [built, setNodes]);

  const absPos = (id) => {
    const n = nodes.find((x) => x.id === id);
    if (!n) return null;
    if (!n.parentId) return n.position;
    const p = nodes.find((x) => x.id === n.parentId);
    return p ? { x: p.position.x + n.position.x, y: p.position.y + n.position.y } : n.position;
  };

  const edges = useMemo(() => {
    if (!graph) return [];
    const out = graph.edges.map((e) => {
      const hot = touched.includes(e.from) && touched.includes(e.to);
      return {
        id: e.id,
        source: e.from,
        target: e.to,
        zIndex: 2,
        animated: hot,
        hidden: hiddenId(e.from) || hiddenId(e.to),
        interactionWidth: 18,
        markerEnd: { type: MarkerType.ArrowClosed, color: hot ? '#0C66E4' : '#A5ADBA' },
        style: { stroke: hot ? '#0C66E4' : '#A5ADBA', strokeWidth: hot ? 2.5 : 1.5 }
      };
    });
    for (const a of Object.values(aiNodes)) {
      const style = { stroke: PURPLE, strokeWidth: 2, strokeDasharray: '6 4' };
      const marker = { type: MarkerType.ArrowClosed, color: PURPLE };
      if (a.fromId) out.push({ id: `aiin:${a.id}`, source: a.fromId, target: a.id, zIndex: 21, hidden: hiddenId(a.fromId), style: { ...style, opacity: 0.55 }, markerEnd: marker, label: 'sample data', labelStyle: { fontSize: 10, fill: PURPLE }, labelBgStyle: { fill: '#F3F0FF' } });
      if (a.toId) {
        const hid = hiddenId(a.toId);
        out.push({ id: `aiout:${a.id}`, source: a.id, target: a.toId, zIndex: 21, animated: aiBusy === a.id, hidden: hid, style, markerEnd: marker, label: 'input', labelStyle: { fontSize: 10, fill: PURPLE }, labelBgStyle: { fill: '#F3F0FF' } });
        out.push({ id: `aiana:${a.id}`, source: a.toId, target: `${a.id}--out`, zIndex: 21, animated: aiBusy === a.id, hidden: hid, style, markerEnd: marker, label: 'output', labelStyle: { fontSize: 10, fill: PURPLE }, labelBgStyle: { fill: '#F3F0FF' } });
      }
    }
    return out;
  }, [graph, touched, aiNodes, aiBusy, hiddenId]);

  // ---------------------------------------------------------------- summaries
  const totals = useMemo(() => {
    const t = { tests: 0, passed: 0, failed: 0, errors: 0 };
    for (const b of graph?.blocks || []) {
      const s = blockStats(tests[b.id], runs[b.id]);
      t.tests += s.total;
      t.passed += s.passed;
      t.failed += s.failed;
      t.errors += s.errors;
    }
    return t;
  }, [graph, tests, runs]);

  const fileList = useMemo(() => {
    if (!layout) return [];
    return layout.groups.map((g) => {
      const bs = graph.blocks.filter((b) => b.file === g.file);
      const failed = bs.reduce((s, b) => s + blockStats(tests[b.id], runs[b.id]).failed, 0);
      const passed = bs.reduce((s, b) => s + blockStats(tests[b.id], runs[b.id]).passed, 0);
      return { ...g, failed, passed };
    });
  }, [layout, graph, tests, runs]);

  const reqStatus = useMemo(() => {
    if (!graph) return [];
    const all = graph.blocks.flatMap((b) => (tests[b.id] || []).map((c) => ({ c, r: (runs[b.id] || {})[c.id], b })));
    return graph.requirements.map((req) => {
      // only rule-based or AI cases prove a requirement; cases tagged by field-name overlap do not
      const related = all.filter((x) => x.c.requirement === req.text && (x.c.category === 'business_rule' || x.c.source === 'llm'));
      const failed = related.filter((x) => x.r && x.r.status === 'failed');
      const passed = related.filter((x) => x.r && x.r.status === 'passed');
      let tone = 'none';
      if (related.length) tone = failed.length ? 'bad' : passed.length === related.length ? 'good' : 'idle';
      return { ...req, tone, count: related.length, failed: failed.length, blockId: (failed[0] || related[0])?.b.id || req.blockIds[0] };
    });
  }, [graph, tests, runs]);

  const block = graph && selected && !isAi(selected) ? graph.blocks.find((b) => b.id === selected) : null;
  const aiSel = selected && isAi(selected) ? aiNodes[selected] : null;

  const openBlock = (id, nextTab = 'overview') => {
    setSelected(id);
    setTab(nextTab);
  };

  // ---------------------------------------------------------------- block actions
  // demo: false (use repoUrl), true (JavaScript demo) or 'python'
  const ingest = (demo) =>
    work('ingest', async () => {
      const s = await callQ('ingest', { repoUrl: demo ? '' : repoUrl, branch, demo });
      setState(s);
      setSelected(null);
      setTouched([]);
      setHiddenFiles(new Set());
      setToast(`Mapped ${s.graph.meta.name}: ${s.graph.blocks.length} functions in ${new Set(s.graph.blocks.map((b) => b.file)).size} files, ${Object.values(s.tests).flat().length} test cases generated.`);
    });

  const runAll = () =>
    work('runAll', async () => {
      const r = await callQ('runAll', {});
      setState((s) => ({ ...s, runs: r.runs }));
      setToast(r.partial ? `Ran ${r.ran} of ${r.total} cases before the time limit. Run again to continue.` : `Ran ${r.ran} test cases.`);
    });

  const generate = () =>
    work(`gen:${block.id}`, async () => {
      const r = await callQ('generateTests', { blockId: block.id });
      setState((s) => ({ ...s, tests: { ...s.tests, [block.id]: r.tests }, runs: { ...s.runs, [block.id]: {} } }));
      setToast(r.warning || `Generated ${r.tests.length} test cases with ${r.engine}.`);
    });

  const runBlock = (c) =>
    work(`run:${block.id}`, async () => {
      const r = await callQ('runTests', { blockId: block.id, caseIds: c ? [c.id] : undefined });
      setState((s) => ({ ...s, runs: { ...s.runs, [block.id]: { ...(s.runs[block.id] || {}), ...r.runs } } }));
      if (c && r.runs[c.id]) setTouched(touchedFromRun(block.id, r.runs[c.id].run));
    });

  const inject = (payload) =>
    work(`inject:${block.id}`, async () => {
      const r = await callQ('inject', { blockId: block.id, ...payload });
      setState((s) => ({ ...s, tests: { ...s.tests, [block.id]: r.tests }, runs: { ...s.runs, [block.id]: r.runs }, injections: { ...s.injections, [block.id]: r.injection } }));
      setTouched(r.touched);
    });

  const useCase = (c) => {
    setPrefill({ args: c.args, mocks: c.mocks, mode: c.mode, expect: c.expect, note: `Loaded from “${c.title}”.` });
    setPrefillKey((k) => k + 1);
    setTab('inject');
  };

  const sync = () =>
    work('sync', async () => {
      const r = await callQ('syncReport');
      setToast(r.posted ? 'Report posted as a comment on this issue.' : 'Open the canvas from a Jira issue to post a report.');
    });

  // ---------------------------------------------------------------- canvas interactions
  const viewCenter = () => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rfRef.current || !rect) return { x: 0, y: 0 };
    const p = rfRef.current.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    return { x: p.x - AI_W / 2, y: p.y - 50 };
  };

  /** Positions for an AI test around node A: input node left of A's file card, analyser right of it. */
  const placeAround = (targetId) => {
    const n = nodes.find((x) => x.id === targetId);
    const card = n ? nodes.find((x) => x.id === n.parentId) : null;
    if (!n || !card) return viewCenter();
    const y = card.position.y + n.position.y;
    return { x: Math.round(card.position.x - AI_W - 35), y: Math.round(y), ox: Math.round(card.position.x + FILE_W + 35), oy: Math.round(y) };
  };

  // AI → A → AI: an input node feeding A and an analyser node reading A's output
  const writeOnly = (id) => graph?.blocks.find((b) => b.id === id)?.testability === 'write';
  const noTestToast = (id) => setToast(`${short(id)} only writes to a database / external system, so it is not tested. Test the function that prepares its data instead.`);

  const addAiTest = (targetId, fromId = null) => {
    if (writeOnly(targetId)) return noTestToast(targetId);
    addAi({ toId: targetId, fromId, ...placeAround(targetId) });
    setToast(`AI test added around ${short(targetId)}: AI input → ${short(targetId)} → AI analyser. Press ▶ Run.`);
  };

  const addAiButton = () => {
    if (block) return addAiTest(block.id);
    addAi(viewCenter());
    setToast('AI input node added. Drag from its right handle onto the node you want to test; the analyser appears on the other side.');
  };

  const onEdgeClick = (_, edge) => {
    const m = edge.id.match(/^ai(?:in|out|ana):(.+)$/);
    if (m) return setSelected(m[1]);
    // clicking a call arrow A→B tests B, using the data A really passes as the sample payload
    addAiTest(edge.target, edge.source);
  };

  const validConn = useCallback(
    (c) =>
      c.source !== c.target &&
      !isOut(c.source) &&
      !isFile(c.source) &&
      !isFile(c.target) &&
      ((isAi(c.target) && !isAi(c.source)) || (isAi(c.source) && !isAi(c.target))),
    []
  );

  const onConnect = ({ source, target }) => {
    if ((isOut(target) && writeOnly(source)) || (isAi(source) && !isAi(target) && writeOnly(target))) return noTestToast(isOut(target) ? source : target);
    if (isOut(target)) {
      // block → analyser: analyse that block's output
      const id = baseAi(target);
      updateAi(id, { toId: source });
      return setToast(`AI test now covers ${short(source)}.`);
    }
    if (isAi(target) && !isAi(source)) {
      if (aiRef.current[target]?.toId === source) return setToast('Pick a caller of the tested node, not the node itself.');
      updateAi(target, { fromId: source });
      return setToast(`AI input will use the real data ${short(source)} passes as its sample payload.`);
    }
    if (isAi(source) && !isAi(target)) {
      if (aiRef.current[source]?.fromId === target) return setToast('Pick a different node than the one used for sample data.');
      const p = placeAround(target);
      updateAi(source, { toId: target, ox: p.ox, oy: p.oy });
      setToast(`AI test now runs ${short(target)}: AI input → ${short(target)} → AI analyser. Press ▶ Run.`);
    }
  };

  const focusFile = (file) => {
    if (hiddenFiles.has(file)) toggleFile(file);
    setTimeout(() => rfRef.current?.fitView({ nodes: [{ id: `file:${file}` }], padding: 0.4, duration: 400 }), 30);
  };
  const toggleFile = (file) =>
    setHiddenFiles((s) => {
      const n = new Set(s);
      if (n.has(file)) n.delete(file);
      else n.add(file);
      return n;
    });

  const hasIssue = !!ctx?.issueKey;
  const aiCount = Object.keys(aiNodes).length;

  return (
    <div className="cf-root">
      <header className="cf-bar">
        <div className="cf-brand">
          <span className="cf-logo">◈</span>
          <span>Flow-init</span>
          {ctx?.issueKey && <span className="cf-issue">{ctx.issueKey}</span>}
        </div>
        <div className="cf-repo">
          <input className="cf-input grow" placeholder="https://github.com/owner/repo  ·  JS, TS, Python, Go, Java, C#, Ruby, PHP, Rust…" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && repoUrl && ingest(false)} />
          <input className="cf-input branch" placeholder="branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
          <button className="btn btn-primary" disabled={!!busy || !repoUrl} onClick={() => ingest(false)}>
            {busy === 'ingest' ? 'Mapping…' : 'Map repo'}
          </button>
        </div>
        <div className="cf-seg" role="group" aria-label="Demos">
          <button className="btn" disabled={!!busy} onClick={() => ingest(true)} title="Built-in checkout service in JavaScript (real sandbox runs)">
            Demo JS
          </button>
          <button className="btn" disabled={!!busy} onClick={() => ingest('python')} title="Same checkout service in Python / Flask (LLM-simulated runs)">
            Demo Python
          </button>
        </div>
        {graph && (
          <div className="cf-actions-bar">
            <button className="btn btn-ai" onClick={addAiButton} title={block ? `Add an AI inject node in front of ${block.name}` : 'Add an AI inject node'}>
              ✦ AI test node
            </button>
            <button className="btn" disabled={!!busy} onClick={runAll}>
              {busy === 'runAll' ? 'Running…' : '▶ Run all'}
            </button>
            <button className="btn" disabled={!!busy || !hasIssue} onClick={sync} title={hasIssue ? 'Post results as an issue comment' : 'Available when opened from a Jira issue'}>
              Post to Jira
            </button>
          </div>
        )}
        <button className="btn btn-icon" onClick={() => setShowAbout(true)} aria-label="About Flow-init" title="About">
          ⓘ
        </button>
      </header>

      {showAbout && (
        <div className="cf-modal-bg" onClick={() => setShowAbout(false)}>
          <div className="cf-modal" role="dialog" aria-label="About Flow-init" onClick={(e) => e.stopPropagation()}>
            <div className="cf-drawer-head">
              <h3>About Flow-init</h3>
              <button className="btn btn-icon" onClick={() => setShowAbout(false)} aria-label="Close">
                ✕
              </button>
            </div>
            <p>
              Flow-init takes the main source files of a GitHub repository, turns every function or method into a node, and groups the nodes by file on a canvas. Arrows show which
              function calls which.
            </p>
            <p>
              Add an <b>AI inject node</b> between two nodes: it captures the real data the first node passes to (or returns for) the second, has the LLM write test inputs in
              the same JSON shape, runs the second node with them and evaluates the results against the Jira requirements.
            </p>
            <div className="label">What gets tested</div>
            <ul className="cf-list">
              <li>
                Functions that <b>return something</b> (a result, a validation outcome, a price, an HTTP response) are shown first and tested: their output can be checked.
              </li>
              <li>
                Functions that <b>only write to a database or external system</b> (for example an insert with no logic of its own) are shown greyed out as “not tested”. Their only
                output is the write itself, and Flow-init never connects to real databases, so there is nothing meaningful to check. Test the functions that prepare their data
                instead. Functions with their own logic that also call a database or API are still tested, with those calls mocked and recorded.
              </li>
            </ul>
            <div className="label">How nodes run</div>
            <ul className="cf-list">
              <li>JavaScript and TypeScript run for real in an isolated sandbox.</li>
              <li>Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust and other languages are simulated by the LLM. These results are marked “simulated”.</li>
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
          <span className="cf-sub-repo">
            <b>{graph.meta.name}</b> <span className="muted">@ {graph.meta.branch}</span>
          </span>
          <span className="cf-stat" title={`${graph.stats?.testability?.value || 0} return a value, ${graph.stats?.testability?.write || 0} only write, ${graph.stats?.testability?.void || 0} return nothing (in the whole repo)`}>
            {graph.blocks.length} functions
            {graph.blocks.some((b) => b.testability === 'write') ? ` · ${graph.blocks.filter((b) => b.testability === 'write').length} write-only` : ''}
          </span>
          <span className="cf-stat">{layout.groups.length} files</span>
          <span className="cf-stat">{graph.edges.length} calls</span>
          {graph.stats?.languages && <span className="cf-stat">{Object.keys(graph.stats.languages).map((l) => LANG[l] || l).join(' · ')}</span>}
          {aiCount > 0 && <span className="cf-stat cf-stat-ai">✦ {aiCount} AI node{aiCount > 1 ? 's' : ''}</span>}
          <span className="cf-totals">
            <span className="t-good">● {totals.passed} passed</span>
            <span className="t-bad">● {totals.failed} failed</span>
            {totals.errors > 0 && <span className="t-warn">● {totals.errors} could not run</span>}
            <span className="t-idle">● {totals.tests - totals.passed - totals.failed - totals.errors} not run</span>
          </span>
          <span className="muted small">LLM: {state.engine.label}</span>
        </div>
      )}

      {error && (
        <div className="cf-error" role="alert">
          <span>⚠ {error}</span>
          <button className="btn btn-sm" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {toast && <div className="cf-toast">{toast}</div>}

      <main className="cf-main">
        {!graph ? (
          <div className="cf-empty">
            <div className="cf-empty-art">◈</div>
            <h2>Turn a repository into a workflow you can test</h2>
            <ol className="cf-steps">
              <li>
                <b>Map</b> a GitHub repo. Every function becomes a node, grouped by file.
              </li>
              <li>
                <b>Add an AI inject node</b> between two nodes. It takes the data the first passes on and writes test JSON for the second.
              </li>
              <li>
                <b>Run &amp; evaluate.</b> See what passes, what breaks, and which Jira requirement it violates.
              </li>
            </ol>
            <div className="row-center">
              <button className="btn btn-primary btn-lg" disabled={!!busy} onClick={() => ingest(true)}>
                {busy === 'ingest' ? 'Mapping…' : 'Try the JavaScript demo'}
              </button>
              <button className="btn btn-lg" disabled={!!busy} onClick={() => ingest('python')}>
                Try the Python demo
              </button>
            </div>
            <p className="muted small">No GitHub access needed for the demos. JS/TS runs in a real sandbox; other languages are simulated by a free-tier LLM (Groq, Gemini fallback).</p>
            {!state && !error && <p className="muted">Loading…</p>}
          </div>
        ) : (
          <>
            {sidebar ? (
              <aside className="cf-side">
                <div className="cf-side-head">
                  <span>Files</span>
                  <span className="cf-side-tools">
                    <button className="btn-text" onClick={() => setHiddenFiles(new Set())}>
                      all
                    </button>
                    <button className="btn-text" onClick={() => setHiddenFiles(new Set(layout.groups.map((g) => g.file)))}>
                      none
                    </button>
                    <button className="btn btn-icon btn-xs" onClick={() => setSidebar(false)} aria-label="Hide sidebar" title="Hide sidebar">
                      ‹
                    </button>
                  </span>
                </div>
                <div className="cf-files">
                  {fileList.map((f) => (
                    <div key={f.file} className={`cf-file-row ${hiddenFiles.has(f.file) ? 'is-off' : ''}`}>
                      <input type="checkbox" checked={!hiddenFiles.has(f.file)} onChange={() => toggleFile(f.file)} aria-label={`Show ${f.file}`} />
                      <button className="cf-file-link" onClick={() => focusFile(f.file)} title={f.file}>
                        <span className="cf-file-row-name">{f.file.split('/').pop()}</span>
                        <span className="cf-file-row-dir">{f.file.split('/').slice(0, -1).join('/')}</span>
                      </button>
                      <span className={`cf-count ${f.failed ? 'bad' : f.passed ? 'good' : ''}`}>{f.count}</span>
                    </div>
                  ))}
                </div>
                {reqStatus.length > 0 && (
                  <>
                    <div className="cf-side-head">
                      <span>Requirements</span>
                    </div>
                    <div className="cf-reqs">
                      {reqStatus.map((r) => (
                        <div key={r.text} className="cf-req-row" onClick={() => r.blockId && openBlock(r.blockId, 'tests')}>
                          <span className={`cf-dot dot-${r.tone === 'good' ? 'passed' : r.tone === 'bad' ? 'failed' : 'idle'}`} />
                          <div>
                            <div>{r.text}</div>
                            <div className="muted small">
                              {r.tone === 'none' ? 'No test checks this yet' : r.tone === 'bad' ? `${r.failed} of ${r.count} tests failing` : r.tone === 'good' ? `${r.count} tests passing` : `${r.count} tests, not run`}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <div className="cf-side-help">
                  <div>
                    <b>Click</b> a node to inspect and test it.
                  </div>
                  <div>
                    <b>✦ Test with AI</b> adds AI input → node → AI analyser.
                  </div>
                  <div>
                    <b>Click an arrow</b> to test its target with the real data the caller passes.
                  </div>
                </div>
              </aside>
            ) : (
              <button className="cf-side-open" onClick={() => setSidebar(true)} aria-label="Show sidebar" title="Show files">
                ›
              </button>
            )}
            <div className="cf-canvas" ref={canvasRef}>
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                onNodesChange={onNodesChange}
                onInit={(rf) => (rfRef.current = rf)}
                fitView
                fitViewOptions={{ padding: 0.15 }}
                minZoom={0.15}
                maxZoom={1.6}
                deleteKeyCode={null}
                isValidConnection={validConn}
                onConnect={onConnect}
                connectionLineStyle={{ stroke: PURPLE, strokeWidth: 2, strokeDasharray: '6 4' }}
                onNodeClick={(_, n) => {
                  if (n.type === 'file') return;
                  if (n.type === 'block' && selected !== n.id) {
                    setPrefill(null);
                    setPrefillKey((k) => k + 1);
                  }
                  if (n.type === 'ai' || n.type === 'aiout') return setSelected(baseAi(n.id));
                  openBlock(n.id, selected === n.id ? tab : 'overview');
                }}
                onNodeDragStop={(_, n) => {
                  if (!isAi(n.id)) return;
                  const p = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
                  if (isOut(n.id)) updateAi(baseAi(n.id), { ox: p.x, oy: p.y });
                  else updateAi(n.id, p);
                }}
                onEdgeClick={onEdgeClick}
                onPaneClick={() => setSelected(null)}
                proOptions={{ hideAttribution: true }}
              >
                <Background gap={20} size={1.2} color="#D5D9E0" />
                <Controls showInteractive={false} position="bottom-right" />
                <MiniMap
                  position="top-right"
                  pannable
                  zoomable
                  nodeStrokeWidth={2}
                  nodeColor={(n) => (n.type === 'file' ? '#EEF1F6' : n.type === 'ai' ? '#B9AEF0' : n.data?.stats?.failed ? '#F87168' : n.data?.stats?.passed ? '#4BCE97' : '#C1C7D0')}
                  maskColor="rgba(240,242,245,0.6)"
                  style={{ width: 150, height: 96 }}
                />
              </ReactFlow>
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
                onAddAi={() => addAiTest(block.id)}
              />
            )}
            {aiSel && (
              <AiDrawer
                key={aiSel.id}
                node={aiSel}
                blocks={graph.blocks}
                cases={(tests[aiSel.toId] || []).filter((c) => c.aiNode === aiSel.id)}
                runs={runs[aiSel.toId] || {}}
                engine={state.engine}
                busy={aiBusy === aiSel.id}
                onChange={(patch) => updateAi(aiSel.id, patch)}
                onRun={(instruction, description) => {
                  if (instruction !== (aiSel.instruction || '') || description !== (aiSel.description || '')) updateAi(aiSel.id, { instruction, description });
                  runAi(aiSel.id, { instruction, description });
                }}
                onRunEdited={(cases) => runAi(aiSel.id, { cases })}
                onDelete={() => deleteAi(aiSel.id)}
                onClose={() => setSelected(null)}
                onOpenBlock={(id) => openBlock(id, 'tests')}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}

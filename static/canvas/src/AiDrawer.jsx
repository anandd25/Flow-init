import React, { useEffect, useState } from 'react';
import { CATEGORY, pretty, short } from './utils.js';

const editable = (cases) => cases.map((c) => ({ title: c.title, args: c.args, expect: c.expect.value === undefined ? { type: c.expect.type } : c.expect }));

export default function AiDrawer({ node, blocks, cases, runs, engine, busy, onChange, onRun, onRunEdited, onDelete, onClose, onOpenBlock }) {
  const from = blocks.find((b) => b.id === node.fromId);
  const to = blocks.find((b) => b.id === node.toId);
  const result = node.result;
  const [instruction, setInstruction] = useState(node.instruction || '');
  const [description, setDescription] = useState(node.description || '');
  const [jsonText, setJsonText] = useState('');
  const [jsonErr, setJsonErr] = useState(null);

  useEffect(() => setInstruction(node.instruction || ''), [node.id]);
  // the AI writes the description on the first run; show it once it arrives
  useEffect(() => setDescription(node.description || ''), [node.id, node.description]);
  useEffect(() => setJsonText(cases.length ? pretty(editable(cases)) : ''), [node.id, result?.at]);

  const relation = from && to ? (from.calls.includes(to.id) ? `the arguments ${from.name} passes to ${to.name}` : `the output of ${from.name}`) : null;
  const sorted = [...blocks].sort((a, b) => a.name.localeCompare(b.name));

  const runEdited = () => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed) || !parsed.length) throw new Error('Expected a non-empty JSON array of cases.');
      if (!parsed.every((c) => c && Array.isArray(c.args))) throw new Error('Every case needs an "args" array (one entry per parameter).');
      setJsonErr(null);
      onRunEdited(parsed);
    } catch (e) {
      setJsonErr(e.message);
    }
  };

  return (
    <aside className="cf-drawer cf-drawer-ai">
      <div className="cf-drawer-head">
        <div>
          <span className="cf-ai-badge">✦ AI test</span>
          <h3>{to ? to.name : 'pick a node to test'}</h3>
          <div className="cf-flow">
            <span className="cf-flow-ai">AI input</span>
            <span className="cf-flow-arrow">→</span>
            <span className="cf-flow-node">{to ? to.name : '?'}</span>
            <span className="cf-flow-arrow">→</span>
            <span className="cf-flow-ai">AI analyser</span>
          </div>
        </div>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="cf-drawer-body">
        <div className="row">
          <label>
            Node under test
            <select value={node.toId || ''} onChange={(e) => onChange({ toId: e.target.value || null })}>
              <option value="">choose a node…</option>
              {sorted.map((b) => (
                <option key={b.id} value={b.id} disabled={b.id === node.fromId}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Sample payload from
            <select value={node.fromId || ''} onChange={(e) => onChange({ fromId: e.target.value || null })}>
              <option value="">the node's own code</option>
              {sorted.map((b) => (
                <option key={b.id} value={b.id} disabled={b.id === node.toId}>
                  {b.name} (caller)
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">
          {relation ? (
            <>
              The AI shapes its inputs like <b>{relation}</b>.
            </>
          ) : to ? (
            <>The AI shapes its inputs like the fields {to.name} reads in its code.</>
          ) : (
            'Drag from this node’s right handle onto the node you want to test.'
          )}
        </p>

        <div className="label">What {to ? to.name : 'the node'} does</div>
        <textarea
          className="cf-ta cf-ta-text"
          rows={3}
          value={description}
          placeholder="Leave empty: the AI writes this from the code on the first run. Edit it to tell the AI what the function is supposed to do."
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() => description !== (node.description || '') && onChange({ description })}
        />
        <div className="label">What should the AI try? (optional)</div>
        <textarea
          className="cf-ta cf-ta-text"
          rows={2}
          value={instruction}
          placeholder="e.g. negative quantities, an expired coupon, a 10,000-item cart"
          onChange={(e) => setInstruction(e.target.value)}
          onBlur={() => instruction !== (node.instruction || '') && onChange({ instruction })}
        />
        <div className="row">
          <label>
            Test cases
            <select value={node.count || 3} onChange={(e) => onChange({ count: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Calls made by {to ? to.name : 'the node'}
            <select value={node.mode || 'isolated'} onChange={(e) => onChange({ mode: e.target.value })}>
              <option value="isolated">mocked (isolated)</option>
              <option value="integrated">run for real (integrated)</option>
            </select>
          </label>
        </div>
        <button className="btn btn-ai btn-block" disabled={busy || !to} onClick={() => onRun(instruction, description)}>
          {busy ? 'Generating, running & analysing…' : '✦ Generate tests, run & analyse'}
        </button>
        <p className="muted small">LLM: {engine.label}</p>

        {result && (
          <>
            {result.warning && <div className="cf-warn">{result.warning}</div>}
            {result.upstream && (
              <>
                <div className="label">
                  1 · Sample payload ({result.upstream.relation === 'example' ? 'from the code' : `from ${result.upstream.fromName}`})
                  <span className="muted"> · {result.upstream.source}</span>
                </div>
                {result.upstream.sample === null || result.upstream.sample === undefined ? (
                  <p className="muted">
                    {result.upstream.fromName} did not {result.upstream.relation === 'args' ? 'reach the call' : 'return a value'} in its sample run
                    {result.upstream.run?.error ? ` (${result.upstream.run.error.name}: ${result.upstream.run.error.message})` : ''}. Inputs were written from the target code.
                  </p>
                ) : (
                  <pre className="cf-json">{pretty(result.upstream.sample)}</pre>
                )}
              </>
            )}
            {result.analysis && (
              <div className={`cf-analysis ${result.analysis.bugs ? 'has-bugs' : 'is-ok'}`}>
                <div className="cf-analysis-head">
                  <span>✦ AI analyser · output review</span>
                  <span className="cf-analysis-count">
                    {result.analysis.bugs ? `${result.analysis.bugs} bug${result.analysis.bugs > 1 ? 's' : ''}` : 'no bugs'}
                    {result.analysis.suspicious ? ` · ${result.analysis.suspicious} suspicious` : ''}
                  </span>
                </div>
                <p>{result.analysis.summary}</p>
                {result.analysis.fixes?.length > 0 && (
                  <>
                    <div className="label">Suggested fixes</div>
                    <ul className="cf-list">
                      {result.analysis.fixes.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="muted small">by {result.analysis.provider}</div>
              </div>
            )}
            <div className="label">
              2 · Inputs sent to {to?.name} and its outputs
              {Object.values(runs).some((r) => r.simulated) ? ' · simulated' : ''}
            </div>
            {cases.map((c) => {
              const r = runs[c.id];
              const st = r ? r.status : 'idle';
              const out = r?.run;
              const output = out ? (out.outcome === 'threw' ? { threw: `${out.error?.name}: ${out.error?.message}` } : out.res ? { status: out.res.status, body: out.res.body } : out.value) : undefined;
              const v = r?.analysis;
              return (
                <div key={c.id} className={`cf-case st-${v ? (v.verdict === 'bug' ? 'failed' : v.verdict === 'correct' || v.verdict === 'bad_test' ? 'passed' : 'idle') : st}`}>
                  <div className="cf-case-head">
                    <div className="cf-case-title">
                      <div>{c.title}</div>
                      <div className="cf-chips">
                        <span className="chip">{CATEGORY[c.category] || c.category}</span>
                        <span className={`chip chk-${st}`}>check: {st}</span>
                        {v && <span className={`chip verdict-${v.verdict}`}>AI: {v.verdict.replace('_', ' ')}</span>}
                        {r?.simulated && <span className="chip chip-sim">simulated</span>}
                      </div>
                    </div>
                  </div>
                  <div className="cf-io">
                    <div>
                      <div className="cf-io-label">Input given</div>
                      <pre className="cf-json">{pretty(c.args)}</pre>
                    </div>
                    <div>
                      <div className="cf-io-label">Output</div>
                      <pre className={`cf-json ${out?.outcome === 'threw' ? 'is-err' : ''}`}>{out ? pretty(output) : 'not run'}</pre>
                    </div>
                  </div>
                  {out?.calls?.length > 0 && <div className="cf-io-calls">calls: {out.calls.map((x) => `${short(x.target)}${x.stub ? ' (mocked)' : ''}`).join(' → ')}</div>}
                  {v && <div className={`cf-case-msg msg-${v.verdict === 'bug' ? 'failed' : 'passed'}`}>✦ {v.explanation}</div>}
                  {r && <div className="cf-case-check">Expected “{c.expect.type}”: {r.message}</div>}
                  {c.requirement && <div className="cf-case-req">Requirement: {c.requirement}</div>}
                </div>
              );
            })}

            <div className="label">Edit the JSON and run again</div>
            <textarea className="cf-ta" rows={10} value={jsonText} onChange={(e) => setJsonText(e.target.value)} spellCheck={false} />
            {jsonErr && <div className="cf-error-inline">{jsonErr}</div>}
            <button className="btn btn-block" disabled={busy || !to} onClick={runEdited}>
              ▶ Run edited JSON
            </button>
          </>
        )}

        <div className="cf-drawer-foot">
          {to && (
            <button className="btn btn-sm btn-link" onClick={() => onOpenBlock(to.id)}>
              Open {short(to.id)} ↗
            </button>
          )}
          <button className="btn btn-sm btn-danger" onClick={onDelete}>
            Delete AI node
          </button>
        </div>
      </div>
    </aside>
  );
}

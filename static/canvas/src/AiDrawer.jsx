import React, { useEffect, useState } from 'react';
import { CATEGORY, pretty, short } from './utils.js';

const editable = (cases) => cases.map((c) => ({ title: c.title, args: c.args, expect: c.expect.value === undefined ? { type: c.expect.type } : c.expect }));

export default function AiDrawer({ node, blocks, cases, runs, engine, busy, onChange, onRun, onRunEdited, onDelete, onClose, onOpenBlock }) {
  const from = blocks.find((b) => b.id === node.fromId);
  const to = blocks.find((b) => b.id === node.toId);
  const result = node.result;
  const [instruction, setInstruction] = useState(node.instruction || '');
  const [jsonText, setJsonText] = useState('');
  const [jsonErr, setJsonErr] = useState(null);

  useEffect(() => setInstruction(node.instruction || ''), [node.id]);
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
          <span className="cf-ai-badge">✦ AI inject node</span>
          <h3>
            {from ? from.name : 'any input'} → {to ? to.name : '?'}
          </h3>
          <div className="muted">Gives input to the target, runs it, and analyses what it outputs.</div>
        </div>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="cf-drawer-body">
        <div className="row">
          <label>
            Takes data from
            <select value={node.fromId || ''} onChange={(e) => onChange({ fromId: e.target.value || null })}>
              <option value="">nothing (only the code)</option>
              {sorted.map((b) => (
                <option key={b.id} value={b.id} disabled={b.id === node.toId}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Feeds input into
            <select value={node.toId || ''} onChange={(e) => onChange({ toId: e.target.value || null })}>
              <option value="">choose a block…</option>
              {sorted.map((b) => (
                <option key={b.id} value={b.id} disabled={b.id === node.fromId}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted small">
          {relation ? (
            <>
              Starting point: <b>{relation}</b>.
            </>
          ) : to ? (
            'No upstream block: inputs are written from the target code only.'
          ) : (
            'Tip: drag from a block’s right handle into this node, and from this node’s right handle into the target.'
          )}
        </p>

        <div className="label">What should the AI try? (optional)</div>
        <textarea
          className="cf-ta"
          rows={2}
          value={instruction}
          placeholder="e.g. negative quantities, an expired coupon, a 10,000-item cart"
          onChange={(e) => setInstruction(e.target.value)}
          onBlur={() => instruction !== (node.instruction || '') && onChange({ instruction })}
        />
        <div className="row">
          <label>
            Cases
            <select value={node.count || 3} onChange={(e) => onChange({ count: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            Downstream of target
            <select value={node.mode || 'isolated'} onChange={(e) => onChange({ mode: e.target.value })}>
              <option value="isolated">mocked (isolated)</option>
              <option value="integrated">run for real (integrated)</option>
            </select>
          </label>
        </div>
        <button className="btn btn-ai btn-block" disabled={busy || !to} onClick={() => onRun(instruction)}>
          {busy ? 'Injecting, running & analysing…' : '✦ Inject, run & analyse'}
        </button>
        <p className="muted small">Generator: {engine.label}</p>

        {result && (
          <>
            {result.warning && <div className="cf-warn">{result.warning}</div>}
            {result.upstream && (
              <>
                <div className="label">
                  Data captured from {result.upstream.fromName}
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
                  <span>✦ Output analysis</span>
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
              Cases · input → {to?.name} → output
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

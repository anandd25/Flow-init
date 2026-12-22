import React, { useState } from 'react';
import { CATEGORY, KIND, LANG, blockStats, pretty, short } from './utils.js';

const SRC_LABEL = { llm: 'AI', heuristic: 'static', custom: 'custom' };
const srcLabel = (c) => (c.source === 'llm' && c.provider ? `AI · ${c.provider}` : SRC_LABEL[c.source] || c.source);

function Json({ value }) {
  return <pre className="cf-json">{pretty(value)}</pre>;
}

function CaseCard({ c, result, busy, onRun, onUse }) {
  const [open, setOpen] = useState(false);
  const status = result ? result.status : 'idle';
  return (
    <div className={`cf-case st-${status}`}>
      <div className="cf-case-head" onClick={() => setOpen(!open)}>
        <span className={`cf-dot dot-${status}`} />
        <div className="cf-case-title">
          <div>{c.title}</div>
          <div className="cf-chips">
            <span className="chip">{CATEGORY[c.category] || c.category}</span>
            <span className={`chip src-${c.source}`}>{srcLabel(c)}</span>
            <span className="chip">{c.mode === 'integrated' ? 'integrated' : 'isolated'}</span>
            <span className="chip">expects {c.expect.type}</span>
            {result?.simulated && <span className="chip chip-sim">simulated{result.run?.provider ? ` · ${result.run.provider}` : ''}</span>}
          </div>
        </div>
        <button
          className="btn btn-sm"
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            onRun(c);
          }}
        >
          Run
        </button>
      </div>
      {result && <div className={`cf-case-msg msg-${status}`}>{result.message}</div>}
      {c.requirement && <div className="cf-case-req">Requirement: {c.requirement}</div>}
      {open && (
        <div className="cf-case-body">
          {c.rationale && <p className="muted">{c.rationale}</p>}
          <div className="label">Injected arguments</div>
          <Json value={c.args} />
          {result && result.run && (
            <>
              <div className="label">Actual result ({result.run.mode})</div>
              <Json value={result.run.res || (result.run.outcome === 'threw' ? { threw: result.run.error } : result.run.value)} />
              {result.run.calls.length > 0 && <Calls calls={result.run.calls} />}
            </>
          )}
          <button className="btn btn-sm btn-link" onClick={() => onUse(c)}>
            Edit &amp; inject this case ↗
          </button>
        </div>
      )}
    </div>
  );
}

function Calls({ calls }) {
  return (
    <div className="cf-calls">
      <div className="label">Calls made downstream</div>
      {calls.map((c, i) => (
        <div key={i} className="cf-call">
          <span className={`tag ${c.stub ? 'tag-mock' : 'tag-real'}`}>{c.stub ? (c.stub === 'external' ? 'mocked client' : 'mocked block') : 'ran for real'}</span>
          <code>{short(c.target)}</code>
          <div className="cf-call-args">
            <span>args</span> <code>{JSON.stringify(c.args)}</code>
          </div>
          {c.returned !== undefined && (
            <div className="cf-call-args">
              <span>returned</span> <code>{JSON.stringify(c.returned)}</code>
            </div>
          )}
          {c.threw && <div className="cf-call-args err">threw {c.threw}</div>}
        </div>
      ))}
    </div>
  );
}

function InjectPanel({ block, tests, injection, prefill, busy, onInject }) {
  const happy = tests.find((t) => t.category === 'happy_path');
  const initial = prefill?.args ?? injection?.args ?? happy?.args ?? [];
  const [argsText, setArgsText] = useState(pretty(initial));
  const [mocksText, setMocksText] = useState(pretty(prefill?.mocks ?? injection?.mocks ?? {}));
  const [mode, setMode] = useState(prefill?.mode || injection?.mode || 'isolated');
  const [expectType, setExpectType] = useState(prefill?.expect?.type || 'handles');
  const [save, setSave] = useState(false);
  const [title, setTitle] = useState('');
  const [parseErr, setParseErr] = useState(null);

  const submit = () => {
    let args;
    let mocks;
    try {
      args = JSON.parse(argsText);
      if (!Array.isArray(args)) throw new Error('Arguments must be a JSON array, one entry per parameter.');
      mocks = mocksText.trim() ? JSON.parse(mocksText) : {};
    } catch (e) {
      setParseErr(e.message);
      return;
    }
    setParseErr(null);
    onInject({ args, mocks, mode, expectType, save, title: title || undefined });
  };

  const run = injection?.run;
  return (
    <div className="cf-inject">
      <p className="muted">
        Send any payload into <b>{block.name}</b>
        {block.params.length ? ` (${block.params.join(', ')})` : ''}. Upstream blocks are skipped: you choose what arrives here.
        {block.execution === 'simulated' && (
          <span className="note-sim"> This is {LANG[block.lang] || block.lang} code, so the run is simulated by the LLM (Groq, then Gemini), not executed. Write arguments as JSON; objects become dicts/maps.</span>
        )}
        {prefill?.note && <span className="note"> {prefill.note}</span>}
      </p>
      <div className="label">Arguments (JSON array)</div>
      <textarea className="cf-ta" rows={9} value={argsText} onChange={(e) => setArgsText(e.target.value)} spellCheck={false} />
      <div className="label">Mock return values for downstream calls (optional)</div>
      <textarea className="cf-ta" rows={3} value={mocksText} onChange={(e) => setMocksText(e.target.value)} spellCheck={false} placeholder='{"chargeCard": {"ok": false}}' />
      <div className="row">
        <label>
          Downstream
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="isolated">mocked (isolated)</option>
            <option value="integrated">run for real (integrated)</option>
          </select>
        </label>
        <label>
          Expect
          <select value={expectType} onChange={(e) => setExpectType(e.target.value)}>
            <option value="handles">handles (no crash)</option>
            <option value="accepts">accepts</option>
            <option value="rejects">rejects</option>
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save as a test case
      </label>
      {save && <input className="cf-input" placeholder="Test title" value={title} onChange={(e) => setTitle(e.target.value)} />}
      {parseErr && <div className="cf-error-inline">{parseErr}</div>}
      <button className="btn btn-primary" disabled={busy} onClick={submit}>
        {busy ? 'Running…' : 'Inject & run'}
      </button>

      {run && (
        <div className="cf-result">
          <div className={`cf-case-msg msg-${injection.evaluation.status}`}>{injection.evaluation.message}</div>
          <div className="label">
            Output ({run.mode}, {run.durationMs} ms{run.simulated ? `, simulated by ${run.provider || 'LLM'}` : ''})
          </div>
          <Json value={run.res || (run.outcome === 'threw' ? { threw: run.error } : run.value)} />
          {run.logs && run.logs.length > 0 && (
            <>
              <div className="label">console output</div>
              <pre className="cf-json">{run.logs.join('\n')}</pre>
            </>
          )}
          {run.calls.length > 0 ? <Calls calls={run.calls} /> : <p className="muted">No downstream calls were made.</p>}
        </div>
      )}
    </div>
  );
}

export default function Drawer({ block, tests, runs, injection, engine, busy, tab, setTab, prefill, prefillKey, onClose, onGenerate, onRun, onInject, onUse, onAddAi }) {
  const stats = blockStats(tests, runs);
  const kind = KIND[block.kind] || KIND.logic;
  return (
    <aside className="cf-drawer">
      <div className="cf-drawer-head">
        <div>
          <span className="cf-kind" style={{ color: kind.color, background: kind.bg }}>
            {kind.label}
          </span>
          <h3>{block.name}</h3>
          <div className="muted">
            {block.file}:{block.line}
          </div>
        </div>
        <button className="btn btn-icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      {block.testability === 'write' ? (
        <div className="cf-notest">
          <b>Not tested: writes to a database / external system.</b> {block.name} only performs {(block.writes || []).join(', ') || 'a write'} and has no logic of its own, so the
          write is its only output. Flow-init does not test it; test the functions that prepare its data instead. You can still inject a payload to see what it would send.
        </div>
      ) : (
        onAddAi && (
          <div className="cf-drawer-cta">
            <button className="btn btn-ai btn-sm" onClick={onAddAi}>
              ✦ Test {block.name} with AI (AI → {block.name} → AI)
            </button>
          </div>
        )
      )}
      <div className="cf-tabs">
        {[
          ['overview', 'Overview'],
          ['tests', `Tests (${stats.total})`],
          ['inject', 'Inject']
        ].map(([k, l]) => (
          <button key={k} className={`cf-tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="cf-drawer-body">
        {tab === 'overview' && (
          <div>
            <div className="label">Contract</div>
            <table className="cf-table">
              <tbody>
                <tr>
                  <td>Output</td>
                  <td>
                    {block.testability === 'write'
                      ? `only a write: ${(block.writes || []).join(', ')} (not tested)`
                      : block.testability === 'void'
                        ? 'returns nothing (low value to test)'
                        : `returns ${block.io.returns}${block.writes?.length ? ` · also calls ${block.writes.join(', ')} (mocked)` : ''}`}
                  </td>
                </tr>
                <tr>
                  <td>Language</td>
                  <td>{LANG[block.lang] || block.lang}</td>
                </tr>
                <tr>
                  <td>Runs</td>
                  <td>{block.execution === 'simulated' ? 'simulated by LLM (Groq → Gemini)' : 'real sandbox (Node vm)'}</td>
                </tr>
                <tr>
                  <td>Inputs</td>
                  <td>{block.io.inputs.length ? block.io.inputs.join(', ') : 'none'}</td>
                </tr>
                <tr>
                  <td>Returns</td>
                  <td>{block.io.returns}</td>
                </tr>
                <tr>
                  <td>Throws</td>
                  <td>{block.io.throws ? 'yes' : 'no'}</td>
                </tr>
                <tr>
                  <td>Async</td>
                  <td>{block.io.async ? 'yes' : 'no'}</td>
                </tr>
                <tr>
                  <td>Calls</td>
                  <td>{block.calls.length ? block.calls.map(short).join(', ') : 'no other blocks'}</td>
                </tr>
                <tr>
                  <td>External</td>
                  <td>{block.sideEffects.length ? block.sideEffects.join(', ') : 'none'}</td>
                </tr>
              </tbody>
            </table>
            <div className="label">Jira requirements that apply</div>
            {block.requirements && block.requirements.length ? (
              <ul className="cf-list">
                {block.requirements.map((r) => (
                  <li key={r.text}>{r.text}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">No requirement text matched this block.</p>
            )}
            <div className="label">Source</div>
            <pre className="cf-code">{block.code}</pre>
          </div>
        )}
        {tab === 'tests' && (
          <div>
            <div className="cf-actions">
              <button className="btn btn-primary" disabled={!!busy || block.testability === 'write'} onClick={onGenerate} title={block.testability === 'write' ? 'Write-only functions are not tested' : undefined}>
                {busy === `gen:${block.id}` ? 'Generating…' : 'Generate tests'}
              </button>
              <button className="btn" disabled={!!busy || !tests.length} onClick={() => onRun(null)}>
                {busy === `run:${block.id}` ? 'Running…' : 'Run all'}
              </button>
            </div>
            <p className="muted">
              Generator: <b>{engine.label}</b>
              {!engine.llm && ' (set GROQ_API_KEY and/or GEMINI_API_KEY to generate with an LLM)'}
            </p>
            {tests.length === 0 && <p className="muted">No tests yet.</p>}
            {tests.map((c) => (
              <CaseCard key={c.id} c={c} result={runs[c.id]} busy={!!busy} onRun={onRun} onUse={onUse} />
            ))}
          </div>
        )}
        {tab === 'inject' && <InjectPanel key={`${block.id}-${prefillKey}`} block={block} tests={tests} injection={injection} prefill={prefill} busy={busy === `inject:${block.id}`} onInject={onInject} />}
      </div>
    </aside>
  );
}

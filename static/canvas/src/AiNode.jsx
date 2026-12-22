import React from 'react';
import { Handle, Position } from '@xyflow/react';

/**
 * AI input node (left of the node under test). It writes test payloads from the node's description and
 * input shape and feeds them in. Optional left handle: use the data a caller passes as the sample payload.
 */
export function AiInNode({ data }) {
  const { node, fromName, toName, busy, selected, onRun, count } = data;
  return (
    <div className={`cf-ai cf-ai-in ${selected ? 'is-selected' : ''} ${busy ? 'is-busy' : ''}`}>
      <Handle type="target" position={Position.Left} className="cf-ai-handle cf-ai-handle-opt" title="Optional: drag here from a caller to use the real data it passes" />
      <div className="cf-ai-top">
        <span className="cf-ai-badge">✦ AI input</span>
        {fromName && <span className="cf-ai-mode" title="Sample payload taken from this caller">data: {fromName}</span>}
      </div>
      <div className="cf-ai-route">
        <span>test payloads</span>
        <span className="cf-ai-arrow">→</span>
        <span className={toName ? '' : 'muted'}>{toName || 'pick a node'}</span>
      </div>
      <div className="cf-ai-instr">{node.instruction ? `“${node.instruction}”` : node.description || 'Reads what the node does and writes inputs for it.'}</div>
      <div className="cf-ai-foot">
        <span className="cf-pill pill-idle">{busy ? 'Generating…' : count ? `${count} case${count > 1 ? 's' : ''} sent` : `${node.count || 3} cases`}</span>
        <button
          className="btn btn-sm btn-ai nodrag"
          disabled={busy || !node.toId}
          onClick={(e) => {
            e.stopPropagation();
            onRun(node.id);
          }}
        >
          ▶ Run
        </button>
      </div>
      <Handle type="source" position={Position.Right} className="cf-ai-handle" title="Drag onto the node to test" />
    </div>
  );
}

/** AI analyser node (right of the node under test). It receives the node's outputs and judges them. */
export function AiOutNode({ data }) {
  const { node, toName, stats, busy, selected } = data;
  const analysis = node.result?.analysis;
  let tone = 'idle';
  let label = 'Waiting for output';
  if (busy) label = 'Analysing…';
  else if (analysis) {
    tone = analysis.bugs ? 'bad' : analysis.suspicious ? 'warn' : 'good';
    label = analysis.bugs ? `${analysis.bugs} bug${analysis.bugs > 1 ? 's' : ''} found` : analysis.suspicious ? `${analysis.suspicious} suspicious` : 'Output looks correct';
  } else if (stats.total) {
    tone = stats.failed ? 'bad' : 'good';
    label = `${stats.passed}/${stats.total} checks passed`;
  }
  return (
    <div className={`cf-ai cf-ai-out tone-${tone} ${selected ? 'is-selected' : ''} ${busy ? 'is-busy' : ''}`}>
      <Handle type="target" position={Position.Left} className="cf-ai-handle" title="Output of the node under test" />
      <div className="cf-ai-top">
        <span className="cf-ai-badge">✦ AI analyser</span>
      </div>
      <div className="cf-ai-route">
        <span className={toName ? '' : 'muted'}>{toName || '?'}</span>
        <span className="cf-ai-arrow">→</span>
        <span>output review</span>
      </div>
      <div className="cf-ai-summary">{analysis?.summary || (stats.total ? 'Set an LLM key to get an analysis of the output.' : 'Press ▶ Run on the AI input node.')}</div>
      <div className="cf-ai-foot">
        <span className={`cf-pill pill-${tone}`}>{label}</span>
      </div>
    </div>
  );
}

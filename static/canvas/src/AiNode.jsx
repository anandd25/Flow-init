import React from 'react';
import { Handle, Position } from '@xyflow/react';

/**
 * AI inject node. Left handle: takes data from a block (what that block passes to, or returns for,
 * the target). Right handle: feeds generated input JSON into the target block.
 */
export default function AiNode({ data }) {
  const { node, fromName, toName, stats, busy, selected, onRun } = data;
  const analysis = node.result?.analysis;
  let tone = 'idle';
  let label = node.toId ? 'Not run yet' : 'Connect to a block';
  if (analysis) {
    tone = analysis.bugs ? 'bad' : analysis.suspicious ? 'warn' : 'good';
    label = analysis.bugs ? `${analysis.bugs} bug${analysis.bugs > 1 ? 's' : ''} found` : analysis.suspicious ? `${analysis.suspicious} suspicious` : `${stats.total} ok`;
  } else if (stats.total) {
    tone = stats.failed ? 'bad' : stats.errors && !stats.passed ? 'warn' : 'good';
    label = `${stats.passed}/${stats.total} passed${stats.failed ? ` · ${stats.failed} failed` : ''}${stats.errors ? ` · ${stats.errors} could not run` : ''}`;
  }
  return (
    <div className={`cf-ai tone-${tone} ${selected ? 'is-selected' : ''} ${busy ? 'is-busy' : ''}`}>
      <Handle type="target" position={Position.Left} className="cf-ai-handle" title="Drag here from a block to use its data" />
      <div className="cf-ai-top">
        <span className="cf-ai-badge">✦ AI inject</span>
        {node.mode === 'integrated' && <span className="cf-ai-mode">integrated</span>}
      </div>
      <div className="cf-ai-route">
        <span className={fromName ? '' : 'muted'}>{fromName || 'any input'}</span>
        <span className="cf-ai-arrow">→</span>
        <span className={toName ? '' : 'muted'}>{toName || 'pick target'}</span>
      </div>
      {node.instruction && <div className="cf-ai-instr">“{node.instruction}”</div>}
      {analysis?.summary && (
        <div className="cf-ai-summary" title={analysis.summary}>
          {analysis.summary}
        </div>
      )}
      <div className="cf-ai-foot">
        <span className={`cf-pill pill-${tone}`}>{busy ? 'Running…' : label}</span>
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
      <Handle type="source" position={Position.Right} className="cf-ai-handle" title="Drag to the block that should receive the input" />
    </div>
  );
}

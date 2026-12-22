import React from 'react';
import { Handle, Position } from '@xyflow/react';
import { KIND } from './utils.js';

export default function BlockNode({ data }) {
  const { block, stats, touched, selected } = data;
  const kind = KIND[block.kind] || KIND.logic;
  const write = block.testability === 'write';
  let tone = 'idle';
  let label = stats.total ? `${stats.total} tests` : 'no tests';
  if (write) {
    tone = 'write';
    label = 'writes DB · not tested';
  } else if (stats.failed > 0) {
    tone = 'bad';
    label = `${stats.failed} failed · ${stats.passed}/${stats.total}`;
  } else if (stats.total > 0 && stats.passed === stats.total) {
    tone = 'good';
    label = `${stats.passed}/${stats.total} passed`;
  } else if (stats.passed > 0) {
    tone = 'warn';
    label = `${stats.passed}/${stats.total} passed`;
  } else if (stats.errors > 0) {
    tone = 'warn';
    label = `${stats.errors} could not run`;
  }
  return (
    <div
      className={`cf-node tone-${tone} ${selected ? 'is-selected' : ''} ${touched ? 'is-touched' : ''}`}
      style={{ '--kind': kind.color }}
      title={write ? `Only writes to ${(block.writes || []).join(', ') || 'a database / external system'}. Its output is the write itself, so it is not tested.` : undefined}
    >
      <Handle type="target" position={Position.Left} />
      <div className="cf-node-top">
        <span className="cf-kind" style={{ color: kind.color, background: kind.bg }}>
          {kind.label}
        </span>
        {block.route && (
          <span className="cf-route" title={`${block.route.method} ${block.route.path}`}>
            {block.route.method} {block.route.path}
          </span>
        )}
        {!write && block.testability === 'value' && (
          <span className="cf-returns" title="Returns a value that can be checked">
            ↩ returns
          </span>
        )}
        {block.execution === 'simulated' && (
          <span className="cf-sim" title="Runs are simulated by an LLM">
            sim
          </span>
        )}
        {block.requirements && block.requirements.length > 0 && (
          <span className="cf-req" title={block.requirements.map((r) => r.text).join('\n')}>
            {block.requirements.length} req
          </span>
        )}
      </div>
      <div className="cf-node-name" title={block.name}>
        {block.name}
        <span className="cf-node-params">({block.params.join(', ')})</span>
      </div>
      <div className="cf-node-foot">
        <span className={`cf-pill pill-${tone}`}>{label}</span>
        <span className="cf-node-line">
          L{block.line}
          {block.sideEffects && block.sideEffects.length > 0 ? ` · ⚡${block.sideEffects.length}` : ''}
        </span>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

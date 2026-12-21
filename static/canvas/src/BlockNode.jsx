import React from 'react';
import { Handle, Position } from '@xyflow/react';
import { KIND, LANG } from './utils.js';

export default function BlockNode({ data }) {
  const { block, stats, touched, selected } = data;
  const kind = KIND[block.kind] || KIND.logic;
  let tone = 'idle';
  let label = stats.total ? `${stats.total} tests · not run` : 'no tests';
  if (stats.failed > 0) {
    tone = 'bad';
    label = `${stats.passed}/${stats.total} passed · ${stats.failed} failed`;
  } else if (stats.total > 0 && stats.passed === stats.total) {
    tone = 'good';
    label = `${stats.passed}/${stats.total} passed`;
  } else if (stats.passed > 0) {
    tone = 'warn';
    label = `${stats.passed}/${stats.total} passed`;
  } else if (stats.errors > 0) {
    label = `${stats.errors} could not run`;
  }
  return (
    <div className={`cf-node tone-${tone} ${selected ? 'is-selected' : ''} ${touched ? 'is-touched' : ''}`}>
      <Handle type="target" position={Position.Left} />
      <div className="cf-node-top">
        <span className="cf-kind" style={{ color: kind.color, background: kind.bg }}>
          {kind.label}
        </span>
        <span className="cf-lang" title={block.execution === 'simulated' ? 'Runs are simulated by an LLM' : 'Runs in a real sandbox'}>
          {LANG[block.lang] || block.lang}
          {block.execution === 'simulated' ? ' · sim' : ''}
        </span>
        {block.route && (
          <span className="cf-route">
            {block.route.method} {block.route.path}
          </span>
        )}
        {block.requirements && block.requirements.length > 0 && (
          <span className="cf-req" title={block.requirements.map((r) => r.text).join('\n')}>
            {block.requirements.length} req
          </span>
        )}
      </div>
      <div className="cf-node-name">{block.name}</div>
      <div className="cf-node-file">
        {block.file}:{block.line}
      </div>
      <div className={`cf-pill pill-${tone}`}>{label}</div>
      {block.sideEffects && block.sideEffects.length > 0 && <div className="cf-side">⚡ {block.sideEffects.length} external call{block.sideEffects.length > 1 ? 's' : ''}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

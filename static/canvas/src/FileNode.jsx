import React from 'react';
import { LANG } from './utils.js';

/** Background card for one source file. Its function blocks are child nodes placed inside it. */
export default function FileNode({ data }) {
  const parts = data.file.split('/');
  const name = parts.pop();
  const dir = parts.join('/');
  return (
    <div className={`cf-file ${data.dim ? 'is-dim' : ''}`}>
      <div className="cf-file-head" title={data.file}>
        <span className="cf-file-icon">▤</span>
        <span className="cf-file-name">{name}</span>
        <span className="cf-file-meta">
          {LANG[data.lang] || data.lang} · {data.count} fn
        </span>
        {dir && <div className="cf-file-dir">{dir}/</div>}
      </div>
    </div>
  );
}

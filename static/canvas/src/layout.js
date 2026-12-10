/** Left-to-right layered layout. Entry blocks (no callers) sit in the first column. */
export function layout(blocks, edges) {
  const ids = blocks.map((b) => b.id);
  const out = new Map(ids.map((id) => [id, []]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) {
    if (!out.has(e.from) || !out.has(e.to)) continue;
    out.get(e.from).push(e.to);
    indeg.set(e.to, indeg.get(e.to) + 1);
  }
  const layer = new Map(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => indeg.get(id) === 0);
  const seen = new Set();
  while (queue.length) {
    const u = queue.shift();
    seen.add(u);
    for (const v of out.get(u)) {
      layer.set(v, Math.max(layer.get(v), layer.get(u) + 1));
      indeg.set(v, indeg.get(v) - 1);
      if (indeg.get(v) === 0) queue.push(v);
    }
  }
  // blocks in cycles: place after their deepest placed predecessor
  for (const id of ids) {
    if (seen.has(id)) continue;
    let l = 0;
    for (const e of edges) if (e.to === id && seen.has(e.from)) l = Math.max(l, layer.get(e.from) + 1);
    layer.set(id, l);
  }
  const cols = new Map();
  for (const id of ids) {
    const l = layer.get(id);
    if (!cols.has(l)) cols.set(l, []);
    cols.get(l).push(id);
  }
  const pos = {};
  const rowH = 150;
  const maxRows = Math.max(...[...cols.values()].map((c) => c.length));
  for (const [l, col] of cols) {
    const offset = ((maxRows - col.length) * rowH) / 2;
    col.forEach((id, i) => {
      pos[id] = { x: l * 340, y: offset + i * rowH };
    });
  }
  return pos;
}

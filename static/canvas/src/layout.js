// Canvas layout: one card per file, with that file's functions stacked inside it.
// Files are placed in columns from left to right by call depth, so callers sit left of callees.

export const NODE_W = 240;
export const NODE_H = 112;
const GAP = 14;
const HEAD = 44;
const PAD = 14;
const COL_GAP = 300; // wide enough for an AI node on each side of a file card
const ROW_GAP = 36;
export const FILE_W = NODE_W + PAD * 2;

function layers(ids, edges) {
  const out = new Map(ids.map((id) => [id, []]));
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of edges) {
    if (!out.has(e.from) || !out.has(e.to) || e.from === e.to) continue;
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
  for (const id of ids) {
    if (seen.has(id)) continue; // inside a cycle
    let l = 0;
    for (const e of edges) if (e.to === id && seen.has(e.from)) l = Math.max(l, layer.get(e.from) + 1);
    layer.set(id, l);
  }
  return layer;
}

/** Returns { groups: [{ id, file, x, y, w, h, count }], child: { blockId: { x, y } } } (child positions are relative to the file card). */
export function layoutByFile(blocks, edges) {
  const fnLayer = layers(
    blocks.map((b) => b.id),
    edges
  );
  const files = new Map();
  for (const b of blocks) {
    if (!files.has(b.file)) files.set(b.file, []);
    files.get(b.file).push(b);
  }
  // file-level depth: a file sits right of every file that calls into it
  const fileIds = [...files.keys()];
  const fileOf = new Map(blocks.map((b) => [b.id, b.file]));
  const fileEdges = [];
  for (const e of edges) {
    const a = fileOf.get(e.from);
    const b = fileOf.get(e.to);
    if (a && b && a !== b) fileEdges.push({ from: a, to: b });
  }
  const fileLayer = layers(fileIds, fileEdges);

  const cols = new Map();
  for (const f of fileIds) {
    const l = fileLayer.get(f);
    if (!cols.has(l)) cols.set(l, []);
    cols.get(l).push(f);
  }
  const groups = [];
  const child = {};
  const heightOf = (n) => HEAD + n * NODE_H + (n - 1) * GAP + PAD;
  const colHeights = new Map([...cols].map(([l, fs]) => [l, fs.reduce((s, f) => s + heightOf(files.get(f).length) + ROW_GAP, -ROW_GAP)]));
  const tallest = Math.max(...colHeights.values());
  for (const [l, fs] of [...cols].sort((a, b) => a[0] - b[0])) {
    fs.sort((a, b) => a.localeCompare(b));
    let y = (tallest - colHeights.get(l)) / 2;
    for (const f of fs) {
      const list = files.get(f).sort((a, b) => fnLayer.get(a.id) - fnLayer.get(b.id) || a.line - b.line);
      const h = heightOf(list.length);
      groups.push({ id: `file:${f}`, file: f, x: l * (FILE_W + COL_GAP), y, w: FILE_W, h, count: list.length, lang: list[0].lang });
      list.forEach((b, i) => {
        child[b.id] = { x: PAD, y: HEAD + i * (NODE_H + GAP) };
      });
      y += h + ROW_GAP;
    }
  }
  return { groups, child };
}

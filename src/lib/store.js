import { kvs } from '@forge/kvs';

// Forge KVS values are limited to 240 KB, so larger documents are stored as chunks.
const CHUNK = 60000;

export const scopeId = (scope) => String(scope || 'global').replace(/[^A-Za-z0-9_.-]/g, '_');

// `npm run dev:server` sets CONTEXTFLOW_DEV=1 and keeps everything in memory instead of Forge KVS.
const memory = process.env.CONTEXTFLOW_DEV ? new Map() : null;
const store = memory
  ? { set: async (k, v) => void memory.set(k, JSON.parse(JSON.stringify(v))), get: async (k) => memory.get(k) }
  : kvs;

export async function putBlob(key, value) {
  const s = JSON.stringify(value);
  const n = Math.max(1, Math.ceil(s.length / CHUNK));
  await Promise.all(Array.from({ length: n }, (_, i) => store.set(`${key}:${i}`, s.slice(i * CHUNK, (i + 1) * CHUNK))));
  await store.set(`${key}:meta`, { n, len: s.length });
}

export async function getBlob(key) {
  const meta = await store.get(`${key}:meta`);
  if (!meta) return null;
  const parts = await Promise.all(Array.from({ length: meta.n }, (_, i) => store.get(`${key}:${i}`)));
  return JSON.parse(parts.join(''));
}

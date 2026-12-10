import { invoke, view } from '@forge/bridge';

const DEV = import.meta.env.DEV;

// In `vite dev` the UI talks to scripts/devserver.mjs instead of the Forge bridge.
async function devInvoke(name, payload) {
  const res = await fetch(`/__invoke/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: payload || {} }) });
  return res.json();
}

export async function call(name, payload) {
  const r = DEV ? await devInvoke(name, payload) : await invoke(name, payload);
  if (r && r.error) throw new Error(r.error);
  return r;
}

export async function getContext() {
  if (DEV) return { issueKey: null, local: true };
  try {
    const ctx = await view.getContext();
    return { issueKey: ctx?.extension?.issue?.key || null, moduleType: ctx?.extension?.type };
  } catch (e) {
    return { issueKey: null };
  }
}

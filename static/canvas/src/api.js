const DEV = import.meta.env.DEV;

// The Forge bridge only works inside the Jira iframe, so it is loaded lazily and never in `vite dev`.
// In `vite dev` the UI talks to scripts/devserver.mjs instead.
async function devInvoke(name, payload) {
  const res = await fetch(`/__invoke/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: payload || {} }) });
  if (!res.ok) throw new Error(`Dev server returned ${res.status}. Is "npm run dev:server" running?`);
  return res.json();
}

export async function call(name, payload) {
  let r;
  if (DEV) {
    try {
      r = await devInvoke(name, payload);
    } catch (e) {
      throw new Error(e.message.includes('Dev server') ? e.message : 'Cannot reach the dev server on :8787. Run "npm run dev:server" in the project root.');
    }
  } else {
    const { invoke } = await import('@forge/bridge');
    r = await invoke(name, payload);
  }
  if (r && r.error) throw new Error(r.error);
  return r;
}

export async function getContext() {
  if (DEV) return { issueKey: null, local: true };
  try {
    const { view } = await import('@forge/bridge');
    const ctx = await view.getContext();
    return { issueKey: ctx?.extension?.issue?.key || null, moduleType: ctx?.extension?.type };
  } catch (e) {
    return { issueKey: null };
  }
}

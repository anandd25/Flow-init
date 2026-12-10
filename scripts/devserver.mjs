// Local development server: serves the same resolvers the Forge app uses, with in-memory storage.
// Run `npm run dev:server`, then `npm --prefix static/canvas run dev` and open the Vite URL.
// Only the demo repository works locally; GitHub, Jira and LLM calls need the Forge runtime.
process.env.CONTEXTFLOW_DEV = '1';
const { handler } = await import('../src/index.js');
const http = await import('node:http');

const server = http.createServer(async (req, res) => {
  const m = req.url.match(/^\/__invoke\/(\w+)/);
  if (req.method !== 'POST' || !m) {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body || '{}').payload || {};
  try {
    const out = await handler({ call: { functionKey: m[1], payload }, context: { extension: {} }, payload, functionKey: m[1] });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out ?? null));
  } catch (e) {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: String(e.message || e) }));
  }
});
server.listen(8787, () => console.log('ContextFlow dev server on http://localhost:8787'));

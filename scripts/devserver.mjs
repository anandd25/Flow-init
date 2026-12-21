// Local development server: serves the same resolvers the Forge app uses, with in-memory storage.
// Run `npm run dev:server`, then `npm --prefix static/canvas run dev` and open the Vite URL.
// Only the demo repository works locally; GitHub, Jira and LLM calls need the Forge runtime.
process.env.CONTEXTFLOW_DEV = '1';

// Load keys from .env (see .env.example). Variables already set in the shell take precedence.
const fs = await import('node:fs');
if (fs.existsSync('.env')) {
  const shell = { ...process.env };
  process.loadEnvFile('.env');
  Object.assign(process.env, shell);
  const set = ['GROQ_API_KEY', 'GEMINI_API_KEY', 'GITHUB_TOKEN'].filter((k) => process.env[k]);
  console.log(`Loaded .env (${set.length ? set.join(', ') + ' set' : 'no keys set'})`);
}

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

import { fetch } from '@forge/api';

// Optional LLM-backed test generation. Configure with `forge variables set --encrypt LLM_API_KEY <key>`.
// LLM_BASE_URL (default https://api.openai.com/v1) must be a host declared under permissions.external.fetch.backend.

const CATEGORIES = new Set(['happy_path', 'boundary', 'business_rule', 'malformed', 'security']);
const EXPECTS = new Set(['accepts', 'rejects', 'handles', 'equals', 'subset']);

export function llmConfigured() {
  return !!process.env.LLM_API_KEY;
}

export function llmLabel() {
  return llmConfigured() ? `LLM (${process.env.LLM_MODEL || 'gpt-4o-mini'})` : 'static analysis';
}

export async function llmTests(block, requirements, { max = 8 } = {}) {
  const base = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  const system =
    'You are a senior QA engineer. You write precise, executable unit test cases for ONE function of a JavaScript/TypeScript repository. ' +
    'Reply with a JSON object: {"tests":[{"title":string,"category":"happy_path|boundary|business_rule|malformed|security","args":[...],"expect":{"type":"accepts|rejects|handles|equals|subset","value":any},"rationale":string,"requirement":string|null,"mode":"isolated|integrated"}]}. ' +
    '"args" is the positional argument list as JSON. Use the string "__MOCK__" for res/next/callback parameters. ' +
    '"accepts" = valid input must succeed, "rejects" = must throw deliberately / return an error shape / respond 4xx, "handles" = must not crash. ' +
    'Use "equals"/"subset" only when the expected output is certain from the code. Cover the stated requirements first, then edge cases.';
  const user = JSON.stringify({
    function: block.name,
    file: block.file,
    parameters: block.params,
    ioContract: block.io,
    downstream: block.sideEffects,
    requirements: (block.requirements || []).map((r) => r.text).concat(requirements || []).slice(0, 8),
    code: block.code,
    maxTests: max
  });
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LLM_API_KEY}` },
    body: JSON.stringify({ model, temperature: 0.2, max_tokens: 1800, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
  });
  if (!res.ok) throw new Error(`LLM request failed (${res.status})`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content || '{}';
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error('LLM returned invalid JSON');
  }
  const out = [];
  for (const t of parsed.tests || []) {
    if (!t || !Array.isArray(t.args) || !t.expect || !EXPECTS.has(t.expect.type)) continue;
    out.push({
      id: 'l' + Math.abs(hash(block.id + t.title + JSON.stringify(t.args))).toString(36),
      source: 'llm',
      title: String(t.title || 'LLM test').slice(0, 120),
      category: CATEGORIES.has(t.category) ? t.category : 'boundary',
      args: t.args,
      expect: { type: t.expect.type, value: t.expect.value },
      rationale: String(t.rationale || '').slice(0, 300),
      requirement: t.requirement ? String(t.requirement).slice(0, 200) : undefined,
      mode: t.mode === 'integrated' ? 'integrated' : 'isolated',
      severity: 'medium',
      mocks: {}
    });
    if (out.length >= max) break;
  }
  return out;
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h;
}

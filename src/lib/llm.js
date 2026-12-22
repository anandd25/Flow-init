import { fetch as forgeFetch } from '@forge/api';

// Local dev server (CONTEXTFLOW_DEV) runs outside Forge, where only Node's own fetch works.
const fetch = (...a) => (process.env.CONTEXTFLOW_DEV ? globalThis.fetch(...a) : forgeFetch(...a));

// Free-tier LLM access with automatic fallback: Groq first, Gemini second.
// Both expose OpenAI-compatible chat endpoints. Keys and model names are Forge variables:
//   forge variables set --encrypt GROQ_API_KEY <key>      (https://console.groq.com)
//   forge variables set --encrypt GEMINI_API_KEY <key>    (https://aistudio.google.com)
// Free-tier model names and quotas change often, so override them without code changes:
//   forge variables set GROQ_MODEL <model>   /   forge variables set GEMINI_MODEL <model>

const CATEGORIES = new Set(['happy_path', 'boundary', 'business_rule', 'malformed', 'security']);
const EXPECTS = new Set(['accepts', 'rejects', 'handles', 'equals', 'subset']);

const PROVIDERS = [
  {
    name: 'Groq',
    key: () => process.env.GROQ_API_KEY,
    url: () => `${(process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '')}/chat/completions`,
    model: () => process.env.GROQ_MODEL || 'openai/gpt-oss-120b'
  },
  {
    name: 'Gemini',
    key: () => process.env.GEMINI_API_KEY,
    url: () => `${(process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '')}/chat/completions`,
    model: () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'
  }
];

let transport = null;
/** Test hook: replaces the HTTP call. Signature: (provider, body) => Promise<{ ok, status, json() }>. */
export function __setTransport(fn) {
  transport = fn;
}

const active = () => PROVIDERS.filter((p) => !!p.key());

export function llmConfigured() {
  return active().length > 0;
}

export function llmLabel() {
  const names = active().map((p) => `${p.name} (${p.model()})`);
  if (!names.length) return 'static analysis';
  return names.length === 1 ? names[0] : `${names[0]}, fallback ${names[1]}`;
}

function extractJson(text) {
  const t = String(text || '').trim();
  try {
    return JSON.parse(t);
  } catch (e) {
    const m = t.match(/```(?:json)?\s*([\s\S]*?)```/i) || t.match(/(\{[\s\S]*\})/);
    if (m) return JSON.parse(m[1]);
    throw e;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY_CAP_MS = 4000; // keep well inside the 25 s Forge resolver limit

function retryDelay(res) {
  const ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null;
  const s = Number(ra);
  return Number.isFinite(s) && s > 0 ? s * 1000 : 1500;
}

/**
 * Calls the first provider that answers with valid JSON. A 429 or 5xx is retried once on the same
 * provider when the wait is short; otherwise the request moves on to the next provider.
 * `reasoning` ('low' | 'medium' | 'high') is sent to gpt-oss models on Groq, which support it.
 */
export async function chatJSON(system, user, { maxTokens = 2200, reasoning } = {}) {
  const errors = [];
  for (const p of active()) {
    const body = {
      model: p.model(),
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    };
    if (reasoning && p.name === 'Groq' && /gpt-oss/.test(p.model())) body.reasoning_effort = reasoning;
    const send = () =>
      transport ? transport(p, body) : fetch(p.url(), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key()}` }, body: JSON.stringify(body) });
    try {
      let res = await send();
      if (!res.ok && (res.status === 429 || res.status >= 500)) {
        const wait = retryDelay(res);
        if (wait <= RETRY_CAP_MS) {
          await sleep(wait);
          res = await send();
        }
      }
      if (!res.ok) {
        errors.push(`${p.name} HTTP ${res.status}${res.status === 429 ? ' (rate limited)' : res.status === 503 ? ' (overloaded)' : ''}`);
        continue;
      }
      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      return { json: extractJson(content), provider: p.name, model: p.model() };
    } catch (e) {
      errors.push(`${p.name}: ${e.message || e}`);
    }
  }
  if (!errors.length) throw new Error('No LLM key configured. Set GROQ_API_KEY and/or GEMINI_API_KEY.');
  throw new Error(`All LLM providers failed (${errors.join('; ')})`);
}

/** Shrinks payloads for the LLM: an array of more than 4 identical elements becomes {"__array_of": N, "each": X}. */
export function compact(v) {
  if (Array.isArray(v)) {
    if (v.length > 4) {
      const first = JSON.stringify(v[0]);
      if (v.every((x) => JSON.stringify(x) === first)) return { __array_of: v.length, each: compact(v[0]) };
    }
    return v.map(compact);
  }
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = compact(v[k]);
    return o;
  }
  return v;
}

function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h;
}

const LANG_NOTE = (lang) =>
  lang && !/^(javascript|typescript)$/.test(lang)
    ? `The code is ${lang}. Express JSON arguments the way that language would receive them (objects as dicts/maps/structs, null as None/nil).`
    : '';

export async function llmTests(block, requirements, { max = 8 } = {}) {
  const system =
    'You are a senior QA engineer. You write precise, executable test cases for ONE function of a source repository. ' +
    'Reply with a JSON object: {"tests":[{"title":string,"category":"happy_path|boundary|business_rule|malformed|security","args":[...],"expect":{"type":"accepts|rejects|handles|equals|subset","value":any},"rationale":string,"requirement":string|null,"mode":"isolated|integrated"}]}. ' +
    '"args" is the positional argument list as JSON (do not include self/this). Use the string "__MOCK__" for response/next/callback parameters. ' +
    '"accepts" = valid input must succeed, "rejects" = must raise/throw deliberately, return an error value or respond 4xx, "handles" = must not crash. ' +
    'Use "equals"/"subset" only when the expected output is certain from the code. Cover the stated requirements first, then edge cases. ' +
    LANG_NOTE(block.lang);
  const user = JSON.stringify({
    function: block.name,
    language: block.lang || 'javascript',
    file: block.file,
    parameters: block.params,
    ioContract: block.io,
    downstream: block.sideEffects,
    requirements: (block.requirements || []).map((r) => r.text).concat(requirements || []).slice(0, 8),
    code: block.code,
    maxTests: max
  });
  const { json, provider } = await chatJSON(system, user, { maxTokens: 2000 });
  return { cases: normalizeCases(json.tests, block, provider, max, 'l'), provider };
}

/** Validates LLM-written cases and converts them to the internal test-case shape. */
export function normalizeCases(list, block, provider, max, prefix = 'l') {
  const out = [];
  for (const t of Array.isArray(list) ? list : []) {
    if (!t || !Array.isArray(t.args) || !t.expect || !EXPECTS.has(t.expect.type)) continue;
    out.push({
      id: prefix + Math.abs(hash(block.id + t.title + JSON.stringify(t.args))).toString(36),
      source: 'llm',
      provider,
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

/**
 * AI inject node: builds input JSON for `block` (the node the AI node feeds) from the data that
 * really flows into it from the upstream node, plus an optional instruction from the user.
 */
export async function llmBridge(block, { upstream, instruction, requirements, count = 3, description }) {
  const system =
    'You are a senior QA engineer testing ONE function (a node in a workflow). You receive its code, a sample payload showing the shape of its input ' +
    '(the real arguments its caller passes, the caller\'s output, or an example derived from the code), an optional description of what the function is supposed to do, and an optional instruction. ' +
    'First write "description": 1-2 plain sentences on what the function does and what payload it expects (if a description is given, keep it and only correct obvious errors). ' +
    'Then write test inputs. Keep the same shape and field names as the sample payload so they are realistic, and vary values to probe the function: ' +
    'the realistic case, edge values, values that break business rules, and malformed data. If an instruction is given, follow it first. ' +
    'Reply with JSON: {"description":string,"cases":[{"title":string,"category":"happy_path|boundary|business_rule|malformed|security","args":[...],"expect":{"type":"accepts|rejects|handles|equals|subset","value":any},"rationale":string,"requirement":string|null}]}. ' +
    '"args" is the positional argument list for the target (do not include self/this). Use "__MOCK__" for response/next/callback parameters. ' +
    '"accepts" = must succeed, "rejects" = must raise/throw deliberately, return an error value or respond 4xx, "handles" = must not crash. ' +
    LANG_NOTE(block.lang);
  const user = JSON.stringify({
    target: { name: block.name, language: block.lang || 'javascript', file: block.file, parameters: block.params, ioContract: block.io, code: block.code },
    samplePayload: upstream
      ? {
          source: upstream.relation === 'args' ? `arguments ${upstream.fromName} passes to ${block.name}` : upstream.relation === 'output' ? `output of ${upstream.fromName}` : 'example derived from the code',
          sample: compact(upstream.sample)
        }
      : null,
    description: description || null,
    instruction: instruction || null,
    requirements: (block.requirements || []).map((r) => r.text).concat(requirements || []).slice(0, 8),
    count
  });
  const { json, provider } = await chatJSON(system, user, { maxTokens: 2400 });
  return { cases: normalizeCases(json.cases || json.tests, block, provider, count, 'a'), provider, description: typeof json.description === 'string' ? json.description.slice(0, 500) : null };
}

/**
 * AI inject node, second half: after the target block ran, the LLM reviews every input/output pair
 * against the code and the requirements and says whether the behaviour is correct.
 */
export async function llmAnalyse(block, { items, requirements, upstream, description }) {
  const system =
    'You are a senior engineer reviewing test results for ONE function. For each case you get the input that was injected, what the function actually did ' +
    '(returned value, HTTP response, error, and calls it made to other functions), and the automatic check result. ' +
    'Judge from the code and the requirements whether the actual behaviour is correct. ' +
    'Verdicts: "correct" (behaviour is right for this input), "bug" (the function should have behaved differently, e.g. accepted invalid data, wrong total, crashed), ' +
    '"suspicious" (possibly wrong, depends on intent), "bad_test" (the expectation itself was wrong, behaviour is fine). ' +
    'Reply with JSON: {"summary":string (2-3 sentences, plain language),"cases":[{"id":string,"verdict":"correct|bug|suspicious|bad_test","explanation":string (one sentence, name the field and value)}],"fixes":[string (concrete code change, max 3)]}.';
  const user = JSON.stringify({
    function: { name: block.name, language: block.lang || 'javascript', file: block.file, code: block.code },
    supposedTo: description || null,
    requirements: (block.requirements || []).map((r) => r.text).concat(requirements || []).slice(0, 8),
    upstream: upstream ? { from: upstream.fromName, relation: upstream.relation } : null,
    cases: items.map((i) => ({ id: i.id, title: i.title, input: compact(i.args), expected: i.expect, actual: compact(i.actual), check: i.check }))
  });
  const { json, provider } = await chatJSON(system, user, { maxTokens: 1800 });
  const verdicts = {};
  for (const c of Array.isArray(json.cases) ? json.cases : []) {
    if (!c || typeof c.id !== 'string') continue;
    const v = ['correct', 'bug', 'suspicious', 'bad_test'].includes(c.verdict) ? c.verdict : 'suspicious';
    verdicts[c.id] = { verdict: v, explanation: String(c.explanation || '').slice(0, 300) };
  }
  return {
    provider,
    summary: String(json.summary || '').slice(0, 600),
    verdicts,
    fixes: (Array.isArray(json.fixes) ? json.fixes : []).map((f) => String(f).slice(0, 300)).slice(0, 3)
  };
}

/**
 * Languages other than JS/TS cannot run inside Forge, so an LLM traces the code like an interpreter.
 * One call simulates several inputs for the same block. Results are labelled `simulated`.
 */
export async function llmSimulate(block, source, callees, items, mode) {
  const system =
    `You are a precise ${block.lang || 'code'} interpreter. You are given ONE function, the functions it calls, and a list of inputs. ` +
    'For each input, trace the code exactly as it would run and report what happens. Do not guess beyond what the code does. ' +
    (mode === 'integrated'
      ? 'Callee functions run for real using the provided bodies. Third-party libraries, databases and network clients are mocked: they return plausible success values unless a mock override is given. '
      : 'Callee functions listed under "callees" do NOT run. Treat each as a mock that returns a plausible value for its name (or the override from "mocks"). Third-party clients are mocked the same way. ') +
    'Report crash=true only for unhandled runtime failures the code did not raise on purpose (null/None dereference, KeyError/IndexError, TypeError, ZeroDivision, panic, NullPointerException). ' +
    `Use the exact semantics of ${block.lang || 'the language'} (for example in Python empty dicts, lists and strings are falsy, and "x" in s is a substring test). ` +
    'Reply with JSON: {"results":[{"id":string,"trace":string,"outcome":"returned"|"threw","value":any,"error":{"name":string,"message":string,"crash":boolean}|null,"res":{"status":number,"body":any}|null,"calls":[{"target":string,"args":[...],"returned":any,"stub":"repo"|"external"|false}]}]}. ' +
    '"res" is only for HTTP handlers that return or write a response. "calls" lists every call that leaves this function, in order, with the arguments actually passed. ' +
    '"trace" comes first: list each condition in the order it is evaluated with its true/false value for this input, then the line that ends the function. Decide outcome and value only from that trace. ' +
    'Inputs may contain {"__array_of": N, "each": X}: it stands for an array of N copies of X (so its length is N). ' +
    'Compute arithmetic exactly and step by step before writing the value.';
  const user = JSON.stringify({
    function: { name: block.name, params: block.params, code: source },
    callees,
    mode,
    inputs: items.map((i) => ({ id: i.id, args: compact(i.args), mocks: i.mocks && Object.keys(i.mocks).length ? compact(i.mocks) : undefined }))
  });
  const { json, provider, model } = await chatJSON(system, user, { maxTokens: 6000, reasoning: 'medium' });
  const byId = new Map();
  for (const r of json.results || []) {
    if (!r || typeof r.id !== 'string') continue;
    const threw = r.outcome === 'threw';
    byId.set(r.id, {
      outcome: threw ? 'threw' : 'returned',
      value: threw ? undefined : r.value,
      error: threw ? { name: String(r.error?.name || 'Error'), message: String(r.error?.message || ''), crash: !!r.error?.crash } : undefined,
      res: r.res && typeof r.res.status === 'number' ? { status: r.res.status, body: r.res.body } : null,
      calls: (Array.isArray(r.calls) ? r.calls : []).slice(0, 16).map((c) => ({ target: String(c.target || '?'), args: c.args, returned: c.returned, stub: c.stub === 'repo' || c.stub === 'external' ? c.stub : false })),
      logs: r.trace ? [`trace: ${String(r.trace).slice(0, 400)}`] : [],
      simulated: true,
      provider,
      model
    });
  }
  return byId;
}

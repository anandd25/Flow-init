import Resolver from '@forge/resolver';
import { getState, ingest, generate, runCases, runAll, inject, syncReport, getSummary, saveAiNode, deleteAiNode, aiInject } from './lib/service.js';

// `.default` covers plain-Node ESM/CJS interop (used by scripts/devserver.mjs); the Forge bundler passes the class directly.
const resolver = new (Resolver.default || Resolver)();

const scopeOf = (req) => req.context?.extension?.issue?.key || req.payload?.scope || 'global';
const issueOf = (req) => req.context?.extension?.issue?.key || req.payload?.scope || null;

// Resolver errors are returned as { error } so the UI can show the real message.
const define = (name, fn) =>
  resolver.define(name, async (req) => {
    try {
      return await fn(req);
    } catch (e) {
      console.error(name, e);
      return { error: e && e.message ? e.message : String(e) };
    }
  });

define('getState', (req) => getState(scopeOf(req)));
define('ingest', (req) => ingest(scopeOf(req), req.payload || {}, issueOf(req)));
define('generateTests', (req) => generate(scopeOf(req), req.payload.blockId, { useLLM: true }));
define('runTests', (req) => runCases(scopeOf(req), req.payload.blockId, { caseIds: req.payload.caseIds, mode: req.payload.mode }));
define('runAll', (req) => runAll(scopeOf(req), { mode: req.payload?.mode }));
define('inject', (req) => inject(scopeOf(req), req.payload.blockId, req.payload));
define('getSummary', (req) => getSummary(scopeOf(req)));
define('syncReport', (req) => syncReport(scopeOf(req), issueOf(req)));
define('saveAiNode', (req) => saveAiNode(scopeOf(req), req.payload.node));
define('deleteAiNode', (req) => deleteAiNode(scopeOf(req), req.payload.id));
define('aiInject', (req) => aiInject(scopeOf(req), req.payload || {}));

export const handler = resolver.getDefinitions();

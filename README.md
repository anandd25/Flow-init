# ContextFlow Canvas

A Forge app for Jira. It reads a GitHub repository, turns the functions into connected **blocks on a canvas**, generates test cases for every block, and lets you **inject any payload into any block** to see what it does and which downstream blocks it reaches.

Built for Codegeist 2026 (category: Apps for Software Teams).

## What it does

1. **Map a repo.** Paste a public GitHub URL (JavaScript or TypeScript) or load the built-in demo checkout service. The backend parses every file with an AST parser, finds functions, route handlers and class methods, resolves imports and calls across files, and draws the result as a left-to-right flow (`checkoutHandler → validateOrder → calculateTotals → applyDiscount → …`).
2. **Read the requirements.** When opened from a Jira issue, the description is scanned for requirement sentences ("must", "cannot exceed", …) and matched to the blocks that implement them.
3. **Generate tests per block.** Each block gets happy-path, boundary, business-rule, malformed-input and security cases. Inputs are derived from the fields the function reads, its guard clauses (`if (qty < 0) …`), and numeric rules in the requirements (for example "cannot exceed 50%"). With an LLM key set, an LLM writes additional cases from the code and the requirements.
4. **Run them in a sandbox.** Each case runs in a locked-down `vm` context in one of two modes:
   - **isolated:** only the selected block is real. Every other block and every third-party client (database, Stripe, `fetch`) is a recording stub.
   - **integrated:** the selected block and everything it calls run for real. Only third-party clients are stubbed.
5. **Inject.** Open the *Inject* tab of a block (or click an arrow) and send your own arguments and mock return values. The result shows the output, any error, the HTTP response for route handlers, and every downstream call with its arguments. The blocks that ran light up on the canvas.
6. **Report.** *Post to Jira* writes a block-by-block report, including requirements that no test checks, as an issue comment.
7. **Rovo and MCP.** The `ContextFlow Test Architect` agent and a `rovo:mcp` module expose the same operations (map, summarize, generate, run/inject, report) to Rovo chat and MCP clients.

## How the checks decide pass or fail

Generated cases carry an expectation instead of a hard-coded output:

| Expectation | Passes when |
| --- | --- |
| `accepts` | no crash, no deliberate error, no `{ valid:false }`/`{ error }` result, no 4xx response |
| `rejects` | the block throws deliberately, returns an error shape, or responds 4xx. A `TypeError` is **not** a clean rejection |
| `handles` | the block does not crash or time out (either outcome is fine) |
| `equals` / `subset` | output matches (LLM-written cases only) |

This finds real defects (missing validation, crashes on `null`, rules from the ticket that the code does not enforce). It cannot know business intent on its own, so a failing case is a lead to review, not proof of a bug.

## Setup

Prerequisites: Node.js 20+, the Forge CLI (`npm i -g @forge/cli`) and a Forge developer site (`forge login`, `forge site provision`).

```bash
npm run install:all      # backend + Custom UI dependencies
npm run build:ui         # builds static/canvas/dist
forge register           # writes app.id into manifest.yml
forge lint
forge deploy
forge install --demo-site    # or: forge install, choose Jira
```

After installing, open any Jira issue, choose the **ContextFlow Canvas** panel (the issue panel button), and press **Load demo repo**. The same UI is available as a Jira full page ("ContextFlow Canvas" in Apps).

### Optional variables

```bash
forge variables set --encrypt LLM_API_KEY <key>      # enables LLM test generation
forge variables set LLM_MODEL gpt-4o-mini            # default
forge variables set LLM_BASE_URL https://openrouter.ai/api/v1   # default is https://api.openai.com/v1
forge variables set --encrypt GITHUB_TOKEN <token>   # raises the GitHub rate limit, allows private repos
forge deploy
```

The manifest allows egress to `api.openai.com` and `openrouter.ai` only. Add other hosts under `permissions.external.fetch.backend` if you use another provider.

### Rovo agent and MCP

- Open Rovo chat and select **ContextFlow Test Architect**. Try: *"Map the demo checkout repo and show me which blocks fail."*
- External MCP clients: an admin enables the tools under *Atlassian Administration → Apps → Sites → your site → Connected apps → ContextFlow Canvas*. The endpoint is `https://mcp.atlassian.com/forge/<appId>` where `<appId>` is the UUID part of `app.id` in `manifest.yml`.

## Local development (no Forge needed)

```bash
npm run selftest                                # engine check on the demo repo
npm run dev:server                              # resolvers with in-memory storage on :8787
npm --prefix static/canvas run dev              # UI with hot reload, proxies to :8787
node --no-warnings scripts/apitest.mjs          # API checks (dev server must be running)
node --no-warnings scripts/repotest.mjs expressjs/express lib   # robustness on a real repo
```

Locally only the demo repository works. GitHub, Jira and LLM calls need the Forge runtime.

## Limits you should know about

- **Languages:** JavaScript and TypeScript (types are stripped with sucrase). Decorators (NestJS) are not parsed yet; such files are skipped and listed as parse errors.
- **Repo size:** the first 40 relevant source files, 60 KB each, and at most 14 blocks are shown (the highest scoring functions; calls through hidden functions are collapsed into direct links).
- **Execution safety:** blocks run in a Node `vm` context with no host objects and string code generation disabled. `vm` is not a hard security boundary, so only map repositories you are willing to execute inside your Forge app's runtime. A stronger option is an external isolated runner.
- **Timeouts:** Forge resolvers have a 25 s limit. *Run all* stops after about 17 s and reports how many cases ran. Run it again to continue.
- **Mocks are generic.** Stubs return a number-like object with common fields (`ok`, `id`, `status: "succeeded"`, `total`). Override any of them with the mock field in the Inject tab.
- **`app.rovo` metadata:** Atlassian requires it for `rovo:mcp` apps from 2027-01-05, but the Forge CLI schema available when this was built (v14.2.0) rejects the key. See the comment at the bottom of `manifest.yml` and add it once your CLI accepts it.
- **Not yet verified inside Forge:** the engine, resolvers and actions were tested in plain Node (and as an esbuild bundle). Deploy-time behaviour such as KVS limits, the `vm` module in the Forge runtime and the Custom UI in the Jira iframe still needs a run on your site. `node scripts/validate-manifest.mjs` checks the manifest against the CLI schema; only the missing `app.id` (set by `forge register`) is reported.
- **Teamwork Graph:** not integrated. Requirements currently come from the Jira issue description. Linked Confluence pages and PRs are not read.
- **Heuristic tests are labelled "static".** Only cases written by the configured LLM are labelled "AI".

## Project layout

```
manifest.yml                 modules, scopes, egress
src/index.js                 resolver for the Custom UI
src/actions.js               Rovo actions / MCP tools
src/lib/parser.js            AST parsing (acorn, sucrase for TS)
src/lib/graph.js             call graph, block selection, argument propagation
src/lib/testgen.js           test generation and result evaluation
src/lib/sandbox.js           isolated / integrated execution
src/lib/llm.js               optional LLM test generation
src/lib/service.js           orchestration and storage
src/demo/checkoutRepo.js     built-in sample repo with planted defects
static/canvas/               React + React Flow Custom UI
resource/agent/prompts/      Rovo agent prompt
scripts/                     selftest, dev server, API and robustness tests
```

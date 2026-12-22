# Flow-init

A Forge app for Jira, built for developers. It reads a GitHub repository in any common language, turns the functions into connected **blocks on a canvas**, generates test cases for every block, and lets you **inject any payload between blocks** to see what each block does and what reaches the blocks after it.

Built for Codegeist 2026 (category: Apps for Software Teams). See [ABOUT.md](ABOUT.md) for the project story.

> **LLMs:** due to constrained funds, this project uses free-tier LLMs only: **Groq** as the primary model and **Google Gemini** as the fallback.

## What it does

1. **Map a repo.** Paste a public GitHub URL or load one of the two built-in demos (the same checkout service in JavaScript and in Python/Flask). Functions, methods and route handlers are extracted, calls between them are resolved across files, and the result is drawn as a left-to-right flow (`checkout → validate_order → calculate_totals → apply_discount → …`).
2. **Read the requirements.** When opened from a Jira issue, the description is scanned for requirement sentences ("must", "cannot exceed", …) and matched to the blocks that implement them.
3. **Generate tests per block.** Each block gets happy-path, boundary, business-rule, malformed-input and security cases, derived from the fields the function reads, its guard clauses (`if qty < 0: raise …`) and numeric rules in the requirements. With a Groq or Gemini key, the LLM writes additional cases from the code and the requirements.
4. **Run them.** Each case runs in one of two modes:
   - **isolated:** only the selected block runs. Every other block and every third-party client (database, Stripe, HTTP) is mocked and its calls are recorded.
   - **integrated:** the selected block and everything it calls run. Only third-party clients are mocked.
5. **Inject between blocks.** Open the *Inject* tab of a block, or click an arrow, and send your own arguments and mock return values. The result shows the output, any error, the HTTP response for route handlers, and every downstream call with its arguments. The blocks that ran light up on the canvas.
6. **Report.** *Post to Jira* writes a block-by-block report, including requirements that no test checks, as an issue comment.
7. **Rovo and MCP.** The `Flow-init Test Architect` agent and a `rovo:mcp` module expose the same operations (map, summarize, generate, run/inject, report) to Rovo chat and MCP clients.

## Languages

| Language | Mapping | Runs |
| --- | --- | --- |
| JavaScript, TypeScript | AST (acorn; TypeScript types stripped with sucrase) | **real execution** in a locked-down Node `vm` sandbox |
| Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust, Swift, Scala, C, C++, Dart, Lua, Elixir | text-based extractor (functions, methods, classes, calls, guards, loop variables, constants) | **simulated** by the LLM, labelled "simulated" |
| TypeScript the AST parser rejects (for example NestJS decorators) | text-based extractor | simulated |

Route detection covers Express-style `router.post(...)`, Flask/FastAPI decorators (`@app.route`, `@router.post`), Spring (`@PostMapping`), ASP.NET (`[HttpPost]`), NestJS (`@Post()`), and Go/gin-style `r.POST("/x", handler)`.

Forge functions only run Node.js, so other languages cannot be executed inside the app. For those, the LLM traces the code for each input and reports the result, the error and the downstream calls. A simulated result is a careful prediction, not an execution: check failures before treating them as bugs.

## LLM setup (free tier)

```bash
forge variables set --encrypt GROQ_API_KEY <key>      # https://console.groq.com  (primary)
forge variables set --encrypt GEMINI_API_KEY <key>    # https://aistudio.google.com (fallback)
forge deploy
```

- Groq is called first. On a rate limit (HTTP 429), another error, or invalid JSON, the same request goes to Gemini.
- Both use their OpenAI-compatible chat endpoints (`api.groq.com/openai/v1`, `generativelanguage.googleapis.com/v1beta/openai`), which are the only LLM hosts allowed in `manifest.yml`.
- Free-tier model names and quotas change often. Defaults are `openai/gpt-oss-120b` (Groq) and `gemini-3.5-flash-lite` (Gemini); override them without code changes:
  `forge variables set GROQ_MODEL <model>` / `forge variables set GEMINI_MODEL <model>`.
- Free tiers have low daily request limits. Simulation sends up to 6 inputs per LLM call to save quota.
- Without any key, test generation uses static analysis, JS/TS still runs for real, and simulated languages show "could not run" with instructions.

## Setup

Prerequisites: Node.js 20+, the Forge CLI (`npm i -g @forge/cli`) and a Forge developer site (`forge login`, `forge site provision`).

```bash
npm run install:all      # backend + Custom UI dependencies
npm run build:ui         # builds static/canvas/dist
forge register           # writes app.id into manifest.yml
forge lint
forge deploy
forge install --demo-site
```

Open any Jira issue, choose the **Flow-init** panel, and press **Demo: JS** or **Demo: Python**. The same UI is available as a Jira full page ("Flow-init" in Apps).

Optional: `forge variables set --encrypt GITHUB_TOKEN <token>` raises the GitHub rate limit and allows private repositories.

### Rovo agent and MCP

- Open Rovo chat and select **Flow-init Test Architect**. Try: *"Map the Python demo and show me which blocks fail."*
- External MCP clients: an admin enables the tools under *Atlassian Administration → Apps → Sites → your site → Connected apps → Flow-init*. The endpoint is `https://mcp.atlassian.com/forge/<appId>` where `<appId>` is the UUID part of `app.id` in `manifest.yml`.

## What gets tested

Every function is classified when the repo is mapped:

| Class | Meaning | On the canvas |
| --- | --- | --- |
| returns a value | it returns a result, a validation outcome, an HTTP response… | shown first, tested (`↩ returns` badge) |
| write-only | its job is a database / external write and it has no logic of its own (no guards, no calls to other repo functions, no deliberate errors) | greyed out, **not tested**: its only output is the write, and Flow-init never connects to real databases |
| returns nothing | no return value and no observable write | low priority, only shown when a workflow calls it |

Functions with their own logic that also write (for example a payment function that validates input, then calls Stripe) are tested, with the external call mocked and recorded. Write-only functions should be covered by integration tests against a real or containerised database, which is outside the scope of this app.

## How the checks decide pass or fail

| Expectation | Passes when |
| --- | --- |
| `accepts` | no crash, no deliberate error, no `{ valid:false }`/`{ error }` result, no 4xx response |
| `rejects` | the block raises/throws deliberately, returns an error shape, or responds 4xx. A `TypeError`/`KeyError`-style crash is **not** a clean rejection |
| `handles` | the block does not crash or time out |
| `equals` / `subset` | output matches (LLM-written cases only) |

This finds missing validation, crashes on `null`/`None`, and rules from the ticket that the code does not enforce. It cannot know business intent on its own, so a failing case is a lead to review, not proof of a bug.

## Local development (no Forge needed)

```powershell
npm run dev:server                      # resolvers with in-memory storage on :8787
npm --prefix static/canvas run dev      # UI with hot reload, proxies to :8787
```

Locally, the demos and public GitHub repositories work. To try the LLMs locally, copy `.env.example` to `.env` and fill in the keys. The dev server loads it on start (shell variables take precedence):

```powershell
Copy-Item .env.example .env   # then edit .env
npm run dev:server            # prints which keys were loaded
```

`.env` is git-ignored. Forge does not read it; in Forge use `forge variables set --encrypt ...`.

If port 8787 is busy, free it with
`Get-NetTCPConnection -LocalPort 8787 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`.

Tests:

```bash
npm run selftest                                   # JS engine on the demo repo
node --no-warnings scripts/polytest.mjs            # other languages + Groq→Gemini fallback (fake transport)
node --no-warnings scripts/tstest.mjs              # TypeScript and decorator fallback
node --no-warnings scripts/apitest.mjs             # resolver API (dev server must be running)
node --no-warnings scripts/repotest.mjs tiangolo/full-stack-fastapi-template backend/app
node --no-warnings scripts/validate-manifest.mjs   # manifest against the Forge CLI schema
```

## Limits you should know about

- **Simulated runs** for non-JS languages depend on the LLM reading the code correctly. They are labelled everywhere (canvas, drawer, Rovo answers, Jira report).
- **Extraction outside JS/TS is text-based**, not a compiler. Unusual formatting, macros, generated code or heavy metaprogramming can produce missing or wrong links.
- **Repo size:** the first 40 relevant source files (60 KB each) and at most 14 blocks. Block selection follows workflows from entry points and leaves out shared utilities (error builders, DB getters, loggers).
- **Execution safety (JS/TS):** blocks run in a Node `vm` context with no host objects and string code generation disabled. `vm` is not a hard security boundary, so only map repositories you are willing to execute inside your app's runtime.
- **Timeouts:** Forge resolvers have a 25 s limit. *Run all* stops early and reports how many cases ran; run it again to continue. Simulated blocks take a few seconds each.
- **Mocks are generic.** Stubs return plausible success values. Override them with the mock field in the Inject tab.
- **Teamwork Graph:** not integrated. Requirements come from the Jira issue description only.
- **`app.rovo` metadata:** required for `rovo:mcp` apps from 2027-01-05, but Forge CLI v14.2.0 rejects it. See the comment at the bottom of `manifest.yml`.
- **Not yet verified inside Forge or against the live Groq/Gemini APIs.** The fallback logic is tested with a fake transport.

## Project layout

```
manifest.yml                  modules, scopes, egress
src/index.js                  resolver for the Custom UI
src/actions.js                Rovo actions / MCP tools
src/lib/parser.js             JS/TS AST parsing (acorn, sucrase)
src/lib/polyglot.js           extractor for Python, Go, Java, C#, Ruby, PHP, Rust and others
src/lib/graph.js              call graph, block selection, argument propagation
src/lib/testgen.js            test generation and result evaluation
src/lib/sandbox.js            JS/TS isolated / integrated execution
src/lib/llm.js                Groq → Gemini client, LLM test generation and simulation
src/lib/service.js            orchestration and storage
src/demo/                     built-in demo repos (JS and Python) with planted defects
static/canvas/                React + React Flow Custom UI
resource/agent/prompts/       Rovo agent prompt
scripts/                      tests, dev server, manifest validation
```

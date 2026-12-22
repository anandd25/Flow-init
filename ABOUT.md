# About the project

## Inspiration

Reviewing a change means following data through code you did not write: a request enters a handler, passes a validator, gets priced, charged and saved. Unit tests check pieces in isolation, and the Jira ticket that says "discount cannot exceed 50%" sits in another tab. We wanted to see the workflow, poke any step of it with a real input, and know which ticket requirement that step is supposed to honour.

## What it does

Flow-init is a Forge app for Jira, built for developers. It reads a GitHub repository in JavaScript, TypeScript, Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust and other common languages, and draws it as a workflow of connected blocks, one per function. For every block it:

- generates test cases (happy path, boundary, business rule, malformed input, security) from the code's own guard clauses and from the requirements in the Jira issue;
- runs them isolated (everything downstream mocked) or integrated (downstream blocks run too);
- lets you inject your own payload between any two blocks and shows the output, errors, and every downstream call with its arguments, lighting up the path it took on the canvas;
- posts a block-by-block report back to the Jira issue.

The same operations are available to the **Flow-init Test Architect** Rovo agent and as **MCP tools** through the `rovo:mcp` module.

## How we built it

- **Forge:** Jira issue panel and global page (Custom UI with React and React Flow), resolvers, Forge KVS storage, a `rovo:agent`, five `action` modules, and a `rovo:mcp` module exposing them.
- **Mapping:** JavaScript and TypeScript are parsed into an AST (acorn, sucrase for types). Other languages use a text-based extractor that finds functions, methods, classes, calls, guard clauses, loop variables and constants, and recognises routes in Express, Flask, FastAPI, Spring, ASP.NET, NestJS and gin.
- **Execution:** JavaScript and TypeScript blocks run for real in a locked-down Node `vm` sandbox with recording stubs. Forge only runs Node.js, so blocks in other languages are simulated: the LLM traces the code for each input. Simulated results are always labelled.
- **LLMs:** due to constrained funds, we used **free-tier LLMs only**. **Groq** is the primary model and **Google Gemini** is the automatic fallback when Groq is rate-limited or fails. Both are called through their OpenAI-compatible endpoints, and model names are Forge variables so they can follow free-tier changes. Without any key the app still works, using static analysis for test generation.

## What it tests, and what it doesn't

Flow-init puts the functions that **return something valuable** first: a validation result, a computed total, a parsed object, an HTTP response. Their output can be checked, so that is where generated tests and the AI analyser find real bugs.

Functions that **only write to a database or external system** (for example `saveOrder`, which does nothing but `insertOne`) are shown greyed out and marked **not tested**. Their only output is the write itself, and Flow-init never connects to real databases or services, so there is nothing meaningful to check. Testing them properly needs an integration test against a real or containerised database, which is outside what a Jira app should do. Instead, Flow-init tests the functions that prepare the data those writes receive. Functions that have their own logic and also call a database or API (for example `chargeCard`, which validates the token before charging) are still tested, with the call mocked and its arguments recorded.

## Challenges

- Turning dozens of functions into a readable workflow. Picking the top-scoring functions gave a canvas full of `NewError` and `GetDB`. We now follow workflows from entry points and leave out shared utilities.
- Running other languages inside a Node-only platform, and being honest about it: simulated runs are batched to save free-tier quota and are marked wherever they appear.
- Free-tier limits: low daily quotas, models that get renamed or retired, and 429s. Hence the Groq → Gemini fallback and configurable model names.
- Staying inside the 25-second resolver limit when running every test on the canvas.

## What we learned

Deriving tests from the code's own guards plus the ticket's rules finds real gaps quickly (accepted negative quantities, discounts above the allowed limit, crashes on null input). The value is less in writing tests and more in seeing where in the flow a rule is not enforced.

## What's next

- Real execution for Python and other languages through an external runner.
- Teamwork Graph: pull linked Confluence specs and pull requests as requirements.
- Saved test suites per commit, and a check that runs them on new pull requests.

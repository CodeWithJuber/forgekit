# Plan: One provider for the text runner

## Files that change

- `src/llm.js`: `resolveHttpProvider({ root })` gains the OpenRouter step; `httpModelFor` resolves
  OpenRouter ids; the "no provider" error lists `OPENROUTER_API_KEY`.
- `src/providers.js`: `BUILTIN_PROVIDERS.openrouter` states `format: "openai"`.
- `src/adjudicate.js`: optional `onFail(reason)` side channel and `FAIL_REASON_MAX_CHARS`.
- `src/route.js`: `complexityLLM` passes `onFail`; `routeTask` adds `provenance.fallback` and a
  reason line when a requested text vote fell back.
- `test/llm.test.js`, `test/route.test.js`: unit tests.
- `test/openrouter_runner.test.js` (new): CLI regression against a 127.0.0.1 stub.

## Order of the work

1. Write the failing tests (FR-001, FR-002, FR-003, FR-004, FR-006, FR-007, FR-008, FR-009, FR-010) — `test/llm.test.js`, `test/route.test.js`, `test/openrouter_runner.test.js`
2. Add the OpenRouter step and model resolution to the runner (FR-001, FR-002, FR-004, FR-005, FR-006) — `src/llm.js`, `src/providers.js`
3. Add the failure side channel to adjudicate (FR-007) — `src/adjudicate.js`
4. Report the fallback reason in the route result (FR-008, FR-010) — `src/route.js`
5. Review follow-up: write the failing base-URL trust and OpenAI-versus-OpenRouter tests (FR-011, FR-012) — `test/llm.test.js`
6. Review follow-up: pin the OpenRouter base URL to openrouter.ai or loopback, with a notice and an injectable spawner (FR-011) — `src/llm.js`

## Tests that prove it

- Unit: OpenRouter-only env and an explicit `.forge/providers.json` give the OpenRouter target; an Anthropic key still wins; a selected OpenRouter without its key falls through (FR-001, FR-002)
- Unit: table-driven agreement of `resolveHttpProvider()` and `activeProvider()` for each provider kind, and both empty with nothing set (FR-003)
- Unit: `httpModelFor` on OpenRouter for override, pin, prefixed id, tier key, bare snapshot id, no model and an unknown bare id; OpenAI unchanged (FR-004)
- Unit: the error lists `OPENROUTER_API_KEY` (FR-006)
- Unit: `onFail` reasons for a throwing runner, no JSON, a parser rejection, and a secret-bearing message; `routeTask` provenance with and without a requested vote (FR-007, FR-008)
- CLI: `forge route --json` against the stub — one request, bearer header, prefixed model, vote applied; a 500 stub gives a fallback reason; no provider gives the "no LLM provider" reason in JSON and human output (FR-005, FR-009, FR-010)
- Unit: hostile, look-alike, plain-http, credential-bearing and malformed base URLs fall back to the default with a key-free notice; loopback and openrouter.ai paths are kept; an injected spawner shows the only keyed request goes to the default host (FR-011)
- Unit: OpenAI and OpenRouter keys without an Anthropic credential select OpenRouter (FR-012)

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the change uses only Node built-ins (`node:http` in the test) and adds no dependency.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because there is no native helper; the change is pure JavaScript.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because the OpenRouter CLI regression and the agreement test fail on the unchanged runner (it returns null for OpenRouter) and pass after.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, env var or MCP tool changes; the batch coordinator adds the changelog entry and any prose updates outside this unit's files.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the change adds no brand string; the CLI test reads the binary path from the repo, not a brand literal.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the only credential is the person's own OpenRouter API key, read from the variable they set and sent only to OpenRouter, exactly as the runner already does for Anthropic, OpenAI and Gemini keys; no vendor login or session token is read, stored or proxied.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because it adds no skill or rule.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the one new limit, `FAIL_REASON_MAX_CHARS`, is labelled hand-set.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no learned formula is involved.
- C10 (SHOULD keep each change small enough to review alone.): pass because it touches four source files by a few lines each and adds one test file.

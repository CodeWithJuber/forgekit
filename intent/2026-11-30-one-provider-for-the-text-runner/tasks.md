# Tasks: One provider for the text runner

<!-- From plan.md by forge sdlc tasks. Tick a task when it is done; [P] tasks share no file. -->

- [x] T001 Write the failing tests (FR-001, FR-002, FR-003, FR-004, FR-006, FR-007, FR-008, FR-009, FR-010) — `test/llm.test.js`, `test/route.test.js`, `test/openrouter_runner.test.js`
- [x] T002 Add the OpenRouter step and model resolution to the runner (FR-001, FR-002, FR-004, FR-005, FR-006) — `src/llm.js`, `src/providers.js`
- [x] T003 [P] Add the failure side channel to adjudicate (FR-007) — `src/adjudicate.js`
- [x] T004 [P] Report the fallback reason in the route result (FR-008, FR-010) — `src/route.js`
- [x] T005 Test: Unit: OpenRouter-only env and an explicit `.forge/providers.json` give the OpenRouter target; an Anthropic key still wins; a selected OpenRouter without its key falls through (FR-001, FR-002)
- [x] T006 Test: Unit: table-driven agreement of `resolveHttpProvider()` and `activeProvider()` for each provider kind, and both empty with nothing set (FR-003)
- [x] T007 Test: Unit: `httpModelFor` on OpenRouter for override, pin, prefixed id, tier key, bare snapshot id, no model and an unknown bare id; OpenAI unchanged (FR-004)
- [x] T008 Test: Unit: the error lists `OPENROUTER_API_KEY` (FR-006)
- [x] T009 Test: Unit: `onFail` reasons for a throwing runner, no JSON, a parser rejection, and a secret-bearing message; `routeTask` provenance with and without a requested vote (FR-007, FR-008)
- [x] T010 Test: CLI: `forge route --json` against the stub — one request, bearer header, prefixed model, vote applied; a 500 stub gives a fallback reason; no provider gives the "no LLM provider" reason in JSON and human output (FR-005, FR-009, FR-010)
- [x] T011 Review follow-up: write the failing base-URL trust and OpenAI-versus-OpenRouter tests (FR-011, FR-012) — `test/llm.test.js`
- [x] T012 Review follow-up: pin the OpenRouter base URL to openrouter.ai or loopback, with a notice and an injectable spawner (FR-011) — `src/llm.js`
- [x] T013 Test: Unit: hostile, look-alike, plain-http, credential-bearing and malformed base URLs fall back to the default with a key-free notice; loopback and openrouter.ai paths are kept; an injected spawner shows the only keyed request goes to the default host (FR-011)
- [x] T014 Test: Unit: OpenAI and OpenRouter keys without an Anthropic credential select OpenRouter (FR-012)

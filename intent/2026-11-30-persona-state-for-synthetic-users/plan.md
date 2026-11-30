# Plan: Persona state for synthetic users

## Files that change

- `data/personas/persona-state.schema.json` — new: the bounded persona schema.
- `data/personas/examples.json` — new: five fictional personas.
- `src/persona_state.js` — new: validator, real-person check, prompt renderer, `applyEvent`, `personaStatus`.
- `test/persona_state.test.js` — new: schema and examples agree, paths, determinism, bounds, prompt size, real-person refusal, prototype keys.

## Order of the work

1. Write the schema and the examples (FR-001, FR-002, FR-003) — `data/personas/persona-state.schema.json`
2. Write the tests and see them fail without the module (FR-004, FR-005, FR-006, FR-007, FR-008, FR-009, FR-010, FR-011) — `test/persona_state.test.js`
3. Write the validator and the real-person check (FR-004, FR-005, FR-006, FR-007) — `src/persona_state.js`
4. Write the prompt renderer, `applyEvent` and `personaStatus` (FR-008, FR-009, FR-010, FR-011) — `src/persona_state.js`

## Tests that prove it

- The rule and event shapes in the schema are exactly those of FR-002 and FR-009; the module header cites arXiv:2603.03303 (FR-002, FR-012) — `test/persona_state.test.js`
- The schema uses only keywords the validator supports, and every example is valid and fictional, covers a novice, a hurried expert and 2 accessibility needs (FR-001, FR-003) — `test/persona_state.test.js`
- Errors name the field path for a wrong type, a missing key, an unknown key, a bad enum, a range, a length and a duplicate id, and never throw on odd input (FR-004, FR-005) — `test/persona_state.test.js`
- `__proto__`, `constructor` and `prototype` keys are reported by path and pollute nothing; a class instance is refused (FR-006) — `test/persona_state.test.js`
- A full name, a title, an email, a handle, a profile address and a phone number are refused; the examples and common place names pass (FR-007) — `test/persona_state.test.js`
- The prompt of a worst-case persona is within `MAX_PROMPT_CHARS`, and an invalid persona throws with paths (FR-008) — `test/persona_state.test.js`
- `applyEvent` gives equal results twice, leaves its input unchanged, applies each rule effect, scales by severity, stays in bounds after 200 random-looking events and still validates (FR-009, FR-010) — `test/persona_state.test.js`
- `personaStatus` returns given-up, done and active (FR-011) — `test/persona_state.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the module uses `node:fs` and `node:url` only, and `package.json` does not change.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/persona_state.test.js` imports the new module and fails without it; the run is shown in the report.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because no command, flag, environment variable or MCP tool changes here; the coordinator adds the `forge sprint persona` command and its docs in its own change.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the module prints no CLI name; the schema `$id` is a data identifier and not user-facing text.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the module touches no credential or network.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added; proposed edits to the evaluator text are left to the coordinator, who decides.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because every limit (`MAX_ERRORS`, `MAX_PROMPT_CHARS`, `PHONE_MIN_DIGITS`, `NAME_STOPWORDS`, the schema bounds) is a named exported constant or a schema bound, labelled hand-set in the code and in the spec.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because nothing is learned; the update rules are written by a person.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one module, one test, one schema and one examples file, with no edit to existing code.

# Modernization log

Scope: the whole repository, improved in place in small slices. No rewrite. Each slice keeps
`npm test`, `npx biome check`, `npm run typecheck` and `forge docs check` passing, and pins the
behaviour it touches with a test before changing it. The specs for each slice are under
`intent/`.

## Pre-flight scan (2026-11-29, at `e9f77f3`)

| Area | Files | Lines | Files over 800 lines |
| --- | --- | --- | --- |
| `src/` | 340 | 121,104 | 31 |
| `test/` | 301 | 83,702 | 13 |
| `global/` | 21 | 3,479 | 1 |
| `scripts/` | 23 | 4,124 | 0 |
| `bench/` | 11 | 2,935 | 0 |

Largest files: `src/cli/labs.js` 2,426 · `src/commands.js` 2,418 · `src/cli.js` 2,375 ·
`src/ship.js` 1,848 · `src/verify.js` 1,775 · `src/atlas.js` 1,730.

Runtime dependencies: none. Dev: Biome, TypeScript, `@types/node`. Python 3 with `sqlite3` runs
11 helper scripts in `src/`.

## Findings, by the rung that settles them

| Rung | Finding | Decision |
| --- | --- | --- |
| Does it need to exist? | Ten `src/mathcore/` modules, `src/guard_eval.js`, `src/router/prior.js` and `src/uijourney.js` have no caller in `src/`. | Wire `contextpack` and `sbfl` where they replace an ad hoc constant; leave the rest until something needs them. |
| Already in this repo? | Duplicate helpers: directory walkers, `readJson`, git wrappers, tokenisers, stop-word lists, token estimators. | Converge each family on one module in `src/core/`, one family per change, after a test pins how the variants differ. |
| Standard library? | Node 20 reached end-of-life on 2026-04-30. | Done 2026-11-30 with the owner's yes: `engines` is `>=22` and CI tests Node 22 and 24. Node 22 itself ends on 2027-04-30. |
| Standard library? | Node's built-in SQLite could replace the Python SQLite helpers. | Not yet: experimental on Node 22, a release candidate from Node 24.15, full-text search unconfirmed. |
| New dependency? | None proposed. | An accurate parser tier (`web-tree-sitter`) and any Rust helper are gated on benchmarks. |

## Slices

One line per slice as it lands: date, what changed, the test that pins it.

- 2026-11-29 — ratchet and layering tests recorded at today's values (`test/ratchet.test.js`, `test/layering.test.js`). No source change.
- 2026-11-29 — test selection reads a profile of the repository it runs in; forgekit's own patterns moved to its CI script (`test/test_select.test.js` pins 21 classifications measured on the unchanged code).
- 2026-11-29 — the cortex hook entry loads each mode's modules lazily (`test/hook_latency.test.js` pins the module counts: 21 without a session id, 75 with one).
- 2026-11-29 — measured starting values of the ratchets: 15 `readJson` definitions, 31 files that spawn git, 9 directory walkers, 10 token estimators, 236 empty `catch` blocks outside the hook files, 26 strict commands, largest file 2,723 lines; 38 upward imports; 9 + 9 boundary crossings.

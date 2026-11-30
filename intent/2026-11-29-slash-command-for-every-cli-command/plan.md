# Plan: Slash command for every CLI command

## Files that change

- `src/command_skills.js` — new: renders the skills and holds `COMMAND_HOSTS`.
- `global/commands/.claude-plugin/plugin.json` — new: the sub-plugin manifest.
- `global/commands/skills/` — new: one generated `SKILL.md` per command plus `help` (99 today).
- `src/docs_render.js` — calls the generator inside `renderDocs`.
- `src/commands.js` — adds `usage` for `verify` and `precommit`.
- `.claude-plugin/marketplace.json` — adds the second plugin entry.
- `scripts/bump.mjs` — versions the sub-plugin manifest.
- `install.sh` — one hint line about the commands plugin.
- `test/command_skills.test.js` — new.
- `test/docs_render.test.js`, `test/channels.test.js`, `test/bump.test.js`, `test/commands.test.js` — new cases.

## Order of the work

1. Freeze the list of commands without usage and add usage for `verify` and `precommit` (FR-006) — `src/commands.js`, `test/commands.test.js`
2. Write the generator, the `help` skill and `COMMAND_HOSTS`, with their tests (FR-002, FR-007, FR-008) — `src/command_skills.js`, `test/command_skills.test.js`
3. Call the generator from `renderDocs`, render, and commit the output (FR-001, FR-003) — `src/docs_render.js`, `global/commands/skills/`, `test/docs_render.test.js`
4. Add the sub-plugin manifest, the marketplace entry and the version bump (FR-004, FR-005) — `global/commands/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `scripts/bump.mjs`, `test/channels.test.js`, `test/bump.test.js`
5. Add the installer hint (FR-004) — `install.sh`

## Tests that prove it

- Skill folders equal the registry keys plus `help` (FR-001) — `test/command_skills.test.js`
- Every skill is user-only, has no `allowed-tools` and no injection, and is named after its folder (FR-002) — `test/command_skills.test.js`
- A changed summary makes the render report stale, and a render repairs it (FR-003) — `test/docs_render.test.js`
- Marketplace entry 1 has the brand CLI name and the commands source, with no hooks or MCP (FR-004) — `test/channels.test.js`
- The bump script lists the sub-plugin manifest (FR-005) — `test/bump.test.js`
- The no-usage list only shrinks and `START_HERE` commands have usage (FR-006) — `test/commands.test.js`
- `help` names every `START_HERE` and `GROUPS` command (FR-007) — `test/command_skills.test.js`
- `COMMAND_HOSTS` keys are within `SKILL_HOSTS` and each row has a source and a date (FR-008) — `test/command_skills.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the generator uses Node built-ins only.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each requirement has a test listed above.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because the generated files are a docs-check surface and the README gains the commands plugin.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the plugin name and the CLI name in each skill come from `BRAND.cli`.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credentials.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because every generated skill sets `disable-model-invocation: true`.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the change adds no threshold or weight.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the hand-written diff is one module, four small edits and tests; the skill files are generated.

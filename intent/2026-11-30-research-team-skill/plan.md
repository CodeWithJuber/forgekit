# Plan: Research-team skill

## Files that change

- `global/tools/research-team/SKILL.md` — frontmatter, six rules, stop rule, procedure, pointer to `research-method` (FR-001, FR-005, FR-006).
- `global/tools/research-team/references/briefs.md` — subagent brief template and hand-back by path (FR-007).
- `global/tools/research-team/references/effort.md` — effort table with sources and licence (FR-008).
- `test/research_team_skill.test.js` — structure, size, links and command checks (FR-001 to FR-008).

## Order of the work

1. Write the test and see it fail with no skill folder (FR-001, FR-002, FR-003, FR-004) — `test/research_team_skill.test.js`
2. Write the references: the brief template and the effort table (FR-007, FR-008) — `global/tools/research-team/references/briefs.md`
3. Write the lean skill body that links both references (FR-001, FR-005, FR-006) — `global/tools/research-team/SKILL.md`
4. Run the unit check, the skill-audit, channels, ratchet, layering and boundary tests, lint and typecheck (FR-003, FR-004) — `test/research_team_skill.test.js`

## Tests that prove it

- The frontmatter parses, `name` equals the folder, the description fits and has a cue, the licence and attribution are set (FR-001) — `test/research_team_skill.test.js`
- Both references are linked, exist and are not empty; every reference file is linked; no relative link is dangling (FR-002) — `test/research_team_skill.test.js`
- `measureSkill` and the full `auditSkills` report give the skill no flag; each reference fits the body budget (FR-003) — `test/research_team_skill.test.js`
- Every `forge <command>` in a code span names a `COMMANDS` key and its subcommand appears in that command's help (FR-004) — `test/research_team_skill.test.js`
- The stop rule, the `research-method` line, the procedure steps, the brief fields, the hand-back path and the cited effort rows are present (FR-005, FR-006, FR-007, FR-008) — `test/research_team_skill.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because no dependency is added and `package.json` is untouched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/research_team_skill.test.js` reads `global/tools/research-team/SKILL.md`; with the folder moved aside every test in it fails.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass with a note: no command, flag, environment variable or MCP tool changes, so `forge docs check` is unaffected; the GUIDE row and the changelog fragment are the coordinator's, handed over in the report.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the test builds the command pattern from `BRAND.cli`; the skill text follows the other skills, which name the CLI as users type it.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the skill and test handle no credential.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the reason is measured and recorded in the spec: Anthropic's multi-agent research system outperformed a single agent by 90.2% on its internal research eval, at about 15 times the tokens of a chat, and its early agents over-spawned without effort rules. The skill's own cost is measured by `forge skill-audit` (always-on and body tokens in the report) and the test holds it to no audit flag.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the test adds no threshold of its own: it reuses `SKILL_AUDIT_DEFAULTS`; the effort numbers in the skill are quoted from their sources, and the wave rule is labelled as forgekit's own hand-set choice in `effort.md`.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no formula changes.
- C10 (SHOULD keep each change small enough to review alone.): pass because the change is one skill folder and its test.

# Plan: children wave 2

## Files that change

- `scripts/children.mjs`: the generator capabilities above, and the marketplace command.
- `children/**`: manifests, READMEs and plugin folders of the new children; `children/marketplace.json`; `children/_template/plugin-ci.yml`.
- `src/cli/*.js`, `src/commands_*.js`, `src/atlas_llm.js`, `src/jsonc.js`, `src/clean_text.js`, `src/posix_path.js`, `src/csv.js`, `src/brand.js`: the split that lets each tool ship alone.
- `docs/adr/0012-child-packages-generated-from-one-tree.md`, `docs/PACKAGES.md`, `CONTRIBUTING.md`, `changelog.d/children-wave2.md`: documentation.

## Order of the work

1. Split the handlers and registry entries out of forgekit's files (FR-007) — `src/cli/`, `src/commands_*.js`
2. Extend the generator (FR-001 to FR-006) — `scripts/children.mjs`
3. Add the children and the marketplace settings (FR-004, FR-005) — `children/`
4. Write the documentation (FR-008) — `docs/PACKAGES.md`, `docs/adr/0012-child-packages-generated-from-one-tree.md`

## Tests that prove it

- `test/children.test.js` covers the manifest rules, the build output and the catalogue (FR-001 to FR-005, FR-008).
- `test/atlas_cli.test.js` and `test/humanize_cli.test.js` cover the moved handlers and `forge atlas impact` (FR-007).
- `node scripts/children.mjs check --isolated` builds each child, runs its tests and installs its tarball (FR-001 to FR-006).

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass, children generate their own `package.json` outside the repository and forgekit's list is untouched.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass, no native helper is added.
- C3 (MUST ship a test that fails without the change and passes with it.): pass, see the tests above.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass, this change holds the docs and a changelog entry.
- C5 (MUST take brand strings from `src/brand.js`.): pass, children read their own `brand.json`; `BRAND.dir` names the state folder.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass, nothing here touches a login.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass, the plugins republish existing skills; no new skill is written for forgekit itself.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass, no threshold is added.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass, no learned formula is added.
- C10 (SHOULD keep each change small enough to review alone.): waived: the generator, the split and the children land together because each needs the others to pass the children check.

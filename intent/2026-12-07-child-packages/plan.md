# Plan: Child packages

## Files that change

- `scripts/children.mjs` — new: `list`, `closure`, `build`, `check [--isolated]`, `verify` and `notes`, with Node built-ins only.
- `children/**` — new: a manifest and README per pilot, `bundles.json` for shared files, and the templates for the generated files.
- `test/children.test.js` — new: manifest schema, imports resolve inside the child, brand-leak counts, no dependencies, two builds identical, null `published` prints no notice, ADR 0012 is accepted.
- `src/private_address.js` — new: the private-address check extracted from `discover_audit.js`, which re-exports it.
- `src/commands_mail_audit.js` — new: the `mail-audit` registry entry, split out of `commands.js`.
- `src/commands_moved.js` — new: the table of moved commands with the `published` field.
- `src/brand.js` — `commandLine(name)` so a child prints its own command name.
- `src/cli/args.js` — use `commandLine` in usage text.
- `src/help.js` — use `commandLine`; list moved names.
- `src/cli/mail_audit.js` — use `commandLine`.
- `src/cli.js` — print the notice on stderr before the handler; print the pointer in the unknown-command branch.
- `src/docs_check.js` — accept moved command names.
- `test/_cli.js` — new: shared helper for CLI tests.
- `.github/workflows/reusable-quality-gate.yml` — run `node scripts/children.mjs check --isolated`.
- `docs/PACKAGES.md` — new: the catalogue and the runbook.
- `docs/adr/0012-child-packages-generated-from-one-tree.md` — new: the decision, accepted.
- `docs/adr/0009-one-repo-many-plugins.md` — one amended-by line; status stays accepted.
- `docs/audit/REMEDIATION.md` — a mention of ADR 0012 next to the ADR 0009 link.
- `ARCHITECTURE.md` — a short paragraph on child packages.
- `CONTRIBUTING.md` — a paragraph on the contributor cost and the two ways to fix a failed children check.
- `changelog.d/child-packages.md` — new: the changelog entry.

## Order of the work

1. Write the intent, spec, plan and tasks, ADR 0012, the amended-by line in ADR 0009 and the mention in REMEDIATION (FR-007) — `intent/2026-12-07-child-packages/*`, `docs/adr/0012-child-packages-generated-from-one-tree.md`, `docs/adr/0009-one-repo-many-plugins.md`, `docs/audit/REMEDIATION.md`
2. Write the generator, the templates and the `agent-drivers` child, with the isolation check (FR-001, FR-002, FR-003, FR-004) — `scripts/children.mjs`, `children/**`, `test/children.test.js`
3. Add the `certify` library child and move its two forgekit-only assertions out of the copied tests (FR-004) — `children/certify/*`, `test/layering.test.js`, `test/certify_reach_imports.test.js`
4. Extract the private-address check and the `mail-audit` registry entry so the child stops pulling in unrelated code (FR-004) — `src/private_address.js`, `src/commands_mail_audit.js`, `src/discover_audit.js`, `src/commands.js`
5. Add `commandLine(name)`, the shared test helper and the `mail-audit` child (FR-004) — `src/brand.js`, `src/cli/args.js`, `src/help.js`, `src/cli/mail_audit.js`, `test/_cli.js`, `children/mail-audit/*`
6. Add the moved-commands table, off by default, with the notice and the pointer (FR-005) — `src/commands_moved.js`, `src/cli.js`, `src/help.js`, `src/docs_check.js`
7. Add the CI step, the catalogue and the runbook, the changelog, and render the generated blocks (FR-006, FR-007) — `.github/workflows/reusable-quality-gate.yml`, `docs/PACKAGES.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `changelog.d/child-packages.md`

## Tests that prove it

- A manifest builds a complete tree with a generated `package.json`, and `build` refuses an output directory inside the repository (FR-001) — `test/children.test.js`
- Every relative import resolves inside the child, a bare import of a non-built-in fails, and the generated `package.json` has no dependencies (FR-002) — `test/children.test.js`
- A new forgekit-naming hit in a copied file fails, and a stale allow-list entry fails (FR-003) — `test/children.test.js`
- Each pilot passes its own tests from the built directory outside the repository and installs from its tarball (FR-004) — `node scripts/children.mjs check --isolated`
- A null `published` prints no notice; a set one prints one stderr line before the handler with stdout and exit status unchanged; a removed command prints the pointer (FR-005) — `test/children.test.js`
- The quality gate workflow contains the isolated children check (FR-006) — `test/children.test.js`
- ADR 0012 has `- Status: accepted`, ADR 0009 still has `- Status: accepted` and an amended-by line, `docs/PACKAGES.md` exists, and `docs/audit/REMEDIATION.md` still links ADR 0009 (FR-007) — `test/children.test.js`, `test/boundary.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because `scripts/children.mjs` uses Node built-ins only, forgekit never depends on a child, and a generated child `package.json` has no dependencies either (FR-002).
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because no native helper is involved.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because `test/children.test.js` fails while the manifests, the leak counts, the moved table or ADR 0012 are missing, and the isolated check fails while a child does not build or pass its own tests.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because ADR 0012, `docs/PACKAGES.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, the changelog fragment and the rendered blocks land in this change, and `forge docs check` runs at integration.
- C5 (MUST take brand strings from `src/brand.js`.): pass because command names come from the new `commandLine` in `src/brand.js`, and leftover forgekit naming in copied files is counted and allow-listed (FR-003).
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because the change touches no credential; the publish job and its npm credentials are a later change.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because the change adds no skill and no rule.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the only numbers are hand-set policy: at most three packages per wave and two minor releases before retirement. The change adds no weight or threshold.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because no baseline is replaced.
- C10 (SHOULD keep each change small enough to review alone.): pass because the work is seven commits in the order above, each reviewable on its own. The push-and-publish job, the `certify` CLI and waves 2 and 3 are left out.

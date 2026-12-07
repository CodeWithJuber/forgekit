# Contributing to ForgeKit

ForgeKit is a Node.js CLI for shared project memory, change-impact analysis and verification. Contributions include fixes, examples, documentation and improvements to supported coding tools.

| What you have | Where to start |
| --- | --- |
| A reproducible bug | [Bug report form](https://github.com/CodeWithJuber/forgekit/issues/new?template=bug_report.yml) |
| A small feature request | [Feature request form](https://github.com/CodeWithJuber/forgekit/issues/new?template=feature_request.yml) |
| A larger change or a design question | [Project discussions](https://github.com/CodeWithJuber/forgekit/discussions) |
| A documentation or example fix | [Local checks](#getting-started) and [documentation and visuals](#updating-documentation-and-visuals) |
| A security vulnerability | [Private reporting instructions](SECURITY.md) |

The [good first issues](https://github.com/CodeWithJuber/forgekit/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22) list shows currently open entry points. Community expectations are in the [code of conduct](CODE_OF_CONDUCT.md).

## Ground rules

- **Zero runtime dependencies.** forgekit ships with no production `dependencies`.
  PRs adding one are rejected unless there's an exceptional, discussed reason. Dev
  dependencies (test/lint tooling) are fine.
- **Node.js ESM only.** All code is ES modules (`"type": "module"`). No CommonJS.
- **Supported Node versions:** 22 and 24 (the `>=22` engines floor; Node 20 is EOL).
- **Cross-tool first.** New behavior should work across the tools forgekit targets
  (Claude Code, Codex, Cursor, Gemini, Aider, OpenClaw, …), emitted from one source — not
  Claude-only. Say so in the PR if a piece is unavoidably tool-specific.

## Getting started

```bash
git clone https://github.com/CodeWithJuber/forgekit.git
cd forgekit
npm ci
node src/cli.js demo
npm test
npm run check
npm run typecheck
node src/cli.js docs check
```

`node src/cli.js demo` runs the checkout’s CLI in a temporary repository. Its three test results should read `PASS`, `FAIL`, `PASS`. The test suite uses Node’s built-in test runner. Set `FORGE_NET_TESTS=1` to include opt-in network tests such as the skill-pack fetch.

## Making changes

1. Branch: `git checkout -b feat/my-change`.
2. Write the change **plus tests** — every new public function needs at least one
   test. Shell guards are tested via `spawnSync` (see `test/guards.test.js`).
3. Run the checks under [Getting started](#getting-started). Check that documentation examples produce the result you describe.
4. Use [Conventional Commits](https://www.conventionalcommits.org/):
   `feat(scope): description`, `fix: …`, `docs: …`.
5. Add a release note as a new file `changelog.d/<your-branch>.md`, under a Keep a Changelog
   heading (`### Added`, `### Fixed`, …) — not in `CHANGELOG.md`, which `forge docs check`
   refuses, because every PR editing the same `[Unreleased]` lines is what made open PRs
   conflict. The release folds every file into `CHANGELOG.md` verbatim; see
   [changelog.d/README.md](./changelog.d/README.md). (Skip it and the release still cuts,
   synthesizing notes from your commit subjects — but your wording is better.)
6. Open a PR against `master` with the reason for the change and your verification results. The [pull request template](.github/PULL_REQUEST_TEMPLATE.md) lists the checks. CI covers Node 22/24, Biome, TypeScript and ShellCheck.
7. Keeping the branch current: `npm run sync:master` merges master and resolves the conflicts
   that have one right answer (`scripts/resolve-conflicts.mjs`): lines both sides only added,
   such as two new rows in the same table, are both kept, and generated `forge:render` blocks
   are rebuilt. Only a spot where both sides edited the same existing lines is left for you.
   The PR sync workflow does the same for open PRs whenever master moves.

## Project shape

- `src/` — the zero-dep CLI + emitters + subsystems (verify, brain, atlas, …).
- `source/` — the single rule + MCP source that `forge sync` compiles.
- `global/` — what installs into `~/.forge`: `tools/` (skills), `crew/` (agents),
  `guards/` (hooks).
- `docs/cognitive-substrate/` — the committed paper bundle, evidence maps, and prototype
  artifacts that explain `forge substrate` and `forge impact`.
- `test/` — `node --test` suites.

## Child packages

Some files under `src/` are also copied into standalone npm packages, and some of those packages
are also Claude Code plugins (see [docs/PACKAGES.md](./docs/PACKAGES.md)). The plugin-only
children copy forgekit's skills and agents too, so a change to a skill or agent file that a
manifest lists is built into a plugin; `node scripts/children.mjs check` validates that layout.
A command that ships as a package keeps its handler in `src/cli/<name>.js` and its registry entry
in `src/commands_<name>.js`; keep those two files free of imports a package cannot carry. If `node scripts/children.mjs check` fails after your
change, or its CI step does, the cause is usually an import or a forgekit name in a copied file.
`npm test` runs the offline part of that check through `test/children.test.js` (manifest shape,
imports, git tracking and the naming allow-list); it does not run the child's tests. Before
pushing a change to a file a child copies, run `node scripts/children.mjs check --isolated`
locally: that builds the child, runs its tests and installs the packed result. A file a manifest
lists must be tracked by git. A child's folder name matches `^[a-z][a-z0-9-]*$`. The message
names the child, the file and the fix; [When the children check is red](./docs/PACKAGES.md#when-the-children-check-is-red)
lists the common cases. Never add a second `package.json` to the repository: children are built
outside it.

## Before you open a PR

Low-value PRs (typo-only drive-bys on generated files, unrequested rewrites, AI-generated
diffs with no tests) will be closed. To get merged:

- **Discuss non-trivial changes first** in
  [Discussions](https://github.com/CodeWithJuber/forgekit/discussions) so you don't build
  something we can't accept (for example, anything that adds a runtime dependency).
- **Don't edit generated files** — anything with a `DO NOT EDIT — generated by forge sync`
  header, or files under `.forge/`. Change the source (`source/`) instead.
- **Include tests and pass CI.** A small green diff a maintainer can verify beats a large
  one they can't.
- **Substrate changes need docs.** If you change `forge substrate`, `forge impact`,
  router/gate rubrics, or MCP substrate tools, update
  [docs/cognitive-substrate/README.md](./docs/cognitive-substrate/README.md) and add a
  `changelog.d/` entry.

We'd rather give a clear "not now" than merge something that adds maintenance burden — see
[GOVERNANCE.md](./GOVERNANCE.md).

## Releasing (maintainers)

Merging a shippable change or hand-written release note to `master` can open or update
a release PR. Review the latest head and select **Approve workflows to run** when GitHub
shows the approval banner. Once the required checks pass, merging the release PR starts
tagging, npm publication and the GitHub Release. Maintainers can also use **Actions →
Bump version**. [Release runbook and trusted-publisher setup](./docs/RELEASING.md)

## Updating documentation and visuals

For a Pages change, build the same site that GitHub deploys and serve it at the project path. The first build fetches the pinned diagram renderer.

```sh
node --test test/pages.test.js
npm run pages:build -- --site _site/forgekit
python3 -m http.server 8000 --directory _site
```

Open `http://localhost:8000/forgekit/` and follow the affected links and images. For a CLI example, run the checkout’s `node src/cli.js` entry point in a disposable project.

Run `node src/cli.js docs render` after changing CLI commands, MCP tools, release notes
or other generated tables. For architecture figures, run
`node scripts/diagrams.mjs build --stale`, `node scripts/diagrams.mjs sync` and
`node scripts/diagrams.mjs check`. Keep
the source, receipt and rendered SVGs in the same PR. After a push to `master`, the docs workflow also checks inputs and outputs for the CLI recordings, README artwork, social previews and dashboard screenshot. The workflow records affected handwritten pages in its job summary, proposes generated changes on `docs/auto-update` and requests auto-merge subject to repository settings and checks. Use `node scripts/docs-media.mjs plan` to see which media groups need rebuilding, then `node scripts/docs-media.mjs build` to render them locally. Review any generated images before merging. [Diagram sources](./docs/diagrams/README.md) · [Media renderers](./docs/assets/README.md)

## Sign your work (DCO)

This project uses the [Developer Certificate of Origin](https://developercertificate.org/).
Add a `Signed-off-by` line to each commit (`git commit -s`), certifying you wrote the code
or can contribute it.

By contributing you agree to abide by our [Code of Conduct](./CODE_OF_CONDUCT.md).

## AI-assisted contributions

AI-assisted PRs are welcome **if you understand and stand behind the change** and it meets the
same bar as any other PR (tests, passes CI, in scope). We close AI-generated PRs that are
unreviewed, cosmetic-only, or clearly not run/tested — reviewer time is the scarce resource.
If an AI wrote it, you are still the author: sign off (DCO) and be ready to explain it.

## Dependency policy

- **Runtime:** none — see [ADR 0001](./docs/adr/0001-zero-runtime-dependencies.md).
- **Dev dependencies:** permissive licenses only (MIT / Apache-2.0 / BSD / ISC). No GPL/AGPL or
  source-available (BSL/SSPL) dev deps. Dependabot proposes weekly updates with a 7-day cooldown;
  the `dependency-review` CI job enforces the license + vulnerability rules on PRs.

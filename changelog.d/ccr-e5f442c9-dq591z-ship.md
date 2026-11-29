### Added

- **`forge ship`: one resumable flow from a working tree to a green pull request.** It runs
  preflight → gate → commit → push → pr → review → ci → fix and records one status word per
  stage (done, skipped, blocked, failed, needs-fix, waiting) in `.forge/ship/state.json`. A
  re-run resumes where the last one stopped, and a stage whose input has not changed (the gate
  for the same tree, the push for the same HEAD, an open PR) is not repeated. `forge ship status`
  prints the stages, `--json` prints the state, and `--dry-run` prints what each stage would do
  and changes nothing. Exit 0 when shipped, 2 while CI is still running at `--timeout`, else 1.
- **Preflight and gate.** On the default branch ship creates `ship/<slug>` (or `--branch`)
  instead of shipping there, and it refuses a missing `origin`, a merge, rebase, cherry-pick or
  revert in progress, and a detached HEAD. The gate runs `ship.checks` from the forge config, or
  the detected checks (package scripts `check`, `lint`, `typecheck`, the repo's test runner —
  npm/pnpm/yarn, pytest, cargo, go — and a forgekit-managed repo's own `docs check`), without a
  shell and through `forge squeeze`, stopping on the first failure with its squeezed evidence.
  It refuses to ship a credential: the commit gate's blocking secret test runs over every
  commit on the branch (a key added and removed again is still in the pushed history), the
  uncommitted changes and the untracked files, and a staged secret-shaped path is refused.
- **Commit, push and PR.** Uncommitted changes are committed only with `--commit "<message>"`
  or `--commit-auto`, whose conventional subject comes from the change's changelog.d fragment
  (Added → `feat`, Fixed → `fix`) or its paths, plus the `ship.attribution` lines when set.
  Files git ignores and secret-shaped paths (`.env`, keys) are never staged, and the staged
  result passes `forge precommit` before the commit. The push is `git push -u origin <branch>`,
  never forced: when origin's branch has commits this one lacks, ship stops and says so. The PR
  is opened with `gh pr create` (draft unless `--ready`), titled from the commit subjects, with a
  body from the branch's changelog.d fragments, the gate results and the files changed, under
  the headings of `.github/PULL_REQUEST_TEMPLATE.md` when the repo has one. Without `gh`, or
  unauthenticated, ship prints the exact command and the body file, and stops.
- **Review, CI and fix.** The review stage runs `forge verify` on the branch's diff (`verify
  --deep` with `FORGE_LLM=1`) into `.forge/ship/review.md`; failing or weakened tests block
  before CI. CI is polled with `gh pr checks` every `--interval` seconds (default 30) for up to
  `--timeout` minutes (default 30). A failure's job log (`gh run view --log-failed`) is squeezed
  into `.forge/ship/ci-failure.md` with the command that reproduces it locally. With `--fix`
  (at most `--max-fixes` attempts, default 2) the failure goes to `forge harness run` as
  "make <check> pass", accepted when that command exits 0; then the gate runs again, the change
  is committed as `fix(ci): …` and pushed, and CI is watched again. With no model provider
  configured the fix brief is printed and the stage stops with needs-fix.
- **The test-tampering guard.** Before a fix is committed, its diff is refused when it deletes a
  test file, adds `.skip`/`.only`/`xit`/`@pytest.mark.skip`/`t.Skip`/`#[ignore]`, adds
  `--testPathIgnorePatterns`, `--passWithNoTests`, a pytest deselection, `continue-on-error:
  true` or `|| true` after a check, or removes assertions (the test-integrity comparison
  `forge verify` uses). The refused change is left uncommitted and reported in
  `.forge/ship/fix-refused.md`.
- **The `forge-ship` skill** (`global/tools/forge-ship/SKILL.md`) tells an agent when to run
  `forge ship` and how to act on each stopped stage, and on Claude Code 2.1.330+ points to the
  built-in `/ship` instead. It is not named `ship`, because the built-in `/ship` overrides a
  custom skill of that name.

### Changed

- **`.forge/ship/` is private state.** `forge init` now lists it in `.forge/.gitignore` with the
  other per-machine files, and ship never stages forgekit's own state files.

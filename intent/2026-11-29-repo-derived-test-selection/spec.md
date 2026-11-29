# Spec: Repo-derived test selection

## Requirements

- **FR-001**: A characterisation test pins the result of `classifyDeterministic` for a fixed sample of forgekit change sets; it is written before the change and still passes after it.
- **FR-002**: `src/test_select.js` contains no forgekit-specific path pattern (`src/cli.js`, `global/hooks/`, `mintlify`, `landing`, `biome.json`, `bin/`); a test scans the file for them.
- **FR-003**: `profileOf(root)` in `src/repo_profile.js` returns `{src, test, cosmetic, highRisk}` patterns derived from the detected stack plus the repo config; a test checks the result for a JavaScript, a Python and a Go repository built in a temporary folder.
- **FR-004**: In a Python repository and in a Go repository built in a temporary folder, a change to one source file classifies as `medium`.

## Design

`src/repo_profile.js` exports `profileOf(root)`. It calls `detectStack` from `src/stack.js` for
the languages, test layout and manifests, reads the repo config through `src/repo_config.js`,
and returns four lists of patterns: source files, test files, cosmetic files and high-risk
files (manifests, lockfiles, CI workflows, the test setup).

`classifyDeterministic(files, profile)` in `src/test_select.js` takes the profile as a second
argument. Without one it uses a generic default profile. Callers that know the repository root
pass `profileOf(root)`: `selectTests`, `mapToTests`, `runTestSelect` and `src/development.js`.

Forgekit's own extra patterns (the CLI entry, the guard folder, its docs folders) move to
`scripts/smart-test-select.mjs`, which is forgekit's CI entry point, so forgekit's results stay
the same.

## Areas of concern

- Behaviour drift for forgekit itself. The characterisation test (FR-001) is written first and must pass unchanged.
- A repository whose stack is not detected. The default profile treats manifests, lockfiles and CI files as high risk and everything else as source, which is the fail-safe direction.
- Existing callers. The second argument is optional, so `src/ship.js`, `src/batch.js` and `src/cli/verification.js` keep working.

## Clarifications

- 2026-11-29: Q fixture folders or temporary folders for the Python and Go repositories → A temporary folders built inside the test, so no fixture files are added to the tree.

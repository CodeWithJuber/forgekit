# Spec: Capture hook without the verify closure

## Requirements

- **FR-001**: `evidenceMac` and what it needs (the evidence key reader) live in a new leaf module `src/evidence_mac.js`, and `computeCodeState` and its private helpers live in a new module `src/code_state.js`; `src/verify.js` re-exports every moved name under the same name, so every existing importer keeps working unchanged. It is a move: function bodies stay byte-identical apart from import lines, and the code-state scheme constant, the key file location, the MAC input layout and all error handling are unchanged.
- **FR-002**: `src/session.js` imports `computeCodeState` and `evidenceMac` from the new modules, not from `src/verify.js`.
- **FR-003**: `capture` mode with a session id loads at most 30 modules from `src/`, and none of `src/verify.js`, `src/atlas.js`, `src/substrate.js`, `src/test_integrity.js`; the second test in `test/hook_latency.test.js` (the real payload shape) asserts that limit and the absence of those four, with its comment rewritten to say what the limit now covers.
- **FR-004**: `test/code_state.test.js`, in a throwaway git repository, shows `computeCodeState` reached through `src/verify.js` and through `src/code_state.js` returning deep-equal results for a clean tree, a tracked edit and an untracked file; `evidenceMac` giving the same value through both paths; and every re-export of `src/verify.js` being the very same function object (`===`) as the moved one.
- **FR-005**: No ratchet gets worse: `test/ratchet.test.js` passes with `git-spawn-files`, `readjson-definitions`, `dir-walkers` and `empty-catches` not rising (the git wrapper `computeCodeState` uses is moved, not copied, and imported back into `src/verify.js`); `test/layering.test.js` and `test/boundary.test.js` pass, and no pair is added to `test/ratchets/layering-allowlist.json`.

## Design

`src/evidence_mac.js` (new, leaf): the evidence-authenticity comment block, `evidenceKeyPath`
(private), `evidenceKey` and `evidenceMac`. It imports only Node built-ins and `userStateDir`
from `src/util.js`, so it adds one module to any closure that needs a MAC.

`src/code_state.js` (new): everything `computeCodeState` reaches, moved as is —
`GIT_MAX_BUFFER`, `GIT_SAFE`, the `verificationGit` store with `withVerificationGit`, the git
wrappers `gitStrict` and `git`, `CODE_STATE_SCHEME`, `verifyConfig`, `BUILTIN_GENERATED`,
`DIFF_FLAGS`, `NESTED_DEPTH`, `nestedRecord`, `manifestRecord`, `submodulePaths`,
`rebaseConfig` and `computeCodeState`. It imports `readForgeConfig` from `src/repo_config.js`
and `matchesWorkspaceGlob` from `src/stack.js`, never `src/verify.js`. `git` is exported because
`src/verify.js` still calls it for its own diffs.

`src/verify.js` keeps the rest. It imports `git` and what it still calls (`computeCodeState`,
`verifyConfig`, `evidenceKey`, `evidenceMac`) from the two modules, and re-exports the names it
exported before: `evidenceKey`, `evidenceMac`, `withVerificationGit`, `CODE_STATE_SCHEME`,
`verifyConfig`, `BUILTIN_GENERATED`, `computeCodeState`. `provenanceMac`, `signerId` and
`signProvenance` stay in `src/verify.js`: they are verifier-specific and the capture path
never calls them.

`src/session.js` imports `computeCodeState` from `src/code_state.js` and `evidenceMac` from
`src/evidence_mac.js`. `src/cortex_hook_main.js` is unchanged: it already loads `src/session.js`
lazily inside the capture branch.

## Areas of concern

- Shared git pinning. `withVerificationGit` and the git wrappers share one `AsyncLocalStorage`
  store; they move together, so the supervised verifier's pinned git still covers
  `computeCodeState` and `src/verify.js`'s own git calls. `test/harness_verify.test.js` is run.
- Evidence compatibility. The key path, MAC layout and scheme constant are unchanged, so a
  stamp or trail signed before the change verifies after it. `test/code_state.test.js` compares
  both import paths; `test/verify_claim.test.js`, `test/stop_gate.test.js` and
  `test/trust_properties.test.js` are run unchanged.
- An import cycle would bring the closure back. Neither new module imports `src/verify.js`; the
  module-count test asserts `src/verify.js` is not loaded.
- The 30-module limit is hand-set from the design target, not calibrated; the measured count is
  recorded in the clarifications below.

## Clarifications

- 2026-11-30: Q which names count as "moved" for the re-export → A the names `src/verify.js`
  exported before the move. The private helpers (`git`, `gitStrict`, `nestedRecord`, …) had no
  importer outside the file, so `src/verify.js` imports `git` for its own use and re-exports
  nothing new.
- 2026-11-30: Q why do `verifyConfig`, `CODE_STATE_SCHEME` and `BUILTIN_GENERATED` move, when
  only `computeCodeState` was named → A `computeCodeState` calls or reads all three; leaving
  them in `src/verify.js` would make `src/code_state.js` import `src/verify.js` and load the
  whole closure again.
- 2026-11-30: Q is FR-003 met → A yes. With a session id, capture loads 26 modules from `src/`
  (75 before): the 21 of the no-session path plus `src/session.js`, `src/code_state.js`,
  `src/evidence_mac.js`, `src/stack.js` and `src/session_budget.js` (`src/repo_config.js` was
  already loaded). Without a session id the count stays 21.

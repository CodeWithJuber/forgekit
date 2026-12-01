### Added

- **`forge certify`: answers that carry a certificate an independent checker re-checks.** A
  proposer (a model, a person or a hint) may suggest an answer; a checker that always terminates
  decides, and a complete search answers when the proposal fails, so the answer is right whoever
  proposed it. The method is the owner's research kit "Exact Guarantees for Local Agents"
  (v1.1.0) and Frontier Research v2; ADR 0011 (`docs/adr/0011-certified-answers.md`) records it.
  - **`reach`** decides whether one vertex reaches another in a graph file or in this
    repository's import graph (`--imports`): YES with a path, NO with a closed set that holds the
    start, leaves out the target and has no edge leaving it. `--hint` takes a proposed
    certificate, used only when the checker accepts it.
  - **`fsm`** compares two state machines: YES with a relation that proves they give the same
    output after every finite word, NO with the shortest word on which they differ.
  - **`learn`** learns a machine from a black box (a machine file asked only through queries, or
    a recorded table of answers) under a stated state bound, with the observation-table learner
    or `--probing`. The certificate states the bound as an assumption and claims nothing beyond
    it.
  - **`clarify`** reads the job statuses of a CI run under the four meanings of "needs
    attention": ANSWER when they agree, ASK with the shortest separating question when they do
    not, DEFER on invalid evidence.
  - **`ci-attention`** answers "does at least one job of this CI attempt need attention?" with
    YES, NO, ASK (and the clarifying question), DEFER or WAIT, from the research kit's 8-state
    machine (re-checked against the 68-state reference on load). `--snapshot` replays an
    archived run offline. `--collect` reads the attempt and every jobs page from the GitHub API,
    refuses an attempt that changes while it is read, and signs an Ed25519 receipt
    (`node:crypto`); `--receipt` answers only after the receipt verifies against the operator's
    pinned `--public-key`, the scope flags and the clock (900 s), and DEFERs otherwise;
    `--keygen` writes the collector's key pair (private key 0600) and refuses a key folder that
    is a symbolic link, belongs to another user, or that others can write to.
  - **`check`** re-checks any certificate by its kind; a tampered certificate, an unknown kind,
    a reach certificate without its graph, or a receipt answer without the operator's key and
    scope fails closed. For a ci-attention certificate it prints whether the receipt verified
    (`signed`).
  - Every certificate is one JSON shape and lists its assumptions. Exit status 0 for a definite
    answer or a passed check, 1 for a failed check or refused input, 2 for ASK, DEFER or WAIT.
- **The research skills** `research-method` and `research-team` gain the owner's research method
  in tradition-neutral form: the smallest preserving case, an independent first draft, fair
  critique, stalled-work analysis, preregistration, the six roles, the blocker-as-question loop
  that re-runs the parent test, the methods catalog and the completion rule.
- **Statistics:** `wilsonInterval(k, n)` (the Wilson score interval; n = 0 makes no claim) and
  `pairedBootstrap(a, b, {resamples, seed})` (a seeded, reproducible paired percentile bootstrap)
  in `src/mathcore/stats.js`.

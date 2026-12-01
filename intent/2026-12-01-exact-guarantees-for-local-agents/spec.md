# Spec: Exact guarantees for local agents

## Requirements

The numbers below are the **preregistered acceptance rule**: forgekit must reproduce the owner's
research kit (v1.1.0) and Frontier Research v2 exactly. A mismatch is reported as a finding and
recorded in the verification log, never tuned away.

- **FR-001** **Certificate envelope and checker registry.**
  - **Shape:** `{kind, version, question, answer, witness, assumptions, checker}`.
  - **Checking:** each kind registers an independent checker. `checkCertificate` always
    terminates, fails closed on an unknown kind or a malformed input, and never trusts the
    producer.
- **FR-002** **Fair proposer/checker search (Theorem 1).**
  - **Correctness:** a proposer that only suggests wrong answers never yields a wrong answer, and
    the systematic search still finds the correct one.
  - **No blocking:** a proposer that never yields does not block.
  - **Budget:** a step budget ends with UNKNOWN, never with an unchecked answer.
- **FR-003** **Ranked decomposition (Theorem 2).** A plan tree is accepted only if every child's
  rank is a natural number strictly below its parent's, branching is finite, there are no cycles,
  and every non-leaf declares a combine step. A circular "solve the hardest part" plan is refused.
- **FR-004** **The completion rule.**
  - **"100% of the agreed criteria passed"** is reported only when every criterion has evidence and
    passed, and the parent test ran and passed.
  - **Counterexample:** a verified counterexample reports REFUTED.
  - **Otherwise:** exact counts, never a rounded percentage.
  - **No criteria:** no claim.
- **FR-005** **Reachability with two-sided certificates.**
  - **Answers:** YES comes with a path; NO comes with a closed set that contains s, excludes t and
    has no outgoing edge.
  - **Census:** all 512 three-vertex graphs × 9 endpoint pairs give **4,608/4,608** agreement with
    transitive closure (**3,456 YES, 1,152 NO**).
  - **Hints:** every malformed hint is rejected, and a correct hint saves the fallback search in
    all 4,608 cases.
  - **Scale:** a **10,000-vertex** path, and a **9,999-vertex** cut after changing one edge.
- **FR-006** **State-machine equivalence and its certificate (Theorem 4).**
  - **Answer:** `equivalent(a, b)` returns a relation certificate or a distinguishing word.
  - **Independent checker:** it accepts a valid relation, and it rejects each of the kit's 5
    malformed relations, including a changed initial output.
- **FR-007** **Bounded learning (Theorem 3).**
  - **Census:** all **5,898** labeled binary machines with at most 3 states and initial state 0
    represent **1,054** behaviours.
  - **Probes:** depth n+m−2 = 4 needs **31** probes. Depth 3 (15 probes) separates only **690**
    signatures.
  - **Counterexample:** a 6-state machine agrees with the constant-zero machine on all 31 probes
    and outputs 1 on `00000`.
  - **First difference:** the kit's two 3-state machines first differ on `1111`.
  - **Assumption:** the learner's state bound is labelled an assumption on every certificate.
- **FR-008** **The CI attention rule.**
  - **Alphabet:** success, failure, timed_out, action_required, cancelled, skipped, invalid and
    seal. Neutral counts as success; anything unknown or incomplete becomes invalid.
  - **Verdicts:** WAIT before the seal; DEFER on invalid input or a malformed stream; otherwise
    YES, NO or ASK under the four nested meanings.
  - **Machines:** the shipped 8-state machine equals the **68-state** reference. The proof is a
    relation of **68 pairs** with **544** symbol obligations, accepted by the independent checker.
  - **Mutations:** all **448** transition changes and all **32** output changes have a
    distinguishing word, the longest 3 and 2 symbols long.
  - **Batch agreement:** **4,681** words through length 4 agree with the batch semantics.
  - **Replay:** the kit's archived snapshots give **16 NO, 6 YES, 8 ASK, 2 DEFER** for the newest
    32 eligible runs, plus **11 YES, 1 DEFER** for the 12 failed runs.
- **FR-009** **Signed receipts.**
  - **Signing:** Ed25519 through `node:crypto`. A receipt binds a versioned scope (repo, workflow,
    run, attempt, full commit), the capture time, the page counts, and the ordered job ids, names
    and conclusions.
  - **Verifying:** the verifier pins the public key and gets its expected scope independently of
    the receipt.
  - **Refusals:** an invalid signature, the wrong scope, unknown data, or a receipt older than
    **900 s** gives DEFER.
  - **seal:** emitted only after verification.
- **FR-010** **Consensus of meanings and clarification (Frontier Research v2 §6).**
  - **Rule:** when all meanings agree, give the answer; when they disagree, ask the shortest
    separating question; never guess.
  - **Clarification:** the tree resolves all **64** intent-instances with **32** questions (0.5
    each), and an exhaustive check over all **32** status-presence patterns passes.
- **FR-011** **Statistics.**
  - **Wilson interval:** 8/16 gives [0.28, 0.72]; 22/30 gives [0.56, 0.86]; 0/8 gives [0, 0.32].
    n = 0 makes no claim.
  - **Paired bootstrap:** seeded and reproducible.
- **FR-012** **One command.**
  - **Subcommands:** `forge certify <reach|fsm|learn|check|ci-attention|clarify>`, with `--json`
    certificates.
  - **Independent check:** `forge certify check <cert.json>` re-checks any certificate, and its
    exit code says whether it passed.
- **FR-013** **Research skills.** research-method and research-team gain the owner's prompt pack
  in tradition-neutral form, and test/skills.test.js neutrality still passes. That covers:
  - the smallest preserving case;
  - an independent first draft;
  - fair critique;
  - stalled-work analysis;
  - preregistration;
  - the six roles;
  - the blocker-as-question loop that re-runs the parent test;
  - the methods catalog;
  - the completion rule.

## Design

**Shared core:** `src/certify/` holds `core.js` (envelope, registry, fair search, decomposition,
completion) plus one file per kind:
- `reach.js`;
- `fsm.js`: Moore machines, the product walk, the relation checker, partition refinement, the
  bounded learner and mutations;
- `ci_attention.js` plus `receipts.js`;
- `clarify.js`.

**Reuse:** statistics extend `src/mathcore/stats.js`. Graph adapters reuse
`src/scope.js directedImportGraph`. The CI fetch reuses forgekit's HTTP helpers.

**Data and fixtures:**
- `data/ci_attention.json` ships the reference, the learned machine and the relation.
- The kit's data and results become fixtures under `test/fixtures/exact_guarantees/`, with
  attribution (MIT, © Juber Shaikh).

**Not run inside forgekit:** the kit's Python and Lean. The algorithms are ported to
dependency-free JavaScript, and the kit's own published outputs are the oracle.

**Wiring:** the CLI (`src/cli/certify.js`), the command registry, docs and the ADR are wired by
the coordinator at integration.

## Areas of concern

- **Overclaiming.** Every certificate lists its assumptions: the state bound, the trusted
  collector, a complete source. The docs state the halting boundary and that user intent is not
  modelled. ASK, DEFER and UNKNOWN are never counted as solved.
- **Cost.** The census tests must stay fast (a few seconds). The exhaustive learner suite grows
  exponentially, so the census is bounded to the kit's sizes.
- **Receipts.**
  - The verifier gets its key and expected scope outside the receipt.
  - The study public key is a `.pem` that forgekit's own guard refuses, so the kit's 41 archived
    signatures are not re-verified here. Test keys are generated at test time.
  - A trusted collector can still be mistaken, and an omitted row with an understated total
    defeats signatures. Both limits are stated.
- **Fixture size and licence.** The kit's data files total about 280 KB, MIT, the owner's. They
  are attributed in the fixtures README.
- **Neutrality.** The faith-based guidance step stays in the owner's plugins.
- **Public repo.** No description of unfixed weaknesses in code, comments or commits.

## Clarifications

- 2026-12-01: Q: one command or several? → A: Jev chose a single `forge certify` with
  subcommands.
- 2026-12-01: Q: ship the CI machine as data or learn it at run time? → A: Jev chose data plus a
  test that re-learns and re-checks it.
- 2026-12-01: Q: Ed25519 receipts now or replay first? → A: Jev chose receipts now.
- 2026-12-01: Q: the local next-tool student (v2 E1/E2) now? → A: Jev deferred it to a later
  cycle with a frozen protocol.

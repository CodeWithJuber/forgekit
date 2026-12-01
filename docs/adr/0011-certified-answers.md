# ADR 0011: Certified answers — a proposer suggests, an independent checker decides

- Status: accepted
- Date: 2026-12-01

## Context

An agent's answer is only as good as the model that produced it, and a small local model can
state a wrong answer with full confidence. forgekit already reports honest verdicts for tests
(PASS, FAIL, INCOMPLETE, NOT_CONFIGURED), but it could not make an agent's answer to a question
provably correct.

The owner's research kit, "Exact Guarantees for Local Agents" (v1.1.0, MIT), shows when that is
possible and supplies the constructions. A proposer suggests an answer with a certificate. A
separate checker that always terminates decides. A complete fallback search keeps the answer
correct whoever proposed it (Theorem 1). The kit gives certificates for reachability (a path, or
a closed set that separates), for the equality of two state machines (a relation, or a
distinguishing word, Theorem 4) and for learning a machine under a state bound (Theorem 3). Its
companion, Frontier Research v2, adds when to ask instead of answer: when the plausible meanings
of a question disagree, ask the shortest question that separates them.

The plan, intent and spec are in `intent/2026-12-01-exact-guarantees-for-local-agents/`. Jev
(the plan's reviewer) made four decisions on 2026-12-01:

1. **One command or several?** One: `forge certify` with subcommands.
2. **The CI attention machine: data or learned at run time?** Data (`data/ci_attention.json`),
   plus a test that re-learns it from the reference and re-checks the relation.
3. **Signed receipts: now, or archived replay first?** Now, with Ed25519 from `node:crypto`.
4. **The local next-tool student (Frontier Research v2, E1/E2): now?** Deferred to a later cycle,
   with a frozen protocol on forgekit's own harness traces first.

## Decision

- **One envelope.** Every certificate is `{kind, version, question, answer, witness,
  assumptions, checker}` (`src/certify/core.js`). Each kind registers one independent checker,
  and `checkCertificate` picks it by `kind` alone, never by the certificate's own `checker` field,
  so a forged name cannot choose a weaker checker. A malformed certificate, an unknown kind, a
  checker that throws or answers late all fail closed.
- **One command.** `forge certify` has a subcommand per question (`reach`, `fsm`, `learn`,
  `clarify`, `ci-attention`) and `check`, which re-checks any certificate. A ci-attention answer
  from a signed receipt re-checks only with the operator's pinned key, scope and clock, never
  with values taken from the receipt or the certificate. `check --now` sets that clock: a past
  value makes `check` accept a receipt that has expired by real time, so it exists only for
  replaying an archived run and is never used for a live answer. Every producer re-checks its own
  certificate with the registered checker before printing it. `src/certify/index.js` imports
  every kind module and registers its checker; it adds the `fsm-learned` kind (a machine, the
  recorded answers that cover every word through depth bound + states − 2, and the bound).
- **Honest verdicts.** YES or NO only with a certificate; ASK when the meanings disagree, with
  the question; DEFER when the evidence is invalid; WAIT before a stream is sealed; UNKNOWN when a
  budget runs out. The exit status is 0 for a definite answer or a passed check, 1 for a failed
  check or refused input, and 2 for an undecided answer, as `forge ship` already uses 2 for
  "still waiting".
- **Assumptions are data.** Every certificate lists what it rests on: a complete graph or
  machine file, the import scanner's reach, the learner's state bound and exact answers, the
  declared meanings. The `fsm-learned` checker requires the bound to be stated exactly and says
  nothing beyond it.
- **Ported, never run.** The kit's Python and Lean are never run inside forgekit; the algorithms
  are ported to dependency-free JavaScript, and the kit's published numbers are the acceptance
  oracle (a mismatch is reported as a finding, never tuned away).

## Consequences

- An agent can hand forgekit a proposed answer and get a definite, re-checkable result, or an
  honest refusal; a wrong proposer can slow the answer down but never make it wrong.
- Certificates can be saved, sent and re-checked later or by someone else, with `forge certify
  check`; a reach certificate needs the graph it was found in.
- Only questions with a terminating checker qualify. Halting is undecidable, so nothing here
  certifies what an arbitrary program will do.
- A learned machine is exact only under its bound, which finite answers can never prove; the
  words to record grow exponentially with the bound, so `learn` has caps.
- A certificate is about the model it was given. A graph file that misses an edge, or an import
  the scanner cannot see, yields a certificate about the omission.
- The CI receipts rest on a trusted collector. It can still be wrong, and a source that omits a
  row while understating its total defeats signatures: the signature covers what the collector
  read, not what it did not see. Every receipt certificate states both limits.
- The research kit's 41 archived signatures are not re-verified in ForgeKit. The study's public
  key is a `.pem` file, which ForgeKit's own path guard refuses, so the receipt tests generate
  their keys at test time.
- The `forge certify` registry entry lives in `src/commands_certify.js`, so `src/commands.js`
  stays under the largest-file ratchet.

## Alternatives considered

- **One command per question** (`forge reach`, `forge fsm`, …). Rejected by decision 1: five
  more top-level commands, and no single place to re-check any certificate.
- **Trust the producer and skip the re-check.** Rejected: the point is that a proposer, whether
  a model or forgekit's own search, is never the judge.
- **Report a confidence or a percentage instead of ASK and DEFER.** Rejected: a rounded number
  hides an unanswered question; the completion rule (`completionReport`) gives exact counts.
- **Learn the CI attention machine at run time.** Rejected by decision 2: shipping it as data with
  a re-learning test makes drift visible in review.
- **Replay the kit's archived signatures before building receipts.** Rejected by decision 3; the
  study's public key is a `.pem` that forgekit's own path guard refuses, so the receipt tests
  generate their keys at test time.

---
title: Exact guarantees for local agents
source: idea
status: draft
date: 2026-12-01
---

# Exact guarantees for local agents

## Problem

An agent's answer today is only as good as the model that produced it. A small local model, or a
hosted one, can state a wrong answer with full confidence. forgekit has honest verdicts for tests
(PASS, FAIL, INCOMPLETE, NOT_CONFIGURED), but it cannot yet make an agent's answer to a question
provably correct.

The owner's research kit, "Exact Guarantees for Local Agents" (v1.1.0, MIT, 30 November 2026),
shows when that is possible and supplies the constructions:
- **Proposer and checker.** A proposer suggests an answer with a certificate. A separate checker
  that always terminates decides. A complete fallback search keeps the answer correct, whoever
  proposed it.
- **Reachability.** "Can step s reach step t?" gets a path, or a closed set that separates them.
- **Workflow equivalence.** Two workflows modelled as finite-state machines get a relation proof,
  or a counterexample input.
- **Bounded learning.** Learning a small workflow from probes is exact under a stated state bound.
- **The CI attention rule.** "Does at least one job need attention?" for forgekit's own CI, with
  signed evidence.

The companion paper, "Frontier Research v2", adds a pre-registered study of when to ask instead of
answer. When the plausible meanings of a question disagree, a short clarifying question resolves
them; prospectively, half a question per intent was enough.

## Proposed outcome

`forge certify <reach|fsm|learn|check|ci-attention|clarify>` produces and checks certificates:
- **Answers.** Every answer is YES or NO with a certificate, or ASK, DEFER, WAIT or UNKNOWN. None is
  ever guessed.
- **Assumptions.** A bound or assumption is stated in the certificate.
- **Independent checking.** `forge certify check <cert.json>` re-checks any certificate,
  independently of how it was made.

**Measured by:** forgekit reproduces the kit's published numbers exactly. That is the
preregistered acceptance rule, listed in spec.md, and a mismatch is reported as a finding.

## Affected users and systems

- **Agents and users** who ask workflow questions: reachability over the import graph and
  workflow graphs, equivalence of two workflow models, and "does this CI run need attention?".
- **forgekit's research skills** (research-method, research-team), which gain the owner's prompt
  pack in tradition-neutral form.
- **mathcore/stats**, which gains Wilson intervals and a paired bootstrap.
- **The coding agent workspace** can later show certificates on its cards. That is not part of this
  change.

## Constraints

- **Repo rules:** zero runtime dependencies (Ed25519 comes from `node:crypto`), ESM, JSDoc under
  tsc, Biome, docs in the same change.
- **No foreign code:** the kit's Python and Lean are never run inside forgekit. The algorithms are
  ported, and the kit's data are used as test fixtures with attribution.
- **Neutrality:** forgekit's method skills stay tradition-neutral (test/skills.test.js). The
  faith-based guidance step stays in the owner's plugins (frontier-weaver and mizan-mind), which
  already ship it.
- **Honest limits:**
  - halting is undecidable;
  - a learned machine is exact only under its stated bound;
  - a trusted collector can still be wrong;
  - a source that omits a row and understates its total defeats signatures;
  - the user's intended meaning is not modelled.
- **Public repo:** no description of unfixed security weaknesses in code, comments or commits.

## Open questions

- **The study's public key.** The kit's `data/live/study-public.pem` is refused by forgekit's
  protect-paths guard, as every `.pem` is. Without it, forgekit cannot re-verify the kit's 41
  archived signatures. The receipt tests use keys generated at test time instead. The owner can add
  the key as a non-`.pem` fixture if archived-signature replay is wanted.
- **The local next-tool student (Frontier Research v2, E1/E2)** is deferred to a later cycle by a
  Jev decision. It needs a frozen protocol on forgekit's own harness traces first.

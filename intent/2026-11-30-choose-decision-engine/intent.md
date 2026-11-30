---
title: Choose decision engine
source: idea
status: draft
date: 2026-11-30
---

# Choose decision engine

## Problem
When a person asks "which database (or library, or host) should I use", the agent answers in
prose. The `tech-selector` skill (`global/tools/tech-selector/SKILL.md`) gives a rubric in words
("fit > maintenance > license > DX > cost > ecosystem > popularity") but nothing applies it the same
way twice: the hard requirements, the weights and the facts live only in the conversation, an
option that fails a hard requirement can still be recommended, and nobody can see how much the
pick depends on the weights the person happened to say. `forge decide` (`src/decide.js`) records a
choice after it is made; it does not help make it.

## Proposed outcome
A pure engine, `src/choose.js`, that a later `forge choose` command calls. Given the options, the
criteria with weights (1 to 5) and hard musts, and a fact (value, source, date) per option and
criterion, it returns: the options removed and the must each one failed, with the fact's source;
a ranking with each option's score in [0, 1] and what each criterion added to it; the smallest
weight change on each criterion that would change the pick; the share of 5000 sampled weightings
in which each option comes first; and a verdict (clear, close, single, none). The same input and
seed give the same output. It is measured by `test/choose.test.js` (flips equal a brute-force scan
within 0.001; shares sum to 1; output equal across two runs with one seed) and
`test/mathcore_sample.test.js` (sampler means within 5 standard errors).

## Affected users and systems
People choosing a dependency or a service, through the future `forge choose` command (written by
the coordinator in a later change). The catalogs under `data/choices/` (the first,
`databases.json`, is written in parallel against the same JSON contract). Code: `src/choose.js`
and `src/mathcore/sample.js` (both new), and their tests.

## Constraints
- Zero runtime dependencies; Node built-ins only, and the engine imports no file, network or
  process module: no LLM, no network, no file system.
- Deterministic for a seed: the sampler is mulberry32 with an explicit seed, never `Math.random`.
- The catalog and decision JSON shapes are a contract shared with the catalog author; they do not
  change in this work.
- Every threshold and weight is labelled hand-set (constitution C8).
- The three existing mulberry32 copies (`src/mathcore/drift.js`, `src/hnsw.js`, `src/ladder.js`) are
  not edited here; the new sampler must produce the same sequence so they can be merged later.

## Open questions
none

# Intent: `forge method` — the product-development pipeline

## Why

The owner's way of working is a fixed order: research → look at existing open source and reuse
it → check uniqueness, value and the pain it solves → pick the better tech → plan → build it
generic and pluggable → UX pass → security, speed, SEO → test with real user types → test with
the business. forgekit already has a skill or command for almost every one of those stages, but
nothing runs them as one guided flow, and there is no step that asks "is this unique, does it
solve a real pain, what is the value". `forge method` is that flow: a config-driven pipeline
whose stages reuse the existing pieces and whose one new stage is a deterministic
uniqueness/value/pain-point gate.

## Who it is for

A solo maintainer or small team building a product with coding agents, who wants every change to
pass the same honest gates before it ships — and wants the gates checkable by code, not by vibes.

## What it is (and is not)

- It **is** a deterministic stage machine: each stage commits one artifact under
  `intent/<change>/`, each gate records a human go/hold/kill/recycle decision, and `forge method`
  reports where a change is and what blocks it. It reuses `forge sdlc`, `research-method`,
  `reuse-first`, `tech-selector`, `frontend-design`/`unslop`/`uicheck`, `security-audit`,
  `web-perf`, `discover-audit`, `sprint persona` and `experiment`.
- It is **not** a model call and **not** a judge of whether an idea is good. A PASS means "no
  deterministic objection", exactly like `forge sdlc analyze` with no CRITICAL gaps. It never
  claims a market exists, that quotes are real, or that an insight is truly unique — it structures
  and scores the author's own evidence and prints what it cannot verify.

## Decisions (recorded)

- **Architecture (Jev, 2026-11-30): sidecar-import.** `forge method` is its own module/command
  that imports `forge sdlc`'s deterministic helpers and shares the `intent/<change>/` folder; it
  adds one optional `method` field to `sdlc status()` only when `intent/<change>/method.json`
  exists. sdlc's own stage logic and its tests are untouched. (Beside-it beat extend-sdlc 0.43 to
  0.18 on no-regression + reuse + flexibility + small change.)
- **Honesty stance (forge decide):** confidence can only be lowered, never raised; evidence counts
  as evidence only when its typed ref resolves (the `forge ledger` rule), else it is inference;
  every run prints `notVerified`. RICE only in v1 (ICE's formula is disputed upstream).

## Phases

1. **The value gate** (this change's first increment): `intent/<change>/value.json` and the pure
   `checkValue()` with FAIL/WEAK/PASS, RICE score, evidence-vs-inference labelling, and the
   `notVerified` list. Prove it in isolation first (the owner's "prove the smallest piece").
2. **The pipeline**: `intent/method.json` config (presets full/lean, stages with enabled/needs/
   onWeak, reorderable), per-change `method.json` state, the stage templates and per-stage checks,
   and the `forge method init|next|check|decide|skip|run|status|score|config` commands.
3. **Govern the agent org**: the wave-9 crew runs changes through this pipeline.

## Out of scope

- Judging market size or idea quality (impossible to verify deterministically).
- A new runtime dependency or a model call in any gate.
- Changing `forge sdlc`'s existing stage logic or its tested output.

## Acceptance (phase 1)

`forge method check value <change>` reads `intent/<change>/value.json`, exits 0/2/1 for
pass/weak/fail, names each failure and weakness with the field, prints the RICE score and the
`notVerified` list, and never raises author-declared confidence. Pure `checkValue()` has tests
for every FAIL and WEAK trigger and for the evidence-vs-inference labelling, offline.

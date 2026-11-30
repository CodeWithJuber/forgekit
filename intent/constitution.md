# Constitution

The rules every change is held to. Each rule is one line that starts with MUST, MUST NOT,
SHOULD or SHOULD NOT. `forge sdlc analyze` checks that each plan answers every rule in its
"Constitution check" section. Change a rule by editing this file in a reviewed commit.

## Principles

- MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.
- MUST keep a pure-JS reference path for anything a native helper speeds up.
- MUST ship a test that fails without the change and passes with it.
- MUST update docs in the same change, so `forge docs check` passes.
- MUST take brand strings from `src/brand.js`.
- MUST NOT read, store, proxy or transmit any vendor login or token.
- MUST NOT add a model-visible skill or rule without a measured reason.
- MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.
- MUST NOT replace a baseline with a learned formula unless it wins on held-out data.
- SHOULD keep each change small enough to review alone.

## Governance

The repository owner changes these rules in a reviewed commit. A rule may be waived for one
change only in that change's `plan.md`, on its own line: `waived: <reason>`.

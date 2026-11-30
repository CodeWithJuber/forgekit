# Spec: `forge method` value gate (phase 1)

Scope: the deterministic uniqueness/value/pain-point gate. The pipeline runner, config and the
other stages are phase 2 (a later change on this branch).

## Artifact

`intent/<change>/value.json` — the author fills it. Shape (all strings trimmed; dates ISO
`YYYY-MM-DD`):

```
{
  "pain":        { "statement", "who", "job", "frequency", "workaroundCost" },
  "alternatives":[ { "name", "kind": "tool|manual|competitor|do-nothing", "whyInsufficient" } ],
  "insight":     { "statement", "differsFrom": [ "<alternative name>" ] },
  "earlyAdopter":{ "segment", "channel" },
  "evidence":    [ { "id", "kind": "observed|committed|stated|secondary|assumption",
                     "who", "ref", "date", "commitment": "none|time|reputation|money" } ],
  "metric":      { "name", "valueAction", "unit", "baseline", "target", "window" },
  "score":       { "reach", "impact": 0.25|0.5|1|2|3, "declaredConfidence": 0..1,
                   "effortPersonMonths" },
  "features":    [ { "name", "kano": "basic|performance|delight|indifferent", "surveyN" } ]  // optional
}
```

## Functional requirements

- **FR-001 Shape.** `checkValue(value, resolve?)` is pure. `resolve` is `{ file?: (p)=>boolean,
  git?: (oid)=>boolean }` (default: both `() => false`, so the pure path never touches I/O). It
  returns `{ verdict: "pass"|"weak"|"fail", fails: Issue[], weaknesses: Issue[],
  evidence: { resolved: n, inference: n }, score: { rice: number|null, confidence: number },
  notVerified: string[] }`. `Issue = { field, message }`.

- **FR-002 FAIL (exit 1).** Any of: a required field missing/empty (`pain.statement`, `pain.who`,
  `pain.job`, at least one `alternatives[]`, `insight.statement`, `earlyAdopter.segment`, at least
  one `evidence[]`, `metric.name`, `metric.valueAction` — always required, never excused by a
  `target`, `score.reach`, `score.impact`, `score.effortPersonMonths`); placeholder text (sdlc
  `PLACEHOLDER`); a `[NEEDS CLARIFICATION]` marker (sdlc_spec `NEEDS`); a duplicate `evidence[].id`;
  a `date` that is not a real calendar date in `YYYY-MM-DD` form (it must round-trip, so
  `2026-02-30` fails) or is after `today`; an `impact` not in {0.25,0.5,1,2,3}; a `reach` that is
  negative; a `declaredConfidence`/`reach`/`effortPersonMonths` that is not a finite number
  (effort > 0).

- **FR-003 WEAK (exit 2).** No FAIL, and any of: fewer than 2 `alternatives`; no alternative of
  kind `do-nothing` or `manual`; `insight.differsFrom` names no listed alternative; no `evidence`
  of kind `observed` or `committed`; fewer than 3 distinct `evidence[].who`; no evidence with a
  `commitment` other than `none` (the Mom Test); `metric.name` matches the vanity denylist and has
  no `valueAction` (unless `metric.vanityOverride` with a reason); `metric.target` has no number
  with a unit (sdlc_spec `MEASURED`); no `metric.baseline`; `pain.workaroundCost` present but with
  no measured quantity; a `VAGUE` word in `pain.statement`/`insight.statement` with no measure.

- **FR-004 Evidence vs inference.** An `evidence[]` item is counted `resolved` only when its typed
  `ref` resolves: `git:<oid>` via `resolve.git`, `file:<path>` via `resolve.file`, or
  `human:<name>@<id>` by format. A `ref` authored by an `agent:` identity, an `assumption`, or any
  other ref is counted `inference`. This mirrors `forge ledger` `refStrength`. The counts are in
  the result; a WEAK trigger ("no observed/committed evidence") uses the item's `kind`, not its
  resolution, but the printed table shows resolution so authors see which evidence is checkable.

- **FR-005 Score.** `computedConfidence` = 0.5 by default; 0.8 when ≥3 distinct `who` give
  `observed` or `committed` evidence; 1.0 when at least one of those also has `commitment` of
  `money` or `time`. `confidence = min(declaredConfidence, computedConfidence)` — the author may
  lower it, never raise it. `rice = reach * impact * confidence / effortPersonMonths`, rounded to
  2 dp; `null` when any input is missing (a FAIL already fired). RICE ranks changes against each
  other; it is not itself a pass/fail unless the config sets a `minScore` (phase 2).

- **FR-006 notVerified.** Every run returns these lines verbatim: "a market exists or its size",
  "quotes and numbers are real", "the metric measures the right thing", "the insight is actually
  unique", "any Kano class came from a real survey". PASS means only "no deterministic objection".

- **FR-007 Determinism.** `checkValue` makes no network or filesystem call of its own (I/O only
  through `resolve`). Its only clock is `resolve.today` (a `YYYY-MM-DD` string, defaulting to the
  real date), so a test pins "today" and the result is reproducible. The string scan is iterative
  with a depth cap (`MAX_DEPTH`), so a pathologically deep input neither overflows the stack nor
  runs unbounded; the whole function is linear in the input size. The vanity denylist, the `impact`
  set and `MAX_DEPTH` are exported, hand-set constants with a comment.

- **FR-008 CLI.** `forge method check value <change> [--json]` resolves the change with sdlc
  `changeDir`, reads `intent/<change>/value.json`, builds `resolve` from the repo (`file:` →
  `existsSync`, `git:` → `git cat-file -e`), prints a human report or `--json`, and sets
  `process.exitCode` to 0 (pass) / 2 (weak) / 1 (fail or unreadable/invalid JSON). It never prints
  an evidence `ref` value that looks like a secret.

## Areas of concern

- The vanity denylist is a heuristic; `metric.vanityOverride` (with a reason) exists so a real
  action-metric is never blocked by a name clash.
- `checkValue` stays pure so it is fully testable offline; the CLI supplies the real resolvers.
- Exporting `PLACEHOLDER`, `sections` from `src/sdlc.js` and `VAGUE_RE`, `MEASURED`, `NEEDS` from
  `src/sdlc_spec.js` must not change their behaviour; existing tests must stay green.

## Clarifications

- Phase 1 adds no stage config and does not touch `sdlc status()`. `forge method` gains exactly
  one subcommand now, `check value`; the rest arrive in phase 2 with the pipeline.

### Added

- **`forge method check value <change>`** — the first stage of a product-development pipeline: a
  deterministic uniqueness/value/pain-point gate. It reads `intent/<change>/value.json` (the pain
  and who has it, the alternatives including do-nothing, the unique insight, the evidence, and the
  one metric) and prints `FAIL`/`WEAK`/`PASS` with a RICE score. It never calls a model. `FAIL` on a
  missing field, placeholder or `[NEEDS CLARIFICATION]`; `WEAK` on fewer than two alternatives, no
  do-nothing/manual baseline, only claimed (not observed or committed) evidence, fewer than three
  people, no one who paid time/money/reputation (the Mom Test), a vanity metric, or a target with
  no number. Author-declared confidence is only ever lowered by the evidence, never raised;
  evidence counts as evidence only when its typed ref resolves (the `forge ledger` rule), else
  inference. A `PASS` means only "no deterministic objection", never "good idea" — every run prints
  what it cannot verify. Exit 0 pass, 2 weak, 1 fail.

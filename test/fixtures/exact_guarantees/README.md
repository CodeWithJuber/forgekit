# Exact-guarantees kit fixtures

Data copied from the research kit **"Exact guarantees for local agent workflows", version 1.1.0**.

- Licence: MIT. Copyright (c) 2026 Juber Shaikh. The kit's MIT licence covers its original
  code, proof sources and documentation. GitHub source material keeps its own terms.
- Copied on 2026-12-01 for the forgekit unit u63-ci-attention.
- Used by `test/certify_ci_attention.test.js` and `test/certify_receipts.test.js`.
- The tests read these files as data only. Nothing in the kit is run.

## Files

| Fixture | Kit file | What it is |
|---|---|---|
| `forgekit_ci.json` | `data/forgekit_ci.json` | The primary cohort: the newest 32 eligible ForgeKit CI runs, cut off at 16:00 UTC on 30 November 2026. Each run is an archived snapshot with `complete`, `total_count` and job rows. Expected replay: 16 NO, 6 YES, 8 ASK, 2 DEFER. |
| `forgekit_failed.json` | `data/forgekit_failed.json` | The next 12 failed runs, which do not overlap the primary cohort. Expected replay: 11 YES, 1 DEFER. |
| `live_receipts.json` | `data/live/receipts.json` | The fresh re-read of all 44 attempts. 41 have a collector receipt (`{body, signature}`). The other 3 have only a refusal reason: 2 nonterminal attempts and 1 empty attempt. |
| `live_github_reads.json` | `data/live/github_reads.json` | The GitHub API responses behind those receipts: the attempt object and jobs page 1 for each attempt, 301 job rows in all. The objects are cut down to the fields the study uses. |
| `results_ci_certificate.json` | `results/ci_certificate.json` | The alphabet, the 68-state reference table, the learned 8-state machine (`candidate`) and the 68-pair relation between them. `data/ci_attention.json` ships the same tables. |
| `results_evidence.json` | `results/evidence.json` | The published study numbers. Section `ci` has the query counts, 4,681 direct words, mutation counts and the snapshot outcomes for each cohort. |
| `results_live_replay.json` | `results/live_replay.json` | The published live replay: a row for each attempt with the archived, local and independent answers, plus the summary counts. |

The study public key, `data/live/study-public.pem`, is **not** copied. forgekit's path guard
refuses `.pem` files, so the kit's signatures are not re-verified here. Tests that rely on those
receipts are labelled `[INFERENCE: signatures not re-verified in forgekit]`. The receipt tests make
their own Ed25519 keys.

## Integrity

Biome reformatted the whitespace of four files. The parsed content was not changed.
`test/certify_ci_attention.test.js` hashes each fixture's content as sorted-key compact JSON and
compares it with the value for the kit file. The sha256 of each original kit file, byte for byte:

| Fixture | sha256 of the kit file |
|---|---|
| `forgekit_ci.json` | `5092300507a7c9838f07b499a3ac5f7d6265b7aa5b34b246c04e477fd3ab998a` |
| `forgekit_failed.json` | `68de873d784ea842a7dd2c6fb9b84e835a47c50f28ed92179944906f3588684b` |
| `live_receipts.json` | `07b6799506f89cfbb2c3863abdff698785ea11e03a830af9d35e317f546efe94` |
| `live_github_reads.json` | `d69d8d47dfd7b9ff8faba2527fd007db04ab97237e694db5ee08a0be3b8ca0c9` |
| `results_ci_certificate.json` | `5258578b8dd90c904fed769cc967a1044615ebeb5019c4b08a3ebd889160a451` |
| `results_evidence.json` | `bc23f758ce4631ac0be51a261d987c70a10264298a50aa8099bfb3f262ef4d72` |
| `results_live_replay.json` | `528341376a3af3ac5cf1085818adcd1f788eb573bdc33dd2a0b1aa5e481292d6` |

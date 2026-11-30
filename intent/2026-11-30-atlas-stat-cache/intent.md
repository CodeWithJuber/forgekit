---
title: Atlas stat cache
source: idea
status: draft
date: 2026-11-30
---

# Atlas stat cache

## Problem
The atlas (`src/atlas.js`) is rebuilt or checked for staleness by `forge verify` after edits
(`src/verify.js`, `isStale()` then `build()`) and by `forge doctor` (`src/doctor.js`). Both paths
read and hash every indexed file even when nothing changed:

- `build()` keeps a per-file content-hash cache in `.forge/atlas.cache.json`, but it reads every
  file to compute the hash it compares.
- `isStale()` reads and hashes every indexed file, then walks the tree again.

`reports/benchmarks.md` records, on 504 files, a full build of 719 ms and an unchanged rebuild of
346 ms. A measurement on the runner on 2026-11-30 (a copy of this repository, now 1236 eligible
files, 4 cores, load average about 6.5, so the timings are noisy) found: cold build 6.0 s,
unchanged rebuild 4.6 s, `isStale()` 283 ms; reading and hashing all 1236 files about 214 ms;
the cache file is 23.7 MB and takes about 740 ms to read and parse.

## Proposed outcome
A file whose size and modification time match what the cache recorded is neither read nor
hashed, by `build()` or by `isStale()`, unless its modification time is within 2 seconds of the
build. On an unchanged tree `isStale()` reads no source file and does not parse the per-file
cache entries. `atlas.json` stays byte-identical to a cold build. Measured by the read counts in
`test/atlas_stat_cache.test.js` and the medians printed by `node bench/atlas_stale.mjs`.

## Affected users and systems
Everyone who runs `forge verify`, `forge doctor` or `forge atlas build`, and the hooks that call
verify. Code: `src/atlas.js` only, plus a new benchmark and a new test.

## Constraints
- Zero runtime dependencies; Node built-ins only.
- `atlas.json` keeps its format and content: it may be committed, so it must not carry
  per-machine data such as modification times. The stat data goes in `.forge/atlas.cache.json`,
  which is already private per machine (`FORGE_PRIVATE_DIRS` in `src/gitignore.js`).
- A cache written by an older version is still accepted.
- `isStale()` gives the same answer in every case the existing tests cover.
- Tests assert read counts, never milliseconds, because CI and runner timing is noisy.
- No new empty `catch {}`, no new `readJson`, no new directory walker, no new git spawn
  (`test/ratchet.test.js`).

## Open questions
none

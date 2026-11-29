---
title: Codebase ratchets and layering tests
source: idea
status: draft
date: 2026-11-29
---

# Codebase ratchets and layering tests

## Problem
The codebase has no guard against its own drift. Upward imports between layers, duplicate helpers
(`readJson` definitions, git spawn sites, directory walkers, token estimators), empty `catch {}`
blocks, the share of commands with strict argument specs, and file size are not measured by any
test. Today's values are in plan section 10: about 12 `readJson` definitions, 28 files that spawn
git, 26 of 96 commands with strict argument specs, and a largest file of 2,426 lines. Without a
recorded baseline, a cleanup cannot be shown to hold. Source: plan sections 10 and 12 (U5).

## Proposed outcome
Layering and ratchet tests exist and pass on the untouched tree, with today's values recorded and
no source change. The layering test reads `test/ratchets/layers.json`, which maps path globs to the layers
core, engine, feature, host, cli, in that order. It fails when a module imports a higher layer, unless
that pair is on an allow-list that can only shrink. `src/test_select.js` importing `src/cli/shared.js`
is on it today. The ratchet tests fail when a count rises above its recorded value (readJson
definitions, files that spawn git, directory walkers, token estimators), and when the empty-catch
count rises. The strict-argument count and the largest-file line count may only move in the other
direction. Each ratchet value sits in its own JSON file under `test/ratchets/`, so parallel changes do
not conflict. Measured by: the three new test files pass on the untouched tree.
Later waves: shared helpers in `src/core/`, strict argument specs per command group, a strict-types
island, folder moves, and splitting the two largest files.

## Affected users and systems
Maintainers of forgekit, and any change that touches `src/` and needs the ratchets to hold. Systems:
`test/ratchet.test.js` (new), `test/ratchets/` (new JSON files), `test/layering.test.js` (new) and
`test/ratchets/layers.json` (new). No file under `src/` or `global/` changes in wave 1.

## Constraints
- Wave 1 records today's values only. No source change, and no value is set to a target from plan
  section 10 yet.
- The tests use Node built-ins only, so `dependencies` stays empty.
- Allow-lists and ratchet values may only move toward the strict side. A rise must fail the test.
- Each ratchet value lives in its own JSON file, so parallel changes do not conflict (plan section 10).

## Open questions
none

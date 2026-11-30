---
title: Database choice catalog
source: idea
status: draft
date: 2026-11-30
---

# Database choice catalog

## Problem
A future `forge choose` will help a person pick a database from their own plain answers. It needs
facts to score against. Today the only guidance is the `tech-selector` skill
(`global/tools/tech-selector/SKILL.md`), which tells an agent to check live sources each time; it
keeps no checked facts, so two runs can disagree and a fact recalled from training data can pass
as current. No file in the repository records which documented capabilities each database has,
where each fact came from, or when it was checked.

## Proposed outcome
`data/choices/databases.json` holds, for five databases (PostgreSQL, MySQL, SQLite, MongoDB,
Redis), the documented capabilities a choice depends on. Every fact carries the vendor page it
was read from and the date it was checked; a fact that could not be confirmed is left out and
listed in the spec. A short yes/no/unsure questionnaire maps a person's answers to criteria,
weights and hard requirements, and one sentence describes a cheap test before committing.
`test/choose_catalog.test.js` holds the file to its contract with no network access, and fails
on a broken catalog. Measured by that test passing and by the list of unconfirmed facts in
`spec.md`.

## Affected users and systems
The engine of `forge choose` (written separately against the same contract) and the people who
answer its questions. No existing code reads the file; nothing else changes.

## Constraints
- Every fact comes from the vendor's own documentation or licence page, read on 2026-11-30.
  No fact from memory, blog posts, benchmarks, popularity numbers or opinions.
- Criteria are objective, documented capabilities. Subjective ones (team familiarity, effort to
  run) are the person's own ratings, not catalog facts.
- The JSON shape is a contract shared with the engine and is kept exactly.
- Zero runtime dependencies; the test uses Node built-ins and reads no network.
- No customer data.

## Open questions
none

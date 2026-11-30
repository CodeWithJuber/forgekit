---
title: Graph engineering mapping
source: idea
status: draft
date: 2026-11-30
---

# Graph engineering mapping

## Problem
The owner recorded a decision in Hikmah to apply the Graph Engineering talk (Zachary Blumenfeld, Neo4j) by documenting how forgekit's parts map to the talk's three graphs. No such document exists. Without it, a reader cannot tell which forgekit piece plays which role, or where the gaps are.

## Proposed outcome
One reader's guide, `docs/GRAPH-ENGINEERING.md`, maps forgekit to the execution, context and procedure graphs, with a summary table and an honest list of gaps. No graph framework is added.

## Affected users and systems
Readers of the docs. No code, command or dependency changes.

## Constraints
Every claim is checked against the code. The talk is cited from a primary page with the date read. Relative links in the doc stay valid for `forge docs check`.

## Open questions
The talk page names no event or date. The owner's date (2026-10-14, AI Engineer NYC) is unverified.

---
title: Graph engineering mapping
status: draft
date: 2026-11-30
---

# Spec: Graph engineering mapping

## Requirements
- FR-001 `docs/GRAPH-ENGINEERING.md` cites the talk's primary page and the date it was read (2026-11-30), and says where the event or date is unconfirmed.
- FR-002 It maps the execution graph to `src/batch.js`, `src/harness_loop.js`, `src/harness_router.js`, `src/trajectory.js` and `src/ladder.js`.
- FR-003 It maps the context graph to `src/ledger.js` and `src/atlas.js`, and the procedural graph to `src/sdlc.js`, skills and `src/sprint_harness.js`.
- FR-004 It has a table with graph, piece, file, command, what is typed and where provenance lives.
- FR-005 It lists gaps, and marks anything not verified in code.
- FR-006 `node src/cli.js docs check` passes.

## Design
One Markdown file. Plain short sentences. The doc follows the talk's page for the graph definitions and says where forgekit's use differs.

## Areas of concern
- The brief defined the context graph as typed relations with provenance; the talk page defines it mainly as a per-run decision trace that also holds conversation history and entity memory. The doc states both and flags the difference.
- The page was first read through a summarizing fetch; at integration it was read directly (2026-11-30). It is a written account of the talk, not a transcript, and the video was not watched.

## Clarifications
- Source read 2026-11-30: https://ai.engineer/talks/g_NgCLTibiM-make-your-ai-agents-predictable-graph-engineering
- Event and date are not on the page.

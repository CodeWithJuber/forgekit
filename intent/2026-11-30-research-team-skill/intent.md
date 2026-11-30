---
title: Research-team skill
source: idea
status: draft
date: 2026-11-30
---

# Research-team skill

## Problem
Forgekit tells an agent how to think about research (`research-method`), how to weigh recent news
(`recent-research`) and, in four short bullets, that a team should split by angle and hand back
files. It does not give a lead agent a full procedure for running a research team on its host's
own subagents: when a team is worth its cost, how many subagents and tool calls a question
deserves, what each brief must hold, how a subagent hands back its work, how stalled tracks and
gaps are closed, and what the final report must contain. Agents left to judge effort alone spawn
too many subagents for simple questions and keep searching after they have enough, as Anthropic
reported for its own research system.

Two decisions recorded in Hikmah settle the shape: build forgekit's own skill rather than install
a curated pack, and draw on two sources read on 2026-11-30, credited:

- Anthropic, "How we built our multi-agent research system" (2025-06-13),
  https://www.anthropic.com/engineering/multi-agent-research-system
- google-gemini/demolab, `skills/deep-research/SKILL.md` (Apache-2.0),
  https://github.com/google-gemini/demolab/blob/main/skills/deep-research/SKILL.md

## Proposed outcome
A skill `global/tools/research-team/` with a lean `SKILL.md` and two references: a subagent brief
template with the hand-back by path, and the effort table with its sources. It uses forgekit's own
commands where they fit (`forge recall`, `forge ledger`, `forge evidence`, `forge research`) and
says in one line when `research-method` is the better choice. Measured by
`test/research_team_skill.test.js` and by `forge skill-audit` reporting no flag on the new skill.

## Affected users and systems
Agents on any host that loads forgekit's skills (Claude Code plugin, installer, npm package).
No code under `src/` changes.

## Constraints
- No new command, orchestrator or dependency: the lead uses its host's own subagents.
- The method is written in forgekit's own words; the demolab skill's text is not copied.
- The body fits the skill-audit budget and earns no audit flag (no duplicate, no ambiguous route).
- Docs, the changelog and any catalog row belong to the batch coordinator.

## Open questions
none

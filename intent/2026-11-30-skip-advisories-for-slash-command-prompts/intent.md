---
title: Skip advisories for slash-command prompts
source: idea
status: draft
date: 2026-11-30
---

# Skip advisories for slash-command prompts

## Problem
When a user runs a slash command such as `/forgekit:ai-limits` or `/forgekit:spec-driven`, the UserPromptSubmit hooks treat it as a task description and inject a substrate pre-action advisory ("Under-specified (high risk)", "Suggested model: Haiku"), an evidence block and a "déjà vu" line. A slash command is not a task, so this is noise. Observed more than ten times in one session on 2026-11-29. The Claude Code hooks reference says a typed skill or command reaches the hook as the line as typed (for example `/deploy staging`). Separately, two private lists of host wrapper tags (`src/cortex_hook_main.js` and `src/deja.js`) disagree about which wrappers to skip.

## Proposed outcome
A slash command with no arguments produces no advisory, evidence block or déjà vu line. A slash command with arguments is advised on its arguments only. Every wrapper tag in the union of both current lists is skipped by every producer. Ordinary prompts, including ones that mention a path like `/src/x.js`, are advised as before. Measured by `test/prompt_wrappers.test.js`, including an end-to-end run of the real hook entry.

## Affected users and systems
Everyone using the forgekit plugin in Claude Code. Code: `src/cortex_hook_main.js` (preflight and prompt modes), `src/deja.js`, and a new leaf module `src/prompt_wrappers.js`.

## Constraints
Zero runtime dependencies, ESM only. No new static import of a heavy module in `src/cortex_hook_main.js`; `test/hook_latency.test.js` must still pass. Hooks stay fail-safe (exit 0). No change to ordinary-prompt behavior.

## Open questions
none

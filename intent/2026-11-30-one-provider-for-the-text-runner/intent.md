---
title: One provider for the text runner
source: review
status: draft
date: 2026-11-30
---

# One provider for the text runner

## Problem
An outside review (2026-11-30, evidence `04-provider/openrouter-config.json` and
`openrouter-cli-control.json`) set only an OpenRouter key marker. Provider detection
(`activeProvider()` in `src/providers.js`) then selects OpenRouter, but the direct HTTP text
runner (`resolveHttpProvider()` in `src/llm.js`) knows only Anthropic, OpenAI and Gemini
credentials and returns null, so every text request reports "no LLM provider configured". With
the model vote on (`FORGE_LLM=1`), `forge route` exited 0 with `provenance.path =
"deterministic"` and no reason: the requested vote silently fell back.

## Proposed outcome
When OpenRouter is the selected provider, the text runner calls OpenRouter's chat-completions
endpoint with its bearer credential and an OpenRouter model id. When a requested model vote falls
back to the deterministic result, the route result's provenance and the human output say why.
Measured by an offline CLI regression against a local `node:http` stub and unit tests that the
runner and detection agree for each provider kind.

## Affected users and systems
People who reach Claude models through OpenRouter. Code: `src/llm.js`, `src/providers.js`,
`src/adjudicate.js`, `src/route.js`.

## Constraints
Zero runtime dependencies, ESM only. Credentials are read from the environment by variable name
only and never printed, logged or put in argv. Tests never touch the network. Today's runner
precedence (Anthropic credentials win when present) is kept. No new env var.

## Open questions
none

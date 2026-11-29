---
title: Agent drivers for vendor CLIs
source: idea
status: draft
date: 2026-11-29
---

# Agent drivers for vendor CLIs

## Problem
The harness can only call HTTP chat-completions endpoints with an API key
(`src/harness_router.js`, line 493 in the plan). A user's paid subscription cannot be used.

Vendor CLIs are already launched in two places: `src/batch.js` and `src/portable_team.js`. Each
has its own launch code. Both inherit the full environment, so an exported API key silently
overrides the subscription login. Sources: `plan.md` section 3 (Repo, AGENT ✓ and OBSERVED) and
section 3 "Defects seen" (design agent finding for `src/batch.js`).

## Proposed outcome
Wave 1 adds three new modules that are not wired into the harness or the dashboard yet:

- A driver table with rows `claude-code`, `codex`, `gemini` and `kimi`. A row missing a required
  field fails validation. A new vendor needs only a row and a parser.
- A parser per vendor that maps recorded JSONL output to one event shape
  `{v, run, seq, at, driver, kind, phase, tool, summary, usage}`. `kind` is one of `init`,
  `text`, `tool`, `usage`, `error`, `result` or `raw`. An unknown line becomes `raw` and never
  throws.
- A launcher that, in subscription mode, starts the vendor binary with a child environment that
  has none of the row's key variables. The binary resolves to a path outside the project. The
  argument list has no `--bare` and no permission-bypass flag.
- No model id literal appears in `src/drivers/`.

Measured by four requirements (FR-001 to FR-004 in `spec.md`), each proven by a test. Fake
vendor CLIs on a temporary PATH run the tests. No real subscription login is used.

Later waves: the launcher is re-pointed from `src/batch.js` and `src/portable_team.js`; the router
gets a `driver` field; `src/harness_driver.js` is added; a supervised-mode lease is added; live
events are shown in the dashboard; stages 2 to 4 follow.

## Affected users and systems
- Users who want to run the harness on a vendor subscription login instead of an API key.
- New files only in wave 1: `src/drivers/table.js`, `src/drivers/parsers.js`,
  `src/drivers/launch.js`, `test/fixtures/drivers/` and three test files. No existing module
  changes its behaviour.
- Later waves touch `src/batch.js` and `src/portable_team.js`. Out of scope here.

## Constraints
- Anthropic's terms allow a user to sign in to the unmodified `claude` binary. They do not allow
  a third party to offer Claude.ai login or to route requests through plan credentials
  (`plan.md` section 3, DOCS, legal and compliance page).
- Forgekit never reads, stores or forwards a vendor login or token (constitution rule C6).
- Gemini CLI is API-key only until a headless Google-account login is confirmed. The plan lists
  this as unverified.
- `claude --bare` never reads OAuth credentials, so the subscription path must not use it
  (`plan.md` section 3, DOCS, headless page).
- With `ANTHROPIC_API_KEY` set, `claude -p` uses the key and not the subscription login. The
  launcher must remove the key variables from the child environment.
- Tests fake vendor CLIs with executables on a temporary PATH. Tests never use a real
  subscription login.
- `dependencies` in `package.json` stays empty (constitution rule C1). Node built-ins only.
- The change is additive. The CLI's behaviour and the dashboard do not change in wave 1.

## Open questions
- The plan cites official docs for the Codex (`codex exec --json`) and Gemini
  (`gemini -p … --output-format stream-json`) JSONL output. It cites no doc for the exact
  Claude Code stream format or for Kimi's CLI output and login. The Claude and Kimi parsers
  need fixtures recorded from a real CLI run, or a documented format, before they are written.
  This is not settled by the plan.
- The plan does not list which fields a driver row must carry, or which argument flags count as
  permission-bypass flags for each vendor. FR-001 and FR-003 depend on both lists. They need to
  be decided, with sources, before `table.js` and `launch.js` are written.
- Kimi's subscription login method is not stated in the plan. It needs a source before the
  Kimi row's key variables and login mode can be filled in.
- Whether Codex speaks ACP natively is unverified (`plan.md` section 3, Unverified). Not needed
  for wave 1, which has no ACP row.

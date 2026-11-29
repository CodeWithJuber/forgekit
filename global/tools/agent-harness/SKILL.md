---
name: agent-harness
description: Understand, audit and complete the harness around a coding agent. A harness has an interactive front (input, a steering queue, a priority gate, streamed events), a headless core (the context window with compaction, the agent loop, and modules for providers, memory, skills, sandbox, permissions, tools and LSP), a remote runtime with triggers (CLI, webhook, cron) running harnesses in parallel, and evals and observability (benchmarks, regressions, replays, telemetry). Use it when someone asks how a coding agent is put together, what their setup is missing, or how to run agents headless, in CI, on a schedule or in parallel. It runs `forge harness map` and fills the gaps in order.
---

# agent-harness: the parts around the model

The model decides; the harness gives it context, tools, limits, triggers and a record. Most
agent failures are harness failures:
- the context filled up and nobody compacted it;
- a tool ran without a permission rule;
- a nightly job had no trigger;
- a regression had no replay.

## The parts

| Area | Part | In Claude Code and forgekit |
| --- | --- | --- |
| Interactive | input and TUI | the Claude Code terminal, IDE or app |
| | steering queue | messages typed during a turn are queued and read at the next step |
| | priority gate | `forge harness run --priority` |
| | streamed events | the TUI stream; `--output-format stream-json` for scripts |
| Headless core | context window and compaction | automatic compaction; `/compact`; compaction settings |
| | agent loop | the host's loop; `forge loop` (plan, work, check); `forge harness run` (supervised) |
| | LLM providers | the host's sign-in, or provider keys; `forge models`, `forge advisor` |
| | memory | CLAUDE.md, auto memory, `forge ledger`, `forge recall`, Hikmah |
| | skills | `.claude/skills/`, plugin skills, `forge sync` |
| | sandbox | the `sandbox` settings; `forge harden` |
| | permissions | `permissions.allow`, `ask` and `deny`; hooks such as protect-paths |
| | tools and LSP | `.mcp.json`, a code-intelligence plugin or `.lsp.json` |
| Remote | runtime | headless `claude -p` in CI, or a cloud session |
| | triggers | a pull request (CI), a webhook (`repository_dispatch`), a cron (`on.schedule`) |
| | in parallel | `forge batch` (worktrees), `forge harness jobs` |
| Evals and observability | benchmarks | held-out tasks; `npm run bench` |
| | regressions | tests and `forge verify` on every change |
| | replays | `forge harness replay <run>`; `forge harness audit <run>` |
| | telemetry | `CLAUDE_CODE_ENABLE_TELEMETRY=1` with an OTLP endpoint; `forge cost` |

## Steps

1. Run `forge harness map` in the repository. For every part it reports whether this repo has
   it set up, the host provides it, or it is missing, with the evidence and the first thing to
   add.
2. Fill the gaps in this order, safest first:
   1. **permissions**, with a deny list for secrets and destructive commands;
   2. **sandbox**;
   3. **memory**, with a CLAUDE.md of the real rules;
   4. **regressions**, a test script that `forge verify` runs;
   5. **skills** for repeated work;
   6. the rest.
3. Add remote triggers only after a supervised local run passes: `forge harness run` and
   `forge harness audit`. An agent that is unsafe interactively is unsafe at 3 a.m.
4. Give every headless run a budget, a timeout and a recorded trace, so it can be replayed.
   `forge harness run` records one.
5. Re-run `forge harness map` and keep its output with the change, as the record of what the
   harness now covers.

## Limits

- The map reads files and the names of environment variables. It cannot see host-level or
  managed settings that live outside the repository. A part the host provides may still be
  configured differently on another machine.
- "Set" means configured, not proven to work. Replays and audits show whether it worked.

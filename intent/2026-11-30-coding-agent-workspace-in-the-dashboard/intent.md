---
title: Coding agent workspace in the dashboard
source: idea
status: draft
date: 2026-11-30
---

# Coding agent workspace in the dashboard

## Problem

`forge dash` has no place to run and steer a coding agent. The owner asked (2026-11-30) for a
full coding-agent workspace in the dashboard, comparable to Claude Code, Codex, Cursor, Kimi
Code and a DeepSeek-backed harness. It should fix their known pain points, use forgekit's own
gates, and take ideas from Mizan's orchestration.

Research is in the session scratchpad, `research/coding-ui/r1..r4` (2026-11-30). It used the
universal-frontier-research method: evidence ledger, labels, primary sources first.

- **forgekit has the core but no UI for it** (r4, file:line refs). These exist but are not
  shown live:
  - the supervised loop, approval store, kill switch, replayable traces and spend ledger;
  - the verifier, `forge batch` worktrees and tested vendor-CLI drivers (`src/drivers/*`).
  
  The dash itself:
  - is a 5-second poller (`src/dash.html:2530`) with one run launcher;
  - has no live events, no run detail and no approvals inbox;
  - has no stop button, no diff view and no editor.
- **Every vendor ships its own UI, locked to its own agent** (r1). Claude Code (agent view,
  desktop), Codex (app), Grok Build/Cursor (Agents Window) and Kimi Code (`kimi web`) have
  converged on the same features:
  - a session board, worktree isolation, diff review and plan mode;
  - approvals, rewind, resume/fork, a context meter and a PR strip.
  
  None of them drives the others' agents.
- **Users' top pains are ones a local layer can fix** (r2, GitHub issues with counts and dates):
  - usage that drains with no visibility (CC #16157, #38335; Codex #28879);
  - "done" claimed without verification (CC #42796, #63861);
  - destructive or out-of-scope actions (Codex #59060; CC #87971, #43713);
  - approval fatigue (CC #11380, #28240) and no undo (Codex #9203);
  - losing track of parallel agents (CC #109446) and no per-hunk review (CC #33932);
  - lost sessions (CC #13480) and config sprawl (CC #31005, #1455);
  - TUI flicker (CC #3648, #826) and vendor lock-in (CC #17118).
- **Mizan** (the owner's AGPL project; ideas only, no code) already has the patterns this
  needs:
  - an AG-UI live event stream;
  - interrupts with a params fingerprint;
  - a steering inbox (next/now/later);
  - a rule-based standup board;
  - a scoped kill switch with a circuit breaker;
  - checkpoints with per-hunk accept/reject.

## Proposed outcome

`forge dash` gains a **Workspace** view. From it a person can:

1. **Start, watch and steer agents on their own login.** The agents are Claude Code, Codex,
   Kimi Code, OpenCode, Gemini/Antigravity, Grok and others over ACP. A DeepSeek-backed run is
   a provider profile on Claude Code. Each run is a session in its own git worktree. Events
   stream live: messages, tool calls, plans and permission requests.
2. **Decide mid-run from the browser.** One local permission broker answers every agent:
   - it shows the tool, its arguments, the risk class, the autonomy-matrix cell and a
     fingerprint of the arguments;
   - an allow binds to that fingerprint, and a missing answer times out to deny;
   - deny rules always win.
   
   Plans pass the wave-11 plan review card.
3. **Review the work before keeping it.**
   - a diff per session, with **keep or undo per hunk** (no vendor documents this, per r1);
   - inline comments that become the next prompt;
   - a checkpoint before every prompt, with rewind that states what it cannot restore.
4. **Trust "done" only when it is verified.** A session reaches `done` only after
   `forge verify` passes in its worktree. Commit, push and PR are explicit, gated buttons.
5. **See everything at once.**
   - a board grouped as needs you, working, stalled, done and failed (status from rules, not a
     model);
   - per-session cost and tokens (`null` when unseen, never `0`);
   - budget stops on turns, time or dollars.
6. **Configure in one place:**
   - detected agents with their login mode;
   - default mode, model and budget;
   - permission policy and rules files (through `forge sync`);
   - skills, MCP servers, hooks status, notifications and keybindings.
   
   An optional editor (CodeMirror 6) and terminal (xterm.js) appear when their vendored assets
   are present. The page works without them.

**Measured by:** each wave's acceptance tests, and new `forge harness ux` workspace metrics:
approval rates, time to decide, the verified-done rate and cost per session. Each metric shows
its numerator and denominator.

## Affected users and systems

- People who run coding agents locally through forgekit (the owner first), on Linux, macOS and
  Windows.
- New modules:
  - `src/workspace/*`: event schema, session store, providers, broker, worktrees;
  - `src/dash_ws.js`: routes and SSE;
  - `src/dash_ui/*`: ES-module UI and vendored assets.
- Changed:
  - `src/dash.js`, `src/dash.html` (nav entry only);
  - `src/drivers/*`, `src/cortex_hook_main.js` (the PermissionRequest broker path);
  - `src/harness_ux.js`, `src/commands.js` and the docs.

## Constraints

- **Dependencies and licences:**
  - `package.json` `dependencies` stay empty;
  - vendored browser assets are optional, pinned and licence-noted, and the UI works when they
    are absent;
  - AGPL code (Mizan, claudecodeui, opcode) is never copied.
- **Vendor logins are never touched.** forgekit spawns the unmodified vendor binary from PATH,
  outside the project.
  - In subscription mode the child gets no vendor key variables, no `--bare` and no
    bypass-permission flag.
  - `CI=true` refuses subscription mode.
- **Local by default.** Bind 127.0.0.1, guard the Host header, require the write token and
  Origin check on every write, and require the token for the event stream (events carry code).
  Event logs are private (0700/0600) and redacted.
- **Ratchets hold:**
  - largest file ≤ 2723 lines, so `src/dash.html` must not grow beyond a nav entry;
  - no new `global/` → `src/` relative imports, git spawn sites within the ratchet, and
    empty-catch counts only fall.
- **Every vendor contract is checked before use.** Each driver's event shape is fixed by a
  recorded fixture. Items still unverified (r3) stay out of the design until checked:
  - `claude --input-format stream-json` message shapes;
  - `codex exec --json` and app-server shapes;
  - how the ACP adapters behave on subscription logins.

## Decisions (Jev, `hikmah decide`, 2026-11-30; not decisive, model estimates)

| Question | Chosen (score) | Next best |
|---|---|---|
| Agent transport | native drivers for Claude Code and Codex, ACP for the rest (0.76) | native-only 0.63, ACP-only 0.59 |
| Browser wire | own SSE events shaped like ACP `session/update`, POST for actions (0.80) | AG-UI 0.44 |
| UI technology | vendored optional CodeMirror 6 and xterm.js with hand-written fallbacks (0.75) | fetch on demand 0.63 |
| Mid-run approvals | one broker; Claude Code via a PermissionRequest hook, Codex/ACP via their own requests (0.82) | MCP prompt tool 0.50 |

## Open questions

- **Gemini.** Gemini CLI moved most users to Antigravity CLI (`agy`) on 2026-06-18 (r1). Which
  ACP command each version uses is checked at build time.
- **Cursor.** Cursor's docs now redirect to Grok Build (r1, CONTESTED). Support it through ACP
  only where the CLI documents it.
- **Windows terminal.** There is no `script(1)` on Windows. The terminal there needs the
  optional PTY package or stays pipe-only.
- **Remote access** (phone, tunnel) is out of scope for v1. The dash stays loopback; a tunnel is
  the owner's choice.

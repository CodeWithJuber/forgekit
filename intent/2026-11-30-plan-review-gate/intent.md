# Plan review gate: check every step, decide from the chat, measure the review

## Problem

A coding agent can produce a sixty-step plan, and the person approving it sees sixty lines of
equal weight. Plannotator (backnotprop/plannotator, about 15.8k stars, Apache-2.0/MIT, read
2026-11-30) answers this with a browser page to annotate plans and diffs. Its open issues show
where that model breaks:
- **No authentication.** The local server has no token and remote mode listens on `0.0.0.0`
  with no login (#956).
- **Fragile async path.** "Decision arrives later" needs a Claude Code mod (2.1.326+), broke on
  2.1.329 (#3915), and is skipped under Team/Enterprise guards (#2007).
- **Long holds.** The classic hook holds the turn for up to four days and leaves orphan
  processes (#3350, D#3053). Two open tabs can hang Approve forever (#4218).
- **Network by default:** an anonymous ping, an update check, Jina Reader, and share links in
  remote mode.
- **No browser in remote sessions.** A remote session (the owner works through the Claude app on
  a runner) has no local browser.
- **Annotation, not checking.** The plan is never checked, and the review itself is never
  measured.

forgekit already holds the pieces Plannotator lacks:
- the autonomy matrix and Rule of Two (`src/method_ux.js`);
- the harness risk classes (`src/harness_policy.js`);
- an approval store with exact binding, expiry and use-once;
- UX metrics (`src/harness_ux.js`);
- a loopback dashboard with write tokens (`src/dash.js`).

It has no plan-step model, no plan hook, and no way for a person's reason to reach the agent.

## Proposed outcome

A plan review gate that is checked, chat-native, local and measured:
1. When the agent calls `ExitPlanMode`, forgekit parses the plan into steps and classifies
   each one (risk class, matrix cell, Rule of Two, recovery limit, needs approval). It answers
   once with a compact review card: risky steps first, what was not checked last, and how to
   reply.
2. The person replies in the chat: `approve`, `approve: <notes>`, or changes in their own words.
   It works in the CLI, the Desktop app and the Claude app on a remote runner, with no browser
   or server. A prompt hook records the decision bound to the plan's SHA-256 and the session;
   notes reach the agent as context, which Plannotator's classic flow cannot carry.
3. The agent calls `ExitPlanMode` again with the same plan; the hook finds the approval, uses it
   once, and allows it.
4. Every decision is recorded. `forge harness ux` reports plan acceptance, revisions before
   approval, overrides and time to decide.
5. Optional richer surfaces:
   - a loopback `forge dash` plan page with the existing write token;
   - `forge harness plan check <file>` for any plan file (an sdlc `plan.md`, a harness plan);
   - the same card for Codex through its Stop hook.

Decided with Jev (`hikmah decide`, 2026-11-30): the chat-card handshake (0.461) over a mod-based
async review (0.177) and a blocking browser page (0.114).

## Affected users and systems

- People supervising Claude Code (first), Codex (second) and other hosts through forgekit's
  hooks.
- New modules: `src/plan_review.js` (pure: parse, classify, card) and `src/plan_gate.js` (hook
  decisions and the record store).
- Changed:
  - `hooks/hooks.json` gains a `PermissionRequest` entry for `ExitPlanMode`;
  - `src/cortex_hook_main.js` or a guard handles the prompt reply;
  - `src/cli/harness.js` gains `harness plan`;
  - `src/harness_ux.js` gains plan metrics;
  - `src/dash.js` and `src/dash.html` gain a plan page;
  - docs.

## Constraints

- **Zero runtime dependencies. Pure classification, I/O at the edge.** Heuristics are hand-set
  word lists, labelled as such, and a step they cannot place is shown as unclassified, never
  guessed.
- **Nothing leaves the machine:** no server by default, no network call.
- **The agent can never approve its own plan.** An approval counts only from the person's
  prompt (UserPromptSubmit, which carries what the person typed) or from the CLI run outside an
  agent session. Tool output cannot approve.
- **Bounded:** an approval expires (default 30 minutes), binds to one plan hash and one
  session, and is used once. No hook waits on a person.
- **Fail safe:**
  - A hook error never blocks the session forever: it falls back to Claude Code's own plan
    dialog.
  - `FORGE_PLAN_REVIEW=off` turns the gate off.
  - `src/commands.js` sits at its size ratchet, so registry changes are made in place.

## Open questions

- Default policy: gate every plan, or only plans with at least one step that needs approval?
  The spec takes `risky` as the default and lets `always` and `off` be chosen.
- Approving through the hook skips Claude Code's own "clear context" choice (Plannotator #4237).
  This change offers a `native` mode that checks and shows the card but leaves the final allow
  to Claude Code's dialog.

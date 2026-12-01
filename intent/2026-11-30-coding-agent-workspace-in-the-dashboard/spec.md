# Spec: Coding agent workspace in the dashboard

## Requirements

### Wave A: sessions, events, drivers, broker (server only)

- **FR-001** **Event schema v1** (`src/workspace/events.js`, pure). Every event is
  `{ v: 1, session, seq, at, kind, ... }`.
  - **Kinds:** `session.started`, `message.delta`, `message`, `thought`, `tool.call`,
    `tool.update` (content: `text`, `diff` or `terminal`), `plan`, `permission.request`,
    `permission.resolved`, `usage`, `status`, `error`, `session.ended`, `raw`.
  - **Validation:** `validateEvent` rejects unknown kinds and fields of the wrong type.
  - **`raw`:** a vendor line no parser understands becomes `raw`, redacted and capped, never
    dropped silently.
- **FR-002** **Session store** (`src/workspace/store.js`).
  - **Location:** one folder per session under the private workspace directory (0700), with
    `meta.json` and append-only `events.ndjson` (0600).
  - **Writes:** every event text passes `redactSecrets`. `seq` grows by one with no gaps. A log
    over the size cap (exported, hand-set) rotates and keeps `seq`.
  - **Reads:** `listSessions`, `readEvents(id, afterSeq)`, `appendEvent`. A corrupt line is
    skipped and counted, never thrown.
- **FR-003** **Status model** (`src/workspace/status.js`, pure, rules only). Status is one of
  `needs_you` (a pending permission or plan), `working`, `stalled` (no event for N seconds while
  running; N is exported and hand-set), `done`, `failed` or `cancelled`. It is a function of the
  event list. `done` requires a `verify` result of PASS (FR-019); otherwise the run ends
  `finished_unverified`.
- **FR-004** **Provider interface** (`src/workspace/providers.js`).
  - **Shape:** `{ id, detect(env), start(opts), send(text, { when: "now"|"next" }),
    cancel(), answer(requestId, decision) }`. It emits FR-001 events.
  - **Detection:** reports binary path, version and login mode (subscription or api-key with the
    variable's name) and never reads credentials.
  - **Launches:** go through `src/drivers/launch.js` `buildSpec`, so the compliance rules apply
    (FR-028).
- **FR-005** **Claude Code driver.**
  - **Command:** `claude -p --output-format stream-json --input-format stream-json --verbose
    --include-partial-messages`, plus `--resume <id>` and `--permission-mode` from the session
    mode.
  - **Follow-up prompts:** go through stdin as stream-json user messages.
  - **Cancel:** SIGINT, then SIGTERM after a grace period (exported).
  - **Parsing:** stream lines go through `src/drivers/parsers.js` to FR-001 events. A recorded
    fixture from a real `claude` run pins the input and output shapes before the driver is
    trusted.
- **FR-006** **Worktree per editing session** (`src/workspace/worktrees.js`).
  - **Create:** `git worktree add` under `.forge/worktrees/ws/<id>` on branch `forge/ws/<id>`
    from the chosen base. A read-only or plan session may run in place.
  - **Close:** removes the worktree only when it is clean; otherwise it keeps it and says so.
  - **Ratchet:** reuses the existing git helper, adding no new git spawn site.
- **FR-007** **Permission broker** (`src/workspace/broker.js`).
  - **Request:** each pending request holds the session, request id, tool, canonical arguments,
    their SHA-256, the risk class (`harness_policy`) and the autonomy-matrix minimum
    (`method_ux`).
  - **Answers:**
    - `allow_once`, `allow_session` (for the same tool and argument hash pattern) or
      `deny` (with a reason);
    - an answer whose hash does not match is refused.
  - **Timeout:** no answer within `FORGE_WS_APPROVAL_SECONDS` (default 120, at most 1800) is a
    deny with the reason "timed out".
  - **Deny first:** forgekit's protect-paths and deny policy are checked before asking; a deny
    there never reaches the person.
- **FR-008** **Claude Code approvals.**
  - **Hook:** the workspace launches `claude` with `--settings` pointing at a private temp file
    (0600). It holds one `PermissionRequest` hook that asks the broker over loopback with the
    session token. The hook returns the PermissionRequest decision (allow with `updatedInput`
    unchanged, or deny with the reason). The run is launched with `--permission-prompts none`
    (Claude Code 2.1.259+), so nothing ever waits on a terminal prompt. With no broker reachable
    the hook returns no decision, and the call is denied. Every hook entry sets
    `onFailure: "block"` (Claude Code 2.1.295+), so a hook that crashes or times out blocks the
    call (PreToolUse) or denies it (PermissionRequest); the workspace needs 2.1.295 or later.
  - **Plans:** `ExitPlanMode` goes through the wave-11 plan gate, so the review card appears in
    the session view.
  - **Contract (docs, read 2026-11-30):** PermissionRequest hooks run "when Claude Code is about
    to ask you for permission, or when it would otherwise auto-deny a call that can't prompt"
    (code.claude.com/docs/en/hooks#permissionrequest-input). In `-p` with
    `--permission-prompts none`, anything that would prompt "is denied unless a
    `PermissionRequest` hook allows it" (code.claude.com/docs/en/headless). A recorded run on a
    machine with a normal Claude login still pins the stream shapes in the driver's fixture.
- **FR-009** **Dash routes** (`src/dash_ws.js`, mounted by `src/dash.js`).
  - **Read:** `GET /api/ws/agents`, `GET /api/ws/sessions`, `GET /api/ws/sessions/:id`.
  - **Events:** `GET /api/ws/sessions/:id/events` is SSE. It replays from `Last-Event-ID`
    (seq), then streams live, with a 15-second heartbeat and a per-session connection cap.
  - **Writes:** `POST /api/ws/sessions` (create),
    `/:id/prompt` (`when: now|next`), `/:id/cancel`, `/:id/permissions/:rid`, `/:id/close`.
  - **Guards:**
    - every route: the dash Host guard and the token; every write: the Origin check;
    - JSON bodies are capped, and `create` takes an idempotency key;
    - unknown fields are refused.
- **FR-010** **Cost, usage and budgets.**
  - **Usage:** usage events add up per session. Cost is the CLI's reported cost when it reports
    one, else `null`.
  - **Stops:** a session budget (max turns, minutes or USD; each optional) cancels the run with
    the reason recorded.
  - **Recording:** spend from api-key runs is also recorded in the harness spend ledger.

### Wave B: the workspace UI

- **FR-011** **Serving the UI.** The Workspace view is served as static ES modules from
  `src/dash_ui/` through an exact allow-list of paths, under `script-src 'self'` with no inline
  script in the new UI. `src/dash.html` gains only a nav entry and a mount point (net growth at
  most 20 lines).
- **FR-012** **Board.** Sessions are grouped by FR-003 status. A card shows the agent, model,
  branch, cost (or "unknown"), last event and elapsed time. Cards open with keyboard and
  pointer; needs-you sessions sort first.
- **FR-013** **Session view.**
  - **Timeline:** agent text goes through an own Markdown renderer (escape everything, a
    whitelist of tags, no raw HTML), and tool calls are collapsible with input and output.
  - **Permission card:** tool, arguments, risk, matrix cell and short hash, with buttons Allow
    once, Allow for this session, and Deny with a reason.
  - **Plan card:** the wave-11 review card, with Approve or "approve with notes".
  - **Composer:** send now, or queue for next.
  - **Controls:** a mode switcher (plan, ask, accept edits), a stop button, and a cost and
    context meter.
- **FR-014** **New-session dialog.**
  - **Agent picker:** shows only detected agents, each labelled with its login mode ("your
    Claude login", "API key from DEEPSEEK_API_KEY").
  - **Model:** "vendor default" plus what the CLI reported.
  - **Other fields:** mode, worktree on or off, budget, and a base branch.
- **FR-015** **Quality floor.** Keyboard and focus order, WCAG AA contrast, reduced motion, a
  390 px layout, and light and dark themes from the brand tokens. `forge uicheck` and a
  real-browser journey pass.

### Wave C: review, checkpoints, verify, ship

- **FR-016** **Changes view.**
  - **Diff:** the session worktree's `git diff` against its base, in an own unified-diff
    renderer.
  - **Keep or undo:** per file and per hunk. Undo reverse-applies exactly that hunk.
  - **Conflicts:** if the file changed since the diff was read, the action is refused and the
    view reloads.
- **FR-017** **Inline comments.** A comment on a diff line is queued as the next prompt, with
  `file:line` and the hunk text as context.
- **FR-018** **Checkpoints.**
  - **Snapshot:** before each user prompt, the worktree is captured as a commit object under
    `refs/forge/ws/<id>/<n>`, without touching the index or branch.
  - **Rewind:** "rewind to before message n" restores the files after saving the current state
    as a checkpoint, and offers undo.
  - **Honest scope:** the view states what rewind does not restore: the agent's conversation,
    files outside the worktree, and external effects.
- **FR-019** **Verify strip.**
  - **Run:** `forge verify` runs in the session worktree on demand and when a run finishes. The
    verdict, failing tests and covered packages are shown.
  - **Status:** only PASS moves the session to `done`. `INCOMPLETE` and `NOT_CONFIGURED` are
    shown as not done.
- **FR-020** **Ship strip.**
  - **Buttons:** commit (message drafted from the session), push branch and open PR.
  - **Oversight:** each is an explicit button with a confirmation. Push and PR are
    write-external, so they are approve-before-commit per the autonomy matrix and are never
    automatic.

### Wave D: more agents

- **FR-021** **ACP v1 client** (`src/workspace/acp.js`, hand-written JSON-RPC 2.0 over stdio).
  - **Session methods:** `initialize`, `session/new` and `session/load` (when advertised),
    `session/prompt` and `session/cancel`.
  - **Callbacks:** `session/request_permission` goes to the broker. `fs/read_text_file` and
    `fs/write_text_file` stay inside the worktree. Terminal capability is off in v1.
  - **Launch table:** detected agents, such as `kimi acp`, `opencode acp`, Gemini or
    Antigravity ACP, and Grok, each checked by `--help` at detection.
- **FR-022** **Codex driver** over `codex app-server` (JSONL JSON-RPC).
  - **Methods:** `thread/start`, `thread/resume` and `turn/start`; server approval requests go to
    the broker.
  - **Schema:** shapes are pinned by a fixture generated with
    `codex app-server generate-json-schema`.
- **FR-023** **Provider profiles** (`.forge/workspace.json`, user scope, no secrets: variable
  names only).
  - **DeepSeek:** Claude Code with `ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic` and
    the key read by the child from the named variable. Its login mode is api-key and is labelled
    as such.
  - **Unsupported features:** prompt caching and MCP passthrough are listed on the card (r1).

### Wave E: files, editor, terminal, configuration

- **FR-024** **Files.**
  - **Tree:** the worktree's files, respecting `.gitignore`. A file opens read-only by default.
  - **Edit:** with CodeMirror 6 when its vendored asset is present, else a textarea.
  - **Save:** refused if the file changed meanwhile or is a protected path.
- **FR-025** **Terminal.**
  - **Off by default:** a shell in the session worktree, enabled only by `FORGE_WS_TERMINAL=1`
    and loopback with the token.
  - **PTY chain:** optional `@lydell/node-pty`, then `script(1)`, then pipe-only.
  - **Display:** xterm.js when vendored, else a `<pre>` view.
- **FR-026** **Configuration panel.**
  - **Agents and defaults:** detected agents (version, login mode); default mode, model and
    budget per agent.
  - **Policy:** permission rules (deny wins), stored outside the checkout.
  - **Read-only views:** rules-file status (`forge sync`), skills and MCP servers, hooks health
    (`forge doctor`).
  - **Other:** desktop notifications when a session needs you, and the keybinding list.
- **FR-027** **Vendored assets** under `src/dash_ui/vendor/`.
  - **Contents:** the CodeMirror 6 bundle (built once with esbuild as a devDependency) and
    xterm.js 6.0.0 plus fit addon.
  - **Pinning:** exact version in each file name, a LICENSE notice beside each, and a SHA-256
    manifest checked by a test.
  - **Fallback test:** the UI renders and works with every vendor file absent.

### Cross-cutting

- **FR-028** **Compliance tests** (extending `test/drivers_launch.test.js`). In subscription
  mode:
  - the child has no vendor key variables;
  - there is no `--bare` and no bypass flag;
  - the binary is the unmodified one from PATH outside the project.
  
  `CI=true` refuses subscription mode.
- **FR-029** **Docs:**
  - ADR-0010 (harness UI and agent drivers; revises the "bundling an IDE" non-goal);
  - `docs/WORKSPACE.md`, GUIDE env rows, a Mintlify page and the changelog;
  - the registry entry.
- **FR-030** **Measurement.** `forge harness ux` adds workspace metrics, each `{num, den,
  value}`:
  - approval acceptance and time to decide;
  - verified-done rate, sessions per agent and cost per session.

## Design

- **One loop per vendor, one broker, one event log.** forgekit never runs a second executor for
  a vendor CLI. The vendor's own agent loop runs, and forgekit supervises it from outside:
  - the launch rules (compliance);
  - the broker (decisions);
  - the event log (replay, metrics);
  - the worktree (isolation);
  - verify (done).
  
  forgekit's own harness loop stays as it is and can later emit the same events.
- **Pure core, thin edges.**
  - **Pure and unit-tested:** `events.js`, `status.js`, the parsers, the diff-hunk logic and the
    broker's decision rules.
  - **I/O edges:** the store, the drivers, the routes and the UI. This matches `method_ux.js`
    and `plan_review.js`.
- **Reuse, with file:line evidence in r4:**
  - `src/drivers/{table,parsers,launch}.js` for launch and parse;
  - `src/batch.js` worktree isolation;
  - `src/harness_policy.js` risk classes and the approval store;
  - `src/method_ux.js` `minimumOversight`;
  - `src/plan_review.js` and `src/plan_gate.js` (wave 11) for plans;
  - `src/harness_controls.js` pause;
  - `src/verify.js`, and `src/dash.js` guards and token;
  - `src/secrets.js` redaction; `src/workspace_preference.js` private paths.
- **Ideas from Mizan (no code):**
  - steering `now` or `next`;
  - interrupts with a params hash (the broker's argument SHA-256);
  - a status board from rules;
  - a fail-closed pause read;
  - checkpoints with honest rewind scope.
- **Browser wire.** SSE plus POST, with forgekit's own events shaped like ACP `session/update`.
  An AG-UI export can be added later without changing the store.

## Areas of concern

- **Vendor contracts drift.** Every driver is pinned by a recorded fixture and checked against
  `--version`. A shape it does not know becomes a `raw` event; it is never guessed. Unverified
  items (r3) stay behind fixtures before use.
- **The hook path in `-p` is documented, not yet observed here.** The docs above establish it.
  It could not be run on the owner's runner: a nested `claude -p` inside a remote Claude Code
  session inherits that session's tokens. The driver test uses a fake `claude` on PATH that
  calls the hook as documented. The first real run on a normal Claude login is recorded as the
  fixture, and a mismatch there blocks the release of FR-008.
- **Security.** The workspace starts agents and, optionally, a shell. Mitigations:
  - loopback only, the token on every route including SSE, and the Origin check on writes;
  - the terminal off by default;
  - protected paths enforced before asking;
  - event logs private and redacted;
  - agent text rendered through an escape-everything Markdown renderer.
- **Approval fatigue.** "Allow for this session" is per tool and argument pattern, and the
  autonomy matrix decides what may never be session-allowed: payments, deletes of data,
  external sends and publishing stay per-call.
- **Scope creep.** Six waves, each a separate PR with its own acceptance tests, so the owner can
  stop after any wave.
- **Windows.** There is no `script(1)`, `.cmd` shims need resolution (`launch.js:34`), and paths
  use `/`. Each wave runs on Windows CI.
- **Package size.** The vendored assets add about 200 KB gzipped. They are counted, and the
  pack test reports the size.

## Clarifications

- 2026-11-30: Q: which agents are first? → A (owner): Claude Code, Kimi Code, a DeepSeek
  harness, Codex, Cursor-class. Claude Code and Codex get native drivers; Kimi, OpenCode,
  Gemini/Antigravity and Grok come through ACP; DeepSeek is a provider profile (r1: no official
  DeepSeek CLI).
- 2026-11-30: Q: where does it live? → A (owner): in the dashboard (`forge dash`), not a separate
  app.
- 2026-11-30: Q: Mizan code? → A: ideas only. Mizan is AGPL-3.0 and forgekit is MIT; copying
  would need the owner to relicense.
- 2026-11-30: Q: Gemini CLI or Antigravity CLI? → A: detect both (`gemini`, `agy`). Use the ACP
  flag that each binary's own `--help` lists at detection; a binary without one is not offered.
- 2026-11-30: Q: Cursor / Grok Build? → A: offered only through ACP and only when the installed
  CLI documents an ACP mode. No screen scraping of its desktop app.
- 2026-11-30: Q: terminal on Windows? → A: optional `@lydell/node-pty` when installed, else
  pipe-only. No shell emulation.
- 2026-11-30: Q: remote/phone access? → A: out of scope for v1. The dash stays on loopback, and
  the owner may put it behind their own tunnel.

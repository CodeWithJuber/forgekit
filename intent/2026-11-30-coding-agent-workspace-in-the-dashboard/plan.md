# Plan: Coding agent workspace in the dashboard

Six waves, each its own `forge batch` (at most four units, a contract unit first when units
share an interface), its own independent reviews and its own PR. Wave A starts after the
wave-11 plan gate lands, because FR-008 and FR-013 use `src/plan_gate.js`.

## Files that change

Wave A (server):
- `src/workspace/events.js`, `test/workspace_events.test.js`: new; event schema v1 and
  validation (contract unit).
- `src/workspace/status.js`, `test/workspace_status.test.js`: new; status from rules
  (contract unit).
- `src/workspace/store.js`, `test/workspace_store.test.js`: new; private, redacted,
  append-only session log (contract unit).
- `src/workspace/providers.js`, `src/workspace/claude.js`, `test/workspace_claude.test.js`,
  `test/fixtures/workspace/claude-*.jsonl`: new; provider interface and the Claude Code driver.
- `src/drivers/parsers.js`, `src/drivers/launch.js`, `test/drivers_launch.test.js`: changed;
  stream-json input and the compliance tests.
- `src/workspace/broker.js`, `src/workspace/permission_hook.js`,
  `test/workspace_broker.test.js`: new; the permission broker and Claude Code's hook client.
- `src/workspace/worktrees.js`, `src/dash_ws.js`, `src/dash.js`, `test/dash_ws.test.js`:
  routes, SSE, worktrees, budgets.

Wave B (UI):
- `src/dash_ui/app.js`, `src/dash_ui/api.js`, `src/dash_ui/markdown.js`,
  `src/dash_ui/board.js`, `src/dash_ui/session.js`, `src/dash_ui/cards.js`,
  `src/dash_ui/new_session.js`, `src/dash_ui/workspace.css`: new; the ES-module UI.
- `src/dash.js` (static allow-list, CSP), `src/dash.html` (nav entry and mount only).
- `test/dash_ui_markdown.test.js`, `test/dash_ui_static.test.js`, and a browser journey under
  `examples/workspace/`.

Wave C (review):
- `src/workspace/diff.js` (pure hunk parse and apply plan), `src/workspace/checkpoints.js`,
  `src/workspace/verify_strip.js`, `src/dash_ui/changes.js`, `src/dash_ui/ship.js`, and their
  tests.

Wave D (agents):
- `src/workspace/acp.js`, `src/workspace/codex.js`, `src/workspace/profiles.js`,
  `src/drivers/table.js`, fixtures and tests.

Wave E (files, editor, terminal, config):
- `src/workspace/files.js`, `src/workspace/terminal.js`, `src/dash_ui/files.js`,
  `src/dash_ui/terminal.js`, `src/dash_ui/config.js`;
- `src/dash_ui/vendor/` (pinned CodeMirror 6 bundle, xterm.js 6.0.0, LICENSE files,
  `MANIFEST.json`), `scripts/vendor-ui.mjs` (maintenance-time bundling), and tests.

Wave F (docs and measurement):
- `docs/adr/0010-harness-ui-and-agent-drivers.md`, `docs/WORKSPACE.md`, `docs/GUIDE.md`,
  `mintlify/guides/workspace.mdx`, `README.md`, `ROADMAP.md`, `src/commands.js`,
  `src/harness_ux.js`, `changelog.d/coding-agent-workspace.md`.

## Order of the work

1. Event schema, status rules and the private session store, test-first (FR-001, FR-002, FR-003) — `src/workspace/events.js`
2. Provider interface and the Claude Code stream-json driver, pinned by a recorded fixture, with compliance tests (FR-004, FR-005, FR-028) — `src/workspace/claude.js`
3. Permission broker and the Claude Code PermissionRequest hook client; prove the hook fires under `-p` with a recorded run (FR-007, FR-008) — `src/workspace/broker.js`
4. Worktree per session, dash routes with SSE replay, budgets and cost (FR-006, FR-009, FR-010) — `src/dash_ws.js`
5. ES-module UI shell, Markdown renderer, board and new-session dialog (FR-011, FR-012, FR-014) — `src/dash_ui/app.js`
6. Session view: timeline, permission and plan cards, composer, stop, meters; accessibility pass (FR-013, FR-015) — `src/dash_ui/session.js`
7. Changes view with per-hunk keep/undo and inline comments (FR-016, FR-017) — `src/workspace/diff.js`
8. Checkpoints and honest rewind; verify strip; ship strip (FR-018, FR-019, FR-020) — `src/workspace/checkpoints.js`
9. ACP client and launch table; Codex app-server driver; provider profiles with DeepSeek (FR-021, FR-022, FR-023) — `src/workspace/acp.js`
10. Files and editor, terminal behind its switch, configuration panel, vendored assets with fallbacks (FR-024, FR-025, FR-026, FR-027) — `src/workspace/files.js`
11. ADR-0010, docs, registry, workspace metrics, changelog (FR-029, FR-030) — `docs/adr/0010-harness-ui-and-agent-drivers.md`

## Tests that prove it

- Event kinds validate, unknown kinds and wrong types are refused, unparsed vendor lines become redacted `raw` (FR-001) — `test/workspace_events.test.js`
- The store writes 0600 files in a 0700 folder, redacts secrets, keeps seq gap-free across rotation, and skips a corrupt line (FR-002) — `test/workspace_store.test.js`
- Status follows the rules: a pending permission is needs_you, silence is stalled, finished without verify PASS is finished_unverified (FR-003) — `test/workspace_status.test.js`
- The Claude driver maps the recorded stream-json fixture to events, sends follow-ups on stdin, resumes, and cancels with SIGINT then SIGTERM (FR-004, FR-005) — `test/workspace_claude.test.js`
- Subscription launches carry no key variables, no --bare, no bypass flag, a binary outside the project; CI=true refuses (FR-028) — `test/drivers_launch.test.js`
- The broker binds an allow to the argument hash, refuses a mismatched answer, denies on timeout, and denies protected paths without asking (FR-007) — `test/workspace_broker.test.js`
- The hook client returns allow with updatedInput unchanged, deny with the reason, and no decision with no broker (FR-008) — `test/workspace_broker.test.js`
- Worktrees are created on a forge/ws branch and removed only when clean (FR-006) — `test/workspace_worktrees.test.js`
- Routes refuse a missing token, a foreign Origin and Host, unknown fields and oversized bodies; SSE replays from Last-Event-ID then streams; a budget cancels the run (FR-009, FR-010) — `test/dash_ws.test.js`
- Only allow-listed UI paths are served, with no inline script, and dash.html grows by at most 20 lines (FR-011) — `test/dash_ui_static.test.js`
- The Markdown renderer escapes raw HTML, script URLs and event handlers and keeps the whitelist (FR-013) — `test/dash_ui_markdown.test.js`
- A real-browser journey: start a fake agent, see the board card, open the session, answer a permission card, stop the run; keyboard-only and at 390 px (FR-012, FR-013, FR-014, FR-015) — `examples/workspace/journey.json`
- Hunk parsing and reverse-apply of exactly one hunk; a file changed meanwhile is refused (FR-016) — `test/workspace_diff.test.js`
- An inline comment becomes the next queued prompt with file:line and hunk context (FR-017) — `test/workspace_diff.test.js`
- A checkpoint ref is written without touching the index or branch; rewind restores files and keeps an undo checkpoint (FR-018) — `test/workspace_checkpoints.test.js`
- Only verify PASS yields done; INCOMPLETE and NOT_CONFIGURED do not (FR-019) — `test/workspace_status.test.js`
- Push and PR require an explicit confirmed request and are never automatic (FR-020) — `test/dash_ws.test.js`
- The ACP client completes initialize, session/new, prompt, cancel and request_permission against a scripted fake agent; fs calls outside the worktree are refused (FR-021) — `test/workspace_acp.test.js`
- The Codex driver maps a generated-schema fixture and routes approvals to the broker (FR-022) — `test/workspace_codex.test.js`
- A DeepSeek profile launches in api-key mode with only the variable's name in config, and lists its unsupported features (FR-023) — `test/workspace_profiles.test.js`
- Files outside the worktree and protected paths are refused; a changed file is not overwritten (FR-024) — `test/workspace_files.test.js`
- The terminal is off unless FORGE_WS_TERMINAL=1 and falls back through the PTY chain (FR-025) — `test/workspace_terminal.test.js`
- The config panel stores policy outside the checkout and deny wins (FR-026) — `test/workspace_config.test.js`
- Vendored files match MANIFEST.json hashes, and the UI renders with every vendor file absent (FR-027) — `test/dash_ui_vendor.test.js`
- Docs agree with the code (FR-029) — `node src/cli.js docs check`
- Workspace metrics report num/den and null on zero (FR-030) — `test/harness_ux.test.js`

## Constitution check

- C1 (MUST keep `dependencies` in `package.json` empty; optional extras follow ADR-0005.): pass because the server uses Node built-ins only; CodeMirror and xterm.js are vendored static files with fallbacks; `@lydell/node-pty` is an optional extra resolved at run time.
- C2 (MUST keep a pure-JS reference path for anything a native helper speeds up.): pass because the terminal falls back to `script(1)` and then pipe-only, with no native requirement.
- C3 (MUST ship a test that fails without the change and passes with it.): pass because each unit writes its tests first and runs them red.
- C4 (MUST update docs in the same change, so `forge docs check` passes.): pass because each wave's PR carries its docs and changelog, and wave F adds the ADR and guide.
- C5 (MUST take brand strings from `src/brand.js`.): pass because the UI and routes use `BRAND`.
- C6 (MUST NOT read, store, proxy or transmit any vendor login or token.): pass because drivers spawn the unmodified vendor CLI, subscription mode strips key variables, profiles store only variable names, and FR-028 tests it.
- C7 (MUST NOT add a model-visible skill or rule without a measured reason.): pass because no skill or rule is added; the workspace is a UI and server.
- C8 (MUST label every threshold or weight as calibrated (dataset, date, metric) or hand-set.): pass because the stall seconds, approval timeout, log size cap, grace period and budgets are exported constants labelled hand-set.
- C9 (MUST NOT replace a baseline with a learned formula unless it wins on held-out data.): pass because status, risk and routing are fixed rules; nothing is learned.
- C10 (SHOULD keep each change small enough to review alone.): pass because six waves ship as six PRs, each with at most four reviewed units.

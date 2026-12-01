### Added

- **Coding agent workspace in `forge dash`, first part: the server side.** This release has no
  screens yet; they come in a later release. What it adds:
  - **Sessions.** The dashboard can start a Claude Code session in its own git worktree and branch
    (`<cli>/ws/<id>`), send it prompts, cancel it and close it. At most 4 run at once.
  - **Your own login.** Each session runs the unmodified `claude` binary on your own login, with
    `--permission-prompts none`. It needs Claude Code 2.1.295 or later.
  - **Live events.** The `/api/ws/` routes stream a session's events over server-sent events.
    A reconnecting client resumes with `Last-Event-ID`, without gaps or repeats.
  - **Approvals.** A `PermissionRequest` hook asks the dashboard's permission broker. The broker
    waits `FORGE_WS_APPROVAL_SECONDS` (default 120) for your answer, then denies.
  - **Protected paths and commands are refused before anyone is asked.** A `PreToolUse` hook calls
    forgekit's own `protect-paths` guard first, and always protects `.git`.
  - **Hook failures.** Both hooks set `onFailure: "block"`, so a hook that crashes or times out
    blocks the call instead of letting it run.
  - **Access.** Every `/api/ws/` route is loopback-only. Reads and writes need the dashboard
    session from a launch link (cookie and token), and writes a same-origin request. The hook
    route takes a per-session token that only reaches that session's broker.
  - **Restarts.** A session that is not running in this dashboard (its agent was lost, or another
    dashboard runs it) shows as not running here. Nothing is ended on its own: you close it,
    which only marks it ended and leaves its files in place.
  - **Busy moments.** Permission checks run in worker threads with a 2-second budget, and bursts
    of checks wait in a short queue instead of being refused. The dashboard stays responsive
    while a slow check runs.
  - **The event log.** Each session's events go to a private, append-only log (folder 0700, file
    0600).

### Changed

- `src/guard_api.js` is now the one place where core code reads the `protect-paths` guard
  (ADR 0009). Six files cross from `src/` into `global/`, down from 9.

### Fixed

- `forge docs check` now counts an injected `env?.FORGE_X` read as a read, so a documented
  variable read that way is no longer reported as a phantom.

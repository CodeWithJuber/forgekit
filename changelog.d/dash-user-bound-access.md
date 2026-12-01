### Security

- **`forge dash` access is bound to the user who started it.** The page no longer carries the
  write token. `forge dash` prints a launch link (`http://127.0.0.1:<port>/#k=<code>`) whose
  one-time code works once, within 10 minutes; the page swaps it for an HttpOnly, SameSite=Strict
  session cookie and the write token, which it keeps in memory only. Every `/api/` read needs the
  cookie; writes (confirm, retract, plan decisions, runs and every coding-agent workspace action)
  and the workspace reads need both the cookie and the token. A reload keeps write access: the
  page asks for the token again with its cookie, from its own origin only. A new browser or a
  cleared cookie needs a new link. The agent's own permission hook keeps its per-session token
  and needs no cookie. The newest link is kept in a 0600 file in a 0700 folder only you own
  (`$XDG_RUNTIME_DIR/forgekit-dash` when private, else `~/.local/state/forgekit/dash`; never
  `FORGE_HOME`); a symlink there is refused. Without a session the page shows no data.

### Added

- **`forge dash --url [--port <n>]`** prints a new one-time link to the dashboard you already run
  on that port (default 4242), from your private launch file, for a new browser or a lost cookie.
  With `--json`: `{link, port, expiresAt}`. `forge dash --json` now also prints `link`.

#!/usr/bin/env bash
# Forge Cortex hook shim — pipes the hook JSON (stdin) to the fail-safe node entrypoint.
# It never fails a tool call. Mode is $1 (capture | prompt | failure | pre-edit | preflight |
# pre-compact | diagnostics | stop | session-start | plan-gate | plan-stop). Only plan-gate (the
# ExitPlanMode permission dialog) and plan-stop (a Codex proposed plan) answer with a decision,
# and they do it as JSON on stdout. Any error is swallowed; always exits 0.
# Resolve the real tree through the ~/.forge → <repo>/global symlink (pwd -P), so the
# entry exists in BOTH install modes. The old "$HOME/.forge/src/..." path pointed at
# global/src/ — nonexistent — and silently no-opped every hook in symlink installs.
DIR="$(cd "$(dirname "$0")" && pwd -P)"
entry="$DIR/../../src/cortex_hook_main.js"
# Marks the node process (and anything it runs) as a hook: `harness plan approve` refuses to
# record a decision there, so the agent can never approve its own plan.
export FORGE_HOOK=1
# `stop` may distill lessons (an opt-in model call) — run it detached so session exit is
# never delayed. Other modes are fast and (session-start) must return stdout synchronously.
# The payload is read HERE, before detaching: a background job in a non-interactive shell
# gets /dev/null as stdin (POSIX, job control off), so `(node … stop &)` used to see an
# empty payload, fall back to session "default", and never process the real session —
# no lessons, no episodes, and the session log was never cleared.
# Opt-in busy marker (FORGE_HOOK_BUSY_MARKER=1, set by the hook bench and its tests): a file
# ${TMPDIR:-/tmp}/forge-cortex-stop.XXXXXX exists from before the shim returns until the
# detached job has exited, so a caller that must not delete the folder from under the job can
# wait for it; Windows has no process groups to wait on. mktemp creates it exclusively with a
# random name, so a planted symlink is never followed. Real Stop hooks never write it. The
# waiting subshell's own output goes to /dev/null: holding the hook's stdout would keep the hook
# from returning until the job ended. No marker → exactly as before.
if [ "$1" = "stop" ]; then
  payload="$(cat)"
  busy=""
  if [ "${FORGE_HOOK_BUSY_MARKER:-}" = "1" ]; then
    busy="$(mktemp "${TMPDIR:-/tmp}/forge-cortex-stop.XXXXXX" 2>/dev/null)" || busy=""
  fi
  if [ -n "$busy" ]; then
    ( (printf '%s' "$payload" | node "$entry" stop >/dev/null 2>&1; rm -f "$busy") >/dev/null 2>&1 &)
  else
    (printf '%s' "$payload" | node "$entry" stop >/dev/null 2>&1 &)
  fi
else
  node "$entry" "$1" 2>/dev/null || true
fi
exit 0

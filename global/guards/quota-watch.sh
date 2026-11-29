#!/usr/bin/env bash
# UserPromptSubmit / PostToolUse advisory guard: when a Claude usage window (5-hour or weekly) is
# filling up, add a factual note next to the turn: how full, when it resets, and what forge's
# quota plan does at that level (finish and checkpoint, start nothing large). Thin launcher over
# quota-watch.mjs. The cheap part runs first: the last status-line snapshot is read here, and
# node starts only when a window is at 70% or more. Advisory only: it never blocks.
set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd -P)"
MJS="$DIR/quota-watch.mjs"
INPUT="$(cat)"

[ "${FORGE_QUOTA_WATCH:-1}" = "0" ] && exit 0
if [ -n "${FORGE_HOME:-}" ]; then
  STATE="$FORGE_HOME"
elif [ -n "${XDG_STATE_HOME:-}" ]; then
  STATE="$XDG_STATE_HOME/forgekit"
else
  STATE="$HOME/.local/state/forgekit"
fi
SNAP="$STATE/usage/claude.jsonl"
[ -f "$SNAP" ] || exit 0

# The highest "used" value in the last snapshot, as a whole number.
max="$(tail -n 1 "$SNAP" | grep -oE '"used":[0-9.]+' | cut -d: -f2 | awk 'BEGIN{m=0} {if ($1+0>m) m=$1+0} END{printf "%d", m}')"
[ "${max:-0}" -ge 70 ] || exit 0

if command -v node > /dev/null 2>&1 && [ -f "$MJS" ]; then
  printf '%s' "$INPUT" | node "$MJS"
fi
exit 0

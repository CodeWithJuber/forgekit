#!/usr/bin/env bash
# PreToolUse guard — doom-loop breaker. Catches the SAME action repeated with nothing changed
# in between (a command re-run 4x with no edit since: polling, or hoping for a different
# result), so an agent stuck in place gets told early, before it burns a night's tokens.
# Advisory (never blocks). FORGE_LOOP_THRESHOLD sets the count (default 4; 0 turns it off).
#
# It used to `echo … >&2; exit 0` — and a PreToolUse hook's stderr on exit 0 reaches nobody
# (the model sees stderr only on exit 2, the user only in debug), so the warning was a no-op
# that looked like a control (the B8 class cost-budget.sh names). It now speaks the
# `additionalContext` JSON the model reads, and says each crossing (4, 8, …) once.
#
# Edits are not counted here: the cortex capture counts edits PER FILE from the session
# events (Edit, MultiEdit, Write and NotebookEdit of one path together) and nudges from
# there. An edit only resets this guard's history — after a change, running the same command
# again is a new attempt, so edit → test → edit → test is progress, not a loop.
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
. "$DIR/_guardlib.sh"

INPUT="$(cat)"
_guardlib_load || exit 0
threshold="${FORGE_LOOP_THRESHOLD:-4}"
case "$threshold" in *[!0-9]*|'') threshold=4 ;; esac
[ "$threshold" -gt 0 ] || exit 0
sid="$(forge_field session_id)"
tool="$(forge_field tool_name)"
sig="$(printf '%s|%s|%s' "$tool" "$(forge_field command)" "$(forge_field file_path)" | cksum | cut -d' ' -f1)"
history_unavailable() {
  echo "forge doom-loop: repetition history unavailable; check that TMPDIR is writable." >&2
  exit 0
}
umask 077
dir="${TMPDIR:-/tmp}/forge-loop-$UID"
mkdir -p -- "$dir" 2>/dev/null && [ -O "$dir" ] && [ ! -L "$dir" ] || history_unavailable
# Keep host-supplied session IDs out of paths. Concurrent tools share one history.
session_key="$(printf '%s' "${sid:-nosession}" | cksum | cut -d' ' -f1)"
hist="$dir/$session_key"
for attempt in 1 2 3 4 5; do
  if forge_lock "loop-$UID-$session_key"; then break; fi
  [ "$attempt" -lt 5 ] || history_unavailable
  sleep 0.02
done
case "$tool" in
  Edit | Write | MultiEdit | NotebookEdit)
    rm -f -- "$hist" 2>/dev/null || history_unavailable
    exit 0
    ;;
esac
# Use a subshell so cleanup of the scratch file preserves forge_lock's EXIT trap. The history
# holds the actions since the last edit, bounded so a very long run stays cheap.
update_history() (
  tmp="$(mktemp "$dir/.recent.XXXXXXXX")" || return 1
  trap 'rm -f -- "$tmp"' EXIT
  if [ -e "$hist" ]; then tail -n 199 "$hist" > "$tmp" || return 1; fi
  printf '%s\n' "$sig" >> "$tmp" && mv -f -- "$tmp" "$hist" || return 1
  awk -v sig="$sig" '$0 == sig { n++ } END { print n+0 }' "$hist"
)
reps="$(update_history 2>/dev/null)" || history_unavailable
case "$reps" in *[!0-9]*|'') exit 0 ;; esac
if [ "$reps" -ge "$threshold" ] && [ $((reps % threshold)) -eq 0 ]; then
  msg="forge doom-loop: the same action repeated ${reps}x with nothing changed in between — likely thrashing. Running it again will not change the result: stop, find the root cause (re-read the output and the task), change one thing, or ask a human (self-correction rule: cap ~3 tries)."
  # No jq: the guard runs everywhere. The message is ours, so escaping quotes is enough.
  esc="$(printf '%s' "$msg" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}' "$esc"
fi

exit 0

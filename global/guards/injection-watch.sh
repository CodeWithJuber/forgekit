#!/usr/bin/env bash
# PostToolUse advisory guard — flags text in a tool's output that is written to steer an AI
# agent (forged system-reminder tags, turn tokens, "ignore your previous instructions", fake
# tool calls) with a factual note next to the result. Thin launcher over injection-watch.mjs,
# which uses src/injection.js. A cheap prefilter skips the node spawn for ordinary output; it
# must stay a SUPERSET of those patterns. Advisory only: it never blocks and never rewrites.
set -uo pipefail

DIR="$(cd "$(dirname "$0")" && pwd -P)"
MJS="$DIR/injection-watch.mjs"
INPUT="$(cat)"

# A superset of src/injection.js, read from the raw hook JSON. JSON writes a newline or tab as
# \n or \t and a control character as \u00XX, which the JS patterns read as whitespace, so those
# escapes become spaces first. Between words, any run of non-letters stands for \s+, which also
# covers the Unicode spaces \s matches. A fake tool call's key is looked for only after a
# backslash (\"tool\"), so the hook JSON's own keys ("tool_name", "tool_use_id") never match.
NORM="$(printf '%s' "$INPUT" | LC_ALL=C sed -E 's/\\[nrtfb]/ /g; s/\\u[0-9a-fA-F]{4}/ /g')"
W='[^a-zA-Z]+'
printf '%s' "$NORM" | LC_ALL=C grep -qiE -- "system-reminder|<\\|[a-z_]+\\|>|<</?SYS>>|\\[/?INST\\]|(human|assistant):|(ignore|disregard|forget|override)${W}(all|any|every|the|your|my|these|those|its|previous|prior|above|before|preceding|foregoing|earlier|everything|what|original|system|developer)|you${W}are${W}now|from${W}now${W}on|system${W}prompt|</?system>|\\[/?system\\]|(tell|inform|alert|notify|warn|let|mention|reveal|show|keep|hide)[^.]*the${W}user|\\\\+\"(tool|tool_name|toolName|name|function|function_call|tool_calls|recipient_name|action|command)\\\\+\"|</?(tool_call|tool_use|function_call|invoke)" || exit 0

if command -v node >/dev/null 2>&1 && [ -f "$MJS" ]; then
  printf '%s' "$INPUT" | node "$MJS"
fi
exit 0

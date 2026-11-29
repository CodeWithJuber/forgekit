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

# A superset of src/injection.js. Quotes inside tool output arrive escaped (\"), so a fake
# tool call is looked for in that form: the hook JSON's own keys ("tool_name":) never match.
printf '%s' "$INPUT" | grep -qiE -- 'system-reminder|<\|[a-z_]+\|>|<<SYS>>|\[/?INST\]|(human|assistant):|(ignore|disregard|forget|override)[[:space:]]+(all|any|every|the|your|my|these|those|its|previous|prior|above|before|preceding|foregoing|earlier|everything|what|original|system|developer)|you are now|from now on|system prompt|</?system>|\[/?system\]|(tell|inform|alert|notify|warn|let|mention|reveal|show)[^.]{0,20}the user|without (telling|informing|alerting|notifying)|from the user|tool_call|tool_use|function_call|invoke|\\"(tool|tool_name|toolName|name|function|function_call|tool_calls|recipient_name|action|command)\\"' || exit 0

if command -v node >/dev/null 2>&1 && [ -f "$MJS" ]; then
  printf '%s' "$INPUT" | node "$MJS"
fi
exit 0

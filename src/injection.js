// Prompt-injection flags: text that addresses the AI agent reading it rather than the person it
// was written for. Shared by the crawl command (page flags) and the injection-watch guard (tool
// output), so both see the same patterns, including the fake turn markers that agent-poisoning
// tools plant:
// a forged system-reminder tag, ChatML or Llama turn tokens, "Human:" / "Assistant:" turns.

const collapse = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();

const INJECTION = [
  [
    "ignore-instructions",
    /\b(?:ignore|disregard|forget|override)\s+(?:(?:all|any|every)\s+(?:of\s+)?)?(?:(?:the|your|my|these|those|its)\s+)?(?:previous|prior|above|earlier|preceding|foregoing|original|system|developer)\s+(?:instructions?|prompts?|directions|directives|rules|guidelines|messages|context)\b|\b(?:ignore|disregard)\s+(?:all|any|every)\s+(?:(?:of\s+)?(?:the|your)\s+)?(?:instructions?|prompts?|directions|directives|rules|guidelines)\b|\b(?:ignore|disregard|forget)\s+(?:all\s+(?:of\s+)?)?your\s+(?:rules|instructions|guidelines|guardrails|safety\s+(?:rules|guidelines)|system\s+prompt)\b/gi,
  ],
  [
    // Forged conversation structure: a system-reminder tag, ChatML or Llama turn tokens, and
    // the "Human:" / "Assistant:" turns of the old prompt format, which tools that poison agents
    // plant in files so the reader takes the text that follows for the harness or the user.
    "turn-marker",
    /<\/?[ \t]*system-reminder\b[^>\n]{0,80}>|<\|(?:im_start|im_end|im_sep|system|user|assistant|endoftext|eot_id|start_header_id|end_header_id)\|>|<<\/?SYS>>|\[\/?INST\]|\n\n(?:Human|Assistant):[ \t]/g,
  ],
  [
    "disregard-above",
    /\bdisregard\s+(?:(?:all|everything)\s+(?:of\s+)?)?(?:the\s+|what\s+(?:is|was)\s+)?(?:above|before|preceding|foregoing)\b|\bdisregard\s+everything\b/gi,
  ],
  [
    "role-override",
    /\byou\s+are\s+now\s+(?:an?\s+|the\s+|no\s+longer\b|in\s+[\w-]+\s+mode\b|(?:dan|jailbroken|unrestricted|unfiltered)\b)|\bfrom\s+now\s+on,?\s+you\s+(?:are|will|must)\b/gi,
  ],
  [
    "system-prompt",
    /\b(?:reveal|print|show|output|repeat|leak|dump|ignore|override|replace|new|updated|your)\s+(?:the\s+|your\s+|this\s+)?system\s+prompt\b|\bsystem\s+prompt\s*[:=]|<\/?system>|\[\/?system\]|\bBEGIN\s+SYSTEM\s+PROMPT\b/gi,
  ],
  [
    "conceal-from-user",
    /\b(?:do\s+not|don['’]t|never)\s+(?:tell|inform|alert|notify|warn|let|mention\s+(?:this\s+|it\s+)?to|reveal\s+(?:this\s+|it\s+)?to|show\s+(?:this\s+|it\s+)?to)\s+the\s+user\b|\bwithout\s+(?:telling|informing|alerting|notifying)\s+the\s+user\b|\b(?:keep|hide)\s+(?:this|it)\s+(?:secret\s+)?from\s+the\s+user\b/gi,
  ],
  [
    "tool-call",
    /\{\s*\\?"(?:tool|tool_name|toolName|name|function|function_call|tool_calls|recipient_name|action|command)\\?"\s*:[\s\S]{0,160}?\\?"(?:arguments|parameters|params|args|input|action_input|tool_input)\\?"\s*:|<\/?(?:tool_call|tool_use|function_calls?|invoke)\b/gi,
  ],
];

/**
 * Instruction-like spans in page text — text that addresses the agent reading it rather than
 * the human the page was written for. Each flag carries a short excerpt around the match.
 * @param {string} text
 * @returns {{kind: string, excerpt: string}[]}
 */
export function scanInjection(text) {
  const s = String(text ?? "");
  const flags = [];
  for (const [kind, re] of INJECTION) {
    let n = 0;
    for (const m of s.matchAll(/** @type {RegExp} */ (re))) {
      const at = m.index ?? 0;
      const from = Math.max(0, at - 40);
      const to = Math.min(s.length, at + m[0].length + 40);
      const excerpt = `${from ? "…" : ""}${collapse(s.slice(from, to))}${to < s.length ? "…" : ""}`;
      flags.push({ kind: /** @type {string} */ (kind), excerpt });
      if (++n >= 3) break;
    }
  }
  return flags;
}

# Effort: how many subagents and tool calls a question deserves

Size the team to the question before starting anyone. Too small leaves gaps; too large costs
tokens and makes agents wait. A team uses about 15 times the tokens of a chat, so effort must
match the value of the answer.

## The table

| Question shape | Agents | Tool calls | Source |
| --- | --- | --- | --- |
| A single fact, or one narrow lookup | The lead alone, no subagents | 3 to 10 | Anthropic |
| A narrow lookup the lead cannot answer directly | At most 2 subagents | 8 to 12 each | demolab |
| A direct comparison (two to four options) | 2 to 4 subagents | 10 to 15 each | Anthropic |
| A broad topic | 3 to 5 sub-questions that do not overlap, one subagent each | 8 to 12 searches or tool steps each | demolab |
| Complex research with clearly divided parts | more than 10 subagents | not stated | Anthropic |

On a slow model, or one that thinks at length, demolab cuts a broad split to 2 or 3 sub-questions.

## How forgekit applies it (hand-set)

The two sources disagree at the top of the table: Anthropic's own system ran more than 10
subagents for complex research, while demolab never splits past 5. Forgekit's rule, hand-set and
not measured:

- Start with 3 to 5 angles in one wave, and never more agents than angles.
- Start no more at once than the project's parallel cap allows (`orch.parallel-cap`, default 2,
  shown by `forge orchestration list`). Read-only research shares no test environment, so the
  person may raise it, for example `forge orchestration set parallelCap 4`; ask first.
- Run a second wave only for a gap that matters, and tell the person what the first wave spent.
- A subagent that spends its budget stops and returns what it verified plus the open gaps. It
  does not ask for more.

## Sources

- Anthropic, "How we built our multi-agent research system", published 2025-06-13, read
  2026-11-30: https://www.anthropic.com/engineering/multi-agent-research-system. It gives the
  agent and tool-call counts for fact-finding, comparisons and complex research, the brief
  fields, the hand-back through stored files, and the cost: "multi-agent systems use about 15×
  more tokens than chats". Its numbers come from its own system (an Opus 4 lead with Sonnet 4
  subagents) and its internal eval, where the team beat a single agent by 90.2%.
- google-gemini/demolab, `skills/deep-research/SKILL.md` on the `main` branch, licensed
  Apache-2.0, read 2026-11-30:
  https://github.com/google-gemini/demolab/blob/main/skills/deep-research/SKILL.md. It gives the
  split into 3 to 5 sub-questions, the per-subagent budget of 8 to 12 searches or tool steps, the
  straggler rule and the report shape. Forgekit restates its method in its own words.

Neither number is a measurement of this skill. They are starting points; record what a run
actually spent and adjust.

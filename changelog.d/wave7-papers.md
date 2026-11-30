### Added

- **`forge recall raw "<query>"`** searches what was actually said in past sessions rather than a
  summary of them. It reads this project's Claude Code transcripts (or `--project <dir>`,
  `--all-projects`, or a JSONL or plain-text log with `--from <file>`), cuts each session into
  256-token windows with a 32-token overlap, ranks them by BM25 and, with `FORGE_EMBED` set, by
  embedding too, fused by reciprocal rank fusion (k = 60); `--lexical` keeps it to BM25. Each hit
  names its session, turns, times and speakers, and the text is redacted before indexing and
  again on output. There is no reranker and no stemming. On a small hand-written eval
  (`bench/raw_recall_eval.mjs`) it found 20 of 21 middle-turn answers in the top 5, where a
  first-and-last-turn summary found none; on the 9 questions that summary can answer, the summary
  did as well or better with about a sixth of the text. That baseline is weak by construction,
  so the numbers are not evidence about real transcripts.
- **`forge sprint persona list | show <id> | check <file>`** gives the app harness's evaluator a
  fictional user to play: goals, beliefs, an emotion, a device, accessibility needs, a time
  budget, patience and rules that change them after an event (`data/personas/`). `show` prints a
  block marked as data, not instructions, that ends with `END SYNTHETIC USER DATA`; `check`
  exits 1 on any error and refuses control characters and line breaks, U+0085, U+2028 and U+2029
  included. The rules are hand-written, nothing is trained, and the real-person check is a
  heuristic that misses lower-case and one-word names, so a person still reviews each persona.
  The `app-evaluator` and the `app-harness` skill say how to use one; a persona never replaces a
  contract criterion.
- **`docs/GRAPH-ENGINEERING.md`** maps forgekit's batch plans, harness loop, ledger, atlas, spec
  chain, skills and sprint contracts onto the execution, context and procedural graphs of one AI
  Engineer talk. It is a reader's guide: it adds no code, the talk page was read but the video was
  not watched, and the event and date are unconfirmed.
- **The `research-team` skill** runs a research question as a small team of parallel subagents
  on the host's own agent tool: a stop rule for when one agent is enough, 3 to 5 angles that do
  not overlap, a full brief for each that treats fetched pages and tool output as data, findings
  handed back as files, and a report with an "Unresolved" section. Its effort numbers come from
  other systems, not from measuring this skill.

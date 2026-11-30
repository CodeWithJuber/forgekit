# Spec: Research-team skill

## Requirements

- **FR-001**: `global/tools/research-team/SKILL.md` has frontmatter that `parseSkillFile` (`src/skill_audit.js`) reads with `name` equal to the folder name `research-team`, a `description` of 40 to 1,024 characters that carries a "Use when" cue, `license: MIT`, and an `attribution` that names both sources.
- **FR-002**: `SKILL.md` links `references/briefs.md` and `references/effort.md` with relative Markdown links. Each linked file exists and is not empty, every file in `references/` is linked from `SKILL.md`, and no relative link in the skill or its references points to a missing file.
- **FR-003**: `measureSkill` reports no flag for the skill (body within `SKILL_AUDIT_DEFAULTS.bodyBudget`, description within the limits, no repeated paragraph). Each reference file also fits `bodyBudget`. In `auditSkills` over the real `global/tools`, `research-team` has no flag: no duplicate paragraph, no boilerplate sentence and no ambiguous description against another skill.
- **FR-004**: Every `forge <command>` written in a code span or code block of `SKILL.md` or its references names a key of `COMMANDS` in `src/commands.js`, and a bare subcommand word after it appears in that command's own help entry. The skill names at least `research`, `evidence`, `ledger` and `recall`.
- **FR-005**: `SKILL.md` has a stop rule that says when one agent is enough, and one line that names `research-method` as the skill to use instead.
- **FR-006**: `SKILL.md` gives the procedure in order: orient; split into 3 to 5 sub-questions that do not overlap; run subagents in parallel with a budget of 8 to 12 searches or tool steps each; check primary sources with exact quotes; close gaps and stop stragglers; synthesise with a two-sentence summary and an "Unresolved" section.
- **FR-007**: `references/briefs.md` holds a brief template with an objective, an output format, tools and sources, boundaries and a budget, and the hand-back: the subagent writes `research/<angle>.md` and returns only that path.
- **FR-008**: `references/effort.md` holds the effort table: Anthropic's rows (1 agent with 3 to 10 tool calls; 2 to 4 subagents with 10 to 15 calls each; more than 10 subagents) and demolab's (3 to 5 sub-questions, 8 to 12 searches per subagent), each with its URL and the read date 2026-11-30, and the demolab licence, Apache-2.0.

## Design

One folder, three Markdown files and one test. No code under `src/` changes and no command is added: the lead starts its host's own subagents (Claude Code's Agent tool, Codex or Kimi subagents, or the same tracks run one by one where a host has none).

`SKILL.md` stays short: six rules, the stop rule, the six-step procedure with the forgekit command for each step, and the line about `research-method`. The brief template and the effort table, with their sources, live in `references/`.

Forgekit commands, each checked with `node src/cli.js <cmd> --help` on 2026-11-30:

- `forge recall list` and `forge ledger query "<topic>"`: what this team already knows, before any search.
- `forge evidence "<question>" [--web "<public terms>"]`: existing code, cached source excerpts and public candidates.
- `forge research recent "<topic>" --items <file>`: an angle about what changed in the last N days, by the `recent-research` skill; `forge research outcome <domain> confirmed|contradicted` after a primary-source check.
- `forge orchestration set parallelCap <n>`: the project's parallel cap (default 2) bounds how many subagents start at once; `docs/ORCHESTRATION.md` already says read-only research can run three to five.
- `forge recall add "<name>" "<fact>"` and `forge decide "<decision — reason>"`: what lasts after the run.

**Evidence, read on 2026-11-30.**

- Anthropic, "How we built our multi-agent research system", published 2025-06-13, https://www.anthropic.com/engineering/multi-agent-research-system. Quoted: "Simple fact-finding requires just 1 agent with 3-10 tool calls, direct comparisons might need 2-4 subagents with 10-15 calls each, and complex research might use more than 10 subagents with clearly divided responsibilities." "Each subagent needs an objective, an output format, guidance on the tools and sources to use, and clear task boundaries." "Subagents call tools to store their work in external systems, then pass lightweight references back to the coordinator." "multi-agent systems use about 15× more tokens than chats." Poor fits: "some domains that require all agents to share the same context", and "most coding tasks involve fewer truly parallelizable tasks than research". Measured result: the multi-agent system "outperformed single-agent Claude Opus 4 by 90.2% on our internal research eval". Early failures: "spawning 50 subagents for simple queries" and "continuing when they already had sufficient results". The lead saves "its plan to Memory to persist the context" because a context over 200,000 tokens is truncated. Early agents "chose SEO-optimized content farms over authoritative but less highly-ranked sources".
- google-gemini/demolab, `skills/deep-research/SKILL.md` on the `main` branch, https://github.com/google-gemini/demolab/blob/main/skills/deep-research/SKILL.md. Frontmatter licence Apache-2.0; the repository README says it is "licensed under the Apache 2.0 License". Method, in our words: orient (clarify only real ambiguity; one quick search on an unfamiliar topic; a narrow lookup gets a direct answer or at most 2 subagents); split a broad topic into 3 to 5 non-overlapping sub-questions (2 to 3 on slow models); give each subagent its own angle, period and source scope and a budget of "at most 8 to 12 web searches or tool steps"; check claims against primary sources with exact quotes, and on a spent budget return partial verified findings and gaps; read findings as they arrive, cancel a stalled track, run one targeted follow-up only for an important gap, and a verification subagent only for high-stakes or data-heavy work; synthesise with a "2-sentence top-line summary", inline citations and an "Unresolved" section.

**This skill's own cost, measured 2026-11-30** with `auditSkills` (`src/skill_audit.js`) over the 56 skills in `global/tools`: 153 tokens always on (name and description), 1,065 tokens per trigger for the body (budget 2,500), 1,522 tokens on demand for the two references, and no flag (no duplicate, boilerplate or ambiguous route, including against `research-method`).

## Areas of concern

- **Cost.** A team costs about 15 times the tokens of a chat (Anthropic). The stop rule and the effort table exist to keep simple questions on one agent.
- **The parallel cap.** Forgekit's `orch.parallel-cap` rule defaults to 2 because coding agents share a test environment. Read-only research shares none, but the skill raises the cap only with the person's agreement and runs larger splits in waves.
- **The sources disagree on size.** Anthropic's complex research uses more than 10 subagents; demolab caps a split at 5. The skill starts with 3 to 5 in one wave and adds a second wave only for gaps that matter. This is forgekit's choice, labelled as such in `effort.md`.
- **The numbers come from other systems.** Anthropic's figures are from its own production system and models (an Opus 4 lead with Sonnet 4 subagents) and its internal eval; demolab's are a skill author's budget. Neither is a measurement of this skill. `effort.md` says so.
- **Overlap with `research-method`.** Its section "Searching, alone or as a team" has four bullets on the same ground. `research-method` stays the thinking method for one thread; this skill is the team procedure. Shortening those bullets to a pointer is a later change outside this unit's files.
- **Copying.** The demolab method is restated in forgekit's own words; no sentence of its skill is copied. The licence is credited in the frontmatter and in `effort.md`.
- **Research files in git.** `research/` lands in the working folder; the skill says to keep it out of commits unless the person wants it.
- **Not verified.** No eval of this skill on a real host was run; the test checks structure, size, links and commands, not research quality.

## Clarifications

- 2026-11-30: Q the post lists eight prompting principles; which six rules? → A the six a lead applies during a run: save the plan, scale effort, brief fully, start wide then narrow, run in parallel, primary sources with a citation for every claim. "Think like your agents" and "Let agents improve themselves" are about engineering the system's prompts, so they stay out. The hand-back by file and the stop rule are separate parts of the skill, as the decision lists them.
- 2026-11-30: Q is there an orchestrator command? → A no. `forge team` plans read-only coding specialists from repository evidence; it is not a research orchestrator, so the skill uses the host's own subagents.
- 2026-11-30: Q license field → A `license: MIT` (forgekit's own text) with an `attribution` field, as `code-modernization` does for adapted material.

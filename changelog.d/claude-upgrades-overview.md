### Added

- **Planted instructions are flagged where the agent reads them.**
  - A new advisory `injection-watch` guard runs after `Read`, `WebFetch` and MCP tools. It adds a
    factual note next to a result whose text is written to steer an AI agent, and never blocks or
    rewrites it. A shell prefilter skips Node for ordinary output.
  - The patterns moved to `src/injection.js`, shared with `forge crawl`. They now catch forged turn
    markers: a system-reminder tag, ChatML and Llama turn tokens, and "Human:" / "Assistant:" turns.
    They also catch "ignore your rules" phrasing.
  - Motivated by qybaihe/bla (MIT), a tool that plants such text in release files; nothing of its
    code was used.
- **`forge release-check <dir>`** (Labs) reads a build or publish folder offline and reports, by
  path and count, what it would leak:
  - source maps carrying the original source (also inlined), and `sourceMappingURL` lines;
  - environment files, private keys and key stores, and registry tokens;
  - debug symbols and a `.git` folder;
  - credential-shaped strings.

  It never prints a secret and exits 1 on an error. Add it to `ship.checks` to run it in
  `forge ship`.
- **Two worked AI operating-system guides** for the `ai-os-designer` skill: a research desk
  (cited client briefs with a separate checker) and a support desk (triage, help-centre answers,
  queue watch, with people approving every billing, deletion and outage reply). Both pass
  `forge aios check`, and a test keeps them passing. Tools are named by kind, never by vendor.
- **`forge vault` reads Obsidian vaults** (any folder with `.obsidian/`):
  - YAML front matter with lists (`tags`, `aliases`);
  - wiki links that resolve through aliases;
  - the templates folder from its settings skipped;
  - a free-form vault held only to broken links and duplicates. The layout rules apply where the
    vault uses forge's folders.

  **`forge vault diff`** shows word by word what changed in the notes: since `--snapshot`, or
  through git. The `second-brain` skill now snapshots before editing and reviews the diff after.
  Motivated by YishenTu/claudian (MIT), an Obsidian plugin for coding agents; forgekit stays a CLI
  and ships no plugin.
- **Spec-driven steps in `forge sdlc`**, deterministic and with no model call:
  - `constitution`: MUST / SHOULD rules every plan answers;
  - `spec` and `plan`, scaffolded from the intent;
  - `clarify`: `[NEEDS CLARIFICATION]` marks, open questions, and vague words with no measure;
  - `tasks`: `tasks.md` from the plan, with `[P]` for tasks that share no file;
  - `analyze`: every requirement has a task and a test, and every rule is answered. CRITICAL, HIGH,
    MEDIUM and LOW findings; exit 1 on CRITICAL, including a spec or plan still in its template;
  - `converge`: the spec, the tasks and the diff against each other. It appends a task for a
    changed file no task names, a requirement no task serves, an unchecked spec item, and a
    requirement that names a file the diff deletes;
  - `bug "<symptom>"` and `bug check --run`: verified only with a recorded red-to-green test that
    passes now;
  - `issues --create`: one GitHub issue per open task via `gh`, the number written back.

  New `spec-driven` and `spec-clarify` skills drive the flow with a person at each gate. The flow
  follows GitHub's Spec Kit (MIT); the code and templates are forgekit's own.
- **`forge scan --config` reads the instruction files and grades the result.**
  - It now reads `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, the Copilot instructions,
    and the agents, commands and skills in the repository and at home.
  - It flags forged turn markers (critical), and these at high: instructions to ignore earlier
    rules, fake tool calls, invisible or bidi characters, and fetch-and-run, exfiltration or
    destructive commands. Code blocks are skipped; HTML comments are read.
  - The audit gets an A–F grade, and `--format sarif|md` gives SARIF 2.1.0 or a Markdown report.
- **`forge skill mint "<name>"`** (Labs) drafts a SKILL.md from admitted guides, outcome-confirmed
  lessons, and fix or revert commits, filtered by `--topic`. Every rule names its source. The draft
  is scanned with the skill-gate rules, and `--write` saves it to `.claude/skills/`, never over a
  critical finding.
- **A new `issue-review` skill** turns a GitHub issue into a reproduced, mapped plan. It never
  comments or pushes on its own.

  These three fill gaps found against ECC (affaan-m/ECC, MIT): its AgentShield checks, its skill
  creation from history, and its issue review. The code is forgekit's own.
- **Review fixes for this wave.**
  - The `injection-watch` prefilter catches phrases split by a newline, a tab or a Unicode space,
    as the hook JSON carries them, and no longer matches the hook's own `tool_use_id` key. Its note
    names the kinds of text and their counts and never quotes the planted words back.
  - `forge scan --config` no longer flags a byte-order mark at the start of a file, the joiners
    Persian, Hindi and emoji need, or the marks in Arabic text. It reads an indented fence, or one
    never closed, as code.
  - `forge vault diff` keeps notes named in Arabic or with accents in git mode.
  - `forge release-check` reports a file or folder it cannot read instead of stopping, and shows a
    source map URL without its query.
  - `forge sdlc analyze` no longer counts a rule worded with "passes" as its own answer.
- **`forge gemini`** (Labs): Gemini's media and research tools through its Interactions API,
  with Node's own `fetch`.
  - Commands: `image`, `tts`, `music`, `video`, `analyze -i <file>`, `transcribe` (md, srt, json
    or text), `research` (Deep Research), and `result`, `cancel`, `jobs`, `models`.
  - Each call is estimated from a price table checked on 2026-11-29. It sends nothing without
    `--yes`; `--max-usd` and a spent daily `forge budget` refuse it; `--dry-run` prints the body.
  - Outputs are written inside the repository, never over a file, each with a `.json` sidecar.
    Background jobs are kept in `.forge/gemini/jobs.jsonl` and resume after a restart.
  - `FORGE_GEMINI_BASE_URL` points it at a proxy or a test server. A `gemini-media` skill shows
    the agent when to use it and to ask before spending.

  The command set follows google-gemini/gemini-api-cli (Apache-2.0); the code is forgekit's own.

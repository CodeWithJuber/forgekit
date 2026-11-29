### Added

- **`forge skill-audit`** measures what each skill costs to carry (after "SkillReducer: Optimizing LLM Agent Skills for Token Efficiency", 2026). It reads `<dir>/<name>/SKILL.md` folders (by default `global/tools`, `.claude/skills` and `~/.claude/skills`) and counts tokens as ceil(UTF-8 bytes / 4).
  - **Three costs per skill:** the name and description (always on), the body (each time the skill triggers), and the other files in the folder (on demand). The body is also split into sections.
  - **Flags, each with an estimated saving:**
    - a description over 1,024 characters, under 40, or with no "Use when / for / to" cue;
    - a body over `--body-budget` (default 2,500 tokens), with the sections that would move to `references/<slug>.md` behind one-line pointers. Reference material moves first and core steps last;
    - a paragraph of 40+ words repeated inside one skill;
    - a paragraph shared across skills (MinHash Jaccard ≥ 0.8), with one shared reference proposed;
    - a sentence found word for word in 3 or more skills;
    - two descriptions at Jaccard ≥ 0.6, which make routing ambiguous.
  - **Totals:** always-on tokens, average body tokens, and the always-on and per-trigger savings if every proposal were applied. Savings never overlap.
  - **Advisory only:** it never rewrites a skill. `--json` gives the full report. An installed copy (a symlink or an identical SKILL.md) is counted once.
  - **On this repo's `global/tools`:** 22 skills cost ~1,842 always-on tokens a turn. The one proposal is to split `code-modernization` (~2,993 body tokens), which saves ~632 tokens per trigger.
- **`forge skill-audit` also reports the standing instruction files**: what each host loads into every session beside the skills' routing lines. For Claude Code that is `CLAUDE.md` (repo, `.claude/`, local, `~/.claude/`) with its `@path` imports (outside code, up to five deep, each file once) and every `.claude/rules/**/*.md` without a `paths:` scope. It also lists `AGENTS.md` (Codex), `GEMINI.md`, `.github/copilot-instructions.md`, and Cursor rules with `alwaysApply: true`. On this repo: `CLAUDE.md` ~462 tokens and the Copilot instructions ~597.

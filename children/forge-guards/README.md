# forge-guards

forgekit's hook guards that work on their own, as one Claude Code plugin. They redact secrets
from tool output, flag text written to steer the agent, nudge when the same action repeats,
govern cost, format edited files, remind about large diffs, load the recall index at session
start and, if you opt in, learn lessons from long sessions.

## What it holds

Each hook runs `node ${CLAUDE_PLUGIN_ROOT}/global/guards/run.mjs --event <event> <guard>`, the
launcher forgekit's own plugin uses: it finds bash (also on Windows with Git for Windows), caps
what a guard injects into the context by `hooks/budget.json`, and never cuts a blocking verdict.

| Guard | Event | What it does |
| --- | --- | --- |
| `secret-redact` | PostToolUse: Bash, Read, Grep, WebFetch, NotebookEdit, REPL, MCP tools | Replaces credential-shaped strings in the tool's output before Claude sees it. A shell prefilter skips Node for ordinary output. |
| `injection-watch` | PostToolUse: Read, WebFetch, MCP tools | Adds a note when a result contains text written to steer an agent (forged system tags, chat turn markers, "ignore previous instructions"). It never blocks. |
| `doom-loop` | PreToolUse: Edit, Write, MultiEdit, NotebookEdit, Bash | Tells Claude when the same action repeats with nothing changed in between (4 times by default). It never blocks. |
| `cost-budget` | PreToolUse: Edit, Write, MultiEdit, NotebookEdit, Bash | Counts tool calls per session, notes broad commands, and every 100 calls runs `forge budget check` to ask or deny past your budget, when a `forge` command is on the hook's `PATH` (see below). Without `forge`, it asks once `ccusage` reports a day's spend above `FORGE_COST_CEILING`. |
| `format-on-edit` | PostToolUse: Edit, Write, MultiEdit | Formats the edited file with a formatter on `PATH` (Biome, Prettier, Ruff or Black, gofmt, rustfmt, shfmt), only with a config found above the file, never a project-local binary. |
| `lean-guard` | Stop | Prints a reminder when the working diff is 400 changed lines or more. |
| `recall-load` | SessionStart | Injects the index (counts and headings, not the text) of forgekit's recall memory, when there is one. |
| `session-learner` | Stop | Off unless `ENABLE_SESSION_LEARNING=1`: after a long session, asks `claude -p` (Haiku by default) for at most three lessons and appends them to `~/.claude/skills/learned/`. |

The guards are copied from forgekit with the files they load: `src/secrets.js` and
`src/math.js` (secret-redact) and `src/injection.js` (injection-watch), at the same paths, so
their relative imports work unchanged.

### Left out, and why

- **`protect-paths`** (blocks reads and writes of secret files). Its Node twin loads forgekit's
  harness policy (`src/harness_native.js`), whose import closure is about 130 files, so it
  cannot ship here without most of forgekit. Use the full `forgekit` plugin for it.
- **`dep-gate`** (vets new dependencies before install). It imports `src/depgate.js` (about 20
  files) and, dynamically, `src/squeeze_rewrite.js` (about 126 files).
- **`cortex` and `completion-gate`** (session capture, plan gates, the completion gate). They run
  `src/cortex_hook_main.js`, whose closure is about 190 files.
- **`quota-watch`** (plan quota notices). It loads `src/quota.js` and nine more modules, and acts
  only on the snapshot forgekit's own status line writes.

`format-on-edit` also has a diagnostics step that runs `src/cortex_hook_main.js` after
formatting. That file is not shipped, so the step is skipped: files are formatted, but no lint
or type-check output is added.

## Install

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install forge-guards@forge-plugins
```

It has no plugin dependency and no `bin/` folder. Claude Code's docs say claude.ai and Cowork do
not install a plugin with a top-level `bin/` folder; this one has none, so that refusal does not
apply. Whether claude.ai and Cowork run its hooks is not verified: Claude Code's docs leave which
components load there to the component support table on claude.com. The hooks need Node.js and
bash on the machine that runs them.

Install either the full `forgekit` plugin, or `forge-guards` (with `forge-core` and the theme
plugins you want, if any), not both. The full plugin already runs these guards, so with both
installed every guard runs twice.

### The `forge` command

`cost-budget` is the only guard that calls the `forge` command: every 100 tool calls it runs
`forge budget check` if `command -v forge` finds one on the `PATH` the hook runs with. The
`forge-core` plugin does not provide that: Claude Code puts a plugin's `bin/` folder on the `PATH`
of the Bash tool's shell, not of hook processes. For the budget check, install forgekit's command
line on the machine:

```sh
npm install -g @codewithjuber/forgekit
```

Without `forge` on `PATH`, `cost-budget` still counts tool calls and adds its notes at 250, 500,
1000 and 2000 calls and on broad commands; every 100 calls it runs `ccusage` instead, if that is
installed, and asks before the tool call once the day's spend is above `FORGE_COST_CEILING` (only
when that variable is set). With neither, it never asks or denies. The other guards never call
`forge`.

## What it needs

- Node.js 22 or later on `PATH` (the hooks start with `node`), and bash (Git for Windows on
  Windows). Without bash, a guard prints one line saying so and the tool call goes ahead.
- For `cost-budget`'s budget check only, `forge` on `PATH`: `npm install -g @codewithjuber/forgekit`
  (see above).
- `jq` is used when present; otherwise the guards parse the hook input with Node.

## Network use

The guards make no network call themselves. Three can start programs that may:

- `cost-budget` runs `forge budget check` every 100 tool calls when `forge` is on `PATH`, and
  otherwise `ccusage`, if installed.
- `session-learner`, only when you set `ENABLE_SESSION_LEARNING=1`, sends the tail of a long
  session's transcript (at most 60,000 bytes) to a model through `claude -p`.
- `format-on-edit` runs the formatters it finds on `PATH`.

## Environment variables

The names keep forgekit's `FORGE_` prefix, so one setting serves both this plugin and forgekit.

- `FORGE_BASH`: the bash to run the guards with (`CLAUDE_CODE_GIT_BASH_PATH` is also read).
- `HOOK_TOKEN_BUDGET`: overrides `hooks/budget.json` (a JSON object like its `events`, or one
  number of bytes).
- `FORGE_GUARD_STRICT=1`: when the secret redactor cannot run, exit 2 so Claude is told, instead
  of only a warning.
- `FORGE_LOOP_THRESHOLD`: repeats before `doom-loop` speaks (default 4; 0 turns it off).
- `FORGE_COST_CEILING`: the daily spend, in dollars, past which `cost-budget` asks (used only
  without `forge`).
- `FORGE_EDIT_DIAGNOSTICS`: `0` turns off the diagnostics step (already skipped here).
- `FORGE_LEAN_THRESHOLD`: changed lines before `lean-guard` speaks (default 400).
- `FORGE_RECALL`: `0`, `false`, `off` or `no` stops `recall-load`.
- `FORGE_HOME` and `XDG_STATE_HOME`: where `recall-load` looks for the recall store (default
  `~/.local/state/forgekit/recall/MEMORY.md`, then `~/.claude/memory/MEMORY.md`).
- `ENABLE_SESSION_LEARNING`, `SESSION_LEARN_MIN` (default 25 user messages),
  `SESSION_LEARN_MODEL` (default `haiku`), `SESSION_LEARN_MAXBYTES` (default 60000).
- `TMPDIR`: where the per-session counters and locks are kept.

## Where this comes from

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `global/guards/` and `src/`, and `hooks/budget.json`, are copied unchanged from it;
`hooks/hooks.json` is copied from its `children/forge-guards/` folder; `.claude-plugin/plugin.json`
and `scripts/validate-plugin.mjs` are generated. Please open issues and pull requests at
<https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/forge-guards/blob/main/LICENSE).

### Added

- **`forge squeeze` knows what a command's output means: a filter per command, before the
  generic rules.** The command is detected from its argv (through `npx`, `python -m`, `uv run`,
  `bundle exec`, and git/kubectl/docker global options). git `status` (grouped by state, with
  counts), `log` (hash, author, subject), `diff`/`show` (one line of context, no index or mode
  headers, `+/-` counts per file, lockfile hunks omitted), `add`/`commit`/`push`/`pull`/`fetch`
  (one confirmation line, every error and its first hints), `stash list` and `ls-tree`; gh
  `pr view`, `issue view`, `pr checks` (failures first, with their link) and `run list`; cargo
  test/build/check/clippy (compile lines counted, a repeated diagnostic reduced to its
  locations), jest/vitest, pytest, go test/build, rspec, tsc, mypy and ruff (by file), eslint,
  golangci-lint and rubocop (by rule), dotnet build, make; npm/pnpm/yarn/bun/pip/poetry/uv/cargo
  installs (packages and errors only), pnpm list/outdated; docker ps/images, docker/compose/
  kubectl logs (repeats folded to their latest instance, last 80 lines and earlier errors),
  kubectl get, helm list, terraform plan (changed attributes only); ls, find, tree, grep/rg,
  diff, wc, cat/head/tail (passed through up to 400 lines); curl (body only), psql (rows without
  decoration) and aws (JSON with empty values dropped, then pruned). Measured on the realistic
  fixtures in `test/_squeeze_fixtures.js` (tokens = ceil(bytes/4)):

  | family | fixtures | tokens in → out | saved |
  | --- | --- | --- | --- |
  | git | 11 | 3,279 → 1,085 | 67% |
  | gh | 4 | 991 → 558 | 44% |
  | builds | 4 | 1,797 → 650 | 64% |
  | test runners | 4 | 1,593 → 515 | 68% |
  | linters and type checkers | 6 | 1,590 → 795 | 50% |
  | package installs and lists | 10 | 1,569 → 432 | 72% |
  | containers, clusters, terraform | 6 | 4,834 → 346 | 93% |
  | files | 7 | 14,008 → 5,638 | 60% |
  | curl, psql, aws | 3 | 3,085 → 794 | 74% |
  | all | 55 | 32,746 → 10,813 | 67% |

- **Guarantees, each pinned by a test.** A result is kept only if it cuts at least 20%;
  otherwise the command's output is printed exactly as it was, with no footer added. What
  `forge squeeze` prints, pointer and footer included, is never longer than what the command
  printed. A filter that throws falls back to the generic rules, and those to the raw output.
  The exit status passes through. A mutation test removes the never-worse check and confirms
  the suite fails.
- **`forge squeeze recall <id>`.** When output was cut, the full text is saved to
  `.forge/squeeze/raw/<sha256-12>.log` (the newest 200 files, at most 50 MB; the folder has its
  own `.gitignore`) and one line says `[full output: forge squeeze recall <id>]`. The text is
  passed through the secret redactor the commit gate uses before it is written, so a credential
  that was on screen is stored as `[REDACTED]`.
- **`forge squeeze gain [--daily] [--history] [--json]`.** Every run appends
  `{at, cmd, inTokens, outTokens, exit}` to `.forge/squeeze/gain.jsonl`: the program and a known
  subcommand, never an argument or any output. `gain` prints the totals, a per-command
  breakdown and a 30-day ASCII sparkline; `--daily` adds the daily table, `--history` the last
  20 runs.
- **An opt-in agent hook that routes shell commands through `forge squeeze`
  (`FORGE_SQUEEZE_HOOK=1`).** A plain command whose program has a filter is rewritten to
  `forge squeeze -- <command>`: in Claude Code with PreToolUse `hookSpecificOutput.updatedInput`
  (from the plugin's dep-gate guard and from `forge hooks run claude PreToolUse`), in Gemini CLI
  with BeforeTool `hookSpecificOutput.tool_input`, and in OpenCode by the plugin assigning the
  reply's `args`. Pipelines, `&&`/`;` lists, redirections, subshells, variables, globs, quotes,
  environment assignments, programs given by path, help flags and streaming or interactive
  commands (`tail -f`, `kubectl logs -f`, `git add -p`, psql without a query) are never
  rewritten. The host's own permission rules are read first, so a rewrite never carries a
  command past a rule written for it: a Claude Code deny or ask rule (user, project, local,
  managed or `CLAUDE_CONFIG_DIR` settings) naming the program, a Gemini CLI shell rule or policy
  file, or an OpenCode `permission.bash` pattern leaves the command alone. Claude Code gets
  `permissionDecision: "allow"` only for a local read-only inspection or a command an allow rule
  already allows; anything else carries no decision and meets the normal permission prompt.
  Codex, Cursor, Copilot, Kimi and Devin are not rewritten. `forge squeeze rewrite "<command>"`
  prints the rewrite (exit 1 when the command is left alone), and `forge squeeze discover`
  reads this project's Claude Code session logs, counts the Bash commands the hook would have
  rewritten and squeezes their recorded output to estimate the missed savings.

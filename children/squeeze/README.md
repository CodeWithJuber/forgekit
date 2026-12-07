# @codewithjuber/squeeze

Compresses a command's output before a coding agent reads it. A build, a test run or a log is
mostly noise to an agent: progress redraws, repeated lines, the same line with a new number, two
hundred passing tests. `squeeze` keeps the evidence (errors, failing tests, warnings, summaries,
the last line) and folds the rest. A command line, `squeeze`, and a library. Node.js 22 or later,
ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same command
exists in forgekit as `forge squeeze`.

## What it does

- **A filter per command.** git (status, log, diff, show, stash, ls-tree), gh, cargo, jest and
  vitest, pytest, go and golangci-lint, tsc, eslint, ruff and mypy, rspec and rubocop, dotnet,
  make, docker, kubectl, terraform, package installs (npm, pnpm, yarn, pip …), ls, find, grep,
  curl, psql, aws and more. Output from any other command goes through the generic rules: ANSI
  codes and progress lines stripped, repeated and near-identical lines folded, long JSON pruned,
  errors and failing tests always kept.
- **Never worse than the raw output.** An output is replaced only when squeezing cuts it by at
  least 20%, and the squeezed text is never longer than what the command printed. Otherwise it
  is printed exactly as the command printed it, with nothing added.
- **The exit status passes through.** `squeeze -- npm test` fails exactly when the tests do.
- **Recall.** When an output is cut, the full output is saved, secrets redacted first, and a
  `[full output: squeeze recall <id>]` line says how to get it back.
- **Savings logged.** Each run adds one row (time, program, tokens in and out, exit status; no
  arguments, no content) to a ledger that `squeeze gain` sums up.
- **rewrite** says whether a shell command would be run through squeeze, and **discover** reads
  Claude Code's session logs for this project and measures what squeezing their shell commands
  would have saved.

Token counts are an estimate: bytes divided by 4, rounded up.

## Install

```sh
npm install -g @codewithjuber/squeeze
```

## Usage

### Command line

```sh
squeeze -- git diff                          # run a command, print its output squeezed
squeeze --budget 800 -- cargo build          # fit the output to about 800 tokens
git log -50 | squeeze --stdin --cmd "git log"  # squeeze piped output with git log's filter
squeeze recall 3f2a1b0c9d8e                  # the full output of a cut run
squeeze gain --daily                         # what squeezing saved in this project
squeeze rewrite "kubectl get pods -n prod"   # would this command be squeezed?
squeeze discover                             # what it would have saved in past sessions
```

A cut output ends with a pointer and one stats line:

```console
$ squeeze -- git diff --stat HEAD~6
…
 337 files changed, 21821 insertions(+), 5691 deletions(-)
[full output: squeeze recall 385734c82e81]
[squeeze] exit 0 · 5,227 → 496 tokens (−90.5%) · 338 → 30 lines · kept 0 errors, 0 warnings
```

`--json` gives a machine-readable result for every form, and `squeeze --help` lists every flag.
`-h` and `--help` after `--` belong to the wrapped command. `squeeze --version` prints the
version.

`rewrite` prints the command that would run, or exits 1 and says why it is left alone. It
rewrites one simple command whose program has a dedicated filter. It leaves alone pipelines,
redirections, `&&` and `;` lists, subshells, variables, globs, quotes, environment assignments,
a program given by path, help requests, and commands that stream or wait for input (`tail -f`,
`kubectl logs -f`, `git add -p`, `psql` without a query).

Exit status: the wrapped command's own (128 plus the signal number when a signal ended it);
`0` when `--stdin` output was squeezed or `recall`, `gain` or `discover` answered; `1` for a usage
error, an unknown recall id, or a command `rewrite` leaves alone; `127` when the command could not
be started.

### Library

```js
import { execSync } from "node:child_process";
import { estimateTokens, squeeze } from "@codewithjuber/squeeze";
import { squeezeCommand } from "@codewithjuber/squeeze/filters";
import { rewriteDecision } from "@codewithjuber/squeeze/rewrite";

const raw = execSync("git log -50", { encoding: "utf8" });
const r = squeezeCommand(raw, { argv: ["git", "log", "-50"] });
r.cut; // false when squeezing would not cut 20%: r.text is then raw, unchanged
r.via; // which filter did it ("git log"), or the generic rules
r.stats; // { inTokens, outTokens, savedPct, lines: { in, out }, kept: { errors, warnings } }

squeeze(raw, { budget: 300 }).text; // the generic rules only, fitted to about 300 tokens
estimateTokens("abcde"); // 2

rewriteDecision("git status").rewrite; // "squeeze -- git status"
rewriteDecision("git status | head").reason; // "shell syntax (pipe, …)"
```

`@codewithjuber/squeeze/store` holds the recall store and the savings ledger (`saveRaw`,
`recallRaw`, `appendGain`, `readGain`, `aggregateGain`, `renderGain`). The rewrite module also
exports the readers of Claude Code's, Gemini CLI's and OpenCode's permission rules
(`REWRITE_HOSTS`, `claudeRuleMatches`) and `readOnlyLocal`, for an agent hook of your own: a
rewritten command no longer matches a rule written for the original, so read the host's rules
first and leave alone any command a rule names.

## Files it writes

Only in the project folder it runs in, under `.squeeze/squeeze/`, which gets its own `.gitignore`
(`*`) so nothing there is ever committed:

- `raw/<id>.log`: the full output of each cut run, secrets redacted before it is written. The
  newest 200 files are kept, at most 50 MB in all.
- `gain.jsonl`: one savings row per run. Past 4 MB it keeps its newest 20,000 rows.

`discover` reads `~/.claude/projects/<project>/*.jsonl`, Claude Code's session logs; nothing is
written there. If the project folder cannot be written, the squeezed output is still printed,
with no recall pointer.

## Network use

None. Everything runs locally.

## Environment variables

- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.
- `HOME` (`USERPROFILE` on Windows): where `discover` finds `~/.claude/projects`.

The library's permission-rule readers also read `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME`,
`GEMINI_CLI_SYSTEM_SETTINGS_PATH`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`, `PATH` and
`PATHEXT`; the command line does not call them.

## Limits

- **No agent hook in this package.** forgekit rewrites an agent's shell calls automatically
  (`FORGE_SQUEEZE_HOOK=1`, for Claude Code, Gemini CLI and OpenCode); that hook needs forgekit's
  agent table and is not here. With this package the agent runs `squeeze -- <command>` itself;
  the plugin's skill tells it when.
- Token counts are estimated from bytes, not counted by a tokenizer.
- At most 20 MB of a command's output is captured: the first 4 MB and the most recent rest, so
  the end, where summaries and exit lines are, is never lost.
- `discover` reads only the session logs under `~/.claude/projects`, not `CLAUDE_CONFIG_DIR`.
- The copied secret-detection module also holds a prompt-injection detector the package never
  calls.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `squeeze`, which runs this package's
command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" -- <command>` for commands with long output.
It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install squeeze@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/squeeze/blob/main/LICENSE).

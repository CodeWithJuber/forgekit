---
name: squeeze
description: Run a shell command whose output will be long (a build, a test suite, a linter, git log or diff, a package install, kubectl or docker listings) through squeeze, which keeps errors, failing tests and summaries and folds the noise, so the output costs fewer tokens. Use before running such a command, and when the user asks how much output squeezing saved.
---

# squeeze

Runs this plugin's `squeeze` command line. It needs Node.js 22 or later. Run it in the user's
project folder; it writes only under `.squeeze/` there and sends nothing anywhere.

## When to use it

Put the command after `--`:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" -- npm test
node "${CLAUDE_PLUGIN_ROOT}/bin.js" -- git log -30
node "${CLAUDE_PLUGIN_ROOT}/bin.js" --budget 800 -- cargo build
```

The exit status is the command's own, so a failing test run still fails. An output that would
not shrink by at least 20% is printed exactly as the command printed it.

Use it for one simple command with long output. Do not use it for:

- pipelines, redirections, `&&` lists or quoted arguments; run those as they are,
- commands that stream or wait for input (`tail -f`, `git add -p`, an interactive `psql`),
- output you must read byte for byte: a file you are about to edit, or a patch you will apply.

When unsure whether a command qualifies:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" rewrite "git status"
```

It prints the command to run, or exits 1 and says why the command is left alone.

## When something was cut

A cut output ends with `[full output: squeeze recall <id>]`. If the part you need is not in
the squeezed text, get the whole output back, with secrets redacted:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" recall <id>
```

Do not rerun the command to see more; recall it.

## What it saved

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" gain
node "${CLAUDE_PLUGIN_ROOT}/bin.js" discover
```

`gain` sums the tokens saved in this project. `discover` reads Claude Code's session logs for
this project and measures what squeezing past shell commands would have saved. Token counts are
estimates (bytes / 4).

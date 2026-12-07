---
name: humanize
description: Check a draft (a post, an email, docs, a README section) for decoration, idle sentences and claims the author cannot back, before it is sent or published. Use when the user asks to check, tighten or de-AI a draft, to verify its numbers and names against a facts file, or to compare a rewrite with the original.
---

# humanize

Measures a draft with this plugin's `humanize` command line. It needs Node.js 22 or later. Run
it in the user's project folder; it reads the files you name and writes only under `.humanize/`
there.

## When to use it

- The user wants a draft checked or tightened: run `score` and fix what it flags.
- The draft states numbers, dates or names: write the facts the user confirms into a facts file
  (one per line) and run `audit`, then ask the user about every unbacked claim. Do not invent a
  source.
- You or the user rewrote a draft: run `check` on the old and new text before calling it done.

## Commands

Score a draft (decoration D, idle sentences U, backing B, reader fit R, voice V; lower is
better):

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" score draft.md --facts facts.md
node "${CLAUDE_PLUGIN_ROOT}/bin.js" score draft.md --facts facts.md --reader replies.md --json
```

List each claim as backed or not, with a question for each unbacked one:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" audit draft.md --facts facts.md
```

Gate a rewrite against its draft (facts kept, no taboo phrase, readable rhythm, limited drift);
exit status 1 means a check failed:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" check draft.md draft.new.md --preset blog --facts facts.md
```

Presets: `general`, `blog`, `email`, `docs`, `social`.

Store the author's voice from their own samples (list `--author` last), and add a phrase the
project bans:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" calibrate --author post1.md post2.md post3.md
node "${CLAUDE_PLUGIN_ROOT}/bin.js" taboo add "game-changing synergy" --category hype
```

## How to use the result

- Rewrite the flagged sentences yourself, keep every backed claim, add no new one, then run
  `check`. Show the user the scores before and after.
- `rewrite` and `audit --llm` are not available in this command line (it has no model client);
  they exit 1 and say so. Do the rewrite yourself and gate it with `check`.
- The scores are evidence for an edit, not proof that a text is human. The author approves the
  final text.

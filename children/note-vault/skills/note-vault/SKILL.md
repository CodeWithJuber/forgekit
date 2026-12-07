---
name: note-vault
description: Set up, check, search and digest a second brain kept as a folder of Markdown notes or an Obsidian vault, and show word by word what an agent changed in it. Use when the user asks to organise or clean up their notes, to answer a question from their own notes with citations, to resurface an old note, to write a daily or weekly digest, or before and after an agent edits the notes.
---

# note-vault

Runs this plugin's `note-vault` command line on a notes folder. It needs Node.js 22 or later.
Everything is local: no note leaves the machine. The folder is the last argument (default: the
current folder).

## Set up and check

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" init ~/brain
node "${CLAUDE_PLUGIN_ROOT}/bin.js" check ~/brain
node "${CLAUDE_PLUGIN_ROOT}/bin.js" check ~/brain --json
```

`init` creates `inbox/`, `notes/`, `people/`, `projects/`, `sources/`, `daily/` and
`index.md`, and touches nothing that exists. `check` exits 1 when it finds an error (a broken
link, a note missing its parts). Report the findings with their files and lines; fix a note only
when the user asks.

## Answer from the notes

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" ask "what did we decide about pricing" ~/brain
```

It lists the notes that match, with the matching lines quoted. Answer only from those lines and
cite each file. When it says the notes do not cover the question, say so; do not fill the gap
from memory.

## Resurface and digest

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" resurface ~/brain --topic "pricing tiers"
node "${CLAUDE_PLUGIN_ROOT}/bin.js" digest daily ~/brain
node "${CLAUDE_PLUGIN_ROOT}/bin.js" digest weekly ~/brain --write
```

`--write` saves the digest as `daily/<date>.md` or `daily/<date>-weekly.md` and never
overwrites a file; without it nothing is written.

## Before and after editing the notes

Take a snapshot before you change notes, then show the user what changed:

```sh
node "${CLAUDE_PLUGIN_ROOT}/bin.js" diff ~/brain --snapshot
node "${CLAUDE_PLUGIN_ROOT}/bin.js" diff ~/brain
```

In a git repository, `diff ~/brain --since <rev>` compares with a revision instead. Show the
word-level changes to the user rather than summarising them.

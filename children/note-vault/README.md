# @codewithjuber/note-vault

The mechanical side of a second brain kept as a folder of Markdown notes: set the folder up,
check it, find the notes that answer a question, resurface an old note, gather a daily or weekly
digest, and show word by word what an agent changed. A model can file and link the notes; this
code checks, searches and compares them. An Obsidian vault is read as one. A command line,
`note-vault`, and a library. Node.js 22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command exists in forgekit as `forge vault`.

## What it does

`note-vault <subcommand> [<dir>]`, where `<dir>` is the vault folder (default: the current
folder):

- **init** creates `inbox/`, `notes/`, `people/`, `projects/`, `sources/`, `daily/` and an
  `index.md`. Nothing that exists is touched.
- **check** runs the monthly clean-up as checks. Errors: broken links and notes missing their
  parts. Warnings: notes with fewer than two links, orphans older than six months, duplicate
  titles, an index over 200 lines. Notes: inbox items waiting, `UNVERIFIED` claims, notes the
  index cannot reach.
- **ask `"<question>"`** lists the notes that answer it, best first, with the matching lines
  quoted and their paths, so an answer can cite them. When nothing matches it says the notes do
  not cover the question.
- **resurface** picks one older note that shares words with what you are working on now (the
  last week's notes, or `--topic "<words>"`).
- **digest daily|weekly** gathers what was filed, open promises, one connection between two
  notes and, weekly, the words that kept coming back. `--write` saves it as
  `daily/<date>.md` or `daily/<date>-weekly.md`, never over an existing file.
- **diff** shows, word by word, what changed in the notes since `diff --snapshot`, or since a
  git revision (`--since <rev>`, or `HEAD` when the vault is in a git repository and has no
  snapshot). Run `--snapshot` before an agent works on the notes and `diff` after it.

An Obsidian vault (a folder with `.obsidian/`) is read as one: YAML front matter, tags and
aliases, links through aliases, and its template folder skipped. The folder rules above apply
only when the vault uses the standard folders; a free-form vault is checked for broken links
and the like, not for its layout.

## Install

```sh
npm install @codewithjuber/note-vault
```

## Usage

### Command line

```sh
note-vault init ~/brain
note-vault check ~/brain
note-vault ask "what did we decide about pricing" ~/brain
note-vault resurface ~/brain --topic "pricing tiers"
note-vault digest daily ~/brain --write
note-vault diff --snapshot ~/brain
note-vault diff ~/brain
```

```console
$ note-vault check brain
  note-vault — 2 note(s): 1 error(s), 1 warning(s), 1 note(s)
  error broken-link  links to [[missing]], which does not exist  notes/pricing.md:11
  warn  few-links  fewer than 2 links to other notes: it will be hard to find again  notes/pricing.md
  info  unindexed  1 note(s) the index cannot reach by links
```

`--json` prints the result as JSON. `note-vault --help` lists the subcommands and flags, and
`note-vault --version` prints the version.

Exit status: `0` when done, and for `check` when no error was found; `1` for bad input, an
unknown subcommand or flag, or a `check` that found an error.

### Library

```js
import { ask, check, diff, digest, init, resurface, snapshot } from "@codewithjuber/note-vault";

init("brain"); // { root, made: ["inbox/", "notes/", …, "index.md"] }
const r = check("brain");
r.ok; // false when there is an error-level finding
r.findings[0]; // { level: "error", rule: "broken-link", message, file, line }
ask("what tiers", "brain"); // [{ file, title, score, quotes: [{ line, text }] }]
digest("daily", "brain", { date: "2026-12-07" }); // { kind, date, filed, promises, connection }
snapshot("brain");
diff("brain"); // { root, mode: "snapshot" | "git", since, changed: [{ file, status, … }] }
```

## Files it writes

- `init` creates the folders and `index.md` above, never over an existing file.
- `digest --write` writes `daily/<date>.md` or `daily/<date>-weekly.md`, never over an
  existing file.
- `diff --snapshot` writes `.note-vault/vault-snapshot.json` inside the vault folder (a copy of
  every note's text, at most 50 MB). The vault's own checks skip that folder.

Every other subcommand only reads.

## Network use

None. Everything is local and offline: no note leaves the machine. `diff` runs the local `git`
(`rev-parse`, `diff`, `ls-files`) when the vault is in a git repository and has no snapshot, or
with `--since`; it never fetches.

## Environment variables

`NO_COLOR`, `FORCE_COLOR`, `TERM` and `COLORTERM` decide colour in the output. Nothing else is
read.

## Limits

- `ask` and `resurface` match words, not meaning: a note that answers a question in other words
  is missed. Read the quoted lines before relying on them.
- The checks are mechanical. They find a broken link or a missing summary, not a wrong note.
- The layout's folder names are fixed (`inbox`, `notes`, `people`, `projects`, `sources`,
  `daily`).

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `note-vault`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to set up, check and search a
notes folder, and to show what an agent changed in it. It needs Node.js 22 or later on the
machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install note-vault@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/note-vault/blob/main/LICENSE).

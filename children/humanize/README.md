# @codewithjuber/humanize

Checks a draft for the things that make writing read as padded or machine-made: decoration,
sentences that carry nothing, claims nobody can back, words the reader does not use, and drift
from the author's own voice. A command line, `humanize`, and a library. Node.js 22 or later, ES
modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
command exists in forgekit as `forge humanize`.

## What it does

- **score** prints five measures for a draft, each from 0 to 1, lower is better:
  - **D, decoration**: hype words, filler and stock phrases from a built-in lexicon plus the
    project's own taboo list;
  - **U, idle sentences**: sentences that add little to the ones around them (term-frequency
    cosine);
  - **B, backing**: the share of claims (numbers, dates, names) that a facts file states;
  - **R, reader fit**: how much of the draft uses words the reader wrote (`--reader`);
  - **V, voice**: the distance from the author's own samples (`--author`, or a stored
    profile).
- **audit** lists each claim as backed or not by the facts file and asks the author where each
  unbacked one comes from.
- **calibrate** stores a voice profile from the author's samples.
- **check** gates a rewrite against its draft on four checks: every backed claim kept, no taboo
  phrase, readable rhythm, limited drift. Presets (`general`, `blog`, `email`, `docs`, `social`)
  set the sentence range, the rhythm minimum and the drift limit.
- **taboo** lists the project's taboo phrases or adds one; added phrases count as decoration
  from then on.
- **rewrite** runs a loop where a language model only proposes edits and code accepts the ones
  that keep every backed claim and add none. The command line in this package cannot run it
  (see Limits); the library can, with a model runner you supply.

Scores are evidence for an edit, not proof that a text is human, and not a way past AI
detectors. The author approves the final text.

## Install

```sh
npm install @codewithjuber/humanize
```

## Usage

### Command line

```sh
humanize score draft.md --facts facts.md
humanize score draft.md --facts facts.md --reader replies.md --author post1.md post2.md
humanize audit draft.md --facts facts.md
humanize calibrate --author post1.md post2.md post3.md
humanize check draft.md draft.new.md --preset blog --facts facts.md
humanize taboo add "game-changing synergy" --category hype
humanize taboo list --json
```

A facts file holds one fact per line. `--author` takes every file after it, so list it last.
`--json` prints the result as JSON. `humanize --help` lists every flag, and
`humanize --version` prints the version.

```console
$ humanize score draft.md --facts facts.md
  humanize score — draft.md (3 sentence(s), 20 words)
  D decoration  1.00  2 flagged
  U idle        0.00  0 of 3 sentence(s); load by term-frequency cosine
  B backing     0.50  1 of 2 claim(s) backed, lexical test
  R reader fit  n/a  not measured (no --reader)
  V voice       n/a  not measured (no --author and no humanize calibrate profile)
  J             1.00  D + U + V + R, lower is better
  flagged:
    s1  hype "game-changing"; hype "cutting-edge"
  claims:
    ✓ s2 number "two" — the facts state two
    ✗ s3 number "40" — no fact states 40
```

Exit status: `0` when done (for `check`, when every gate check passed); `1` for a usage error, a
missing file, or a failed `check`.

### Library

```js
import { auditClaims, check, score } from "@codewithjuber/humanize";

const facts = "Booking a room takes two clicks.";
const draft = "Our tool is a game-changing solution. Booking a room takes two clicks.";

const s = score(draft, { facts });
s.D; // the decoration measure, 0 to 1
s.decorations; // [{ kind: "hype", match: "game-changing", weight: 1.5, sentence: 0 }]

auditClaims(draft, facts); // each claim with backed: true or false and the reason

const g = check(draft, "Booking a room takes two clicks.", { preset: "blog", facts });
g.pass; // true when every gate check passed; g.checks says which failed
```

Each function reads the project's taboo list from `.humanize/` in the current folder; pass
`root` to read another folder's. `rewrite(draft, {facts, runner})` runs the edit loop, where
`runner(prompt)` is a function you write that sends the prompt to a model and returns its reply
as a string. `./lexicon` exports the built-in phrase lists (`DECORATION` and the others).

## Files it writes

In the folder it runs in (the project), under `.humanize/`:

- `.humanize/voice-profile.json`, written by `calibrate` and read by `score`, `rewrite` and
  `check` when `--author` is not given;
- `.humanize/humanize/taboo.json`, the project's taboo list, written by `taboo add`.

Nothing else is written, and nothing outside the project folder.

## Network use

None. The command line makes no network call and starts no other program. A library caller that
passes a `runner` to `rewrite` decides where its prompts go.

## Limits

- **`rewrite` and `audit --llm` are refused by this command line.** They need a language model,
  and this package has no model client (forgekit supplies its own; this package does not
  depend on one). Both print that they need a model and exit 1. Use the library's `rewrite`
  with your own runner instead.
- Without an embedding backend, the idle-sentence measure (U) uses term-frequency cosine, so it
  sees repeated words, not repeated meaning.
- The backing test is lexical: a fact stated in other words is not matched. Numbers, dates and
  names are compared as written.
- The built-in lexicon is English.
- It reads environment variables only to decide on colour: `NO_COLOR`, `FORCE_COLOR`, `TERM`
  and `COLORTERM`.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `humanize`, which runs this package's
command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` when you ask Claude to check a draft.
It needs Node.js 22 or later on the machine. Add the marketplace and install it:

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install humanize@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/humanize/blob/main/LICENSE).

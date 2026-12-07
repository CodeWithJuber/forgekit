# @codewithjuber/decide

Decisions and experiments with the maths shown. `decide choose` picks between options from a
decision file and says how much the pick depends on your weights; `decide experiment` sizes an
A/B test, checks its traffic split, compares two arms, reads a funnel and lints UTM links. A
command line, `decide`, and a library. Node.js 22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
commands exist in forgekit as `forge choose` and `forge experiment`.

## What it does

**choose** reads a decision file: options, criteria with weights from 1 to 5, musts, and one
fact per option and criterion, each with its source. A must removes every option that fails it
(an unknown fact on a must removes the option too). A weighted score ranks the rest. Then it
gives the exact weight change that would flip the pick, the share of weightings drawn around
yours (seeded, so a run repeats exactly) that each option wins, a verdict (`clear`, `close` or
`none`), and one sentence that justifies the pick. Facts come from a shipped catalog or from the
decision file itself. One catalog ships: `databases` (PostgreSQL, MySQL, SQLite, MongoDB,
Redis, each fact with its source page and the date it was read).

**experiment** works on the counts you give it:

- `size`: visitors needed per arm to find a change of a given size;
- `srm`: a sample-ratio-mismatch check of the traffic split (chi-square, threshold 0.001);
- `compare`: two arms with a fixed-sample interval and p-value, plus an interval that stays
  valid however often you look;
- `funnel`: conversion per step with exact intervals, and the biggest drop;
- `utm`: a linter for UTM-tagged links against GA4's campaign parameters.

Every result says which method it used and its source.

## Install

```sh
npm install @codewithjuber/decide
```

## Usage

### Command line

```sh
decide choose catalogs
decide choose questions databases    # the questions and a decision-file template
decide choose decision.json
decide choose decision.json --samples 20000 --seed 7 --json

decide experiment size --baseline 5% --mde 10%
decide experiment srm 50421 49390
decide experiment compare --a 480/10000 --b 560/10000
decide experiment funnel visit:10000,cart:1200,checkout:400,paid:210
decide experiment funnel steps.csv
decide experiment utm links.txt --json
```

`decide --help` lists the commands, `decide <command> --help` a command's flags, and
`decide --version` prints the version.

```console
$ decide experiment size --baseline 5% --mde 10%
  31,234 visitors per arm, 62,468 in total.
  That finds a change from 5% to 5.5% (+10% relative, +0.5 points) 80% of the time, with a 5% false-positive rate (two-sided).
```

A decision file that uses a catalog answers its questions with `yes`, `no` or `unsure`:

```json
{
  "question": "Which database for the invoicing app?",
  "catalog": "databases",
  "answers": { "related_records": "yes", "all_or_nothing": "yes", "open_licence": "yes" }
}
```

Exit status: `0` when a result was printed (for `choose`, also when no option meets every
must); `1` for bad input, and for `experiment srm` a sample ratio mismatch and `experiment utm`
a link with an error.

### Library

```js
import { choose } from "@codewithjuber/decide/choose";
import { compare, sampleSize, srm } from "@codewithjuber/decide/experiment";
import { wilsonInterval } from "@codewithjuber/decide/stats";

sampleSize({ baseline: 0.05, mde: 0.1 }).perArm; // { a: 31234, b: 31234 }
compare({
  a: { conversions: 480, visitors: 10000 },
  b: { conversions: 560, visitors: 10000 },
}); // the difference, its intervals, the p-value and the every-look interval
srm({ observed: [50421, 49390] }); // the chi-square test of the traffic split
wilsonInterval(56, 1000); // { lower: 0.0434, upper: 0.0720, center: 0.0577 }
```

`./choose` takes a decision object and, optionally, a catalog object (`choose(decision,
catalog, {samples, seed})`). `./stats` (exact binomial intervals, the incomplete beta function,
a paired bootstrap), `./sample` (a seeded PRNG and Dirichlet sampling) and `./sequential`
(anytime-valid bounds and betting tests) are the maths underneath.

## Network use

None. Nothing calls a network or a model, and nothing is written. `choose` reads the decision
file and the shipped catalog; `experiment` reads only the file you name (`funnel` and `utm`).

## Limits

- `choose` is as good as its facts and weights. A catalog fact is what its source page said on
  the date shown; check it before you commit. The weights are yours, and the win shares show
  how much the pick depends on them.
- The fixed-sample interval and p-value of `compare` hold for one look at a size fixed in
  advance; when you look more often, read the every-look interval it also prints.
- `size` uses the normal approximation of the two-proportion z test with no continuity
  correction, which is optimistic for very small rates or counts.
- It reads no environment variables except `NO_COLOR`, `FORCE_COLOR`, `TERM` and `COLORTERM`
  for colour.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `decide`, which runs this package's
command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` when you ask Claude to choose between
options or to plan or read an A/B test. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install decide@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/`, `data/` and `test/` are copied unchanged from it, and `package.json`,
`brand.json`, `bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please
open issues and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/decide/blob/main/LICENSE).

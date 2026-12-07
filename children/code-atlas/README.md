# @codewithjuber/code-atlas

A code graph built with regular expressions: no parser, no language server, no dependencies. It
answers where a symbol is defined, whether a name exists at all, and what depends on a file or
symbol, hop by hop, before you change it. A command line, `code-atlas`, and a library. Node.js
22 or later, ES modules only.

Not yet published to npm. The install line below is what it will be once it is. The same
command exists in forgekit as `forge atlas`.

## What it does

- **build** walks the project folder, extracts definitions (functions, classes, constants,
  methods) and references from the source files, and the links between code, Markdown docs and
  config files that name a path, and writes the graph to `.code-atlas/atlas.json`. A later build
  re-reads only the files whose size, modification time or inode changed.
- **query `<term>`** lists the definitions that match, exact definitions first.
- **has `<symbol>`** says whether the name is defined anywhere: a quick check for a function or
  class that does not exist.
- **impact `<file|symbol>`** is the blast radius: the files that use the target directly, then
  the files that reach it through those, hop by hop, each with a confidence. `--json` prints the
  whole report: the impacted files and nodes, the path to each, the hops per distance and the
  graph's completeness counts.

Source files: `.js .jsx .ts .tsx .mjs .cjs .py .go .rs .java .rb .cs .php .kt .kts .swift .c .cc
.cpp .cxx .h .hpp .hh`. It resolves relative imports, `tsconfig.json`/`jsconfig.json` path
aliases and Python package imports.

## Install

```sh
npm install @codewithjuber/code-atlas
```

## Usage

### Command line

Run it in the project folder:

```sh
code-atlas build          # also what plain `code-atlas` does
code-atlas query computeTax
code-atlas has computeTax
code-atlas impact src/math.js
code-atlas impact computeTax --json
```

```console
$ code-atlas build
  indexed 3 symbols in 3 files → .code-atlas/atlas.json
$ code-atlas impact math.js
  target: math.js  ✓ found
  impacted files: 2
  defined in: math.js

  direct references: 1 file(s) use the target itself
    - invoice.js

  downstream: 1 more file(s) reach it through a direct reference (hop 2: 1)
    - report.js
```

Exit status: `0` when done (for `has` and `impact`, when the name is in the graph); `1` when
there is no index yet (run `build`), for an unknown subcommand or a usage error, and for a name
the graph does not hold. `code-atlas --help` lists the subcommands and flags, and
`code-atlas --version` prints the version.

### Library

```js
import { build, has, impact, load, query } from "@codewithjuber/code-atlas";

const atlas = build({ root: "/path/to/project" }); // also writes .code-atlas/atlas.json there
query(atlas, "computeTax"); // [{ name, kind, file, line, … }]
has(atlas, "computeTax"); // true
const r = impact(atlas, "src/math.js");
r.found; // true
new Set(r.impacted.map((x) => x.node.file)); // the files that depend on it

load("/path/to/project"); // the graph the last build wrote, or null
```

## Files it writes

`build` writes `.code-atlas/atlas.json` (the graph) and `.code-atlas/atlas.cache.json` (each
file's size, times and hash, for the next build) in the project folder. It skips folders whose
name starts with a dot (except `.github`), `node_modules`, `dist`, `build`, `vendor` and similar
build output.

## Network use

None. It reads the project's files and writes only the two files above.

## Limits

- Regular expressions, not a parser: a definition written in an unusual way, a call through a
  computed name, reflection or dependency injection is missed, and a name that is reused in
  several places can link to the wrong one. The confidence on each impacted node says how sure
  the link is. Use it to find what to read, not as proof that nothing else depends on a file.
- A build reads at most 20,000 source files and 20,000 docs and configs; a graph that dropped
  files says it was capped.
- It reads one environment variable, `FORGE_DEBUG=1`, which prints the folders it could not
  read. The name keeps forgekit's `FORGE_` prefix; a package-specific prefix is future work.
  The copied `src/util.js` also holds forgekit helpers that read other variables (`FORGE_HOME`,
  `FORGE_AUTHOR`, `FORGE_LEDGER_ONLY`); code-atlas never calls them.
- Debug messages are prefixed `forge atlas:`, and an unknown subcommand is reported as
  `atlas: unknown subcommand …`, not with this package's name.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `code-atlas`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to find a symbol or check
the blast radius of a change before editing. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install code-atlas@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/code-atlas/blob/main/LICENSE).

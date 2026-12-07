# Child packages

## What this is

forgekit is one repository and one npm package, `@codewithjuber/forgekit`. Some pieces of it are
useful to people who will never install the CLI. Those pieces can ship as standalone npm
packages, called child packages. Nobody edits a child by hand: each one is generated from files
in this repository, which stays the only place where code is written.

forgekit never depends on a child, so its `dependencies` stay empty and the installer is
unchanged. The decision and its reasons are in
[ADR 0012](adr/0012-child-packages-generated-from-one-tree.md). It amends the last two
consequences of [ADR 0009](adr/0009-one-repo-many-plugins.md); the rest of ADR 0009 still holds.

**Nothing described here is published yet.** No child is on npm, and none of the GitHub
repositories (`CodeWithJuber/agent-drivers`, `CodeWithJuber/certify`,
`CodeWithJuber/mail-audit`) exists yet. Today the three pilots are built and tested in CI, and
that is all.

## Status

Wave 1 has three packages.

| Package | Kind | What a user gets | State |
| --- | --- | --- | --- |
| `@codewithjuber/agent-drivers` | mirror | Launch Claude Code, Codex or Gemini CLI under your own login and read their output as one event format (library). | Builds and passes its own tests in CI; not yet published. |
| `@codewithjuber/certify` | mirror | Yes/no answers (graph reachability, state-machine equivalence) with a certificate that an independent checker re-verifies (library only; the `forge certify` command line is not part of it yet). | Builds and passes its own tests in CI; not yet published. |
| `@codewithjuber/mail-audit` | moved | Email deliverability checks from DNS (SPF, DKIM, DMARC, BIMI, MTA-STS), as a library and a command line: `mail-audit <domain> [--selector <s>]… [--json]`. | Builds and passes its own tests in CI; not yet published. |

## Two kinds of child

**Mirror.** forgekit keeps using the code, so it stays here and is edited here. The child is a
copy that is rebuilt whenever it is needed. `agent-drivers` and `certify` are mirrors.

**Moved.** The code is a side tool with nothing to do with forgekit's core job, and it leaves
forgekit for good. `mail-audit` is the first. The command is listed in
[`src/commands_moved.js`](../src/commands_moved.js), in the `MOVED` table, with these fields:

- `pkg` and `bin`: the npm package and its executable name.
- `published`: the child's version once it is published, else `null`.
- `removeIn`: the forgekit version that deletes the command. It must be set whenever `published`
  is.
- `removed`: the forgekit version that deleted it, `null` while the command still exists.

What forgekit does with those fields:

1. While `published` is `null`, nothing is printed. forgekit never says a package exists before
   it does.
2. Once the maintainer sets `published` and `removeIn`, running the command prints one line on
   stderr before the handler runs, for one minor release: the command now lives in the package,
   how to run it with `npx`, and the release in which it leaves forgekit. Standard output and
   the exit status are unchanged.
3. The release named in `removeIn` is the hand-over (see "Retirement and promotion"). It
   deletes the code and sets `removed`. After that, `forge mail-audit` prints a line saying it
   left forgekit in that release and where to run it instead, and exits with status 1.

Before the hand-over, a moved child is generated exactly like a mirror child, and issues and pull
requests go to forgekit.

`test/commands_moved.test.js` checks the table (`checkMoved`): `published` needs `removeIn`,
`removed` needs `published`, and a command is in the command table exactly until it is removed.
`test/children.test.js` checks the pairing with manifests (`movedProblems` in
`scripts/children.mjs`): an entry whose `removed` is `null` must have a manifest of kind `moved`,
an entry whose `removed` is set must have none, and a manifest of kind `moved` must have an entry.

## Catalogue

The "Field" notes below describe what exists outside forgekit. They come from a first-pass scan,
and how popular other projects are was not verified. File counts are measured import closures.

Pace rule: at most three packages per wave. A wave starts when the previous one is published and
green.

### Wave 1: pilots

| Package | From | What a stranger gets | Field | Model |
| --- | --- | --- | --- | --- |
| `agent-drivers` | `src/drivers/*` (3 files, 0.9k lines, no outside imports) | Launch Claude Code, Codex, Gemini CLI on the user's own login and read one event format | Contested, small entrants | Mirror, library |
| `certify` | `src/certify/*` (8 files, 4.4k lines) | Yes/no answers (graph reachability, state-machine equivalence) with a certificate an independent checker re-verifies | Open | Mirror, library only for now |
| `mail-audit` | `src/mail_audit.js`, 3 helpers and the CLI | Email deliverability from DNS: SPF, DKIM, DMARC, BIMI, MTA-STS | No Node CLI found covering all five | Moved, library and CLI |

The `certify` command line is deferred. `src/cli/certify.js` pulls in 27 files (ledger, scope,
the whole command registry). It follows once `mail-audit` has proved the shared command-line
kit.

### Wave 2: cheap and able to stand alone

| Package | From | Field | Model |
| --- | --- | --- | --- |
| `mathcore` | `src/mathcore/*` (15 files, no outside imports): sequential tests, bandits, fault localisation, flaky-test and drift statistics | Open-ish in JS | Mirror |
| `certify` command line | `src/cli/certify*.js` after cutting its three outside imports | Open | Mirror |
| `redact` | `secrets.js` and `math.js`: redact secrets from text such as agent output | Detection crowded, redaction contested | Mirror |
| `retrieval` | `hnsw.js`, `retrieval.js`: pure-JS HNSW plus BM25 and rank fusion | Contested, narrow | Mirror |
| `irt-router` | numeric core of `src/router/*`: model choice by task difficulty (described as transparency, never as cost saving) | Open in JS | Mirror; `router/index.js` must stop importing `verify` first |
| `ab-math`, `vault`, `peer`, `appstore-check`, `humanize`, `site-audit` | `experiment.js` (4 files), `vault.js` (2), `peer.js` (2), `appstore.js` (4), `humanize.js` (6), `discover_*` (7) | Site audit is crowded; the rest were not scanned | Moved |

Wave 2 lists more than three names. By the pace rule they are candidates, and each wave takes at
most three of them.

### Wave 3: needs seam work inside forgekit first

| Package | Blocker to remove first |
| --- | --- |
| `ledger` (evidence-carrying memory in Git) | 44 modules import it (its path and merge rule now follow `BRAND.dir`) |
| `jev-memory` (Jev's decision in each memory layer: library and `memory` command) | Seams cut: the library loads 16 files and the command 35 in this tree; forge's own pieces arrive as options (`src/jev_memory_forge.js`). Left: the manifest and its naming allow-list (the closure reads `FORGE_JEV_MEMORY`, `FORGE_LLM`, `FORGE_HOME`, `_FORGE_JEV_KEY`, and also `FORGE_DEBUG`, `FORGE_DEJA`, `FORGE_VERBOSE` and others through shared helpers), and the learned-skill code (`jev_skills.js`, `skillgate.js`) still comes in through `deja.js` |
| `atlas` (regex code graph, impact, PageRank) | 16-file closure; owns `.forge/atlas.json` |
| `mcp-kit` (zero-dependency MCP server) | protocol code is fused with the 39-tool registry in `cortex_mcp.js` |
| `depgate` (pre-install vetting for agents) | 19-file closure through `repo_config`, `radar`, `brand` |
| `gantt` | pulls in `batch` and `sdlc`: 78 files today, so it cannot move out yet |
| `ui-checks`, `test-select` | `test_select.js` reaches into `substrate`; UI checks span 9 files |

### Not published

- **Crowded, little to add:** `json_repair`, `squeeze` (publish only on request), cost and cache
  reports, the rules compiler, the skill and MCP scanners.
- **This is forgekit itself:** the verify gate, hooks runtime, cortex, substrate, harness,
  dashboard and workspace, ship, and the CLI. The verify gate has no obvious outside equivalent
  and is the best long-term child, but its closure is 74 modules, so it waits for the layering
  lists to shrink.
- **Already distributable another way:** the 57 skills (SKILL.md, ADR 0002) and the guards
  (plugin entry, ADR 0009).

### Retirement and promotion

These rules come from ADR 0012.

- A mirror child that gains outside contributors can become its own source of truth.
- A moved child becomes its own source of truth at the `removeIn` release. In one change,
  forgekit deletes the command's own files, deletes `children/<name>/`, and sets `removed` in
  `MOVED`. From that release the child's own repository is where the code is edited; it is no
  longer generated from forgekit, and its README's "Where this code lives" section is rewritten
  there. The files the child received through a bundle (`src/brand.js`, `src/fmt.js` and so on)
  stay in forgekit and stay in the child as the child's own copies. The `MOVED` entry stays, so
  `forge <command>` keeps printing the pointer.
- A child with no outside use after two forgekit minor releases stops being published.

## How a child is defined

A child is a folder `children/<name>/` with two tracked files: `manifest.json` and `README.md`
(the README becomes the package README). The folder name is lower-case letters, digits and
hyphens, starting with a letter (`^[a-z][a-z0-9-]*$`). The manifest names the files to copy and
the npm metadata. [`scripts/children.mjs`](../scripts/children.mjs) reads it and writes a complete
package. Copied files are byte-identical to the ones in `src/` and `test/`, at the same relative
paths, so their relative imports work unchanged. The script generates `package.json`,
`brand.json` (only when `src/brand.js` is included), `LICENSE`, `README.md`, `.gitignore` and the
two workflows in `.github/workflows/`, from `children/_template/ci.yml` and `release.yml`. For a
child with a command line it also generates `bin.js` and a one-entry `src/commands.js` (see
"Command line" below).

Manifest fields (the script rejects any other key):

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | npm name. Must be `@codewithjuber/<folder name>`. |
| `description` | yes | npm description. |
| `keywords` | yes | List of strings for npm. |
| `kind` | yes | `mirror` or `moved`. |
| `series` | yes | Version line as `<major>.<minor>`, such as `0.1`. See below. |
| `files` | yes | Files that are published. A list of repo-relative paths. `*` matches within one folder; `**` matches any number of folders, including none (`src/**/*.js` includes `src/a.js`). |
| `exports` | yes | The package `exports` map. Keys are `.` or start with `./`; values are `./path` strings. Every target must be a published file. No patterns or conditions. |
| `devFiles` | no | Files copied for the child's own tests but not published: tests, fixtures, test helpers. |
| `use` | no | Names of bundles from `children/bundles.json` to include. |
| `brand` | when `src/brand.js` is included | Object with `brand`, `cli`, `pkg` and `home`, all strings. It becomes the child's `brand.json`, so the child has its own name instead of forgekit's. |
| `cli` | no | Object `{command, handler, entry}` for a child with a command line. `command` is a lower-case kebab name and must equal `brand.cli`. `handler` and `entry` are each `<published file>#<export>`: the function that runs the command, such as `src/cli/mail_audit.js#handleMailAudit`, and the command's registry entry, such as `src/commands_mail_audit.js#MAIL_AUDIT_COMMAND`. Needs `brand`. |
| `leaks` | no | The allow-list of forgekit naming left in copied files. See below. |
| `$comment` | no | Free text, ignored. |

**Bundles.** Some files go into several children, such as the brand layer. They are listed once
in [`children/bundles.json`](../children/bundles.json) as a named bundle with `description`,
`files`, and optionally `devFiles` and `leaks`. A manifest names it under `use`. A file that two
manifests list outside a bundle fails the check. There are two bundles today:

- `brand`: `src/brand.js`.
- `cli-kit`: what a command line needs to print help and check flags the way forgekit does:
  `src/fmt.js`, `src/math.js`, `src/cli/args.js`, `src/command_help.js` and
  `src/cli/help_render.js`. Use it together with `brand`.

**Brand.** `src/brand.js` reads `brand.json` and `package.json` from the package root. A child
that includes it must declare `brand`, so its messages say `Certify` or `certify`, not `Forge`
or `forge`.

**Command line.** A child with `cli` is a package whose whole command line is that one command.
The build adds three things:

- `bin.js`, the executable, and `"bin": {"<command>": "bin.js"}` in `package.json`. It handles
  `--help` and `-h` (before a `--`), `--version` as the first argument, and otherwise checks the
  flags against the registry entry and calls the handler, as forgekit's own dispatcher does.
- `src/commands.js`, a registry with the one entry. forgekit's file of that name holds every
  command; the flag checker and the help renderer read whichever one is there. This is the only
  path where a child's file differs from forgekit's, and it is generated, not copied.
- `"solo": "<command>"` in `brand.json`. `commandLine(name)` in `src/brand.js` returns
  `<cli> <name>` in forgekit and just `<cli>` in a package whose `solo` is that command, so the
  same source prints `forge mail-audit <domain>` here and `mail-audit <domain>` there. Use
  `commandLine()` for a command's usage line, examples and error prefixes.

A manifest must not list `bin.js` or `src/commands.js`. Generated files cannot be allow-listed
for forgekit naming: a hit in one is a bug in the generator's template.

**Series and version.** The manifest holds only the series. `build` uses `<series>.0` unless you
pass `--version x.y.z`, which must start with the series. The ADR's rule is that a release takes
the next patch number in the series. No script picks that number yet: the maintainer passes it.
The generated `package.json` also carries a stamp under the key `forgekit`: `commit`, the last
forgekit commit that touched the child's files, and `treeHash`, a hash of the content
(everything except the version and the stamp). The same hash as the last release means there is nothing to release. forgekit
pull requests do not bump child versions.

**Leak allow-list.** Copied files must not carry forgekit naming by accident. The check scans
every copied file, tests and fixtures included, for four patterns, all in any letter case: the
CLI word followed by an underscore and a name (`FORGE_HOME`, `forge_state`), the home folder
`.forge` as a path segment, the package name `forgekit`, and the CLI word `forge` on its own,
including after a dot (`api.forge.dev`). Each hit is counted once. A hit is allowed only by an
entry in `leaks`:

| Key | Meaning |
| --- | --- |
| `file` | The copied file, repo-relative. |
| `pattern` | Optional. The exact text of the hits it covers, case-sensitive, such as `forgekit`. Without it, the entry covers all hits in the file that no other entry names. |
| `hits` | The exact number of hits, at least 1. |
| `reason` | Why the name stays. Required. |

A new hit fails the check. An entry whose count is wrong, or that names a file with no hits,
fails it too, so the list cannot go stale. Prefer a brand token or a neutral name to an entry.

## Commands

Run these from the repository root. `<name>` is the folder name under `children/`.

- `node scripts/children.mjs list [--json]`: the children, with kind and series.
- `node scripts/children.mjs closure <file> [--json]`: every file a repo file imports, directly
  or not, plus any bare import and any import that does not resolve. Use it to write a manifest.
- `node scripts/children.mjs build <name>|--all --out <dir> [--version x.y.z]`: write the child
  to `<dir>/<name>/`. `--version` takes one child, not `--all`.
- `node scripts/children.mjs check [--isolated] [--out <dir>] [--json]`: the offline check
  described below. With `--isolated` it also builds each child in `<dir>` (a temporary folder if
  omitted), runs the child's own tests there, compares `npm pack --dry-run` with the expected
  file list, and installs the tarball offline into a scratch project and imports every export.
  For a child with a command line it then runs the installed executable four times, with input
  that is answered or refused before any network use: `--help`, `--version`, an unknown flag,
  and no arguments. `--json` prints the result as one JSON object, with or without `--isolated`.
- `node scripts/children.mjs notes <name> --since <commit>`: the subjects of commits since
  `<commit>` that touched the child's files, as Markdown bullets, for release notes.

`build` refuses an output directory inside the repository. The repository tracks exactly one
`package.json` (`test/boundary.test.js` fails otherwise), and a child's `package.json` must never
land in it. Use a temporary folder, for example `--out "$(mktemp -d)"`. For the same reason it
refuses to write when `<out>/<name>` is a symbolic link or resolves to a folder inside the
repository. `build` replaces an existing target only if it holds an earlier build of the same
child, and it keeps that folder's `.git`.

In a git checkout, `build` also refuses a file that git does not track, as `check` does, so a
local file that a glob happens to match cannot end up in a published package.

The offline `check` also runs in `npm test`, through `test/children.test.js`. It covers manifest
shape, every import resolving inside the child, the named exports the generated command line
needs, literal `join(BRAND.root, …)` reads in published files, git tracking, and the naming
allow-list. It does not run the child's tests. Only `check --isolated` does that, along with the
pack comparison, the offline install and the executable probes; the quality gate runs it.

## When the children check is red

The messages name the child, the file and the line. Common causes:

- **A mirrored file gained an import the child does not contain.** The message reads
  `children/<name>: <file>:<line> imports "<spec>" (<path>), which is not in the child. Fix: add
  <path> to files in children/<name>/manifest.json, or remove the import.` Either add the file
  to the manifest (or to a bundle, if another child needs it too), or cut the import. Related
  messages: `is published but imports the dev file …` (move that file to `files`), `imports
  "<x>", which is not a node: built-in` (children have no dependencies), and `reads "<path>" next
  to itself, which is not in the child` (a `new URL(…, import.meta.url)` file is missing).
- **A new forgekit name in a copied file.** The message reads `"<text>" is source-repository
  naming in a copied file. Fix: use a brand token … or a neutral name, or allow-list it …`.
  Reword it, or add a `leaks` entry with the exact count and a reason.
- **A stale allow-list entry.** `leaks entry "<pattern>" says N hit(s), found M. Fix: set hits
  to M …` or `leaks lists <file>, which is not a copied file of this child. Fix: remove the
  entry`. Fix the count, or remove the entry.
- **A file listed by two manifests.** `<file> is listed by children/a and children/b. Fix: a file
  shared by children goes in a bundle …`. Move it to `children/bundles.json` and name the bundle
  under `use` in both manifests. The reverse also fails: `<file> belongs to bundle "<x>"` means
  a manifest still lists a file the bundle provides.
- **A copied test reads something only forgekit has.** The test then fails in the child, and
  `check --isolated` reports `npm test failed in <dir>` with the last lines of output; the
  offline check may flag the import or file reference first. Move that assertion into a
  forgekit-only test file, as was done for `certify`: its layering assertion lives in
  `test/layering.test.js` and its import-graph assertion in `test/certify_reach_imports.test.js`,
  and neither is copied.
- **A listed file is not tracked by git.** Commit it if it belongs in the package. If a local
  file was matched by accident, narrow the glob or remove the entry from the manifest.

## Releasing a child (maintainer runbook)

The npm facts in this section were read on 2026-12-07 from npm's documentation:

- [Trusted publishing](https://docs.npmjs.com/trusted-publishers)
- [Generating provenance statements](https://docs.npmjs.com/generating-provenance-statements)
- [`npm trust`](https://docs.npmjs.com/cli/commands/npm-trust)
- [`npm stage`](https://docs.npmjs.com/cli/commands/npm-stage)

npm changes these rules. Re-check the four pages before a first release.

What npm says:

- Trusted publishing is configured per package: organization or user, repository, workflow
  filename and, optionally, an environment. It needs npm 11.5.1 or later and Node 22.14.0 or
  later, a GitHub-hosted runner, and `id-token: write` in the workflow.
- `npm trust github <package> --file <workflow> --repo <owner/repo>` sets it from the command
  line. It needs npm 11.15.0 or later, two-factor authentication on the account, and the package
  must already exist on the registry.
- Staged publishing (`npm stage publish`, then `npm stage approve` with two-factor
  authentication; npm 11.15.0 or later) can create a package that does not exist yet.
- npm's documentation does not say whether the very first publish of a brand-new package can go
  through trusted publishing. This runbook therefore does the first publish by hand.
- Provenance is generated automatically with trusted publishing. It needs a public repository,
  and `repository.url` in `package.json` must match the repository the workflow runs in exactly.
  The generator writes `repository.url` as `git+https://github.com/CodeWithJuber/<name>.git`,
  which is the child's own repository.
- A newly configured trusted publisher must complete a first successful publish within two days,
  or the configuration expires.
- Unresolved: the trusted-publishers page speaks of up to ten trusted publishers for a package,
  and the `npm trust` page of one. This design needs one per package, so it does not depend on
  the answer.

Steps for each child:

1. Build the tree outside the repository, from a clean checkout of the commit being released
   (`git status --short` prints nothing), because the stamp records the last commit that touched
   the files, not uncommitted edits:
   `node scripts/children.mjs build <name> --out <dir> --version <x.y.z>`, where `x.y.z` is in
   the manifest's series.
2. Run `node scripts/children.mjs check --isolated --out <dir2>` and fix anything it reports.
3. Create the public repository `CodeWithJuber/<name>` and push the generated tree
   (`<dir>/<name>/`) to it.
4. Publish version one by hand from the generated tree, with two-factor authentication: either
   `npm stage publish` and then `npm stage approve`, or `npm publish --access public`.
5. Configure the trusted publisher for the package: organization `CodeWithJuber`, repository
   `<name>`, workflow file `release.yml`, no environment (the template names none). Do this
   after the package exists. `npm trust github` can do it. Because a new configuration expires
   after two days without a successful publish, configure it when the next version is ready to
   tag, not weeks ahead.
6. For each later version: build again with the next patch version, push the tree, and push the
   tag `v<version>` to the child repository. `release.yml` runs the child's tests, checks the
   tag against `package.json`, skips a version that is already on npm, and publishes with
   provenance. It uses Node 22.23.3 and installs npm 12.2.0 first; the template pins both, and
   they were not checked against npm's docs here.
7. For a moved child only: in the next forgekit release, set `published` and `removeIn` in
   `src/commands_moved.js`. In the release named in `removeIn`, one change does three things:
   it deletes the command's own files, deletes `children/<name>/`, and sets `removed` in
   `MOVED`. From then on the child's repository is its source of truth: edit it there, and
   rewrite its README's "Where this code lives" section. `npm test` fails if the `MOVED` entry
   and the manifest do not match.

Not automated yet:

- Pushing a changed child's tree and tag from forgekit's release job is planned as a follow-up
  change. It does not exist today, so steps 3 and 6 are manual.
- `children/_template/release.yml` has not been run against a real repository.
- `check --isolated` runs on Linux in CI. It has not been run on Windows.
- No script chooses the next patch version or compares content hashes between releases.

## What is not in a child

`children/` is not in the `files` list in forgekit's `package.json`, so the manifests, the
bundle file and the workflow templates do not ship in the forgekit tarball. The generator
`scripts/children.mjs` ships, but an installed copy has no manifests to build from. It is for
contributors and maintainers working in a checkout.

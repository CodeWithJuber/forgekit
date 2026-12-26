# Child packages

## What this is

forgekit is one repository and one npm package, `@codewithjuber/forgekit`. Some pieces of it are
useful to people who will never install the CLI. Those pieces can ship as standalone npm
packages, called child packages. A child that carries skills, agents or hooks is also a Claude
Code plugin, and forgekit's other skills, agents and hooks ship as plugins that need the `forge`
command line. Nobody edits a child by hand: each one is generated from files in this repository,
which stays the only place where code is written.

forgekit never depends on a child, so its `dependencies` stay empty and the installer is
unchanged. The decision and its reasons are in
[ADR 0012](adr/0012-child-packages-generated-from-one-tree.md). It amends the last two
consequences of [ADR 0009](adr/0009-one-repo-many-plugins.md); the rest of ADR 0009 still holds.

**Nothing described here is published yet.** No child is on npm, no plugin or marketplace is on
GitHub, and none of the child repositories exists. Today every child is built and tested in CI,
and that is all.

## Status

Building is not paced; publishing is (see [Catalogue](#catalogue)). The wave 1 pilots:

| Package | Kind | What a user gets | State |
| --- | --- | --- | --- |
| `@codewithjuber/agent-drivers` | mirror | Launch Claude Code, Codex or Gemini CLI under your own login and read their output as one event format (library). | Builds and passes its own tests in CI; not yet published. |
| `@codewithjuber/certify` | mirror | Yes/no answers (graph reachability, state-machine equivalence) with a certificate that an independent checker re-verifies (library only; the `forge certify` command line is not part of it yet). | Builds and passes its own tests in CI; not yet published. |
| `@codewithjuber/mail-audit` | moved | Email deliverability checks from DNS (SPF, DKIM, DMARC, BIMI, MTA-STS), as a library and a command line: `mail-audit <domain> [--selector <s>]… [--json]`. | Builds and passes its own tests in CI; not yet published. |

Wave 2 (decided 2026-12-07, see the amendment in ADR 0012) is built in the same way. Each tool
below is a package and a Claude Code plugin.

| Package | Command line | What a user gets | State |
| --- | --- | --- | --- |
| `@codewithjuber/humanize` | `humanize` | Text humanizing and voice checks from forge's `humanize`. | Builds; not yet published. |
| `@codewithjuber/agent-security` | `agent-security scan\|release-check\|vuln-rank` | The security kit: `scan`, `release-check` and `vuln-rank` in one package. | Builds; not yet published. |
| `@codewithjuber/code-atlas` | `code-atlas` | Code graph and impact analysis. forge's `atlas` is renamed `code-atlas` here, and its `impact` subcommand is the new `forge atlas impact`. | Builds; not yet published. |
| `@codewithjuber/appstore-check` | `appstore-check` | App Store review checks from forge's `appstore`. | Builds; not yet published. |
| `@codewithjuber/decide` | `decide choose\|experiment` | forge's `choose` and `experiment` in one package. | Builds; not yet published. |
| `@codewithjuber/vector-search` | (library) | Pure-JS vector search. | Builds; not yet published. |
| `@codewithjuber/ui-check` | `ui-check` | Contrast, the design gate and, with Playwright, the browser checks, from forge's `uicheck`. `--mint` and `--record` need forgekit's project ledger and are refused. | Builds; not yet published. |
| `@codewithjuber/research-kit` | `research-kit research\|crawl` | forge's `research` and `crawl` in one package. | Builds; not yet published. |
| `@codewithjuber/note-vault` | `note-vault` | A folder of Markdown notes set up, checked, searched and diffed, from forge's `vault`. | Builds; not yet published. |
| `@codewithjuber/agent-peer` | `agent-peer` | Encrypted questions to a teammate's agent, each approved by a person, from forge's `peer`; it can message `forge peer`. | Builds; not yet published. |
| `@codewithjuber/jev-memory` | `jev-memory` | forge's `memory`: Jev (TypeSafe's typed-answer service, opt-in, needs a key) decides replay, fact checks and archiving, reconciled with a rubric that decides alone without a key. `status`, `replay`, `verify` and `forget`; no `admit` or fact store. | Builds; not yet published. |
| `@codewithjuber/squeeze` | `squeeze` | forge's `squeeze`: a command's output compressed for an agent (a filter per command, the generic rules, never longer than the raw output, the exit status passed through), with `recall`, `gain`, `rewrite` and `discover`. The agent hook (`FORGE_SQUEEZE_HOOK`) stays in forgekit; the plugin's skill tells the agent when to run `squeeze -- <command>`. | Builds; not yet published. |
| `@codewithjuber/agent-harness` | `agent-harness` | The core of forge's `harness`: supervised model runs under a trusted policy, with route pins, approvals, one spend ledger and replayable traces. Only a pinned container check can pass a run here (forge's verify gate is not in it). | Builds; not yet published. |

The plugin-only children (`forge-core`, the theme plugins and `forge-guards`) are listed under
[Claude Code plugins](#claude-code-plugins).


## Three kinds of child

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

**Plugin.** A plugin-only child (manifest kind `plugin`) has no npm package. It is a Claude Code
plugin whose skills and agents are copied from this repository, so `forge-core`, the theme
plugins and `forge-guards` are plugin children. A package child (mirror or moved) becomes a
plugin too when its manifest has a `plugin` key. See [Claude Code plugins](#claude-code-plugins).

## Catalogue

The "Field" notes below describe what exists outside forgekit. They come from a first-pass scan,
and how popular other projects are was not verified. File counts are measured import closures
(`node scripts/children.mjs closure <file>`).

Pace rule (ADR 0012, amended 2026-12-07): building is not paced. Publishing to npm is at most
three packages per wave, and a wave starts when the previous one is published and green.
Sixteen packages are built, so at most three of them go to npm in the first wave.

### Built

Listed under [Status](#status): the three pilots and the thirteen tools of wave 2. Wave 2 packages
were chosen by measuring import closures. `appstore-check`, `decide` and `vector-search` were
added to the owner's first three (`humanize`, the security kit, atlas) for that reason, and
`ui-check`, `research-kit`, `note-vault`, `agent-peer`, `jev-memory` and `agent-harness` once the
seam work had given each command an import closure of its own. `squeeze` was added on the
owner's request; its field is crowded, so it waits its turn for npm like the rest.

### Candidates for a later round

| Package | From | Field | Model |
| --- | --- | --- | --- |
| `mathcore` | `src/mathcore/*` (15 files, no outside imports): sequential tests, bandits, fault localisation, flaky-test and drift statistics | Open-ish in JS | Mirror |
| `certify` command line | `src/cli/certify*.js` after cutting its three outside imports | Open | Mirror |
| `irt-router` | numeric core of `src/router/*`: model choice by task difficulty (described as transparency, never as cost saving) | Open in JS | Mirror; `router/index.js` must stop importing `verify` first |
| `site-audit` | `discover_*` (7 files) | Crowded | Moved |

### Needs seam work inside forgekit first

| Package | Blocker to remove first |
| --- | --- |
| `ledger` (evidence-carrying memory in Git) | 44 modules import it (its path and merge rule now follow `BRAND.dir`) |
| `mcp-kit` (zero-dependency MCP server) | protocol code is fused with the 39-tool registry in `cortex_mcp.js` |
| `depgate` (pre-install vetting for agents) | 19-file closure through `repo_config`, `radar`, `brand` |
| `gantt` | pulls in `batch` and `sdlc`: 78 files today, so it cannot move out yet |
| `test-select` | `test_select.js` reaches into `substrate` |

The seam work for atlas (its model pass in `src/atlas_llm.js`, the state folder from
`BRAND.dir`) and for the thirteen tools of wave 2 is done (for squeeze: the agent hook in
`src/squeeze_hook.js`, the registry entry in `src/commands_squeeze.js`). `jev-memory` still
ships the learned-skill code (`jev_skills.js`, `skillgate.js`), which `deja.js` imports although its
command line never reaches it.

### Not published

- **Crowded, little to add:** `json_repair`, cost and cache
  reports, the rules compiler, the skill and MCP scanners.
- **This is forgekit itself:** the verify gate, hooks runtime, cortex, substrate, the harness
  beyond its core (host wiring, jobs, council, extensions, skills; the core is `agent-harness`),
  dashboard and workspace, ship, and the CLI. The verify gate has no obvious outside equivalent
  and is the best long-term child, but its closure is 75 files, so it stays out until the
  layering lists shrink.
- **Distributed as plugins, not packages:** the skills, agents and guards that need the `forge`
  command line. See [Claude Code plugins](#claude-code-plugins).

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
child with a command line it also generates `bin.js` and a `src/commands.js` registry (see
"Command line" below). A child with `plugin` also gets `.claude-plugin/plugin.json`, and its own
`skills/`, `agents/` and `hooks/` folders from `children/<name>/` are copied (see
[Claude Code plugins](#claude-code-plugins)). A plugin-only child (kind `plugin`) is built
differently; its fields are marked "plugin kind" below.

Manifest fields (the script rejects any other key):

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | npm name. Must be `@codewithjuber/<folder name>`. |
| `description` | yes | npm description. |
| `keywords` | yes | List of strings for npm. |
| `kind` | yes | `mirror`, `moved` or `plugin`. A `plugin` child has no npm package: its `name` is the folder name with no scope, and `brand`, `exports` and `cli` are refused. |
| `series` | yes | Version line as `<major>.<minor>`, such as `0.1`. See below. |
| `files` | yes (optional for kind `plugin`) | Files that are published. A list of repo-relative paths. `*` matches within one folder; `**` matches any number of folders, including none (`src/**/*.js` includes `src/a.js`). |
| `exports` | yes | The package `exports` map. Keys are `.` or start with `./`; values are `./path` strings. Every target must be a published file. No patterns or conditions. |
| `devFiles` | no | Files copied for the child's own tests but not published: tests, fixtures, test helpers. |
| `use` | no | Names of bundles from `children/bundles.json` to include. |
| `devUse` | no | Names of bundles copied for the child's own tests only, not published (a test-only copy of a bundle). A bundle may not be in both `use` and `devUse`. |
| `brand` | when `src/brand.js` is included | Object with `brand`, `cli`, `pkg` and `home`, all strings. It becomes the child's `brand.json`, so the child has its own name instead of forgekit's. |
| `cli` | no | One command: `{command, handler, entry, bin?}`. `command` is a lower-case kebab name. `handler` and `entry` are each `<published file>#<export>`: the function that runs the command, such as `src/cli/mail_audit.js#handleMailAudit`, and the command's registry entry, such as `src/commands_mail_audit.js#MAIL_AUDIT_COMMAND`. Several commands: `{bin, commands: [{command, handler, entry}, …]}` with at least two commands. Needs `brand`, and `brand.cli` must equal the executable name (`cli.bin`, or else `cli.command`). |
| `cli.bin` | optional for one command; required with `cli.commands` | The executable name, a lower-case kebab name. It defaults to `cli.command`. Set it to ship a command under another name: forge's `atlas` is the executable `code-atlas`. |
| `cli.commands` | no | The several-commands form above: each command is typed `<bin> <command>`, as in `agent-security scan` and `decide choose`. Each command sets its own `command`, `handler` and `entry`. |
| `plugin` | no | Object that makes a package child also a Claude Code plugin. It may be empty (`"plugin": {}`). Keys: `bin`, `dependencies`, `keywords`. Refused for kind `plugin`, which is always a plugin. |
| `plugin.bin` | no | `true` also writes `bin/<bin>`, which Claude Code puts on the Bash tool's `PATH`. Needs `cli`. Off by default: claude.ai and Cowork do not install a plugin with a top-level `bin/` (see [Claude Code plugins](#claude-code-plugins)). Kind `plugin` refuses it and ships its own `bin/` files instead. |
| `plugin.dependencies` | no | Other plugins that must be enabled: `"name"`, `"name@marketplace"` or `{name, marketplace?, version?}`. They go into `plugin.json` as `dependencies`. The marketplace build checks that each is listed in it. |
| `plugin.keywords` | no | Keywords for `plugin.json` when they differ from npm's `keywords`. Refused for kind `plugin`, which uses its top-level `keywords`. |
| `skills` | plugin kind only | Repository skill folders to copy (a folder holding a `SKILL.md`, or a glob such as `global/tools/*`). Each lands at `skills/<folder name>/`. |
| `agents` | plugin kind only | Repository agent files to copy. Each lands at `agents/<file name>`. |
| `requires` | plugin kind only | The source CLI word, `forge`. It says the plugin's skills and agents call that command line, and skips the forgekit-naming scan for every file of a copied skill folder (scripts included), for copied agent files, and for the child's own `skills/` and `agents/`. Everything else (`files`, hooks, `bin/`) is still scanned. A package child may not set it: it must stand alone and allow-list each hit in `leaks`. |
| `leaks` | no | The allow-list of forgekit naming left in copied files. See below. |
| `selfHosted` | no | `true` for a repository that stays private. GitHub bills its own runners there, so the workflows run on `[self-hosted, linux, x64, <name>]`, CI first runs `scripts/ci/no-github-billing.sh`, and the child gets `AGENTS.md` and a local `check:workflows` script (a `Makefile` for a plugin). See [Private children](#private-children). |
| `$comment` | no | Free text, ignored. |

**Bundles.** Some files go into several children, such as the brand layer. They are listed once
in [`children/bundles.json`](../children/bundles.json) as a named bundle with `description`,
`files`, and optionally `devFiles` and `leaks`. A manifest names it under `use` to publish it, or
under `devUse` to copy it for its own tests only. A file that two manifests list outside a bundle
fails the check. The bundles today:

| Bundle | Files | Used for |
| --- | --- | --- |
| `brand` | `src/brand.js` | every child that prints its own name or keeps state |
| `math` | `src/math.js` | small numeric and text helpers many modules import |
| `cli-kit` | `src/fmt.js`, `src/cli/args.js`, `src/command_help.js`, `src/cli/help_render.js`; dev: `test/_cli.js` | help and flag checking the way forgekit does it; use with `brand` and `math` |
| `posix-path` | `src/posix_path.js` | path normalisation |
| `jsonc` | `src/jsonc.js` | JSON with comments |
| `clean-text` | `src/clean_text.js` | removing control characters from untrusted text |
| `guard-scanners` | `src/secrets.js`, `src/injection.js` | secret and prompt-injection detection, shared by agent-security and forge-guards; ui-check, jev-memory, agent-harness and squeeze use the redactor and research-kit the injection detector, each shipping the other file unused |
| `private-paths` | `src/private_paths.js` | real-path containment checks, shared by agent-security, ui-check, agent-peer, jev-memory and agent-harness |
| `pinned-fetch` | `src/pinned_fetch.js`, `src/private_address.js`; dev: their tests | the address-pinned fetch, shared by mail-audit and research-kit |
| `retrieval` | `src/retrieval.js`; dev: `test/retrieval.test.js` | BM25 and rank fusion, published by vector-search and research-kit, and by jev-memory and agent-harness through the ledger |
| `mathcore-stats` | `src/mathcore/stats.js`, `src/mathcore/sample.js` | published by decide, test-only in certify (`devUse`) |
| `mathcore-sequential` | `src/mathcore/sequential.js` | anytime-valid confidence sequences, published by decide and jev-memory |
| `minhash` | `src/minhash.js` | MinHash and Jaccard, shared by research-kit and the ledger |
| `util` | `src/util.js` | forgekit's micro-utilities and the user state folder, shared by code-atlas, jev-memory and agent-harness |
| `ledger` | `src/ledger.js` | the claim model, shared by jev-memory and agent-harness; use with `minhash`, `retrieval`, `guard-scanners` and `util` |
| `workspace-state` | `src/workspace_root.js`, `src/workspace_preference.js` | the workspace root and the private per-workspace file in the user state folder, shared by jev-memory and agent-harness |
| `skillgate` | `src/skillgate.js`, `src/scanners.js` | skill and MCP-config vetting, published by agent-security and jev-memory |
| `test-prng` | `test/_prng.js` | a seeded random generator for tests |
| `test-fixtures` | `test/_fixtures.js` | fake secret-format strings for tests (`devUse`: agent-security, jev-memory) |
| `test-setup` | `test/_setup.js` | the hermetic test boundary (empty `HOME`, scrubbed variables), preloaded by the child's `npm test` (`devUse`: jev-memory, agent-harness, squeeze) |

**Brand.** `src/brand.js` reads `brand.json` and `package.json` from the package root. A child
that includes it must declare `brand`, so its messages say `Certify` or `certify`, not `Forge`
or `forge`.

**Command line.** A child with `cli` is a package whose whole command line is its one command, or
its several commands when `cli.commands` is set. The build adds three things:

- `bin.js`, the executable, and `"bin": {"<bin>": "bin.js"}` in `package.json`, where `<bin>` is
  `cli.bin` or else `cli.command`. It handles `--help` and `-h` (before a `--`), `--version` as
  the first argument, and otherwise checks the flags against the registry entry and calls the
  handler, as forgekit's own dispatcher does. With several commands, the first argument picks the
  command. When a handler throws, `bin.js` prints the error's message and exits 1, not a stack
  trace.
- `src/commands.js`, a registry with the entry (or entries). forgekit's file of that name holds every
  command; the flag checker and the help renderer read whichever one is there. This is the only
  path where a child's file differs from forgekit's, and it is generated, not copied.
- `"solo": "<command>"` in `brand.json`, for a package with one command. `commandLine(name)` in
  `src/brand.js` returns `<cli> <name>` in forgekit and just `<cli>` in a package whose `solo` is
  that command, so the same source prints `forge mail-audit <domain>` here and
  `mail-audit <domain>` there. A renamed single command keeps `solo`, so `code-atlas` prints
  `code-atlas …` where forge prints `forge atlas …`. A package with several commands has no
  `solo`, so `commandLine("scan")` prints `agent-security scan`. Use `commandLine()` for a
  command's usage line, examples and error prefixes.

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

## Claude Code plugins

The Claude Code facts in this section were read on 2026-12-07 from four pages of
code.claude.com/docs/en/: "Create a marketplace" (`plugin-marketplaces`), the plugins reference
(`plugins-reference`), the marketplace reference (`marketplace-reference`) and the plugins
overview (`plugins`). Claude Code changes these rules. Re-check the pages before a first release.

### What ships

| Plugin | Kind | What it holds |
| --- | --- | --- |
| `humanize`, `agent-security`, `code-atlas`, `appstore-check`, `decide`, `ui-check`, `research-kit`, `note-vault`, `agent-peer`, `jev-memory`, `agent-harness`, `squeeze` | package plugin | The tool's own `skills/`, `agents/` and `hooks/` from its `children/<name>/` folder. A skill runs the tool as `node "${CLAUDE_PLUGIN_ROOT}/bin.js"`. |
| `forge-core` | plugin kind | Puts `forge` on `PATH` through a `bin/` executable that runs `npx --yes @codewithjuber/forgekit@2`, and runs the forge-cortex MCP server (`.mcp.json`). |
| `forge-security`, `forge-method`, `forge-research`, `forge-design`, `forge-agent-ops`, `forge-business`, `forge-crew` | theme plugin (plugin kind) | forgekit's skills and agents for one theme, copied from this repository. They call `forge`, so they set `"requires": "forge"` and need `forge-core` or an installed `forge`. |
| `forge-guards` | plugin kind | The hooks. |

A package plugin's name is its folder name, so the npm package `@codewithjuber/code-atlas` and the
plugin `code-atlas` share it. The plugin carries no `bin/`, because claude.ai and Cowork do not
install a plugin that has a top-level `bin/` directory (plugins reference, "Executables", read
2026-12-07). It runs `bin.js`, which is the same file the npm package ships. `plugin.bin: true`
turns the `bin/` shim on for a child that wants a bare command in Claude Code only; no child does.
`forge-core` has a `bin/`, so it works in Claude Code and is refused by claude.ai and Cowork.
Every theme plugin depends on `forge-core`, so they are Claude Code only too. `forge-guards`
does not: Claude Code puts a plugin's `bin/` on the Bash tool's `PATH`, not on the `PATH` of hook
processes, so the dependency would not help its one hook that runs `forge` (`cost-budget.sh`,
which then needs `forge` installed on the machine). Whether its hooks load on claude.ai and in
Cowork was not verified.
The package plugins (humanize, agent-security, code-atlas, appstore-check, decide, ui-check,
research-kit, note-vault, agent-peer, jev-memory, agent-harness, squeeze) have no `bin/` and no
dependency on it.

Install either the full `forgekit` plugin (ADR 0009) or `forge-core` plus the themes you want, not
both: the themes are slices of the same skills, agents and hooks.

### The marketplace

`children/marketplace.json` holds the settings of one marketplace, `forge-plugins`, which lists
every plugin child. `node scripts/children.mjs marketplace --out <dir>` writes it to
`<dir>/forge-plugins/`: `.claude-plugin/marketplace.json`, with one entry per plugin child, and a
README with the install commands. The folder is a repository of its own, like a child, and a
rebuild overwrites it. The file's keys:

| Key | Required | Meaning |
| --- | --- | --- |
| `name` | yes | The marketplace name, which users type after `@`. It is also the repository's name. Lower-case kebab; names Claude Code reserves are refused. |
| `description` | yes | What users see when they add the marketplace. |
| `owner` | yes | `{name, email?, url?}`. |
| `extra` | no | Plugins that are not children: `{name, source, description}`, where `source` is an object (`github`, `url`, `git-subdir` or `npm`). A relative path is refused because this build puts no plugin folder inside the marketplace. |
| `allowCrossMarketplaceDependenciesOn` | no | Marketplace names a plugin's `plugin.dependencies` may point into. |
| `$comment` | no | Free text, ignored. |

The build fails when an entry's name differs from its plugin's own `plugin.json` name, when a
plugin's dependency is not in the marketplace, or when the marketplace lists no plugin.

### How a user installs a plugin

Once the owner has made the repositories public (see below), a user runs, in a Claude Code
session:

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install code-atlas@forge-plugins
```

From a shell the same steps are `claude plugin marketplace add CodeWithJuber/forge-plugins` and
`claude plugin install code-atlas@forge-plugins`. The forms come from the "Create a marketplace"
page (`plugin-marketplaces`, read 2026-12-07); the `/plugin install` command opens the plugin's
details in the `/plugin` panel, where the user installs it. Nothing can be installed yet, because
the repositories do not exist.

### Plugin runbook

These steps come after the npm steps in [Releasing a child](#releasing-a-child-maintainer-runbook)
for a package plugin, and are the whole release for a plugin-only child.

1. Build the plugin child, from a clean checkout:
   `node scripts/children.mjs build <name> --out <dir> --version <x.y.z>`. The version goes into
   `.claude-plugin/plugin.json`. A plugin-only child has no package, so nothing is published to
   npm for it.
2. Run `node scripts/children.mjs check --isolated --out <dir2>`. It also builds the marketplace,
   and the generated `scripts/validate-plugin.mjs` checks each plugin's layout (frontmatter,
   `hooks/hooks.json`, `${CLAUDE_PLUGIN_ROOT}` paths, executable `bin/` files).
3. Create the repository `CodeWithJuber/<name>` and push the built tree. It stays private until
   the owner makes it public.
4. Build the marketplace: `node scripts/children.mjs marketplace --out <dir3>`; create
   `CodeWithJuber/forge-plugins` and push `<dir3>/forge-plugins/`.
5. Do the same for every later version: build, push the plugin tree, rebuild the marketplace and
   push it.

A private GitHub repository works as a marketplace for people who have access to it: the
"Create a marketplace" page says the repository can be private (read 2026-12-07). Plugins are not
published to npm and need no trusted publisher, so the pace cap does not count them.

Access to a private marketplace, from the "Host and maintain a marketplace" page (read
2026-12-07): Claude Code runs the user's own `git` with prompts turned off and has no token of
its own, so it uses whatever credential the machine already stores. On GitHub, `gh auth login`
followed by `gh auth setup-git` stores one. A `GITHUB_TOKEN` in the environment works only
through a credential helper that reads it, such as `gh`'s. Every plugin entry that points at a
private repository needs the same access, so while the plugin repositories are private, only
people who can read all of them can install from the marketplace. Making them public removes
that requirement.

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
- `node scripts/children.mjs marketplace --out <dir>`: write the `forge-plugins` marketplace to
  `<dir>/forge-plugins/`, from `children/marketplace.json` and the plugin children. It refuses
  an output directory inside the repository.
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

## Private children

A private repository pays for GitHub's runners, so a child that is not public yet sets
`"selfHosted": true`. Its templates are in `children/_template/self-hosted/`; the guard there is a
copy of the runner kit's `no-github-billing.sh`, updated by copying it again. The runner labelled
with the child's name has to be registered on the owner's server first.

**Before you make such a repository public**, remove `selfHosted` from its manifest, rebuild it and
push, then remove its runner. A self-hosted runner on a public repository lets a fork's pull request
run code on that server. Publishing to npm also needs this: trusted publishing and `--provenance`
work only on GitHub's runners from a public repository.

## What is not in a child

`children/` is not in the `files` list in forgekit's `package.json`, so the manifests, the
bundle file and the workflow templates do not ship in the forgekit tarball. The generator
`scripts/children.mjs` ships, but an installed copy has no manifests to build from. It is for
contributors and maintainers working in a checkout.

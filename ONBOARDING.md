# Get started with ForgeKit

Use the `forge` CLI to check a change in a Git repository, then share one useful fact with the next coding session. You need Node.js 20 or newer, npm and Git. The demo and the local checks below work without a model provider.

[Web quickstart](https://jubershaikh.com/forgekit/docs/quickstart/) · [Host setup and compatibility](docs/INTEGRATIONS.md) · [Command reference](docs/GUIDE.md)

## 1. Run the demo

```sh
npm install -g @codewithjuber/forgekit
forge --version
forge demo
```

The demo runs a test in a temporary Git repository. The output includes `green tree: PASS`, `broken tree: FAIL` and `fixed tree: PASS`. The middle run deliberately subtracts two numbers where the test expects their sum. The demo exits successfully when it observes all three results.

## 2. Configure a repository

Open a terminal at the root of your own Git checkout:

```sh
forge init --no-settings
git status --short
```

Read the `tools` and `emitted` lines. ForgeKit detects existing host files and falls back to Claude Code in a repository without host markers. It adds its rules inside a marked block in `AGENTS.md` and preserves the handwritten text outside that block. It also warms the code index for the first impact query.

To select specific hosts, for example Codex and Cursor, run:

```sh
forge init --tools codex,cursor --no-settings
forge doctor
```

This selection produces `.codex/config.toml` and `.cursor/mcp.json` alongside the shared project instructions. ForgeKit records the selection in `.forge/forge.config.json` for later `forge sync` runs. Review the changed files in Git before sharing them.

When Claude Code is selected, a plain `forge init` can merge hooks and permissions into the user-wide `~/.claude/settings.json`. The examples above skip that merge. `forge doctor` reports which parts of your setup are present and which need attention. Use the [installation details](docs/OVERVIEW.md#setup-details) for Claude’s user settings or the [integration matrix](docs/INTEGRATIONS.md) for project hooks, trust prompts and plugin setup.

## 3. Check a change

[![Configure the host, check the likely impact, make the edit and run verification. A failing test leads back to the edit and another verification run.](docs/diagrams/onboarding-loop.svg)](https://jubershaikh.com/forgekit/diagrams/onboarding-loop.html)

[Explore the onboarding workflow diagram](https://jubershaikh.com/forgekit/diagrams/onboarding-loop.html)

Pick a source file you plan to edit. In this example, `src/total.js` exports a function that its unit test imports. Substitute a real file and a task from your checkout:

```sh
forge impact src/total.js
forge substrate "Update total in src/total.js and run the unit test"
```

Read the likely dependents and any questions before editing. In the example the test appears as `test/total.test.js`. Impact analysis is a heuristic, so an empty result still calls for inspecting the change. After making the edit, run:

```sh
forge verify
```

A passing run names the suite it executed. A failed test returns a nonzero exit status. Review the failing suite, fix the change and run verification again. A repository without a detected test runner returns `NOT_CONFIGURED`. The [workflow guide](https://jubershaikh.com/forgekit/docs/workflow/) and [command reference](docs/GUIDE.md#command-reference) cover the checks in more detail.

## 4. Save a fact for the next session

Choose a fact you have checked in your own project. For an npm project with an existing `test` script:

```sh
forge remember "test command" "This project uses npm test."
forge sync
forge ledger stats
```

Open `AGENTS.md` to see the fact in the generated block. A newly stored fact appears as a claim in the project ledger. The ledger also records its evidence and confidence as new observations arrive. [Team memory and sharing](docs/OVERVIEW.md#team-memory)

## Optional setup

| Goal | Instructions |
| --- | --- |
| Choose another host, install a native plugin or register the MCP server | [Host-by-host instructions](docs/INTEGRATIONS.md) |
| Delegate an accepted task to the supervised harness | [First verifiable run](docs/HARNESS.md#a-first-verifiable-run) |
| Connect a local folder or a private service for cited evidence | [Source setup](docs/AGENT-EVIDENCE.md) |
| Change shared rules or add a skill | [Extension guide](docs/GUIDE.md#extending-forge) |

## Forge principles

These principles guide changes to the CLI and its integrations.

### 1. Guard over prose

Rules the model can drift from live in prose; rules it must **never** break live in
**guards** (deterministic shell hooks). A guard can't be forgotten after context
compaction. Move every enforceable invariant out of `CLAUDE.md` and into a guard; keep
the prose thin.

### 2. One source, many emitters

Author rules **once** (`source/rules.json`); a deterministic compiler (`forge sync`)
emits each tool's native format with a content-hash header, so drift is detectable and
re-running is a no-op. No rule is ever written twice.

### 3. Precompute, then serve

Answer "where is X / does X exist" from a **prebuilt artifact** (`.forge/atlas.json`),
not a live scan. Resolve the expensive part once; serve a few-hundred-token slice
instead of reading five files. The artifact is portable — any tool reads it, no MCP
required.

### 4. The Lean Path

The smallest change that works, chosen _after_ understanding the problem: need it at
all? → already here? → stdlib/native/existing dep? → one small change → root not
symptom. Deletion over addition. Boring over clever. (See the `lean` tool.)

### 5. Reuse over rebuild — thin layers over proven primitives

"Our own" never means "reimplement a mature tool." The smallest surface that delivers
the capability: `lean` is one rule file, not a plugin engine.

### 6. Verify, don't assert

Nothing is "done" without a check you can run — a test, a build exit code, a screenshot.
Show the command and its output. Fix root causes; never suppress an error to make a
check pass.

### 7. Re-entrancy safety

No guard may loop. Every guard is idempotent, holds an atomic lock while it runs, and
the one guard that calls a model (`session-learner`) is opt-in, gated, and single-shot.
The class of bug that once burned 1.67B tokens in five hours cannot originate here.

### 8. Name the ceiling

Every deliberate simplification states its limit and upgrade path, in code and in docs.
Forge would rather ship an honest subset with a clear boundary than a vague claim — see
[the honest limits](docs/GUIDE.md#honest-limits).

---

## Extend it

- **Add a rule** → add a section to the `rules` array in your project’s `.forge/forge.config.json`, then run `forge sync`. Changes to the default rules for all installations belong in ForgeKit’s `source/rules.json`.
- **Add a tool (skill)** → `global/tools/<name>/SKILL.md` with `name` + `description` frontmatter.
- **Add a guard** → `global/guards/<name>.sh` (source `_guardlib.sh` for fields + the lock), then wire it in `global/settings.template.json` and `hooks/hooks.json` as `node …/guards/run.mjs …/guards/<name>.sh [mode]` — through the portable launcher (bash is not on `PATH` on Windows), never a bare `bash`.
- **Rebrand** → edit `brand.json` (+ `package.json` bin, `.claude-plugin/plugin.json` name).

Every command with worked examples and the full extension guide live in
[docs/GUIDE.md](docs/GUIDE.md); the architecture, pain-point evidence, and cross-tool
matrix live in [ARCHITECTURE.md](ARCHITECTURE.md).

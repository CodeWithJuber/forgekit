# ForgeKit: the safety and verification layer for AI coding agents

[![CI](https://github.com/CodeWithJuber/forgekit/actions/workflows/ci.yml/badge.svg)](https://github.com/CodeWithJuber/forgekit/actions/workflows/ci.yml)
[![CodeQL](https://github.com/CodeWithJuber/forgekit/actions/workflows/codeql.yml/badge.svg)](https://github.com/CodeWithJuber/forgekit/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/CodeWithJuber/forgekit/badge)](https://scorecard.dev/viewer/?uri=github.com/CodeWithJuber/forgekit)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node: >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](./package.json)
[![runtime deps: 0](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)](./package.json)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
    <img alt="Forgekit adds evidence-grounded memory, impact analysis, and guardrails to AI coding tools" src="docs/assets/hero-light.svg" width="100%">
  </picture>
</p>

ForgeKit works around the coding agents you already use: Claude Code, Codex, Cursor, Gemini CLI,
Copilot, Kimi Code, OpenCode, Zed and more. It stops an invented package or a leaked secret before it
lands, keeps what your team learns in the repository so every agent sees it, and runs your real
tests before anyone calls a change done. One Node CLI, zero runtime dependencies, plain files in
git, MIT licensed.

## 60-second quickstart

See it work first. The demo makes its own throwaway project, so it changes nothing of yours:

```bash
npm install -g @codewithjuber/forgekit
forge demo     # a test passes, a one-line change breaks it, forge verify catches it, the fix passes
```

Then turn it on in your repository:

```bash
forge init             # set up the agents this repo uses, from one shared rulebook
forge doctor           # check hooks, providers and MCP wiring (--fix repairs)
forge impact <symbol>  # which files will this edit probably touch?
forge verify           # run the tests on this exact tree: PASS, FAIL or INCOMPLETE
```

On Claude Code you can install the plugin instead:
`/plugin install forgekit --marketplace CodeWithJuber/forgekit`. Every install path, and what
`forge init` changes on your machine, is in [Setup details](docs/OVERVIEW.md#setup-details).

## What it catches

- **A package that does not exist.** Agents invent dependency names, and attackers register
  them (slopsquatting). The dep-gate hook checks install commands and manifest edits in nine
  ecosystems and blocks a name that is not on its registry or that OSV lists as malicious.
  `forge vet <name>` runs the same check by hand.
- **A secret in a commit.** `forge precommit` refuses a staged change with a credential-shaped
  value, and a redaction hook scrubs secrets from tool output.
- **An MCP server that quietly changes its tools.** `forge sources probe <id>` pins a SHA-256
  digest of a server's tool list and fails when the surface changes, a direct check against
  tool poisoning and rug-pull updates.
- **"Done" with no passing tests.** `forge verify` runs the suites your repository already has
  and binds the verdict to the exact tree it ran on. On Claude Code a completion gate stops a
  session that moved code without test evidence.
- **The bug the agent fixed last month and brought back.** `forge remember` and the ledger keep
  lessons in the repository, with references to their evidence, and teammates get them by
  pulling.
- **A team of agents that costs more than it is worth.** `forge team ladder` grades a team
  against independent agents spending the same tokens. It has to beat one agent, then a
  majority vote, then best-of-n. Team plans give each agent different facts to forward to the
  lead, because a team of agents that know the same things is not smarter.
- **The same failure, again, next week.** `forge guides` turns a failure into a scoped rule.
  A round admits a candidate playbook only when GUARD's gate (Google Cloud, arXiv 2611.23476)
  shows its gain on a buffer of tasks outweighs its regressions. Mastered rules are pinned so
  automation cannot rewrite them, and admitted rules reach `AGENTS.md` on `forge sync`.
  `forge harness stats` adds trip wires that fire when cost, tokens, tool calls, repairs,
  denials, JSON repairs or failures drift from their baseline.
- **A trend brief built on a viral rumor.** `forge research recent "<topic>"` counts only dated
  reports and collapses copies of one origin into a single provenance chain. Support is
  noisy-OR corroboration over independent chains, with reliability earned from recorded
  outcomes, and popularity is never counted as evidence. Contested, superseded and unverified
  stories are labelled as such.
- **An agent that grades its own app and always passes.** `forge sprint` runs a three-agent
  harness. A planner writes the spec, a generator builds one sprint against a contract the
  evaluator agreed, and the evaluator tests the running app. The gate refuses a grade from
  anyone but the evaluator, or for code that changed since the hand-off. Any score under the
  bar fails the sprint, and time and spend are tracked against a budget.
- **Build and test logs that fill the context window.** `forge squeeze -- <command>` keeps every
  error, failing test and summary, and folds the progress bars, repeats and passing tests.
  On its fixtures that saves 81–99% of tokens, and the command's exit status passes through.
- **A scrape that can't say where a claim came from.** `forge crawl <url> --goal "<terms>"`
  obeys robots.txt and Crawl-delay, and fetches the links that best match the goal first. It
  keeps each page's main content by text density and stamps every page with its final URL and
  the SHA-256 of the bytes. Instruction-like text is flagged, and a public crawl never touches
  a private address.
- **An agent config nobody reviewed.** `forge scan --config` audits the settings your agents
  already run with: a `Bash(*)` allow, bypass mode, a hook that pipes a download into a shell,
  an unpinned `npx -y` MCP server, a literal token in `env`. Each finding points at the exact
  entry and names the fix, and it exits 2 when one is critical.
- **"What did the agents actually do this month?"** `forge recap` counts it from the records
  on disk: spend and sessions, commits, verify verdicts, harness runs and trip wires, sprint
  grades, lessons and earned guides. Each number is set against the month before, or shown as
  `n/a` when there is no record, never a guess.
- **A prompt cache that quietly stops working.** `forge cache` reads Claude Code's logs and
  reports the cache hit ratio and what it saved. It shows every turn that re-wrote the cache,
  with the cause: compaction, model switch, TTL expiry, or a changed prefix. `forge cache prefix`
  checks that the instruction files sync writes keep a byte-stable prefix.
- **Skills that cost tokens on every turn.** `forge skill-audit` measures what each skill costs
  to carry: its description on every turn, its body on each trigger. It names the sections an
  oversized body should move to `references/`, and the paragraphs repeated across skills. It
  also flags descriptions too vague to route on, each with an estimated saving.
- **The same memory paid for every session, relevant or not.** `forge memory` puts a decision
  in each memory layer: what enters the context window, which past session is replayed, whether
  a fact is worth storing, which repeated verified work becomes a skill, and what is archived.
  Each is asked of Jev (TypeSafe System One) with a probability; without a key the existing
  rule decides, unchanged. `forge memory admit "<task>"` measures full memory against what was
  admitted.
- **The rename that broke files nobody opened.** `forge impact <symbol>` lists the files an edit
  will probably touch, including coupled ones you did not name. It is a heuristic, so an empty
  answer means "unknown", not "safe".

These checks run as hooks, not as text in a prompt, so they still apply after a context
compaction. `forge hooks on` writes the same wiring into the repository for Claude Code, Codex,
Gemini CLI, Cursor and Copilot, so a teammate's agent and CI run them too.

ForgeKit does not ask you to replace the rest of your setup. Keep your workflow skills, your
code-intelligence server and your task tracker: the checks above run on the agent's own tool
calls and commits, whichever of those you use.

## See it in action

![A project test fails while importing a missing module and forge verify reports the failure](.github/assets/forgekit-verify.gif)

A missing module breaks the project's npm test. `forge verify` runs that test and reports a failed verdict.

![forge precommit detects a credential-shaped value in a staged change](.github/assets/forgekit-precommit.gif)

`forge precommit` checks the staged diff and refuses the synthetic credential.

![A fact saved with forge recall add appears in a subsequent forge recall list](.github/assets/forgekit-memory.gif)

`forge recall add` saves a fact. A separate invocation of `forge recall list` retrieves it.

## Start here: eight commands

These are what `forge --help` shows first. The other commands are still there:
`forge --help --all` lists every one, and [the full table](#all-commands) is below.

<!-- forge:render:start-here:begin (generated by `forge docs render` — do not edit) -->
| Command           | What it does                                                      |
| ----------------- | ----------------------------------------------------------------- |
| `forge init`      | set up ForgeKit for the coding agents this repo uses              |
| `forge doctor`    | check that hooks, providers and MCP wiring work (--fix repairs)   |
| `forge sync`      | rewrite every agent's config after you edit the shared rules      |
| `forge remember`  | save a fact for every agent (run sync to deliver it)              |
| `forge impact`    | list the files an edit to a symbol will probably touch            |
| `forge verify`    | run the repo's tests and report PASS, FAIL or INCOMPLETE          |
| `forge precommit` | stop a commit that leaks a secret or changes code without docs    |
| `forge vet`       | check a package is real and not known malicious before installing |
<!-- forge:render:start-here:end -->

## Works with

| Tool | Native config | MCP server entry | Automatic hooks |
|---|---|---|---|
| Claude Code | ✅ | ✅ | Plugin or project hooks |
| Local Codex | ✅ | ✅ | Trusted plugin or project hooks |
| Cursor, Gemini CLI, Copilot | ✅ | ✅ | Project hooks |
| Zed, Continue | ✅ | ✅ | — |
| Windsurf / Devin | ✅ | — | Devin can use trusted Claude project hooks |
| Kimi Code | ✅ | Project MCP | Native user plugin |
| OpenCode | ✅ | Project MCP | Generated JavaScript plugin |
| Aider | ✅ | — | — |
| OpenClaw | ✅ | Operator registration or bundle | — |
| Hermes Agent | ✅ | Profile registration (`hermes mcp add`) | — |
| Pi | ✅ | Project MCP (after project trust) | — |
| Roo Code, VS Code | — | ✅ | — |

Claude Code has the deepest real-world testing. What each integration does, and how it is
tested, is in [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md).

## How it works

ForgeKit checks a task before the agent acts, lets the agent work, and records evidence from
tests, CI or a person afterwards. Only those independent checks raise a lesson's confidence,
so a wrong lesson fades instead of hardening into a rule.

[![How forgekit fits around a coding agent: a task goes through the pre-action substrate; missing information sends it back to clarify first, enough information lets the agent act, and the outcome is recorded in memory that feeds the next check](docs/diagrams/core-loop.svg)](https://jubershaikh.com/forgekit/diagrams/core-loop.html)

<sub>[Open the interactive diagram](https://jubershaikh.com/forgekit/diagrams/core-loop.html): pan, zoom, search, and trace any node.</sub>

Every agent also gets a short working method in `AGENTS.md`: check the goal and the means, act
on evidence, change one thing at a time, prove the result, fix without breaking anyone. Longer
protocols for debugging, research, building and security fixes ship as skills, and the prompt
hook names the right one for the task. [The working method](docs/GUIDE.md#the-working-method--how-any-agent-works-through-a-problem)

For a task that needs approval gates, spending limits and a signed verification result, use
the [supervised harness](docs/HARNESS.md).

## Measured, with limits

Every number comes from `npm run bench` on this repository and is recorded with its
environment in [reports/benchmarks.md](reports/benchmarks.md).

- **A full pre-action gate in 851 ms** on a warm graph with no model call (one repository, a
  4-core Linux VM).
- **Blast radius in 1.68 ms** for a warm impact query. On six hand-labelled cases recall is
  1.00 and precision 0.17.
- **20.2% more cost than always-premium**. The white paper's 62.1% routing saving did not hold
  on 80 held-out tasks, so the project publishes it as refuted.

Refutations, boundaries and the research prototypes are in [docs/EVIDENCE.md](docs/EVIDENCE.md).

## Honest limits

- **Beta.** Releases follow Semantic Versioning, and support is best effort with no SLA. What is
  stable today, the deprecation policy and the criteria for dropping the label are in
  [docs/STABILITY.md](docs/STABILITY.md).
- **Impact is heuristic.** A regex-derived code graph, not a sound call graph: it can miss
  files and over-warn. On this repository it named 40% of the test files that broke when a
  function broke; `forge impact --record` adds the tests that actually run the code, which named
  all of them, but only for code some test runs.
- **Guardrails are defence in depth, not a sandbox.** Commands are normalized the way the shell
  reads them (quotes, variables, substitutions, inline programs) before they are judged. It is
  static analysis: a program the guard cannot evaluate can still get past it.
- **Memory is external state.** Facts live in files and are retrieved into context; no model is
  retrained. A policy a program can test can instead be compiled into a commit check
  (`forge know --enforce`), which holds whether or not a model read it.

The full list is in [docs/OVERVIEW.md](docs/OVERVIEW.md#honest-limits).

## Teams

The ledger merges over plain git: `forge ledger sync` keeps it under `refs/forge/ledger`, and two
teammates' copies converge whoever syncs first. `forge cloud` and `forge relay` sync encrypted
workspace evidence through a receiver you run, which stores only ciphertext.
[Team memory](docs/OVERVIEW.md#team-memory)

## All commands

<details>
<summary>Every command, grouped as in <code>forge --help --all</code></summary>

<!-- forge:render:commands-table:begin (generated by `forge docs render` — do not edit) -->
| Group                   | Command                | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Core**                | `forge init`           | scaffold this repo's config — emits the tools it uses (detected hosts, or --tools) from one shared source                                                                                                                                                                                                                                                                                                                                                                                                                                             |
|                         | `forge sync`           | recompile the canonical source into each tool's native config files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
|                         | `forge doctor`         | health-check installed tools, guards, MCP auth, and config drift                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
|                         | `forge tools`          | primary-tool config — gitignore secondary-tool artifacts (.cursor/.gemini/…) for tools this repo doesn't use (`forge tools <name>` sets it, `--reset` clears)                                                                                                                                                                                                                                                                                                                                                                                         |
|                         | `forge catalog`        | Start Here — list every tool, crew, and guard with a one-line why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
|                         | `forge docs`           | docs↔code drift — check (registry reconcile) / render (regenerate machine-owned tables + diagrams) / sync (diff-driven stale-docs sweep) / impact (reusable doc-reference graph: which docs mention what THIS diff changed)                                                                                                                                                                                                                                                                                                                           |
|                         | `forge update`         | self-update — `--check` reports if a newer version is available, bare applies it, `--to <version>` pins/downgrades                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge config`         | provider setup — show / switch / add providers, set default model                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
|                         | `forge dash`           | open a local project dashboard to inspect runs, check agent setup and review project memory                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
|                         | `forge report`         | emit a static, self-contained HTML snapshot of .forge/ — opens offline, no server, no script                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                         | `forge recap`          | a month of agent work counted from records on disk — spend, sessions, commits, verify verdicts, harness runs and trip wires, sprint grades, lessons, ledger claims, guides — each vs the window before (n/a when that window has no record); empty sources left out and listed; writes nothing but --out                                                                                                                                                                                                                                              |
| **Substrate**           | `forge substrate`      | one pre-action gate: assumptions, route, impact, scope, memory, verify                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge preflight`      | assumption check — what a task names that the repo doesn't define                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
|                         | `forge evidence`       | find existing code, cached source excerpts and public research candidates before editing or debugging                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge team`           | plan independent read-only agents for complex work and optionally run them with a shared budget                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
|                         | `forge develop`        | assemble a development plan, search prior solutions, assess security and select verification for the current change                                                                                                                                                                                                                                                                                                                                                                                                                                   |
|                         | `forge sources`        | sync scoped project sources privately and search, route live reads or aggregate local tables                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                         | `forge impact`         | hazard-aware blast radius — SCC-aware propagation + data-driven threshold from PageRank centrality and ledger incident history                                                                                                                                                                                                                                                                                                                                                                                                                        |
|                         | `forge scope`          | decompose files into independent clusters (+ coupled files you didn't name)                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
|                         | `forge context`        | budgeted context assembly + completeness gate — what an edit NEEDS known, delivered or owed                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
|                         | `forge route`          | recommend the cheapest capable model for a task (+ gateway config); `route universal`: any provider's models, lowest expected cost for the success asked for, learned from outcomes                                                                                                                                                                                                                                                                                                                                                                   |
|                         | `forge orchestration`  | agent-orchestration rule pack (no polling, parallel cap, CI for heavy checks, fresh sub-agents, model routing, risk review, isolated envs, lean lead), the working-method pack (goal and means, evidence first, isolate, proof of done, fix without breaking) and the unattended routing policy — list, switch rules on/off, set routing mode/gates, per repo or --global                                                                                                                                                                             |
|                         | `forge harness`        | run host-neutral supervised tasks with policy, budgets, verification and replayable evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                         | `forge sprint`         | three-agent app harness — a planner writes the spec, a generator builds one sprint against a contract the evaluator agreed, the evaluator grades the running app against hard thresholds; the gate refuses self-grading and tracks time and spend against a budget                                                                                                                                                                                                                                                                                    |
|                         | `forge guides`         | earned guides — a failure proposes a scoped rule; a GUARD round admits the best candidate only when its gain on the gated buffer outweighs its regressions; mastered rules are pinned and only ratchet forward; admitted rules reach AGENTS.md on `forge sync`                                                                                                                                                                                                                                                                                        |
|                         | `forge research`       | what happened on a topic recently, weighed by evidence: dated reports only, copies collapsed into independent provenance chains, support by noisy-OR corroboration, reliability earned from recorded outcomes, popularity never counted as evidence, contested and superseded stories shown as such                                                                                                                                                                                                                                                   |
|                         | `forge crawl`          | polite best-first crawler — robots.txt groups and longest-match rules, per-host Crawl-delay, a BM25 frontier toward --goal, main content by text density as Markdown, SimHash near-duplicates, and per-page provenance (status, final URL, SHA-256 of the bytes); a public crawl never requests a private or loopback address; page text is labelled untrusted and instruction-like spans are flagged                                                                                                                                                 |
|                         | `forge squeeze`        | compress a command's output for an agent — a filter per command (git, gh, cargo, jest/vitest, pytest, go, tsc, eslint, ruff/mypy, docker, kubectl, terraform, package installs, ls/find/grep, curl, psql, aws …) before the generic rules (ANSI and progress stripped, repeats folded, errors and failing tests kept, JSON pruned); kept only when it cuts 20%, never longer than the raw output, the full output recallable (secrets redacted), savings logged; the exit status passes through                                                       |
|                         | `forge advisor`        | Claude Code's advisor tool — a stronger second model consulted at decision points: set the advisor per repo (emitted into .claude/settings.json by sync, with an Advisor rule section in AGENTS.md) or --global, check a main/advisor pairing before Claude Code refuses it, list accepted pairings, or make one live API call with the pair (test)                                                                                                                                                                                                   |
|                         | `forge verify`         | independent verification gate — tests + hallucinated-symbol + provenance (--deep: multi-lens consensus)                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge demo`           | scripted scenario — a throwaway repo goes green → broken → green while forge verify watches (the README hero, runnable)                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge precommit`      | commit-level gate — staged code w/o docs + secret scan (FORGE_COMMIT_GATE=block|warn|0)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge test-select`    | smart test selection — the tier contract as a command: which tests this change owes (selection only, never runs them)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge ship`           | from a working tree to a green pull request: gate, commit, push, open the PR, review it, watch CI and fix failures — resumable                                                                                                                                                                                                                                                                                                                                                                                                                        |
|                         | `forge imagine`        | consequence simulation — predicted breaks and the smallest test suite for a task, optionally run in an isolated checkout                                                                                                                                                                                                                                                                                                                                                                                                                              |
|                         | `forge lean`           | scope-minimality check — measure the working diff's footprint against what the task asked for                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
|                         | `forge anchor`         | goal-drift check — are your actual (git) changes still on the stated goal? set/show/clear keep the goal across sessions                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge diagnose`       | doom-loop check — record a failure; the same signature three times mints a diagnosis and an escalation                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge collide`        | parallel-session conflict radar — who else recently touched the files (or their import neighbors) you are editing                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Memory**              | `forge hikmah`         | bind a local Hikmah kernel ledger and recall its verified public lessons                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
|                         | `forge cortex`         | self-correcting project memory — status / why <symbol>                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge memory`         | Jev agent memory — the decision in each memory layer (working, episodic, semantic, procedural, forgetting) asked of Jev with a probability and reconciled with the rubric: status, measured token savings, dry runs                                                                                                                                                                                                                                                                                                                                   |
|                         | `forge recall`         | manage cross-session memory (list / add / consolidate)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge remember`       | add a durable fact to this repo's portable memory (forge brain)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
|                         | `forge brain`          | show / rebuild the portable project memory index                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
|                         | `forge ledger`         | evidence-referenced memory — stats / verify / show / blame / query [--hybrid] / compact / at / diff / root / ratify / retract / merge / sync / import                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge claim`          | claim interop — export the ledger's claims as open JSON any tool can read (step 1 toward claims as a standard)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
|                         | `forge handoff`        | bounded session snapshot — rewrite .forge/state.md, re-injected each session start                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge decide`         | append-only decision log — D-#### ADR-lite entries in .forge/decisions.md                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
|                         | `forge know`           | route any fact to its storage home (decision / ledger / recall / …) — total, never dropped; a checkable policy can be compiled into a commit check                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge deja`           | anti-repetition — have you done this task before? ranks prior solved and verified sessions from the ledger                                                                                                                                                                                                                                                                                                                                                                                                                                            |
|                         | `forge reuse`          | proof-carrying code cache — query a spec for verified code, mint code with its evidence, or show stats                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Quality**             | `forge scan`           | vet a skill/MCP for injection/RCE/exfil before install (skill-gate), or audit the agent's own config with --config                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge vet`            | vet a package before install (dep-gate) — is the name on its registry, is it listed malicious, how new and thin is it                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge skill-audit`    | what each skill costs to carry: description tokens on every turn, body tokens per trigger, reference tokens on demand; flags vague or oversized descriptions, bodies over budget (naming the sections to move to references/), paragraphs repeated or shared across skills, boilerplate and look-alike descriptions, each with an estimated saving; also the instruction files each host loads every session (CLAUDE.md and its @imports, unscoped rules, AGENTS.md, GEMINI.md, Copilot, always-apply Cursor rules); advisory, never rewrites a skill |
|                         | `forge spec`           | spec-as-contract — init (OpenSpec) / lock / check drift                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge harden`         | wire security controls — pre-commit gate (gitleaks + commit gate) + sandbox settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
|                         | `forge radar`          | dependency-currency rings — staleness/major-lag/advisories from live registry evidence, cached 24h                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge hooks`          | run the guards by themselves in every agent — project-level hook files for Claude Code, Codex, Gemini CLI, Cursor, Copilot and OpenCode (cloud agents and CI included)                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge uicheck`        | deterministic UI checks — contrast <fg> <bg> · fingerprint <file...> · design <file...> · visual <file-or-url> · interact <file-or-url> · scroll <file-or-url>                                                                                                                                                                                                                                                                                                                                                                                        |
|                         | `forge rank`           | load-bearing code — PageRank centrality × past-incident history, circular-dependency clusters, chokepoint files                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Config**              | `forge prompts`        | choose a workspace development profile or show a portable prompt and specialist role                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
|                         | `forge discover`       | find task-fit skills, plugins, tools and hooks; configure global/workspace Jev advice                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge brand`          | print the active brand token map                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
|                         | `forge atlas`          | build / query the code-graph (where-is-Y, has-symbol)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|                         | `forge stack`          | detect this repo's real stack (languages, frameworks, test commands) from its manifests                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|                         | `forge integrations`   | choose project integrations, register custom packages and connect hosted or self-managed MCP endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                |
|                         | `forge cost`           | real per-day spend via ccusage + measured stage factors (--stages)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge cache`          | prompt-cache efficiency from this project's Claude Code logs — hit ratio, $ paid vs uncached, prefill/decode shares, cache-busting turns with their cause — and `prefix`: a stable-prefix check of the instruction files sync writes                                                                                                                                                                                                                                                                                                                  |
|                         | `forge budget`         | cost governance — per-day and per-task spend budgets, alert threshold, and an opt-in circuit breaker the cost guard enforces                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                         | `forge models`         | each tier's model family resolved to a concrete model — newest in the provider's live catalog (else the shipped snapshot), with its price and where both came from                                                                                                                                                                                                                                                                                                                                                                                    |
|                         | `forge taste`          | pin one visual direction for this repo's UI work by writing a managed DESIGN.md (no style = list them)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Sync**                | `forge cloud`          | synchronize an enrolled workspace with its private dashboard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                         | `forge relay`          | synchronize encrypted workspace evidence through a private relay that stores only ciphertext                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Labs (experimental)** | `forge codemode`       | Claude Code's experimental Code Mode (one script, many tool calls): check whether it would start here and switch it on or off in ~/.claude/settings.json                                                                                                                                                                                                                                                                                                                                                                                              |
|                         | `forge sheet`          | export a forgekit dataset (months, sessions, spend, verify, ledger, decisions) as CSV or TSV for Claude Sheets, Google Sheets or Excel, with formula-looking text cells neutralized                                                                                                                                                                                                                                                                                                                                                                   |
|                         | `forge data`           | saved, named views over forgekit's datasets (count, sum or average per group over a recent window), computed live in the CLI and in forge dash; certify a view to mark it approved, and any later change to it drops the badge                                                                                                                                                                                                                                                                                                                        |
|                         | `forge board`          | turn the impact graph of a symbol or file, or the decision log, into a board: JSON Canvas 1.0 (.forge/board-*.canvas, opens in Obsidian and other canvas tools) or a Mermaid flowchart to paste into Claude                                                                                                                                                                                                                                                                                                                                           |
|                         | `forge meeting`        | bring a meeting's decisions and action items into the ledger: read a .vtt, .srt, .md or .txt transcript or notes file (e.g. a Claude Meetings export) and record each item as an unratified claim citing its file, line and speaker                                                                                                                                                                                                                                                                                                                   |
|                         | `forge humanize`       | measure a draft against the humanizer method — decoration, idle sentences, claim backing, reader fit and distance from the author's own voice — audit its claims against a facts file, store an author's voice profile, run a rewrite loop where a language model only proposes edits and code accepts the ones that keep every backed claim and add none, and gate a rewrite on four checks (facts kept, no taboo phrase, readable rhythm, limited drift) with presets and a project taboo list that grows                                           |
|                         | `forge batch`          | parallel builds in six moves: map a repo-wide change and split it into units with exclusive file ownership, approve the plan, give each unit its own git worktree and branch (with .worktreeinclude files, a port and setup), brief or run a worker per unit, check each unit, then merge them in a throwaway worktree and run the combined checks; never merges into your branch or pushes                                                                                                                                                           |
|                         | `forge loop`           | a two-model agent loop: a smart model plans the task and checks each step, a fast model does each step; on the Gemini Enterprise Agent Platform it is Google's Neon-plans, Hydrogen-works pattern chained by previous_interaction_id, elsewhere forgekit's own providers (Claude, OpenAI, Gemini API); text in, text out, it runs no tool or command                                                                                                                                                                                                  |
|                         | `forge appstore`       | pre-submission checks for the App Store and Google Play: purpose strings, the privacy manifest and required-reason APIs (ITMS-91053), tracking, account deletion, login options, Play's target API level and restricted permissions, cleartext and debuggable builds; each finding cites Apple's or Google's own page; reads files only, and a clean scan is not an approval                                                                                                                                                                          |
|                         | `forge sdlc`           | the AI-native SDLC artifact chain from Anthropic's playbook: start a change as intent/<date>-<slug>/intent.md, hold intent.md, spec.md and plan.md to their required parts, read each change's stage and stage times from git, and run a deterministic control band (rolling mean and σ, Western Electric rules, tiers from bands.json) that writes a breach as the next intent.md; it never calls a model or acts                                                                                                                                    |
|                         | `forge aios`           | the final checks of an AI operating-system guide (from the ai-os-designer skill), run by code: the nine sections, three to five agent blueprints each with purpose, system prompt, responsibilities, inputs, outputs, tools, success criteria and guardrails, every agent in the workflow, a named human approval point, a 7-day plan covering every day, and no placeholder text                                                                                                                                                                     |
|                         | `forge vault`          | the mechanical side of a self-organising second brain in a folder of markdown notes (inbox, notes, people, projects, sources, daily, index.md): set it up, run the monthly clean-up as checks (broken links, missing parts, notes with fewer than 2 links, orphans, duplicates, an index over 200 lines), find the notes that answer a question with quotes and paths, resurface an old note that fits current work, and gather the daily or weekly digest; local and offline                                                                         |
|                         | `forge standup`        | every local coding-agent session on one board: Claude Code, Codex and Mistral Vibe, with who is working, who waits for you, who is blocked or stalled, each session's sub-agents, and the sessions of past days; it reads the agents' own session files (head and tail only), sends nothing and spends no tokens; statuses are inferred and say why                                                                                                                                                                                                   |
|                         | `forge brief`          | the anatomy of a strong prompt for a deliverable: write the eight-part brief to fill (task and what success means, context files to read first, a reference with its patterns as Always/Never rules, a success brief, rules, ask before executing, the three rules that matter most and a plan of at most five steps, alignment before work), and check a filled brief in code                                                                                                                                                                        |
|                         | `forge gantt`          | a JSON plan to an interactive Gantt chart: the schedule computed in code (working days with holidays, dependencies, the critical path by CPM with each task's slack), written as one self-contained HTML page with no network where bars drag to move and resize, arrow keys move them, successors reschedule, and the edited plan exports as JSON; also from a forge batch plan or the intent/ changes                                                                                                                                               |
|                         | `forge discover-audit` | can search engines and AI answer engines find, read and cite a site: robots.txt per crawler by its vendor-documented token (search, AI search, training, user fetches), the sitemap, llms.txt (a proposal), titles, descriptions, canonicals, noindex and Open Graph, structured data (Organization/LocalBusiness, Article with author and dates, FAQPage), name/address/phone consistency and answer-ready content, each finding with its source; plus a dated log of where the brand appeared per surface, with a weekly trend                      |
|                         | `forge peer`           | ask a teammate's agent a question, with a person approving every message that leaves: X25519 + HKDF + AES-256-GCM sealing per recipient, an Ed25519 signature on every envelope, replay protection, and a safety number to compare by voice; envelopes travel through a shared folder or a small mailbox server that stores ciphertext only; approve refuses without an interactive terminal, and received text is shown as data, not instructions                                                                                                    |
|                         | `forge release-check`  | what a build or publish folder would hand to everyone who downloads it: source maps that carry the original source (sourcesContent, also inlined), sourceMappingURL lines, environment files, private keys and key stores, registry tokens, debug symbols, a .git folder, and credential-shaped strings; read-only and offline, it reports paths and counts and never prints a secret                                                                                                                                                                 |
<!-- forge:render:commands-table:end -->

</details>

## Learn more

| Document | Contents |
| --- | --- |
| [docs/OVERVIEW.md](docs/OVERVIEW.md) | Status notes, setup, orchestration, advisor pairing, team memory, retrieval, MCP tools and every limit |
| [docs/GUIDE.md](docs/GUIDE.md) | Every command with worked examples and output |
| [docs/EVIDENCE.md](docs/EVIDENCE.md) | Measurements, refutations, structural comparison and the research prototypes |
| [docs/HARNESS.md](docs/HARNESS.md) | Supervised tasks, model routes, verification and approvals |
| [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md) | Per-tool behaviour and how each is tested |
| [docs/CLI-CONTRACTS.md](docs/CLI-CONTRACTS.md) | Commands with strict flags and versioned JSON output |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Runtime layers, emitters, state and design decisions |
| [CHANGELOG.md](CHANGELOG.md) | Changes by release |

## Community and support

- **Found a gap or a wrong answer?** [Open an issue](https://github.com/CodeWithJuber/forgekit/issues). The project's rule is that a number is an assumption until it is measured.
- **Get help:** [SUPPORT.md](./SUPPORT.md) and [Discussions](https://github.com/CodeWithJuber/forgekit/discussions)
- **Contribute:** [CONTRIBUTING.md](./CONTRIBUTING.md) and [Code of Conduct](./CODE_OF_CONDUCT.md)
- **Direction:** [ROADMAP.md](./ROADMAP.md) and [GOVERNANCE.md](./GOVERNANCE.md)
- **Security:** [SECURITY.md](./SECURITY.md) for private vulnerability reporting
- **Accessibility:** [ACCESSIBILITY.md](./ACCESSIBILITY.md)

---

MIT licensed. Built by [CodeWithJuber](https://github.com/CodeWithJuber).

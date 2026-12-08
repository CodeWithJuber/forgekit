# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project adheres
to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.7.0] - 2026-12-08

### Added

- **`squeeze` is built as a package, not published:** `@codewithjuber/squeeze` is forge's
  `squeeze` as `squeeze [run]|recall|gain|rewrite|discover`, with the generic rules, the
  per-command filters, the rewrite decision and the recall store and savings ledger as a library.
  It is a Claude Code plugin with one skill that tells the agent when to run a command through
  `squeeze -- <command>`. The agent hook (`FORGE_SQUEEZE_HOOK`) stays in forgekit. In the package,
  `squeeze discover` ends with "Run them as `squeeze -- <command>`" instead of the hook hint, and
  the state folder is `.squeeze/squeeze/`.

### Changed

- **The squeeze hook has its own module.** `hookRewrite` and `claudeRewriteReply` (and
  `squeezeHookEnabled`) moved from `src/squeeze_rewrite.js` to `src/squeeze_hook.js`, the only
  squeeze file that reads the agent table in `src/hosts.js`, and the `squeeze` registry entry
  moved to `src/commands_squeeze.js`. `forge squeeze` prints what it printed before: every form
  was run before and after the change and the outputs compared byte for byte. The one difference
  is on purpose: `forge squeeze` with nothing to run now starts its refusal with
  `forge squeeze:`, like its other refusals.

### Fixed

- **The hook bench no longer fails on macOS when a detached job's process group answers
  `EPERM`.** Darwin answers `kill(-pgid, 0)` with `EPERM` for a group whose member has exited
  but is not yet reaped. The bench's drain treated every error but `ESRCH` as fatal, so
  `runHookBench` threw `kill EPERM` (seen in CI's macOS install smoke). `signalGroup` in
  `bench/hooks.mjs` now reads `EPERM` as "still there": the drain keeps waiting within its
  deadline, and a `SIGKILL` at the deadline counts the run as stopped instead of throwing.
- **`forge sync` no longer drops the project memory from `AGENTS.md` in a fresh clone.** The
  "Project memory (Forge brain)" block was read from `.forge/brain/AGENTS.brain.md`, a generated
  index that repositories ignore while they commit `.forge/brain/facts/`. A clone therefore had
  the facts and no index, and `forge sync` removed the whole block. A fact edited by hand also
  stayed out of `AGENTS.md` until the next `forge remember`. `brainBlock` now rebuilds the
  index from the facts and the repo ledger every time it is read, and returns nothing and
  writes nothing when there is no fact.
- `forge verify` no longer calls a reviewed test rename `SUSPECT`. The test-integrity scan pairs a case renamed in its own file when the new case keeps at least as many strong checks and as many checks in all, and keeps at least 60% of the old case's lines. Such a pair is no finding: it is listed as `test renamed` in the output and in `testIntegrity.renamed`. The same edit under the old name was never a finding. A rename that drops or weakens a check, keeps little of its body, or moves to another file is still reported.

## [2.6.0] - 2026-12-07

### Added

- **`forge traces analyze`: learn from failures across sessions.** At every Stop the hook now
  keeps one compact, redacted summary of the session in `.forge/trace/sessions.jsonl` after it
  clears the raw event log. The summary holds the failed commands (a failed test run counts as a
  verification failure), the edits per file and any correcting message. The completion gate adds
  a line when it blocks. `forge traces analyze` reads those summaries, every harness run and
  Claude Code's transcripts of this project. It clusters five failure signals by kind and
  normalized key, with counts and examples: tool errors, a file edited 3 or more times in one
  session, stop-gate blocks, failed verification and human corrections (including denied
  approvals and `forge harness revert`). It then proposes a rule or lesson for each cluster seen
  at least `--min` times. Proposals are printed and saved to `.forge/trace/proposals.json`, each
  with the `forge remember` command that accepts it. Nothing is applied by the analysis.
- **`forge harness replay --rerun RUN_ID`: rerun a recorded run against the current harness.**
  The model's recorded turns are played back, and every tool output and verification verdict is
  served from the trace. The current policy, gate, validators, budgets and model profile decide
  what happens. The rerun writes no file, runs no command and calls no model, and its own record
  stays in memory. It prints both outcomes, lists where they differ and exits 1 when they do. It
  also lists what the trace could not supply (cut arguments, failed drafts, advisor
  consultations, extensions). It reads `harness/` as it stands, so a harness edit can be tried on
  old runs before `forge harness trust`.
- **`forge eval`: rollout evals of the supervised harness.** Each task of a suite
  (`.forge/evals/suite.json`) runs several times as harness runs. Each run is decided by the
  harness's own verification.
  - **Independent attempts.** Each attempt works in a fresh git worktree of `HEAD`
    (`.forge/worktrees/evals/<uuid>`), so no repeat starts from an earlier attempt's edits. The
    worktree and its branch are thrown away afterwards, even when the run fails.
  - **pass@k and pass^k.** `forge eval run --repeats N --k K` reports both, per task and over the
    suite. pass@k uses Chen et al.'s unbiased estimator 1 − C(n−c, k)/C(n, k), and pass^k is
    C(c, k)/C(n, k).
  - **A frozen lite set.** `forge eval freeze --ids a,b` pins a lite set in the repository
    (`<suite>.lite.json`) by each task's SHA-256. `--lite` runs only those tasks. When a lite
    task's content changed or left the suite, the run is refused and names the task, until
    `--refreeze` accepts the change.
  - **Regression tasks from failures.** `forge eval add-failure RUN_ID` turns a failed recorded
    harness run into a regression task:
    - every string passes the secret redactor;
    - the run id is validated, so it cannot name a path outside the run store;
    - a passed or unfinished run is refused.
  - **Harness A/B.** `forge eval ab --a PROFILE --b PROFILE [--route ROUTE]` runs two harness
    profiles on the same model route. It reports each arm's pass@k and pass^k, and grades the
    second against the first on the equal-budget ladder.
  - **Library.** `passAllN` (pass^k) and `LADDER_LEVELS` are exported from the ladder module.
- **`forge harness jobs work --parallel N [--keep-failed]`** runs up to N queued jobs at once
  (1 to 16).
  - **Worktrees.** Each job runs in its own git worktree, `.forge/worktrees/jobs/<job-id>`, on
    the branch `forge/jobs/<job-id>`. Lanes claim jobs through the store's lease, so no job runs
    twice.
  - **Cleanup.** A finished job's worktree is removed when it holds no uncommitted changes, and
    the branch is always kept. A job that will resume keeps its worktree. `--keep-failed` keeps
    failed ones for inspection.
  - **Where a run works.** A harness run can take a `workdir`, an absolute path where its tools
    and verifier work, while its record, approvals and trust stay with the project.
  - **Receipts in a worktree.** The default `receipt` verifier checks a worktree run against the
    project checkout's signed receipt, and passes it only while the worktree is the same commit
    with no edits, so the receipt never vouches for a worktree's edits. Tasks that edit need a
    `container` verifier, as in the checkout. `forge eval run` and `ab` print a caution under the
    receipt verifier.
  - **Programs come from outside the project too.** A worktree run's verifier resolves `git`,
    `docker` and `podman`, and builds its child `PATH`, outside the project checkout as well as
    outside the worktree. npm puts `<project>/node_modules/.bin` first on `PATH`, so a program of
    that name tracked there would otherwise have run as the user before the container's limits.
  - **Leftover branches and failed worktrees.** A job whose folder was deleted, or whose
    worktree was removed through git, resumes on its kept branch, with its commits. A worktree
    that cannot be prepared is reported as the job's result with its cause, not as "Runner
    unavailable". When git creates a worktree on the wrong commit, it is removed again; the new
    branch is deleted only if it has no commit beyond the base.
- **Standalone npm packages can now be generated from forgekit's own tree** (ADR 0012). Three
  pilots build and pass their own tests outside the repository in CI: `@codewithjuber/agent-drivers`,
  `@codewithjuber/certify` (library) and `@codewithjuber/mail-audit` (library and command line).
  None of them is published to npm yet. `docs/PACKAGES.md` has the catalogue and the release
  runbook.
- **A table of commands that moved to a package of their own** (`src/commands_moved.js`). It
  prints nothing until a package is published. The release named in `removeIn` hands the child
  over: forgekit deletes the command and `children/<name>/`, sets `removed`, and the child's own
  repository becomes its source. A test enforces that a `MOVED` entry and a `moved` manifest go
  together.
- `node scripts/children.mjs check --isolated` runs each child's own tests; the offline check in
  `npm test` does not.
- **`forge atlas impact <file|symbol> [--json]`** prints the blast radius of a file or symbol
  from the graph the last `forge atlas build` wrote: where the target is defined, the files that
  use it directly, then the files that reach it through them, with the graph's completeness
  warnings (capped graph, ambiguous references, unresolved imports). `--json` prints the whole
  report. It exits 1 when the target is not in the graph. Unlike `forge impact`, it reads the
  existing index as is and adds no hazard weighting, runtime map or model pass. `forge atlas
  --help` now documents every subcommand.
- **Child packages that are also Claude Code plugins.** `scripts/children.mjs` now builds a
  package child with a `plugin` key as a plugin too (generated `.claude-plugin/plugin.json`, and
  the child's own `skills/`, `agents/` and `hooks/`), builds plugin-only children (manifest kind
  `plugin`, with skills and agents copied from forgekit and `requires: "forge"`), and has a
  `marketplace --out <dir>` command that writes the `forge-plugins` marketplace repository from
  `children/marketplace.json`. New manifest fields: `cli.bin`, `cli.commands`, `devUse`,
  `plugin` (`bin`, `dependencies`, `keywords`), `skills`, `agents` and `requires`.
- **Ten more packages and a set of plugins are built, none published:** `humanize`,
  `agent-security` (`scan`, `release-check`, `vuln-rank`), `code-atlas` (forge's `atlas`),
  `appstore-check`, `decide` (`choose`, `experiment`), `vector-search`, `ui-check` (forge's
  `uicheck`), `research-kit` (`research`, `crawl`), `note-vault` (forge's `vault`) and
  `agent-peer` (forge's `peer`, able to message it); plugins `forge-core`,
  `forge-security`, `forge-method`, `forge-research`, `forge-design`, `forge-agent-ops`,
  `forge-business`, `forge-crew` and `forge-guards`. `docs/PACKAGES.md` has the catalogue, the
  plugin install commands and the runbook; ADR 0012 has a dated amendment: building is not
  paced, publishing to npm stays at most three packages per wave.
- **Two more packages are built, not published:** `jev-memory` (forge's `memory` as
  `jev-memory status|replay|verify|forget`, with the Jev client and the layer decisions as a
  library; Jev stays opt-in and needs a TypeSafe key) and `agent-harness` (the core of
  `forge harness` as `agent-harness`, with the core runtime, config, policy, router, verifier and
  trace modules as a library; Python 3 for YAML controls and the spend ledger). Both are Claude
  Code plugins with one skill. New bundles in `children/bundles.json`: `minhash`, `util`,
  `ledger`, `workspace-state`, `skillgate`, `mathcore-sequential`, `test-fixtures` and
  `test-setup`.
- **Coding agent workspace in `forge dash`, first part: the server side.** This release has no
  screens yet; they come in a later release. What it adds:
  - **Sessions.** The dashboard can start a Claude Code session in its own git worktree and branch
    (`<cli>/ws/<id>`), send it prompts, cancel it and close it. At most 4 run at once.
  - **Your own login.** Each session runs the unmodified `claude` binary on your own login, with
    `--permission-prompts none`. It needs Claude Code 2.1.295 or later.
  - **Live events.** The `/api/ws/` routes stream a session's events over server-sent events.
    A reconnecting client resumes with `Last-Event-ID`, without gaps or repeats.
  - **Approvals.** A `PermissionRequest` hook asks the dashboard's permission broker. The broker
    waits `FORGE_WS_APPROVAL_SECONDS` (default 120) for your answer, then denies.
  - **Protected paths and commands are refused before anyone is asked.** A `PreToolUse` hook calls
    forgekit's own `protect-paths` guard first, and always protects `.git`.
  - **Hook failures.** Both hooks set `onFailure: "block"`, so a hook that crashes or times out
    blocks the call instead of letting it run.
  - **Access.** Every `/api/ws/` route is loopback-only. Reads and writes need the dashboard
    session from a launch link (cookie and token), and writes a same-origin request. The hook
    route takes a per-session token that only reaches that session's broker.
  - **Restarts.** A session that is not running in this dashboard (its agent was lost, or another
    dashboard runs it) shows as not running here. Nothing is ended on its own: you close it,
    which only marks it ended and leaves its files in place.
  - **Busy moments.** Permission checks run in worker threads with a 2-second budget, and bursts
    of checks wait in a short queue instead of being refused. The dashboard stays responsive
    while a slow check runs.
  - **The event log.** Each session's events go to a private, append-only log (folder 0700, file
    0600).
- **`forge dash --url [--port <n>]`** prints a new one-time link to the dashboard you already run
  on that port (default 4242), from your private launch file, for a new browser or a lost cookie.
  With `--json`: `{link, port, expiresAt}`. `forge dash --json` now also prints `link`.
- **`forge certify`: answers that carry a certificate an independent checker re-checks.** A
  proposer (a model, a person or a hint) may suggest an answer; a checker that always terminates
  decides, and a complete search answers when the proposal fails, so the answer is right whoever
  proposed it. The method is the owner's research kit "Exact Guarantees for Local Agents"
  (v1.1.0) and Frontier Research v2; ADR 0011 (`docs/adr/0011-certified-answers.md`) records it.
  - **`reach`** decides whether one vertex reaches another in a graph file or in this
    repository's import graph (`--imports`): YES with a path, NO with a closed set that holds the
    start, leaves out the target and has no edge leaving it. `--hint` takes a proposed
    certificate, used only when the checker accepts it.
  - **`fsm`** compares two state machines: YES with a relation that proves they give the same
    output after every finite word, NO with the shortest word on which they differ.
  - **`learn`** learns a machine from a black box (a machine file asked only through queries, or
    a recorded table of answers) under a stated state bound, with the observation-table learner
    or `--probing`. The certificate states the bound as an assumption and claims nothing beyond
    it.
  - **`clarify`** reads the job statuses of a CI run under the four meanings of "needs
    attention": ANSWER when they agree, ASK with the shortest separating question when they do
    not, DEFER on invalid evidence.
  - **`ci-attention`** answers "does at least one job of this CI attempt need attention?" with
    YES, NO, ASK (and the clarifying question), DEFER or WAIT, from the research kit's 8-state
    machine (re-checked against the 68-state reference on load). `--snapshot` replays an
    archived run offline. `--collect` reads the attempt and every jobs page from the GitHub API,
    refuses an attempt that changes while it is read, and signs an Ed25519 receipt
    (`node:crypto`); `--receipt` answers only after the receipt verifies against the operator's
    pinned `--public-key`, the scope flags and the clock (900 s), and DEFERs otherwise;
    `--keygen` writes the collector's key pair (private key 0600) and refuses a key folder that
    is a symbolic link, belongs to another user, or that others can write to.
  - **`check`** re-checks any certificate by its kind; a tampered certificate, an unknown kind,
    a reach certificate without its graph, or a receipt answer without the operator's key and
    scope fails closed. For a ci-attention certificate it prints whether the receipt verified
    (`signed`).
  - Every certificate is one JSON shape and lists its assumptions. Exit status 0 for a definite
    answer or a passed check, 1 for a failed check or refused input, 2 for ASK, DEFER or WAIT.
- **The research skills** `research-method` and `research-team` gain the owner's research method
  in tradition-neutral form: the smallest preserving case, an independent first draft, fair
  critique, stalled-work analysis, preregistration, the six roles, the blocker-as-question loop
  that re-runs the parent test, the methods catalog and the completion rule.
- **Statistics:** `wilsonInterval(k, n)` (the Wilson score interval; n = 0 makes no claim) and
  `pairedBootstrap(a, b, {resamples, seed})` (a seeded, reproducible paired percentile bootstrap)
  in `src/mathcore/stats.js`.
- **Plan review gate.** When Claude Code leaves plan mode (`ExitPlanMode`), forgekit reviews the plan.
  - **Review.** It parses the plan into steps. Each step gets a risk class, its consequence ×
    reversibility cell and a Rule of Two check. Steps it cannot read or classify are never treated as
    safe.
  - **Card.** When a step needs approval, the hook denies once with a short review card in the chat:
    risky steps first, then what was not checked.
  - **Approving.** The person replies `approve`, or `approve: <notes>`, which carries the notes to the
    agent. The approval:
    - is bound to the plan's SHA-256 and the session;
    - is used once and expires after `FORGE_PLAN_APPROVAL_MINUTES` (default 30);
    - is revoked by a later reject.
  - **Approval comes from the person.** Only a typed chat reply approves through the hook; nothing
    the agent prints can produce one. The terminal commands refuse a detected agent session, and
    the dashboard needs its write token. An agent with a shell running as the same OS user could
    still get past those two and the records file; the limits are printed by `plan status`.
  - **Policy.** `FORGE_PLAN_REVIEW` selects `risky` (default), `always`, `native` (keep Claude Code's
    own dialog) or `off`.
  - **Codex.** Codex gets the same card for a `<proposed_plan>` through its Stop hook.
  - **Hook timeout.** `forge hooks on` writes a 30 s timeout for the new hook.
- `forge harness plan check <file> [--json]`: reviews any Markdown plan. It exits 0 (nothing needs
  approval), 2 (a step needs approval or part was not checked) or 1 (unreadable).
- `forge harness plan status|approve|reject`: pending reviews and recent decisions. Approving or
  rejecting from a terminal is refused inside a detected agent session (an environment check).
- `forge dash`: a Plans panel in the Runs view lists pending reviews, with Approve and Reject behind the
  existing write token.
- `forge harness ux` reports plan metrics, each with its numerator and denominator:
  - plans reviewed, plan acceptance and overrides;
  - revisions before approval;
  - median time to decide.
- **Known limit:** the review is a word-list heuristic, calibrated on 24 hand-labelled plans. Its
  records belong to the same OS user as the agent.
- `research-method` points to the universal-frontier-research skill (canonical repo
  CodeWithJuber/frontier-weaver) for genuinely open research questions: evidence ledger,
  prior-art checks, kill tests.
- forgekit's own `.claude/settings.json` offers the mizan-mind plugin at project scope.
- Spec for the coding agent workspace in `forge dash`:
  `intent/2026-11-30-coding-agent-workspace-in-the-dashboard/` (30 requirements across six
  waves; design choices recorded with Jev).

### Changed

- `forge harness map` suggests `forge harness replay --rerun` for the replays row.
- No forgekit command changes for users. Internally, the private-address check moved to
  `src/private_address.js` and the `mail-audit` registry entry to `src/commands_mail_audit.js`.
- No other command changes for users: `forge humanize`, `scan`, `release-check`, `vuln-rank`,
  `appstore`, `choose` and `experiment` print the same bytes and exit with the same status as
  before. Internally, each now has its handler in `src/cli/<name>.js` and its registry entry in
  `src/commands_<name>.js`, so it can later ship as a standalone package:
  - The model pass of the impact search moved from `src/atlas.js` to `src/atlas_llm.js`.
    `impact()` takes a `propose` hook instead of `llm` and `run`; `llmProposer({llm, run})`
    builds the old behaviour. `src/atlas.js` no longer loads the model client.
  - The humanize library takes its embedding backend and the CLI handler its model client from
    the caller, so neither is in their import closure; `forge humanize` passes both as before.
  - `parseJsonc`, `cleanText`, `toPosix` and the CSV reader moved to the leaf modules
    `src/jsonc.js`, `src/clean_text.js`, `src/posix_path.js` and `src/csv.js`; their old
    modules re-export them.
  - The atlas index and the humanize voice profile and taboo list are kept in the brand's state
    folder (`BRAND.dir`, the last segment of the brand's home folder: `.forge` here).
- `forge uicheck`, `research`, `crawl`, `vault` and `peer` also print the same bytes and exit
  with the same status as before, with their handlers and registry entries in their own modules:
  - The UI checks no longer import the ledger. Minting and loading the project design claim,
    `interact --record` and the completion gate's stamp are in `src/ui_ledger.js`, which
    `forge uicheck` lends the handler: import `mintProjectFingerprint`, `loadProjectFingerprint`
    (formerly `src/uifingerprint.js`), `recordInteraction` and `verdictOutcome` (formerly
    `src/uiinteract.js`) from there. `visualGate` takes a `projectFingerprint` loader.
  - The MinHash helpers moved to the leaf `src/minhash.js` (`src/ledger.js` re-exports them), so
    research no longer loads the ledger, and peer takes `cleanText` from `src/clean_text.js`
    instead of the model loop. forge still keeps peer keys in its user state folder.
  - research's reliability file, the vault snapshot and the uicheck journey, scroll and visual
    evidence are kept in `BRAND.dir`. The crawler's User-Agent token drops an npm scope from the
    package name and falls back to the npm page when the brand names no repository; forge's is
    unchanged.
- `src/guard_api.js` is now the one place where core code reads the `protect-paths` guard
  (ADR 0009). Six files cross from `src/` into `global/`, down from 9.
- No `forge harness` output changes. Internally the supervised harness now has a core that runs
  without forge's memory store, code index, private sources, verify gate, extensions or skills,
  which come in as adapters: `src/harness_runtime_core.js` is the only module that calls the
  loop (a test keeps it so), and `src/cli/harness_core.js` serves `init`, `trust`, `status`,
  `routes`, `verifier`, `run`, `resume`, `show`, `steps`, `replay`, `audit`, `recover`, `expect`,
  `stats`, `prune` and `approvals` without the full CLI. The registry entry moved to
  `src/commands_harness.js`, and the harness's messages name the command with `commandLine()`.
- The harness verifier takes the verify gate as an argument. Without it, receipt mode and
  operator file assertions fail closed (no receipt can be checked and project suites cannot be
  ruled out); forge always passes it.
- New leaf modules, moved verbatim: `src/workspace_read.js` (the bounded, race-checked workspace
  read), `src/test_files.js` (`isTestFile`), `src/harness_profiles.js` (model profiles and step
  effort), `src/harness_context.js` (the step window), `src/harness_receipt.js` (forge's receipt
  check) and `src/harness_sandbox.js` (the permission-model process for skills and Code Mode).
  `src/test_integrity.js` loads 5 modules instead of 72, `src/harness_verify.js` 14 instead of 79.
- `harness replay --rerun`, parallel worktree jobs, eval attempts and worktree receipt
  verification go through the same seams, with no output change: a rerun reaches the loop only
  through the core's `rerunHarnessLoop`, which takes an in-memory run record and nothing else;
  the core command line serves `replay --rerun` with the built-in tools (forge adds its approved
  skill tools); the core passes a run's `workdir` on; and the project's receipt vouches for a
  worktree through the receipt adapter's `check(root, project)`, so a core without one still
  fails closed there.
- No forgekit command changes for users: `forge memory`, `forge remember` and the
  `forge_memory_decide` and `forge_remember` MCP tools print exactly what they printed before.
  Internally, the Jev memory library and its `memory` command were separated from the rest of
  forge, so they can later ship as a package of their own (no package is generated yet):
  - Three helpers moved to leaf modules: the working-tree lookup (`src/workspace_root.js`), the
    intent tokenizer (`src/intent_grams.js`) and the chars/3.6 token estimate
    (`src/context_tokens.js`). `src/jev.js` now loads 8 files instead of 16.
  - `BRAND.dir` names the state folder a command keeps inside a project (`.forge` here). The
    repo ledger, its `.gitattributes` merge rule, the Jev journal, the learned-skill record and
    the brain store are built from it.
  - Storing a fact after the semantic check moved to `src/remember_verified.js`; the library
    keeps only the fact-file path its floor reads. `src/jev_memory.js` now loads 16 files
    instead of 30.
  - `memoryDryRun` takes the working layer's assembler as an option. forge passes its context
    assembler, the learned skills and its `discover setup` hint from `src/jev_memory_forge.js`;
    without an assembler the working layer reports that it has none.
  - The `memory` command's handler imports only the brand, the formatter and a new
    `src/cli/heading.js` (the `--verbose` title line), and its standalone registry entry is
    `src/commands_memory.js`. The command's import closure went from 68 files to 35.

### Fixed

- **The Mintlify changelog page no longer fails `forge docs check`.** The site's phantom-variable
  check read `mintlify/changelog/` like any curated page, so the v2.6.0 release, whose notes
  mention a `FORGE_X` placeholder, failed the quality gate. The changelog page is history rendered
  from `CHANGELOG.md`, and like `CHANGELOG.md` it may name variables since removed. The check now
  skips it, and still flags a variable nothing reads on every other page.
- `forge traces analyze` no longer keeps a credential found in a failed command, a tool error or a
  file path. Before this fix it could store such a value as a cluster key and then propose it.
  Every key and example now passes the secret redactor where it is made and again when it is
  clustered, and a matched span reads `[redacted]` in `sessions.jsonl`, `proposals.json`, the
  printed report and each accept command. Transcript reads are bounded: the 50 most recently
  written files, the last 5 MB of each, never a link.
- The Stop hook and `forge traces analyze` no longer write through a link. A checkout could commit
  `.forge`, `.forge/trace` or `sessions.jsonl` as a symlink, and the hook would then have appended
  the session's command lines to any file the user can write, such as a shell startup file. Each
  part of the path must now be a plain directory or a single-linked regular file, opened without
  following a link; a link is refused and the summary is skipped. The folder is made `0700` and
  the files `0600`, and `proposals.json` is written to a new file and moved into place.
- The `mail-audit` proxy test no longer fails on a machine that already has proxy variables set.
- The `bin.js` that `scripts/children.mjs` generates for a package prints an error's message and
  exits 1 when a command throws, instead of printing a stack trace.
- `scripts/children.mjs` never follows a symbolic link: `check` reports and `build` refuses a
  committed link in a child's files, in a copied skill folder or in the child's own folder, so a
  link to a file outside the repository cannot end up in a published package.
- Relative Markdown links in a plugin's skills and agents are checked against the built plugin
  (in `check`, `build` and the plugin's own validator). The ten method skills that link to one
  another now ship together in `forge-method`.
- A marketplace name may not equal any child's folder name, and a child's `brand.home` must be
  `~/.` followed by a kebab name, so its state folder is always a dot folder.
- `forge docs check` now counts an injected `env?.FORGE_X` read as a read, so a documented
  variable read that way is no longer reported as a phantom.

### Security

- **`forge dash` access is bound to the user who started it.** The page no longer carries the
  write token. `forge dash` prints a launch link (`http://127.0.0.1:<port>/#k=<code>`) whose
  one-time code works once, within 10 minutes; the page swaps it for an HttpOnly, SameSite=Strict
  session cookie and the write token, which it keeps in memory only. Every `/api/` read needs the
  cookie; writes (confirm, retract, plan decisions, runs and every coding-agent workspace action)
  and the workspace reads need both the cookie and the token. A reload keeps write access: the
  page asks for the token again with its cookie, from its own origin only. A new browser or a
  cleared cookie needs a new link. The agent's own permission hook keeps its per-session token
  and needs no cookie. The newest link is kept in a 0600 file in a 0700 folder only you own
  (`$XDG_RUNTIME_DIR/forgekit-dash` when private, else `~/.local/state/forgekit/dash`; never
  `FORGE_HOME`); a symlink there is refused. Without a session the page shows no data.

## [2.5.0] - 2026-11-30

### Added

- **`forge method check ux <change>`**: the method pipeline's UX stage for an agentic product.
  - It reads `intent/<change>/agent-ux.json` (goal contract, grants, every action with its
    consequence, reversibility and oversight, plus preview, approval card, states, stop semantics,
    handoff, memory controls, disclosure, metrics and launch gates) and prints `FAIL`/`WEAK`/`PASS`.
  - **FAIL** when an action's oversight is looser than the consequence × reversibility matrix (a
    proposed synthesis from the December 2026 agentic-UX report, not a validated standard), when a
    payment, deletion, external send, identity change, cross-account share or publish runs below
    approve-before-commit, or when an approval-level limit is enforced only by the prompt. It also
    FAILs when stop or pause, a failure state, a handoff owner, memory inspect/correct/forget with
    "off means off", or AI disclosure is missing.
  - **WEAK** on blanket confirmation, untested recovery, a thin approval card or preview, or
    missing thresholds, baselines or launch gates.
  - It sets no universal thresholds: Yocco's proposals (2026) are printed, labelled as
    unvalidated.
  - **Rule of Two:** when a run takes untrusted input and holds sensitive data, an action marked
    `external` FAILs unless it is sandboxed or confirmed per call.
  - **More WEAKs:** agent memory needs separate scopes, labelled inferred facts, gated untrusted
    writes and a turn-level off-the-record switch. Escalation should fire early at capability or
    ambiguity limits. Failure UX needs the four error standards, and a metered run should show
    its cost before it starts.
- **`forge harness ux [--json]`**: agentic-UX numbers from the harness's own records.
  - Approval acceptance, denial and expiry rates, median and p90 time to a decision, approvals
    per run, the end states a person sees (done, needs input, partial, stopped, failed), and the
    interruption and reversion rates.
  - Every rate shows its numerator and denominator.
  - Limits under `ux` in `.forge/controls.json` exit 2 when exceeded; a limit never trips below
    20 samples.
- **`forge harness revert <run> --reason R`**: records that a person undid a run's effect, so the
  reversion rate counts it.
- **`agentic-ux` skill**: the agentic-UX control loop (align → authorize → preview → act → verify
  → close/learn, with human authority over all of it and recovery from any stage), the autonomy
  matrix, the approval card, the state model, stop and recovery, the handoff case contract, memory
  controls, measurement, tool design for agents, and anti-patterns. Sources are dated and their
  disagreements stated. `agent-controls` points to it for the user-facing side.
- **`FORGE_RECALL=0`** (or `false`/`off`/`no`): turns recalled memory off at SessionStart. Neither
  the durable recall index nor the learned lessons are injected; the repo's handoff, goal and
  history still load.
- **`forge method check value <change>`** — the first stage of a product-development pipeline: a
  deterministic uniqueness/value/pain-point gate. It reads `intent/<change>/value.json` (the pain
  and who has it, the alternatives including do-nothing, the unique insight, the evidence, and the
  one metric) and prints `FAIL`/`WEAK`/`PASS` with a RICE score. It never calls a model. `FAIL` on a
  missing field, placeholder or `[NEEDS CLARIFICATION]`; `WEAK` on fewer than two alternatives, no
  do-nothing/manual baseline, only claimed (not observed or committed) evidence, fewer than three
  people, no one who paid time/money/reputation (the Mom Test), a vanity metric, or a target with
  no number. Author-declared confidence is only ever lowered by the evidence, never raised;
  evidence counts as evidence only when its typed ref resolves (the `forge ledger` rule), else
  inference. A `PASS` means only "no deterministic objection", never "good idea" — every run prints
  what it cannot verify. Exit 0 pass, 2 weak, 1 fail.
- `forge uicheck journey` runs a keyboard journey from a JSON spec. A step can request experimental WebMCP tool discovery alongside its accessibility and screenshot evidence.

### Changed

- The orientation block's off line now names both switches: `FORGE_ORIENT=0, FORGE_RECALL=0`.

### Fixed

- **`forge cloud` push and status survive a reset pooled connection.** A keep-alive connection
  could be reused after the server's idle timer had already closed it, failing with `ECONNRESET`
  (seen on Windows CI).
  - A request is now sent once more, but only when all of these hold: it failed before any
    response; the error is `ECONNRESET`, `EPIPE` or `UND_ERR_SOCKET`; it was not a timeout; and
    it is idempotent (GET, or `POST /sync`, which the store replays by change id).
  - `DELETE` is never resent.
- **The hook bench waits for `cortex.sh stop`'s detached job before it cleans up.**
  - The Stop hook's background job kept its working directory inside the bench's temp tree. On
    Windows that folder could not be removed while the job ran.
  - With `FORGE_HOOK_BUSY_MARKER=1`, which the bench sets, `cortex.sh` keeps a busy marker in
    `$TMPDIR` until its detached job exits. The marker is created with `mktemp`, so a planted
    symlink is never followed.
  - The bench waits for that marker, and on POSIX for the job's process group, before the next
    run and before cleanup.
  - Real Stop hooks write no marker. The hook still returns at once and prints nothing.
- **`forge verify` no longer passes a Go module that tested nothing.** When every package
  reports `[no test files]`, the Go suite is `INCOMPLETE` ("no tests ran") and its module stays
  uncovered. A module with at least one package that ran tests still passes.

## [2.4.0] - 2026-11-30

### Added

- **`forge recall raw "<query>"`** searches what was actually said in past sessions rather than a
  summary of them. It reads this project's Claude Code transcripts (or `--project <dir>`,
  `--all-projects`, or a JSONL or plain-text log with `--from <file>`), cuts each session into
  256-token windows with a 32-token overlap, ranks them by BM25 and, with `FORGE_EMBED` set, by
  embedding too, fused by reciprocal rank fusion (k = 60); `--lexical` keeps it to BM25. Each hit
  names its session, turns, times and speakers, and the text is redacted before indexing and
  again on output. There is no reranker and no stemming. On a small hand-written eval
  (`bench/raw_recall_eval.mjs`) it found 20 of 21 middle-turn answers in the top 5, where a
  first-and-last-turn summary found none; on the 9 questions that summary can answer, the summary
  did as well or better with about a sixth of the text. That baseline is weak by construction,
  so the numbers are not evidence about real transcripts.
- **`forge sprint persona list | show <id> | check <file>`** gives the app harness's evaluator a
  fictional user to play: goals, beliefs, an emotion, a device, accessibility needs, a time
  budget, patience and rules that change them after an event (`data/personas/`). `show` prints a
  block marked as data, not instructions, that ends with `END SYNTHETIC USER DATA`; `check`
  exits 1 on any error and refuses control characters and line breaks, U+0085, U+2028 and U+2029
  included. The rules are hand-written, nothing is trained, and the real-person check is a
  heuristic that misses lower-case and one-word names, so a person still reviews each persona.
  The `app-evaluator` and the `app-harness` skill say how to use one; a persona never replaces a
  contract criterion.
- **`docs/GRAPH-ENGINEERING.md`** maps forgekit's batch plans, harness loop, ledger, atlas, spec
  chain, skills and sprint contracts onto the execution, context and procedural graphs of one AI
  Engineer talk. It is a reader's guide: it adds no code, the talk page was read but the video was
  not watched, and the event and date are unconfirmed.
- **The `research-team` skill** runs a research question as a small team of parallel subagents
  on the host's own agent tool: a stop rule for when one agent is enough, 3 to 5 angles that do
  not overlap, a full brief for each that treats fetched pages and tool output as data, findings
  handed back as files, and a report with an "Unresolved" section. Its effort numbers come from
  other systems, not from measuring this skill.
- **`forge vet --timeout <ms>`** and **`forge memory … --timeout <ms>`** set how long each registry,
  advisory or Jev lookup may take (vet default 10000, memory default 15000; the PreToolUse guard
  keeps 2500 and hooks keep 800). A lookup that runs out is reported as unknown or leaves the
  rubric's answer, with the budget it had.
- **`forge verify` runs Go test suites.** A module with `go.mod` is tested with
  `go test -count=1 ./...`; the exit code decides pass or fail, and without `go` on PATH the suite
  stays INCOMPLETE rather than being silently skipped.

### Fixed

- **Release merges are detected by their pull request, not the merge commit's second parent.** When
  master had been merged into a `release/*` branch the old check missed the release and skipped
  tagging and publishing. Detection and the finalize guard now share one tested function
  (`scripts/release_detect.mjs`) that reads the merged PR.
- **The text runner reaches OpenRouter** when OpenRouter is the selected provider and no Anthropic
  credential is set; a model vote that falls back to the deterministic result now records the
  reason in `route --json` provenance. With no Anthropic key and both `OPENAI_API_KEY` and
  `OPENROUTER_API_KEY` set, the runner now uses OpenRouter.
- **A fenced JSON reply keeps its memory proposal.** A code-step reply wrapped in a ```` ```json ````
  fence is unwrapped before parsing, so the proposal is no longer lost.
- **One package-manager resolver** decides the manager for inventory, test selection, workspace
  analysis and ship, so a Bun project (including a modern `bun.lock`) is recognised and runs
  `bun run test` instead of defaulting to npm.
- **`npm run bench` refuses an empty atlas** and excludes the benchmark and `node_modules`
  directories by path, so a checkout whose own folder is named `bench` no longer indexes zero
  files and exits 0.
- **An interrupted `forge skills add` can be resumed.** The lock is written after each skill, and a
  retry adopts a finished folder whose files match the pinned source byte for byte, instead of
  refusing it as unmanaged.
- **`confident()` treats a probability of exactly 0.20 or 0.80 as a confident answer** in the Jev
  memory layers, matching the documented threshold.
- **`forge doctor` reports whether a sandbox runtime is installed**, and an unconfined
  `forge imagine --run` prints a prominent warning and records `sandbox: "unconfined"` in its JSON.

### Security

- **Replay argument reconstruction no longer pollutes `Object.prototype`:** `__proto__`,
  `constructor` and `prototype` path keys are kept as own data properties.
- **`forge crawl` and `forge mail-audit` pin each connection to the address they validated**, closing
  the DNS-rebinding race between the private-address check and the fetch. When a proxy is configured
  they refuse with a clear message, since DNS pinning cannot apply through a proxy.
- **The harness resolves `git` and `python` by their PATH name**, so an `argv[0]`-dispatching git
  wrapper no longer breaks source-scope and spend checks.
- **`forge dash` refuses a non-loopback bind** unless the caller opts in with `allowRemote`, and the
  OpenRouter API key is sent only to `openrouter.ai` or a loopback host, never to a base URL a
  cloned repository could redirect.
- **GitHub Actions are pinned to commit SHAs** with version comments (Dependabot keeps them
  current), and CI expressions pass through `env:` instead of being interpolated into shell scripts.

## [2.3.0] - 2026-11-30

### Added

- `forge vuln-rank` imports local SARIF 2.1.0 and normalized JSON reports, groups duplicate findings and ranks them by EPSS and reachability. Findings without EPSS remain visible for review.
- **`forge harness expect RUN_ID expected.json`** checks that a recorded run called the tools it
  was expected to, in `exact`, `in-order` or `any-order` mode (as in Vertex AI's trajectory
  metrics), with optional steps and argument matchers, and exits 1 when it does not pass. Match
  patterns run on forgekit's own linear-time matcher for a regular-expression subset, so no
  pattern can hang the check; backreferences, lookaround and flags are refused by name. Denied
  calls and the loop's own advisor consultations are left out, unreadable arguments fail an
  argument check, and a missing or pruned run is an error. `src/trajectory.js`.
- **`forge integrations add devtools`**: Google's Chrome DevTools MCP server
  (`chrome-devtools-mcp@1.14.0`) for performance traces, network requests, console errors and
  screenshots. It starts with a temporary profile (`--isolated`) and with usage statistics and
  CrUX lookups off. It still checks the npm registry for updates now and then; set
  `CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS` to stop that.
- **`forge skills add modern-web`**: Chrome's modern-web-guidance pack, pinned to commit
  `2b4aa13` (tag v1.0.2), with the `modern-web-guidance` and `chrome-extensions` skills. The pin
  covers the guidance text only: the main skill runs `npx -y modern-web-guidance@latest`, which
  is outside the pin and the skill gate.
- **`forge experiment`** plans and reads an A/B test and a funnel with the maths shown, and
  prints the answer first, then the method. `size` gives visitors per arm for a two-proportion
  z test; `srm` checks the traffic split against the plan with Pearson's chi-square and exits 1 on
  a mismatch (p below 0.001); `compare` gives the difference and relative lift with score
  intervals, the p-value, and a second, anytime-valid interval that stays valid however often you
  look; `funnel` gives each step's conversion with exact intervals and the biggest drop, from
  `name:count,…`, a JSON file or a CSV file; `utm` lints UTM-tagged links against GA4's nine
  campaign parameters and exits 1 on an error. Rates may be written as `5%`; `--json` everywhere.
  No network and no model.
- **`forge discover-audit` finds near-duplicate pages**, such as programmatic SEO pages built from
  one template with a city or product swapped. Text most pages share (navigation, footer) is left
  out, pages are compared by word 4-shingles with MinHash and LSH banding, and each candidate
  pair is confirmed by exact Jaccard similarity of at least 0.8 (hand-set). Each group is a
  warning that cites Google's canonicalization page and spam policies. A pair that a canonical
  settles is not reported; canonicals are matched by path only, ignoring the host. Only the first
  2,000 shingles of a page are compared, and a note says when that cap may have made a group
  wrong. The audit reads 50 pages from a folder and 20 from a URL by default, so a large template
  section is judged on a sample.
- **`forge appstore` warns when In-App Purchase has no restore path** (`ios.restore-purchases`,
  guideline 3.1.1: "you should make sure you have a restore mechanism for any restorable in-app
  purchases"). It finds StoreKit 2 and 1, RevenueCat, react-native-iap, expo-iap,
  expo-in-app-purchases, Flutter `in_app_purchase` and cordova-plugin-purchase, and accepts
  `AppStore.sync()`, `restoreCompletedTransactions`, `restorePurchases` or
  `getAvailablePurchases` as the restore path. Consumables-only apps are skipped. Built-in
  restore UI (StoreKit's `SubscriptionStoreView`, RevenueCat paywalls) is not recognised, and an
  API name inside a string still counts, so a person confirms in App Store Connect which
  products are restorable.
- **`forge mail-audit <domain> [--selector <s>]…`** checks whether a domain's mail can be
  delivered and trusted, from DNS: MX and null MX (RFC 7505), SPF (one record, the 10-lookup and
  2-void-lookup limits counted through every include and redirect, loops, `+all`, `ptr`), DKIM
  keys at the selectors you name (revoked, RSA under 1024 or 2048 bits, Ed25519 size), DMARC
  (RFC 9989: policy, a `rua` with a valid `mailto:` or `https:` URI, repeated tags, `pct`, `t=y`,
  alignment), Google's and Yahoo's sender rules, MTA-STS (the record, the policy file and its
  `mx` lines against the real MX hosts), TLS-RPT and BIMI. Each finding cites its RFC or the
  vendor's page; it exits 1 on an error. It makes live DNS queries and, only when the domain
  publishes an MTA-STS record and the policy host resolves to public addresses, one HTTPS GET of
  the policy file, without following redirects.

## [2.2.0] - 2026-11-30

### Added

- budget notes, effort per step and model profiles in the loop

### Fixed

- match model-id patterns without a regex; refuse an empty tools.allow
- budget notes for every budget a run was given

## [2.1.0] - 2026-11-30

### Added

- **Budget notes in `forge harness run`.** At 50%, 75% and 90% of each budget a run was given
  (steps, time, tokens, tool calls and cost), the next coding turn reads a note naming what is
  left of it, once per threshold: `6 steps left: finish the required work and verify.` Budgets
  that cross on the same turn share one note (`4 min / 1200 tokens left: …`), a jump past two
  thresholds says only the higher one, a budget the run was not given gets none, and each
  crossing logs `budget.warned` with its `budgetName` and `threshold`. This is the loop's share of LangChain's harness changes ("Improving Deep
  Agents with harness engineering", 17 Feb 2026: 52.8% to 66.5% on Terminal Bench 2.0 with the
  model held fixed); the host hooks got theirs earlier.
- **Effort per step (the reasoning sandwich).** `"effort"` in `harness/policy.yaml` sets the
  base level (`low`, `medium`, `high`, `xhigh` or `max`). The opening planning turn, every
  checkpoint and the turn after a failed verification run one level higher; coding and tool
  turns run at the base; an advisor's final review counts as a verify step. LangChain's
  xhigh/high/xhigh sandwich scored 66.5%, against 63.6% for high only. The router sends
  `output_config.effort` to Claude models on `api.anthropic.com` and `reasoning_effort` to
  OpenAI reasoning models on `api.openai.com`, clamped to the levels each model takes, and
  nothing to any other route or model unless the route declares
  `"effort": {"field", "levels"}` (or refuses it with `false`). Each model call's level and
  step kind is in the trace (`provider.started`, `provider.completed`, `advisor.consulted`) and
  survives retention; `forge harness routes` shows each route's `effort`.
- **Per-model harness profiles.** Built-in `claude`, `openai` and `default` profiles, keyed by
  model-id pattern, first match wins. Each may set a prompt addendum, a tool `allow`/`deny`
  list that only narrows, `budgetWarnings`, `sandwich` and explicit `levels`. Override or add
  them with `modelProfiles` in `harness/policy.yaml`; loading refuses unknown keys and wrong
  types. The run's profile is chosen by the model its coding steps go to first, and its name and
  digest go into `run.planned`, `run.resumed` and the run summary as `modelProfile`.
  `forge harness status` lists `effort` and the profiles in match order.
- **`docs/VULNERABILITY-REMEDIATION.md`**: a standalone guide to fixing what security scanners
  report, from any scanner and in any format, for one finding or thousands, without breaking
  behaviour. Nine steps (collect, normalise, group by fix, triage, prioritise, plan, fix with two
  proofs, staged rollout, record and watch), playbooks by size and severity, the mistakes that
  cause outages, and a map of which forgekit command helps at each step, including what forgekit
  does not do yet (it does not import scanner reports, and the CVE ranking in
  `src/mathcore/vulnrank.js` has no command).

### Changed

- **The loop's budget warning.** The note that every turn repeated from 70% of any budget is
  replaced by the once-each 50/75/90% notes above, which cover the same budgets (steps, time,
  tokens, tool calls and cost) but only those the run was given.

## [2.0.0] - 2026-11-30

### Added

- **Parameter registry.** Tunable values now live in `source/params.json`, each with a scope,
  a range check and its provenance ("uncalibrated, hand-set" until a calibration records a
  dataset, date and metric). `src/params.js` resolves the effective value from the defaults, the
  user's `forge.config.json` `params` and the repository's `.forge/forge.config.json` `params`.
  A parameter with scope `user` (one whose loosening would weaken a safety check) ignores the
  repository layer and records a warning, so a cloned repository cannot loosen it. The first
  three entries keep today's values: the test-selection blast-radius escalation (10), the ask
  threshold of the completeness gate (0.6) and the routing tier cut-offs.
- **`forge doctor --params`** lists every parameter with its effective value, the layer it came
  from, its scope and provenance, then the number of uncalibrated parameters. `--json` prints
  the same as JSON. Plain `forge doctor` is unchanged.
- **Slash commands for every CLI command.** A second plugin in the marketplace, `forge`,
  carries one generated skill per command plus `help`: `/forge:impact src/x.js` runs
  `forge impact src/x.js` and reports the output. Each skill is user-invoked only
  (`disable-model-invocation: true`), so none of them adds to the model's context, and none
  pre-approves a tool. The files are generated from the command registry by
  `src/command_skills.js`; `forge docs check` fails when one is stale, missing or extra, and
  `forge docs render` repairs it. Install with `/plugin install forge@forge`; the commands need
  the CLI on PATH.
- **Repo-derived test selection.** `forge test-select`, `forge develop` and `forge ship`
  classify a change with a profile of the repository they run in (`src/repo_profile.js`: source,
  test, cosmetic and high-risk patterns from the detected stack), so a Python or Go project is no
  longer judged by forgekit's own folders. Manifests, lockfiles, CI workflows and the forge
  config files are high risk in every profile.
- **Hook start-up benchmark.** `npm run bench` gains a `hooks` suite (`bench/hooks.mjs`) that
  starts each event's real hook chain in an isolated temporary environment and reports p50 and
  p95 per event against a bare `node` start.
- **Agent drivers (not wired in yet).** `src/drivers/` holds a table of vendor agent CLIs
  (Claude Code, Codex, Gemini CLI, Kimi), a parser per output stream that maps to one event
  shape, and a launcher that starts the vendor's own binary: in subscription mode the child gets
  none of the vendor's key variables, the binary and every PATH entry must lie outside the
  project, and extra arguments come only from a per-row allow-list. The Kimi row refuses to
  launch for now, because its print mode approves tool calls on its own.
- **Ratchet, layering and boundary tests.** `test/ratchet.test.js` records today's count of
  duplicate helpers, empty `catch` blocks, files that spawn git, strict commands and the largest
  file, one JSON file per metric under `test/ratchets/`, and fails when a count gets worse.
  `test/layering.test.js` freezes today's upward imports, and `test/boundary.test.js` freezes
  the files where guards and core reach into each other by relative path.
- **`intent/`**: a constitution and one intent, spec, plan and task list per change, and
  `MODERNIZATION.md` with the pre-flight scan.
- **ADR 0009**: forgekit stays one repository and one npm package; separately installable
  pieces ship as plugin entries in the marketplace.
- **`forge discover-audit` reports under five pillars.** Every finding is grouped under SEO
  (found in search engines), AEO (being the answer), GEO (cited or recommended by AI and by
  people), AIO (machine-readable for AI systems) or SXO (the search experience), each with its
  error, warning and note counts. `--json` adds `pillars` and a `pillar` on every finding.
- **Internal links.** Pages more than 3 clicks from the home page (a hand-set limit), pages no
  other page links to, links to files the site folder does not have, and generic anchor text.
- **Page markup.** A page whose text needs JavaScript, data tables without header cells or a
  caption, images without alt text, and a missing or zoom-blocking viewport.
- **Field data with `--crux`.** p75 LCP, INP and CLS for the site's public origin from the Chrome
  UX Report API, rated against web.dev's thresholds, optionally for one device type with
  `--form-factor`. It needs `CRUX_API_KEY`; the key goes only to `chromeuxreport.googleapis.com`
  and never appears in any output.
- **`forge discover-audit metrics <export.csv> [--previous <export.csv>]`** reads a Search
  Console (pages or queries), Bing Webmaster Tools or GA4 landing-page CSV export and compares
  two periods. No API is called and no credential is stored. The vendors do not publish the
  export column names, so the module accepts the names those exports commonly carry and refuses
  any other file, listing the headers it expected.
- **`forge choose <decision.json>`** chooses between options with the maths shown. Musts remove
  options (an unknown fact on a must removes it too), a weighted score ranks the rest, the exact
  weight change that would flip the pick is listed, and the share of 5,000 weightings drawn
  around yours (seeded) shows how robust the pick is. It ends with one sentence that justifies
  the pick, a cheap test to run before committing, and the `forge decide` line to record it.
  `forge choose questions databases` prints a yes/no/unsure questionnaire and a decision file
  to fill in; `forge choose catalogs` lists the catalogs. No model and no network are used.
- **`data/choices/databases.json`**: documented capabilities of PostgreSQL 19.0, MySQL 9.7.4.1
  LTS, SQLite 3.54.1, MongoDB 9.0.8 and Redis 8.12.0, each citing the vendor's own page and the
  date it was read. Facts that could not be confirmed are left out rather than guessed.
- `src/mathcore/sample.js`: a seeded generator, gamma and Dirichlet sampling, shared by any
  module that needs repeatable draws.

### Changed

- **Faster atlas freshness checks.** `forge atlas build` and the staleness check skip reading a
  file whose size, modification time, change time (ctime) and inode all equal the ones the last
  build recorded, unless the file changed within 2 seconds of that build. On this repository
  (1,240 files) `isStale()` took about 30 ms, against about 280 ms when it read every file
  (`node bench/atlas_stale.mjs`, measured on a loaded machine). Limit: a file system that
  reports stale or constant times (some NFS attribute caching, some FUSE mounts), or a Windows
  program that sets the NTFS change time back after an edit, can hide an edit until the file
  changes again. Recovery: delete `.forge/atlas.cache.json` to force a full re-read. The first
  build after upgrading re-reads every file once.
- **The capture hook no longer loads the verifier.** Recording the session trail on each tool
  call used to pull in `src/verify.js` and through it the substrate and the atlas (75 modules).
  `computeCodeState` and `evidenceMac` moved to `src/code_state.js` and `src/evidence_mac.js`;
  `src/verify.js` re-exports them, so existing imports keep working. A real hook payload now
  loads at most 30 modules.
- `forge verify` and `forge precommit` have a usage line in `--help`.
- The cortex hook entry loads each mode's modules when that mode runs. For a payload without a
  session id the capture mode loads 21 modules instead of 89; with a session id it still loads
  75, because `src/session.js` imports `src/verify.js`.
- Run by hand inside forgekit's own repository, `forge test-select` now uses the derived
  JavaScript profile: `src/cli.js` alone is `medium`, not `high`. Forgekit's CI is unchanged; it
  passes forgekit's own patterns through `scripts/smart-test-select.mjs`.
- Added public ForgeKit guides for installation, the edit-and-verify workflow, agent integrations and contributing. The homepage, GitHub README and diagram gallery link to the guides. GitHub Pages now publishes a project sitemap.
- The `discovery-visibility` skill is rewritten around the five pillars, with what the audit
  checks and what a person has to do for each.
- The llms.txt note now says what Google's AI optimization guide says: such files are not
  needed and Google Search ignores them. Whether other AI engines read llms.txt is unverified.
- The FAQPage finding no longer suggests a Google rich result: Google stopped showing FAQ rich
  results on May 7, 2026. The markup is still checked.

### Removed

- **Node.js 20 support.** Node 20 reached end-of-life on 2026-04-30. ForgeKit now needs
  Node.js 22 or newer: `package.json` `engines` is `>=22`, and CI tests Node 22 and 24.
  `forge doctor` reports Node 20–21 as a warning (end-of-life, no longer tested) and anything
  older as a failure. Node 22 itself reaches end-of-life on 2027-04-30.

### Fixed

- **No advisory on a bare slash command.** A prompt that is only a slash command (`/forge:help`,
  or its expanded `<command-name>` form) no longer gets the substrate advisory, the evidence
  block or a déjà vu line; a slash command with arguments is advised on its arguments only. The
  list of wrapper tags that UserPromptSubmit hooks skip now lives in one module,
  `src/prompt_wrappers.js`, instead of two lists that had drifted apart.
- `ROADMAP.md` no longer says decision maths replaces every keyword heuristic, and the pull
  request template no longer names Node 18 or asks for edits under `[Unreleased]`.

## [1.32.0] - 2026-11-29

### Added

- **`forge quota`** (Labs): every coding agent's usage limits, and a plan that finishes the work
  before they run out.
  - The meter reads what each agent writes on this machine:
    - Claude Code's 5-hour and weekly windows, from the status line's `rate_limits`;
    - limit hits, from the transcripts;
    - Fable 5.2's share of the weekly limit, estimated by price;
    - Codex's windows, from its rollouts;
    - Gemini and Kimi values recorded with `note`.
  - With two readings, each window shows its burn rate and when it runs out.
  - `plan` gives each queued task the lightest capable model or agent that fits under 85% with a
    margin. Otherwise the task waits for the reset. Room a reset would waste is called out, and
    Fable is kept for hard tasks within its weekly share. Costs are learned from finished tasks.
  - `claim` and `release` keep sessions off each other's tasks.
  - `autopilot` runs the most important approved task in its own worktree, in the agent's normal
    permission mode. It is a dry run unless `--go`, and it never pushes or merges. Approvals
    live in the user's state folder, not in the repository; it decides only on readings from the
    last 30 minutes; a failed run releases its claim; a rerun continues its branch.
- **The status line shows the usage windows** (`5h 87% 7d 41%`) and keeps each change for
  `forge quota`.
- **A `quota-watch` guard** adds one factual note per band (70, 85, 95%) as a Claude window
  fills, with the plan's rule for that level. It never blocks; `FORGE_QUOTA_WATCH=0` turns it off.
- **A `usage-windows` skill** carries the same rules to Claude Code, Codex, Gemini CLI and Kimi.
- **`forge md`** (Labs) checks the Markdown files an agent works from as one chain, and marks each
  needed or optional for this repository:
  - `AGENTS.md`: the commands it names must exist;
  - `CLAUDE.md`: short, and importing `@AGENTS.md` rather than copying it;
  - `SKILL.md`: a name that matches its folder, and a description;
  - `spec.md`, `plan.md` and `tasks.md` for each change in flight, with `forge sdlc analyze`.

  The `markdown-files` skill says what goes in each file.

### Fixed

- Session snapshots kept an edited file under a random-looking folder (a temp or cache folder)
  masked as a secret, so it could not be shown relative to the repository. A file path in the
  session log now keeps the key-format rules but not the entropy rule.

## [1.31.0] - 2026-11-29

### Added

- **`forge skills`: skill packs, pinned to one commit, scanned, installed for every agent.**
  `forge skills add <owner/repo>@<commit>` fetches exactly that commit with `git` (shallow,
  blobless, a timeout, no prompts, hooks or submodules, only the source's https transport). It
  checks out only the skill folders, requires `HEAD` to equal the pin and every checked-out
  file to hash to the commit's own blob, and reads each `skills/<name>/SKILL.md` (or
  `<name>/SKILL.md` at the root). `@<branch>` is resolved to the commit it names, and that
  commit is what gets recorded; an abbreviated or upper-case commit is refused rather than
  read as a branch. Only github.com is fetched unless `--allow-host <host>` names another.
  Git runs apart from the caller's own git setup: it inherits only `PATH`, `HOME`, the temp
  dir, the locale, the Windows basics and the proxy and CA-bundle variables, never `GIT_DIR` or
  any other `GIT_*` variable, and reads no system or global gitconfig (so no `url.*.insteadOf`,
  credential helper or filter of the caller's applies).
- **`forge skills add gemini`: Google's gemini-skills as the first curated pack**
  (`google-gemini/gemini-skills@c4d0c62c1240e08a90546186bf320600ab6a039a`, Apache-2.0, the
  default-branch head on 2026-11-18, since the repository publishes no tags):
  `gemini-api-dev`, `gemini-api-cli`, `gemini-live-api-dev` and `gemini-omni-flash-api`.
- **Every file is scanned by the skill-gate before it is installed.** `SKILL.md` goes through
  the full gate (`forge scan`), every other text file through its heuristic, one finding per
  matching line. A critical finding blocks the skill and is printed with its file and line. An
  install line that pipes a remote script into a shell (`curl … | bash`, `wget … | sh`) blocks
  too, until `--accept-risk <skill>`; a binary file, which the scan cannot read, until
  `--accept-risk <skill>:binary`, and it is never installed executable. Each acceptance is
  recorded in the lock with the SHA-256 of the exact line or file, so a new or changed one
  asks again. `gemini-api-cli`'s own install line is the first case.
- **Refused before anything is written:** frontmatter that breaks the Agent Skills rules
  (`name` lowercase, digits and single hyphens, at most 64 characters, matching its folder;
  `description` required, at most 1,024); a symbolic link or submodule inside a skill; a path
  that could leave its skill folder (the whole pack); two paths that differ only in case; a
  pack over 10 MB or 2,000 files; a folder that exists but was not installed by
  `forge skills`.
- **One copy per skills folder, for every wired agent.** `.claude/skills/<name>/` for Claude
  Code; `.agents/skills/<name>/` for Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Pi,
  Kimi Code and Hermes Agent. The agents are the tools `forge init` recorded (else the hook
  hosts, else the agents detected), narrowed by `--host`. Files are copied, never linked, with
  the upstream `LICENSE` and a `SOURCE.md` naming the repository, commit, path and licence.
- **`.forge/skills.lock.json`, meant to be committed:** per skill, the source repository, ref,
  commit and path, the licence (the skill's `license`, `plugin.json`/`package.json`, or the
  `LICENSE` text), the hosts and folders, the SHA-256 of every installed file, accepted risks,
  high findings and the install time. It is checked on every read: an entry whose folder is
  not `<a skills folder>/<name>`, or whose host, repository, commit, paths or digests break
  the same rules, is refused, so an edit to the committed lock cannot point `remove` or
  `update` at another folder or host.
- **`forge skills list`** re-hashes every installed copy and reports changed, added and deleted
  files as drift (exit 1). **`forge skills update [<skill>|gemini] [--to <commit|branch>]
  [--yes | --dry-run]`** re-fetches at the new pin and prints the files that would change and
  the new scan findings; it applies them only with `--yes` or a yes at an interactive
  terminal, and otherwise writes nothing and exits 1. It never overwrites local changes and
  names, without installing, a skill new upstream. **`forge skills remove <skill>`** deletes only the folders the lock says it
  installed (`--force` when their files changed); a skill a person wrote is never touched.
- **The hooks carry LangChain's harness changes to every host.** LangChain moved its agent from
  52.8% to 66.5% on Terminal Bench 2.0 with the model held fixed by changing only the harness:
  loop detection, a pre-completion check, local context, budget warnings and build/verify
  guidance. Each now reaches the model as context from ForgeKit's hooks, never as a new block,
  and each has its own switch.
- **Edit-loop nudge.** The capture hook counts edits per file from the session's events (Edit,
  MultiEdit, Write and NotebookEdit of one path together; shell calls never dilute the count).
  On the 4th edit of one file, then the 8th and so on, once each, the model reads: "You have
  edited <path> 4 times in this session. Consider reconsidering your approach: re-read the error
  and the task, and change approach rather than make another small variation."
  `FORGE_LOOP_THRESHOLD` sets the count (default 4; `0` turns it off).
- **Spec check in the completion gate.** When code changed, the gate's one block per session
  also quotes the request that opened the session and the anchored goal. It asks the agent to
  list the request's requirements, check each against what it actually ran (run the tests and
  read the full output), fix what falls short, then finish. The request is the session's first
  prompt that asks for something, kept in `.forge/sessions/<sid>.ask`, secret-redacted and cut
  to about 600 characters. There is still one block. `FORGE_SPEC_CHECK=0` drops the check, and
  `FORGE_STOPGATE=0` still turns off the gate.
- **Local context at session start.** The detected stack (languages, package managers, the test
  command and `forge verify`), a map of the working directory and the versions of node,
  python3, git and the test runner. The map lists top-level entries and one level below, skips
  build and VCS folders, and names about 60 entries, counting the rest. Versions come from
  `--version` with 2 s each, cached per session, and only from a PATH directory outside the
  project (a `node_modules/.bin` or `.venv/bin` that `npm run` or an activated venv puts first
  is skipped). The block ranks below the handoff snapshot and fits in the room the earlier
  blocks leave under the 12000-byte cap. A resume skips it.
  `FORGE_LOCAL_CONTEXT=0` turns it off.
- **A snapshot before compaction.** Claude Code, Codex, Cursor, Copilot and Kimi get a
  `PreCompact` hook, and Gemini CLI gets `PreCompress`. Each host's docs list that event; Devin
  and OpenCode get none. The hook writes one marked, timestamped section into `.forge/state.md`:
  the goal, the files this session edited, the last failing command, the latest decisions and,
  in Claude Code, the open todos. A handoff's own sections stay byte for byte, and the next
  `forge handoff` replaces the automatic section. SessionStart(compact) injects it again. The
  hook prints nothing (Claude Code reads that stdout as instructions for the summary) and
  never blocks. The completion gate does not count the automatic snapshot as the agent's state
  record: it compares the part of the file outside the snapshot section with what the last
  automatic write left, so any number of compactions with no agent edit still owe a record.
  The manifests, budgets (`PreCompact`: 2000 bytes), hook timeouts and the host-hooks table
  now include the event. `FORGE_COMPACT_SNAPSHOT=0` turns it off.
- **Diagnostics after an edit.** After formatting, `format-on-edit` returns the first 40 lines
  of the edited file's own findings. It runs `ruff check` (never `--fix`), `biome lint` with
  the project's Biome config, or ESLint when the project's config is data (strict JSON that
  loads no plugins, parser or shared configs). It also runs `tsc --noEmit -p` for the nearest
  `tsconfig.json` (10 s, this file's errors only) and `node --check`. The run takes about
  12 s in all. A missing tool or a clean file says nothing. A tool comes only from a PATH
  directory outside the project, so the project's own binaries never run.
  `FORGE_EDIT_DIAGNOSTICS=0` turns it off.
- **Session budget warnings.** `FORGE_SESSION_MINUTES` (wall clock from session start) and
  `FORGE_SESSION_TURNS` (tool calls) each warn once at 50%, 75% and 90%: "75% of this session's
  budget used (12 min left): finish the required work and head for verification." Unset, they
  are off.
- **`forge steer "<text>"` redirects a running agent from another terminal.** It queues a
  message for the project. The next tool event there (an edit's PreToolUse, or any
  PostToolUse) carries it once, labelled `[The person added while you worked]`, and clears it.
  `--list` shows the queue and `--clear` empties it. A host whose event cannot carry context
  leaves it queued for one that can. The queue lives in the per-user state directory
  (`steer/` under `FORGE_HOME` or `$XDG_STATE_HOME/forgekit`), keyed by a hash of the project's
  real path, mode 0600. A file inside the project is never read as a steering message, since a
  repository can ship one, and `--list` reports an old in-project queue as ignored. A message
  that looks like a credential or an instruction override is refused when queued and withheld
  when read. `FORGE_STEER=0` stops delivery.
- **The Workflow rules in `AGENTS.md` are now the build-and-verify loop** ("Workflow: build and
  verify"): Plan & Discover, then Build (tests if none exist, real inputs over heavy mocking),
  Verify (run the tests, read the FULL output, compare against the task spec, not your own
  code) and Fix. They add "your work will be checked by programmatic tests: follow named file
  paths, names and formats exactly". The Testing section's rules were folded in, so the default
  `AGENTS.md` stays under the 12 KiB sync budget (12146 bytes on disk for a new repo, 4 more
  than before). Two clauses went, each said elsewhere: "skip planning for one-line fixes" and
  "show the command + output" (the cognitive-substrate rules still say to show the output before
  claiming done). The section id `workflow` is kept, and a `disableSections` entry naming the
  old `testing` id, `Testing` or the old title `Workflow` still drops the section. The
  SessionStart orientation states the same loop.
- **`forge batch`** (Labs) runs one repo-wide change as parallel workers in the six moves of Anthropic's parallel-build guide: `plan` splits it into units with exclusive file ownership (a file two or more others import becomes a contract unit the rest wait for), `approve` binds an approval to the plan's hash, `isolate` gives each unit a git worktree and branch with its `.worktreeinclude` files and a port, `brief` and `run --host claude --budget-usd` hand out the work, `check` fails a unit that changed a file it does not own, `integrate` merges every unit in a throwaway worktree and runs the combined check, and `clean` removes clean worktrees (only under `.forge/worktrees/<id>/`) while keeping branches. Every step that runs the plan's commands refuses an unapproved plan. It never merges into your branch or pushes. A new `parallel-build` skill covers Claude Code's `/batch` and the same flow on other hosts.
- **A two-pass humanizer with a validation gate.** `forge humanize check <draft> <rewrite>` runs four checks (locked facts kept, including dates; no taboo phrase; natural-rhythm score and sentence range per preset; limited drift) and the 8-criteria rubric, and exits 1 on a failure. Presets: general, blog, email, docs, social. `forge humanize taboo add|list` grows a per-project list of AI tells in `.forge/humanize/taboo.json`; a file that does not parse is an error, never overwritten. The rewrite loop runs the gate after each pass and goes back for another pass while it fails. The lexicon gains abstract verbs and template structures. The `writing-voice` pack routes a draft through diagnosis, reconstruction and validation, and adds `rubric.md`, `edit-library.md`, `taboo-phrases.md` and `fact-preservation.md`.
- **`forge loop`** (Labs) is a two-model agent loop. A strong model plans the task and checks each step, answering DONE or `FIX: <what to change>`. A fast model does each step. A step still not approved after `--max-fixes` rounds is marked blocked, and the command exits 1. On the Gemini Enterprise Agent Platform (`--backend gemini`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`), it follows Google's documented pattern: `gemini-4-neon` plans at thinking level high, `gemini-4-hydrogen` works at medium, every Interactions API call is stored, and each worker call carries `previous_interaction_id` set to the planner's last decision. Elsewhere it uses forgekit's own providers, with the opus tier planning and the haiku tier working, and passes the plan and approved results in each prompt as data. It prints its call limit first, saves the transcript to `.forge/loop/<id>.json`, and runs no tool, command or edit. A new `two-model-loop` skill does the same split with Claude Code subagents on a cheaper `model`.
- **`forge appstore`** (Labs) checks an app before App Store or Google Play submission. It reads files only: Expo, React Native, Flutter, Capacitor, native iOS and native Android projects. On iOS it flags protected resources requested without a purpose string (from Info.plist, Xcode's `INFOPLIST_KEY_*` build settings or app.json; code or packages that only may need one are a warning), empty or placeholder purpose strings, a missing privacy manifest, required-reason API categories used but not declared (the ITMS-91053 rejection) or declared without an approved reason (all five of Apple's categories and their reason codes), tracking that disagrees with the manifest, account creation without in-app deletion (5.1.1(v)), a third-party login without an equivalent option (4.8), placeholder text and a missing privacy policy link. On Android it flags the app module's `targetSdk` below 36 (35 for Wear OS and Automotive, 34 for TV; a variable is followed to the root Gradle file, gradle.properties or the version catalog), restricted permissions that need a Play Console declaration, debuggable and cleartext builds, and the permissions to cover in Data safety. Each rule is forgekit's own text, cites Apple's or Google's page and the date it was checked (`forge appstore rules`), and exits 1 on an error. `--with "<command>"` also runs a checker you installed yourself. A new `appstore-review` skill walks the submission.
- **`forge sdlc`** (Labs) runs the artifact chain of Anthropic's AI-native SDLC playbook. `intent` starts a change as `intent/<date>-<slug>/intent.md` from the playbook's template (problem, proposed outcome, affected users and systems, constraints, open questions) and never overwrites. `check` fails an `intent.md`, `spec.md` or `plan.md` that lacks a required part, leaves one empty, or holds placeholder text. `status` reads each change's stage, intent→spec and spec→plan hours, and the intent edits after the spec from git. `band` is a deterministic control band: mean and σ over a rolling window, Western Electric rules, and tiers with tools and routes from `bands.json` (the playbook's `bands.yaml` fields). It exits 2 on a breach at the diagnose or propose tier, and `--write-intent` writes the breach as the next `intent.md`. It never calls a model. A new `ai-native-sdlc` skill maps the six stages to forgekit and names who approves each gate.
- **`forge aios check`** (Labs) runs the final checks of an AI operating-system guide in code: the nine sections, 3 to 5 agent blueprints each with purpose, system prompt, responsibilities, inputs, outputs, tools, success criteria and guardrails, every agent in the workflow, a named human approval point, a 7-day plan covering every day, and no placeholder text. A new `ai-os-designer` skill turns one business goal into that guide (the leanest agent team, workflow, prompts, tools, QA and approval points, launch plan) from a template.
- **`forge vault`** (Labs) is the mechanical side of a second brain kept in a folder of markdown notes (`inbox/`, `notes/`, `people/`, `projects/`, `sources/`, `daily/`, `index.md`). `init` creates the layout without touching what exists. `check` runs the monthly clean-up: broken links and notes missing their folder's parts are errors; fewer than two links, orphans older than six months, duplicate titles and an index over 200 lines are warnings; waiting inbox items, UNVERIFIED claims and notes the index cannot reach are notes. `ask` returns the notes that answer a question with quoted lines and paths. `resurface` brings back an older note that fits current work. `digest daily|weekly` gathers what was filed, open promises and the strongest unlinked pair, and `--write` saves it without overwriting. It is local and offline. A new `second-brain` skill does the filing, linking, answering from notes only, and the daily, weekly and monthly rhythm.
- **`forge standup`** (Labs) puts every local Claude Code, Codex and Mistral Vibe session on one board: working, needs you (a turn ended, a tool call waiting on a permission prompt, a Codex approval), blocked (an API error, a failed tool), stalled or idle, most urgent first, each with the reason and its sub-agents (a sub-agent's own metadata marks it done). `history` lists past sessions with start, duration and sub-agents; `watch` refreshes the board in the terminal. It reads the head and tail of each session file under `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `VIBE_HOME`, sends nothing and spends no tokens; every status is labelled inferred. `forge dash` gains a Standup page, served only on loopback; the GUIDE has a VS Code task that keeps `forge standup watch` open.
- **`forge uicheck scroll`** checks scroll-driven pages at scroll checkpoints (`--at`, default 0/25/50/75/100%) and widths (`--widths`, default 1280 and 390 px). It saves a screenshot per checkpoint to `.forge/uicheck/scroll/` and reports animated elements that never change, sideways overflow (an error on a phone) and motion under `prefers-reduced-motion: reduce`. It uses `visual`'s optional Playwright tier and loopback-only URL rule. A new `scroll-story` skill builds such pages with CSS scroll-driven animations (entry reveals, layered parallax, self-drawing SVG paths, pinned horizontal reels, cross-element scenes), with feature detection, reduced-motion handling, an original example page, and a full-source handoff prompt for Lovable, Bolt, v0 or Cursor.
- **`forge harness map`** reports the coding-agent harness diagram as coverage for the repo: interactive (steering queue, priority gate, streamed events), headless core (context and compaction, agent loop, providers, memory, skills, sandbox, permissions, MCP, LSP), remote (runtime, CLI/CI, cron and webhook triggers, parallel runs) and evals (benchmarks, regressions, replays, telemetry). Each part is set, provided by the host, or missing with the evidence and what to add first. It reads files and environment variable names only. A new `agent-harness` skill explains the parts and the order to fill the gaps.
- **The eight human-in-the-loop controls in `forge harness`.** `controls` reports approval gate, confidence routing, sampled review, exception queue (pending approvals against an SLA), escalation path, dual control, audit replay and kill switch against the risk tiers in `.forge/controls.json`, naming each gap and every action whose tier lacks a control; it exits 1 while a gap remains. Dual control: a profile's `dual` tool list makes an approval need two different `--by` names (`approvals grant <id> --by <name>`), and one denial denies; single approvals are unchanged. `pause`/`resume` is a kill switch supervised runs obey at their next step (`killed`, resumable), and `resume --rehearsal` records the drill. `sample` draws a reproducible review slice of recent runs. A new `agent-controls` skill covers each control, when to use it and what to watch.
- **An agent directory for the `ai-os-designer` skill.** `references/agent-directory.md` lists 30 agents in six jobs (sales and lead generation, content and marketing, automation and operations, customer support, research and productivity, coding and building) with what each automates and who it suits, as an infographic of 2026 states them (credited and dated, marked "check current capabilities and pricing"). It adds the "which one do I need" table, agent versus chatbot, and the safety check before an agent gets access. The skill's tool step links it.
- **`forge sdlc fence`, `living` and `usage`** for an AI-SDLC on GitHub where agents draft and people approve each phase. `fence --agent <name>` fails when an agent's change since `--base` (from the merge base, uncommitted and untracked files included) touches files outside its folders in `fences.json`. `living` fails when code changed without a spec, design note or code map in the same diff. `usage add` logs a phase's tokens and cost to `.forge/sdlc/usage.csv`, and `usage report` sums them per issue and phase. The `ai-native-sdlc` skill gains a GitHub, Slack and Vercel section with a sample workflow.
- **`buildHttpRunner` takes `maxTokens` and `pin`.** `pin` makes a model a person named win over `ANTHROPIC_MODEL` and the provider's default. `httpModelFor()` reports which model a call will use. Existing callers behave as before.
- **`forge brief`** (Labs) writes the eight-part prompt for a deliverable as a file to fill, and checks it in code. The parts are: the task and what success means, the context files to read first, a reference with its patterns written as Always/Never rules, a success brief (type and length, the reader's reaction, what it must not sound like, what success means), the rules, clarifying questions before execution, the 3 rules that matter most with a plan of at most 5 steps, and alignment before work. `new` never overwrites. `check` exits 1 on a missing or empty part, a task with no success criteria, a reference with no Always or Never rule, an unanswered success-brief question, a plan over 5 steps, or a placeholder left. A new `prompt-anatomy` skill says when the full structure earns its length.
- **`forge gantt`** (Labs) turns a JSON plan into a schedule and an interactive Gantt chart. The scheduling is done in code: a working-day calendar with weekdays and holidays, each task after its dependencies, and CPM for each task's early and late start, its slack and the critical path. A plan that cannot work fails with the reason (unknown dependency, a cycle and its tasks, a date that does not exist). The page is one HTML file with no network, and a Content-Security-Policy that allows only its own script and style. Bars can be dragged to move and resize. The arrow keys move a bar, and Shift with the arrow keys changes its length. The fields edit a task without dragging. Dependent tasks reschedule with the same `computeSchedule` the CLI runs. The page also has dependency arrows, the critical path marked, a today line, day and week zoom, group rows, progress, undo, Export JSON, and light and dark themes. `--json` prints the schedule. `--from batch <id>` and `--from sdlc` chart a forge batch plan or the intent/ changes.
- **`forge discover-audit`** (Labs) checks whether search engines and AI answer engines can find, read and cite a site. It reads a site folder, or a URL on loopback (or anywhere with `--remote`). It checks robots.txt for each crawler by the token its vendor documents, checked on 2026-11-29: Googlebot, Bingbot and Applebot for search; OAI-SearchBot, Claude-SearchBot and PerplexityBot for AI search; GPTBot, ClaudeBot, Google-Extended, Applebot-Extended and CCBot for training; and the user fetchers. The matching follows RFC 9309. A blocked search crawler is an error, a blocked AI search crawler a warning, and a blocked training token only a note. It also checks the sitemap and llms.txt (labelled a proposal), each page's title, description, canonical, noindex, Open Graph, lang and h1, and the structured data: broken JSON-LD, a missing Organization, LocalBusiness or Person and their fields, and an Article without author and dates. Further checks cover name, address and phone consistency and answer-ready question headings. Each finding links to its source. `track add|report` keeps a dated log in `.forge/discovery.jsonl` of whether the brand appeared for a query on each surface, and reports the weekly share and trend. forgekit sends no queries itself. A new `discovery-visibility` skill covers multi-platform discovery: search and AI, communities, app stores, social proof and the weekly review.
- **`forge peer`** (Labs) lets two people's agents ask each other questions, with a person approving every message that leaves. Each machine has an X25519 and an Ed25519 key, kept owner-only outside the workspace. The people exchange invite codes, then compare a 30-digit safety number by voice. Each message is sealed for one recipient with a fresh X25519 key, HKDF-SHA256 and AES-256-GCM (with the header as associated data), and the whole envelope is signed with Ed25519. Envelopes are refused for a bad signature, an unknown sender, the wrong recipient, a replay, a stale or future time, or failed authentication. Envelopes travel through a shared folder or a `forge peer serve` mailbox that stores only ciphertext. The mailbox takes per-person tokens (hashed and printed once), accepts envelopes only as the poster's own fingerprint, only for people with a token, and at most 100 waiting per sender and box. It lets only a box's owner read it, and listens on loopback. Clients require https off loopback, never follow a redirect, and read a token only from a FORGE_PEER_ variable. `ask` and `reply` only queue, with escapes and invisible characters removed. `approve` refuses without an interactive terminal, and sends only after a typed yes, bound to a hash of the text it showed. `inbox` stores each message before removing its envelope, so a failure part-way neither loses nor repeats one. `inbox` shows received text with escapes, bidi and invisible characters removed, framed as data, not instructions. A new `peer-agents` skill covers the agent's side, including a deny rule for `forge peer approve`.
- **Planted instructions are flagged where the agent reads them.**
  - A new advisory `injection-watch` guard runs after `Read`, `WebFetch` and MCP tools. It adds a
    factual note next to a result whose text is written to steer an AI agent, and never blocks or
    rewrites it. A shell prefilter skips Node for ordinary output.
  - The patterns moved to `src/injection.js`, shared with `forge crawl`. They now catch forged turn
    markers: a system-reminder tag, ChatML and Llama turn tokens, and "Human:" / "Assistant:" turns.
    They also catch "ignore your rules" phrasing.
  - Motivated by qybaihe/bla (MIT), a tool that plants such text in release files; nothing of its
    code was used.
- **`forge release-check <dir>`** (Labs) reads a build or publish folder offline and reports, by
  path and count, what it would leak:
  - source maps carrying the original source (also inlined), and `sourceMappingURL` lines;
  - environment files, private keys and key stores, and registry tokens;
  - debug symbols and a `.git` folder;
  - credential-shaped strings.

  It never prints a secret and exits 1 on an error. Add it to `ship.checks` to run it in
  `forge ship`.
- **Two worked AI operating-system guides** for the `ai-os-designer` skill: a research desk
  (cited client briefs with a separate checker) and a support desk (triage, help-centre answers,
  queue watch, with people approving every billing, deletion and outage reply). Both pass
  `forge aios check`, and a test keeps them passing. Tools are named by kind, never by vendor.
- **`forge vault` reads Obsidian vaults** (any folder with `.obsidian/`):
  - YAML front matter with lists (`tags`, `aliases`);
  - wiki links that resolve through aliases;
  - the templates folder from its settings skipped;
  - a free-form vault held only to broken links and duplicates. The layout rules apply where the
    vault uses forge's folders.

  **`forge vault diff`** shows word by word what changed in the notes: since `--snapshot`, or
  through git. The `second-brain` skill now snapshots before editing and reviews the diff after.
  Motivated by YishenTu/claudian (MIT), an Obsidian plugin for coding agents; forgekit stays a CLI
  and ships no plugin.
- **Spec-driven steps in `forge sdlc`**, deterministic and with no model call:
  - `constitution`: MUST / SHOULD rules every plan answers;
  - `spec` and `plan`, scaffolded from the intent;
  - `clarify`: `[NEEDS CLARIFICATION]` marks, open questions, and vague words with no measure;
  - `tasks`: `tasks.md` from the plan, with `[P]` for tasks that share no file;
  - `analyze`: every requirement has a task and a test, and every rule is answered. CRITICAL, HIGH,
    MEDIUM and LOW findings; exit 1 on CRITICAL, including a spec or plan still in its template;
  - `converge`: the spec, the tasks and the diff against each other. It appends a task for a
    changed file no task names, a requirement no task serves, an unchecked spec item, and a
    requirement that names a file the diff deletes;
  - `bug "<symptom>"` and `bug check --run`: verified only with a recorded red-to-green test that
    passes now;
  - `issues --create`: one GitHub issue per open task via `gh`, the number written back.

  New `spec-driven` and `spec-clarify` skills drive the flow with a person at each gate. The flow
  follows GitHub's Spec Kit (MIT); the code and templates are forgekit's own.
- **`forge scan --config` reads the instruction files and grades the result.**
  - It now reads `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursorrules`, the Copilot instructions,
    and the agents, commands and skills in the repository and at home.
  - It flags forged turn markers (critical), and these at high: instructions to ignore earlier
    rules, fake tool calls, invisible or bidi characters, and fetch-and-run, exfiltration or
    destructive commands. Code blocks are skipped; HTML comments are read.
  - The audit gets an A–F grade, and `--format sarif|md` gives SARIF 2.1.0 or a Markdown report.
- **`forge skill mint "<name>"`** (Labs) drafts a SKILL.md from admitted guides, outcome-confirmed
  lessons, and fix or revert commits, filtered by `--topic`. Every rule names its source. The draft
  is scanned with the skill-gate rules, and `--write` saves it to `.claude/skills/`, never over a
  critical finding.
- **A new `issue-review` skill** turns a GitHub issue into a reproduced, mapped plan. It never
  comments or pushes on its own.

  These three fill gaps found against ECC (affaan-m/ECC, MIT): its AgentShield checks, its skill
  creation from history, and its issue review. The code is forgekit's own.
- **Review fixes for this wave.**
  - The `injection-watch` prefilter catches phrases split by a newline, a tab or a Unicode space,
    as the hook JSON carries them, and no longer matches the hook's own `tool_use_id` key. Its note
    names the kinds of text and their counts and never quotes the planted words back.
  - `forge scan --config` no longer flags a byte-order mark at the start of a file, the joiners
    Persian, Hindi and emoji need, or the marks in Arabic text. It reads an indented fence, or one
    never closed, as code.
  - `forge vault diff` keeps notes named in Arabic or with accents in git mode.
  - `forge release-check` reports a file or folder it cannot read instead of stopping, and shows a
    source map URL without its query.
  - `forge sdlc analyze` no longer counts a rule worded with "passes" as its own answer.
- **`forge gemini`** (Labs): Gemini's media and research tools through its Interactions API,
  with Node's own `fetch`.
  - Commands: `image`, `tts`, `music`, `video`, `analyze -i <file>`, `transcribe` (md, srt, json
    or text), `research` (Deep Research), and `result`, `cancel`, `jobs`, `models`.
  - Each call is estimated from a price table checked on 2026-11-29. It sends nothing without
    `--yes`; `--max-usd` and a spent daily `forge budget` refuse it; `--dry-run` prints the body.
  - Outputs are written inside the repository, never over a file, each with a `.json` sidecar.
    Background jobs are kept in `.forge/gemini/jobs.jsonl` and resume after a restart.
  - `FORGE_GEMINI_BASE_URL` points it at a proxy or a test server. A `gemini-media` skill shows
    the agent when to use it and to ask before spending.

  The command set follows google-gemini/gemini-api-cli (Apache-2.0); the code is forgekit's own.

### Changed

- The skill-gate's heuristic findings carry a stable rule `id` (`curl-pipe-shell`,
  `prompt-injection`, `credential-exfil`, …) beside `sev` and `msg`, so a caller can tell one
  class of finding from another.
- `FORGE_NET_TESTS=1` now survives the test suite's environment scrub: it runs the tests that
  reach a real network host (today, the fetch of the real Gemini pack), which are skipped
  without it.
- **No default daily budget.** Without `forge budget set --daily N` or `FORGE_COST_CEILING`, there is no daily ceiling and the cost guard never asks. The shipped $10/day was passed by noon on agent-heavy days, so the question came all day and stopped meaning anything. Alerts, per-task budgets and the opt-in breaker are unchanged, and `forge budget clear` now leaves no ceiling.

### Fixed

- The docs check counts `FORGE_NET_TESTS` as the test harness's own opt-in, not a phantom
  variable, so the release notes can name it.
- **The doom-loop guard's warning reaches the model.** It wrote to stderr and exited 0. A
  PreToolUse hook's stderr reaches nobody then, so the warning never reached anyone: the B8
  class of bug `cost-budget.sh` describes. It now emits `additionalContext`, once per threshold
  crossing. It also leaves edits to the per-file count and treats an edit as a fresh start, so
  edit, test, edit, test is no longer flagged. It now warns when one command runs four times
  with nothing changed in between.
- **The identical-failure check sees Claude Code's failures.** Claude Code reports a failed
  shell call only as PostToolUseFailure, which never reached the session log. The same failure
  three times therefore never raised the doom-loop advisory, and the fail-then-pass lesson
  signal never fired. The failure hook now logs the run.

## [1.30.0] - 2026-11-29

### Added

- **Advisor-executor for supervised runs: a cheap executor runs the loop, and a strong advisor
  is consulted at the moments that matter, within a budget.** Off unless `harness/policy.yaml`
  has `"advisor": {model, provider?, maxCalls, maxTokens, triggers}` (defaults: `maxCalls` 3,
  `maxTokens` 12000, all five triggers). The model must be served by a route that takes the
  `advisor` step. Loading the controls refuses an unknown key, a value out of range, an
  ambiguous route or an ineligible one. There are five triggers. With `ask`, the executor calls the
  internal `ask_advisor` tool with `{question, context?}`; the loop answers it without the
  gate's executor path, and a step records it with `via: "advisor"`. Once `maxCalls` are used,
  the tool returns a clear refusal. `failure` fires when the same tool fails twice in a row.
  `loop` fires on the third identical call (tool and argument digest), before the fourth
  stops the run. `checkpoint` fires on a `correct` verdict. `final` reviews a draft answer
  before verification. Its `revise` sends fixes back for another round, and its `accept` only
  passes the draft to the verifier, which still decides. The advisor reads a compact brief:
  the task, criteria, summary, last 12 step notes, trigger reason and question or draft, and
  never a full tool output. It answers `{assessment, nextSteps[], risks[], stop?}` or
  `{verdict, reasons[], fixes[]}`. The answer is validated, repaired if almost-JSON, retried
  once if malformed, then dropped and logged. Advice reaches the executor as a labelled,
  untrusted message that grants nothing. A test shows that advice claiming to allow a tool
  changes no gate decision. Advisor spend is counted in the run totals and in
  `usage.advisorCalls`, `usage.advisorTokens` and `usage.advisorCostUsd`, and stays within the
  run's budget. Each consultation logs `advisor.consulted` with trigger, outcome, tokens, cost
  and ms. `forge harness stats` adds `advisorCalls`, `advisorTokens`, `advisorCostUsd`,
  `advisorCostShare`, `advisorTriggers` and `advisorFinal`, and `forge harness status` shows
  `advisor`. With no advisor configured, runs are unchanged, and a test pins an existing
  scenario's event sequence.
- **`forge cache [report]`: prompt-cache efficiency from this project's Claude Code logs.** Over
  `--days N` (default 7) it reports, per session and in total: the hit ratio, cache reads over
  all input tokens (reads + writes + uncached); the dollars paid against the same tokens priced
  uncached, and the difference saved; and the prefill/decode split, input-side against output
  tokens, as shares of tokens and of cost. Prices are the published per-token rates with the
  existing cache ratios (write 1.25× input for 5 minutes, 2× for 1 hour, read 0.1×); a model no
  price list knows is counted in tokens and left out of every dollar figure. Subagent
  transcripts count with their session, but their turns form chains of their own.
- **Cache-busting turns, each with a likely cause.** A turn is a bust when it writes more than
  max(2× the chain's running median write, 5,000 tokens) and reads less than half of what the
  cache held after the turn before (that turn's reads plus writes). Each bust is reported with
  its time, turn number, the tokens re-written, what they cost, how much more that is than
  reading them back, and its cause: a compaction (Claude Code's `compact_boundary` line, the
  `isCompactSummary` message or the older `summary` line), a model switch, a pause longer than
  the TTL of the last cache write, or else an unexplained prefix change, which points to
  `forge cache prefix`.
- **`forge cache prefix`: a stable-prefix check of the instruction files sync writes.** It plans
  AGENTS.md, CLAUDE.md and Continue's managed rules copy byte for byte as `forge sync` would
  write them, splits them at headings, and marks a section volatile when two renders on the same
  day differ, when it changes with the date alone (rendered for the next day and a week on), when
  it is learned text (earned guides, project memory, lessons), or when it holds a timestamp, a
  date, relative time, "recent commits", a commit hash or a running count. It reports each file's
  stable-prefix bytes (≈ tokens) and hash, and keeps them in `.forge/cache/prefix.json` so the
  next run says whether the prefix changed and which sections did.
- **`forge_cache` MCP tool**: the report, or the prefix check with `form: "prefix"`, as JSON.
  Both CLI forms take `--json`.
- **More of MCP revision 2026-07-28 in forge-cortex**, on top of its skills, tasks and check-ins:
  - **Tool annotations.** Every tool now has a `title` and `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`, so hosts can run read-only calls in parallel.
  - **`forge_harness_run` asks first and can run as a task.** A client that can show forms gets a check-in naming the task and its acceptance checks before a run that can edit files. A client that opts into tasks gets the run back as a task, which runs in the server's own process; `tasks/cancel` stops it at its next checkpoint.
  - **No check-in for Claude Code.** Its own permission prompt and `--allowedTools` already decide each MCP call, and in `claude -p` it declares forms but refuses each one, which blocked a tool the person had explicitly allowed.
  - **No skills-as-prompts for Claude Code.** It loads the skills from the plugin already, so its handshake no longer advertises `prompts`; other handshake-era hosts still get each skill as a prompt.
- **`forge_batch` MCP tool** runs up to ten read-only forge-cortex tools in one call and refuses write tools.
- **Claude Code Code Mode support.**
  - **`forge codemode [status|on|off]`** (Labs) reports whether Code Mode would start here, naming the documented blockers, and writes `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` in `~/.claude/settings.json` with a backup.
  - **`secret-redact` now matches `REPL`**, Code Mode's tool. When it redacts a script's output it also drops `uncutOutputNote`, the path to the untruncated output.
  - **`protect-paths` checks a Code Mode script's shell commands** (`` $`…` `` templates) before the script runs.
  - **The prompt hooks ignore `poll_event` deliveries**, which is how Claude Code before v2.1.328 passed background code output to `UserPromptSubmit`.
  - **The crew agents list `REPL`** in their tools, so they use Code Mode when it is on.
- **`forge advisor test`** makes one live Messages API call with the configured main/advisor pair and the advisor tool (beta `advisor-tool-2026-03-01`). It reports `ok`, `refused` (exit 1) or `unverified`.
- **A steward skill for Claude Code's `/ship`.** `forge sync` writes `.claude/skills/steward/SKILL.md` (forge-owned between markers) asking `/ship`, `/steward` and PR Steward watches to run `forge verify` and `forge precommit` before each push, since watch pushes skip git hooks. The `ship` skill sends Claude Code 2.1.330+ to `/ship` and every other host to `forge ship`.
- **`forge sheet export`** (Labs) writes a forgekit dataset (months, sessions, spend, verify, ledger, decisions) as RFC 4180 CSV or TSV for Claude Sheets, Google Sheets or Excel. Text cells that look like formulas get a leading `'`.
- **`forge data`** (Labs) keeps named views over those datasets (count, sum or average per group over a recent window) in `.forge/data-views.json`. `certify` records who approved a view and a hash of its spec, and any change drops the badge. `forge dash` has a new **Data views** page that computes them live.
- **`forge board`** (Labs) turns the impact graph of a symbol or file, or the decision log, into JSON Canvas 1.0 or a Mermaid flowchart.
- **`forge dash` is installable as a desktop app.** It serves a web app manifest and 192/512 px icons drawn in code, its CSP allows `manifest-src 'self'`, and the page shows **Install app** when the browser can install it. No service worker caches the token-bearing page.
- **`forge meeting import`** (Labs) reads a WebVTT, SRT, Markdown or text transcript (such as a Claude Meetings export), finds decisions and action items, and records each as an unratified ledger claim citing its file, line and speaker. A new `meeting-ledger` skill does the same through the Claude Meetings connector.
- **Five method packs, 32 methods, ship as plugin skills.** `writing-voice` (humanizer and voice with its measurable design, messages and talks, replies for limited attention), `work-method` (eleven methods from clarifying a request to sizing the process), `change-safety` (security issues with a scanners table, impact analysis, breaking changes in stages), `ai-limits` (hallucination, memory, tokens, context) and `founder-methods` (eleven methods from role fit to choosing where to build). Each `SKILL.md` routes a situation to one method file and names the forge command that does the mechanical part; each method has principles, limits, tagged steps, a checklist, failure modes and an example. A test checks the links and structure and keeps the wording generic.
- **`forge humanize`** (Labs) measures a draft against the humanizer method: decoration, idle sentences, claim backing against a facts file, reader fit and distance from the author's own voice. `audit` lists each claim as backed or not, with questions for the author; `calibrate` stores the author's profile in `.forge/voice-profile.json`; `rewrite` runs up to three passes where a model proposes typed edits and code accepts only those that add no claim, keep the backed ones and do not lengthen the text. Load uses the `FORGE_EMBED` provider when set, else term-frequency cosine; claim backing is lexical unless `--llm`.
- **`forge doctor` reports the optional security scanners** (Trivy, TruffleHog, Semgrep, SkillSpector, Nuclei) with their versions, and warns on Trivy 0.69.4–0.69.6, the malicious builds of the March 2026 compromise (CVE-2026-33634), and on a SkillSpector install that carries the telemetry module of the malicious PyPI repackage (OSV MAL-2026-6561). Neither is executed to check it.
- **`forge scan` runs NVIDIA's SkillSpector on a skill file when it is on PATH**, static analysis only, and adds a DO_NOT_INSTALL (critical), CAUTION or incomplete scan (high) to the heuristic and snyk-agent-scan findings. It fails closed: a compromised copy, or an install whose files it cannot locate to check (it looks in the launcher's environment and the `pip --user` site), is never run, and an installed scanner that gives no verdict counts as a high finding, not a clean pass. `FORGE_SKILLGATE_NOEXTERNAL=1` turns it off with the other external scanner.
- **Direct LLM calls can carry the advisor tool.** `buildHttpRunner({ advisor })` and `callWithAdvisor()` in `src/llm.js` resume a `pause_turn`, and fall back to a plain call when the API refuses the pair.
- **Code Mode for supervised runs: one script instead of many tool round trips.** With
  `"codeMode": true` in `harness/policy.yaml` (off by default), a run offers `run_script`. The
  model sends an ES module whose default export is `async (tools) => result`; `tools` has one async
  function per tool the run's policy shows, plus `read_step` and `tools.log`, and the system prompt
  lists a JSDoc signature for each, generated from its `inputSchema`. Every call the script makes
  travels to the harness over stdio and takes the direct-call path: input hook, policy gate and
  profile, the `toolCalls` budget, output hook and a step file marked `via: "run_script"` with
  `scriptStep`. A refused call rejects inside the script, which can catch it and carry on; a call
  that needs human approval is refused instead of pausing the run; `run_script` cannot call
  itself; at most 4 calls run at once, numbered in the order they started. The script runs in a
  realm of its own (never a contextified host object, so no prototype chain reaches the host's
  `Function`) with no Node.js globals, no imports and no code generation from strings, inside a
  permission-model process with no file access, child processes, workers or environment, a 128 MB
  heap and a time limit; that process also drops `fetch`, `WebSocket` and its module loaders
  before the script runs, since Node 20–24 do not confine sockets. A regression test proves a
  script cannot reach `process` or open a socket. Only the script's status, a one-line ledger of its calls, its
  log lines and its returned JSON reach the model, within `scriptMaxOutputBytes`; the full outputs
  stay in the step files. New budget keys: `scriptTimeoutMs` (default 30000), `scriptMaxCalls`
  (50) and `scriptMaxOutputBytes` (20000). Each script logs a `codemode.script` event, and
  `forge harness stats` adds `scripts` and `scriptTokensSaved`, estimated as
  ceil(innerOutputBytes/4) − ceil(returnedBytes/4). In the test fixture, a script that read 8 log
  files and returned their 2 error lines kept 28,244 bytes of tool output out of the window for a
  404-byte result: an estimated 6,960 tokens (99%). `forge harness status` shows `codeMode`.
- **The embeddings cache stores int8 vectors, so it holds 13–15× more of them.** Each line of `.forge/embed-cache.jsonl` is now `{k, q, s}`: `q` is the base64 of an Int8Array and `s` one float32 scale (absmax/127). Old `{k, v}` float lines are still read, so an existing cache keeps working; new writes are quantized. Every vector a query gets is the dequantized one, whether it came from the provider or from disk, so a score never depends on whether the cache was warm.
  - **Error,** measured by `node bench/embed_quant.mjs` against float64 cosines on seeded unit vectors (a pool of 2,000, 200 queries, d=384 and d=1024): mean absolute cosine error 2.4e-4 to 4.2e-4 and at most 2.7e-3. With four dimensions 8× larger than the rest, the worst shape for absmax scaling, the mean was 7.3e-4 to 1.0e-3 and the maximum 7.7e-3. The top 10 agreed with the float top 10 on 98.0–99.6% of entries, and no query kept fewer than 9 of its 10.
  - **Capacity:** a line is 618 B at d=384 and 1,474 B at d=1024, against 8.1 KB and 21.8 KB for a float line. A 4 MB cache now holds 3,394–6,789 vectors at d=384 (it held 258–516) and 1,422–2,845 at d=1024 (it held 96–192). The range runs from just after a truncation to the cap.
- **`FORGE_EMBED_CACHE_MB` sets the cache cap; the default is now 16 MB.** At 16 MB the cache holds 13,579–27,158 vectors at d=384 and 5,691–11,383 at d=1024, so a 5,000-candidate pool fits at both. Values above 256 MB are clamped. The trade-off: every query reads the whole file. A full 16 MB cache costs 47 ms (d=384) or 54 ms (d=1024) for a 5,000-text lookup, against 21 ms or 19 ms for a full 4 MB float cache. A smaller cap reads faster and calls the provider more often.
- **The HNSW index (`src/hnsw.js`) is wired into `forge ledger query`, the MCP `forge_ledger_query` and `forge reuse query` above 5,000 candidates.** A query's `sim:` line reads `embed(cmd)+hnsw` (or `embed(http)+hnsw`) when the index served it.
  - **What it does.** It shortlists the top 200 candidates by cosine. Ledger retrieval asks for an exact cosine only for the shortlist and for claims whose Eq. 3 score at the shortlist's 200th cosine could still make the result. Reuse lookup skips unlisted candidates only when that cosine is below the 0.7 adapt bar. Every returned score is the exact one, and the results equal the exhaustive ones whenever the shortlist is the true top 200, which HNSW does not prove. The tests require the top 8 and top 10 to match the exhaustive ranking on at least 7 of 8 and 9 of 10, and `bench/hnsw.mjs` measured 8 of 8 on every query at 5,000. Below 5,000 candidates nothing changes.
  - **When it engages.** All four must hold: more than 5,000 candidates; every one embedded; `FORGE_EMBED_ANN` is not `0`; and `.forge/embed-hnsw-<provider-id>.json` already holds every candidate.
  - **Who builds the index.** Only the MCP server, which is long-lived and keeps the index in memory, builds it for `forge_ledger_query`. Any process run with `FORGE_EMBED_ANN=1` builds it too, and that is the only way a `forge reuse query` index gets built: reuse compares artifact specs, not the claim texts the server indexes. Each query spends at most 3 s adding vectors, then persists the index. A query that runs out of time answers exhaustively, and the next one carries on. Building 5,000 vectors took 9.8 s at d=384 and 24 s at d=1024 on a 4-core 2.3 GHz Xeon, so the index covers such a pool after about 4 or 9 server queries. A one-shot CLI query never builds. It uses an index only when that index already covers every candidate, and otherwise stays exhaustive and writes nothing. `FORGE_EMBED_ANN=0` turns the path off everywhere.
  - **The index stores float32 vectors,** the dequantized cache vectors normalized by `src/hnsw.js`. The graph, its 200th-cosine ceiling and the exact scores then all use the same vectors, and differ only by float32 rounding (about 1e-7). Storing the int8 codes would make the file smaller, but would change a tested, benchmarked index for a file the server loads once.
- **The honest limits.** At 5,000 candidates a resident index cuts the similarity work from 8.6 ms to 1.9 ms at d=384, and from 25 ms to 4.8 ms at d=1024. Reading a full 16 MB cache for that lookup costs more (47 ms at d=384, 54 ms at d=1024), so the embedding part of a server query (cache read plus cosines) is about 12% faster at d=384 and 25% faster at d=1024, not 4–6×. The ledger scoring around it is unchanged. A one-shot CLI query that loads a complete index is slower than the exhaustive pass: the load costs 16 ms at 5k/d=384 and 54 ms at 5k/d=1024, more than the 7 ms and 20 ms of cosines it saves. The index never shrinks: entries for claims that left the pool stay in the file, and each query fetches that many extra neighbours.
- **`forge sources search` is hybrid when an embedding provider is configured (`FORGE_EMBED`).** BM25 and the embedding cosine rank the same chunks, reciprocal rank fusion (Cormack et al. 2009, k = 60) fuses the two rankings, and maximal marginal relevance (Carbonell & Goldstein 1998, λ = 0.9) orders the top 64 so near-duplicate passages do not fill the budget. The result is packed into the existing token budget, at most 12 hits.
  - **Chunks:** every snapshot passage is re-split by `chunkText` (headings first, then paragraphs, then sentences; at most 300 estimated tokens, 40 of overlap).
  - **Citations:** each hybrid line reads `["source", "path:start-end", cachedAt] "text"`, and the span is the lines of exactly the text shown. For local text and code, the passage is replayed against the current file (only files that pass the same version and ignore checks as lexical hits), so trimmed blank lines and a file's final newline never shift a line number. Remote records count lines within the record, and PDF pages cite `path#page=N:start-end`.
  - **`--json`** adds `mode: "hybrid"`, `fusion` (`method`, `k`, `mmrLambda`, `chunks`, `embedded`) and, per hit, `lexicalRank`, `semanticRank` (1-based; null when that ranking lacks the chunk), `fusedScore` and `cite` / `lineStart` / `lineEnd`.
  - **Privacy:** chunk vectors are cached beside the private source state, outside the working tree.
  - **Unchanged without a provider:** with no provider, or with the new `--lexical` flag, the output is byte-identical to the previous release. `test/sources_hybrid.test.js` checks this against output recorded from the old implementation. When a provider is set but cannot embed the query, the same lexical result comes back with one warning line.
- **`forge ledger query --hybrid`** is a separate ranking mode, `rrf(eq3 lexical, eq3 embed)`. It fuses two complete Eq. 3 rankings by RRF: one uses MinHash/coverage as relevance, the other the embedding cosine. Recency, validity and scope therefore count in both. Eq. 3 is untouched, and so is the default query.
  - **Why a separate mode:** fusing relevance-only rankings would drop validity, so a contradicted claim could outrank a verified one. Writing an RRF value into `rel` would make a claim's score depend on the rest of the pool.
  - **`--json`** adds `rank` and, per result, `lexicalRank`, `semanticRank`, `lexicalScore` and `semanticScore`.
  - **Without an embedding for every claim,** it ranks exactly like the default query and says so.
- **`src/retrieval.js`: the shared, pure retrieval math.** It holds `bm25`, `rrf`, `mmr`, `chunkText` and `cosine` (which `embed.js` re-exports).
  - **One BM25:** sources' private index and crawl's frontier now both score through it. Sources' weights are bit-for-bit the old ones, checked on 50,000 seeded cases.
  - **Crawl:** its sum is now computed as idf·(tf-part) rather than (idf·tf·(k1+1))/denominator. That can move the unrounded priority by one floating-point step, but never its printed 4-decimal value or the frontier's order. This was checked on 400 seeded corpora, and the crawl tests are unchanged.
- **`node bench/retrieval.mjs`** measures recall@5 / nDCG@10 on a seeded, labelled synthetic corpus: 48 documents and 72 queries, split evenly into paraphrases BM25 cannot see, bare identifiers that a stand-in embedding conflates within their family, and both mixed. Results (seed 20261129):

  | system | paraphrase | identifier | mixed | all 72 |
  | --- | --- | --- | --- | --- |
  | BM25 alone | 0.000 / 0.000 | 1.000 / 1.000 | 1.000 / 0.962 | 0.667 / 0.654 |
  | embeddings alone | 1.000 / 0.987 | 0.604 / 0.443 | 1.000 / 1.000 | 0.868 / 0.810 |
  | RRF | 1.000 / 0.880 | 0.896 / 0.863 | 1.000 / 0.997 | 0.965 / 0.913 |
  | RRF + MMR (λ = 0.9) | 0.979 / 0.851 | 0.938 / 0.874 | 1.000 / 0.993 | 0.972 / 0.906 |
  | `sources search` end to end, hybrid | 0.979 / 0.851 | 0.958 / 0.876 | 1.000 / 0.990 | 0.979 / 0.906 |

  - **The hybrid beats both single rankings on the full set,** and did so on seeds 1–3 as well.
  - **λ was chosen by measurement.** At λ = 0.7, MMR cost recall: 0.896 against 0.965 for plain RRF, because a third of the facts have a second relevant document that restates the first. A sweep over λ ∈ {0.7, 0.8, 0.85, 0.9, 0.95, 1.0} on seeds 20261129, 1 and 2 put λ = 0.9 best overall. End to end it reached recall@5 0.97–0.99 and nDCG@10 0.91–0.93, against 0.90–0.94 and 0.88–0.90 at 0.7. It stays within about 0.01 nDCG of no diversity at all (λ = 1) and still demotes a passage that repeats one already chosen.
  - **The embedding is a deterministic stand-in, not a model,** so these numbers measure fusion on a constructed split, not a real model's quality.
- **forge-cortex serves skills, prompts and resources.** The skills the package ships
  (`global/tools/<name>/SKILL.md`) and the project's `.claude/skills` are listed through the MCP
  skills extension (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`), each with its
  frontmatter and a manifest of every file's `skill://<name>/<path>` URI, sha256 digest and size.
  `resources/read` returns a file and `resources/list` lists them all; every skill is also a
  prompt whose message is the SKILL.md body, with an optional `task` argument appended as the
  goal. Reads stay inside the skill folder: `..`, empty segments, absolute paths and symlinks
  that leave the folder are refused with -32602. Handshake-era clients get the same methods, with
  the extension declared under `experimental`.
- **Long forge-cortex tools run as MCP tasks** for a client that declares the
  `io.modelcontextprotocol/tasks` extension: `predict_impact`, `substrate_check`,
  `preflight_check`, `rank_code`, `scope_files`, `collide_check`, `dep_check`, and
  `forge_evidence`/`forge_develop` when given `web` terms. The call returns a task at once and
  the tool runs in a worker thread (two at a time); `tasks/get` polls it, `tasks/cancel` stops it,
  and it expires 30 minutes after creation. The task's record (never its arguments or result) is
  written to `.forge/mcp-tasks/` before the handle is sent, so a restarted server reports an
  unfinished task as failed instead of unknown. Other clients get the synchronous answer, as
  before.
- **Check-ins before durable writes.** For a client that declares form elicitation,
  `forge_remember`, `forge_ledger_ratify`, `forge_ledger_retract` and `forge_tool_install` first
  answer `input_required` with a form that shows exactly what would be written. Accepting writes
  it; declining or cancelling writes nothing and returns an `isError` result. The `requestState`
  is HMAC-signed with a per-process key, bound to the tool, the exact arguments and the client,
  expires after ten minutes and is single-use, so a forged or replayed one is refused with
  -32602. Clients that do not declare elicitation, and every handshake-era client, keep the
  previous behaviour.
- **`forge ship`: one resumable flow from a working tree to a green pull request.** It runs
  preflight → gate → commit → push → pr → review → ci → fix and records one status word per
  stage (done, skipped, blocked, failed, needs-fix, waiting) in `.forge/ship/state.json`. A
  re-run resumes where the last one stopped, and a stage whose input has not changed (the gate
  for the same tree, the push for the same HEAD, an open PR) is not repeated. `forge ship status`
  prints the stages, `--json` prints the state, and `--dry-run` prints what each stage would do
  and changes nothing. Exit 0 when shipped, 2 while CI is still running at `--timeout`, else 1.
- **Preflight and gate.** On the default branch ship creates `ship/<slug>` (or `--branch`)
  instead of shipping there, and it refuses a missing `origin`, a merge, rebase, cherry-pick or
  revert in progress, and a detached HEAD. The gate runs `ship.checks` from the forge config, or
  the detected checks (package scripts `check`, `lint`, `typecheck`, the repo's test runner —
  npm/pnpm/yarn, pytest, cargo, go — and a forgekit-managed repo's own `docs check`), without a
  shell and through `forge squeeze`, stopping on the first failure with its squeezed evidence.
  It refuses to ship a credential: the commit gate's blocking secret test runs over every
  commit on the branch (a key added and removed again is still in the pushed history), the
  uncommitted changes and the untracked files, and a staged secret-shaped path is refused.
- **Commit, push and PR.** Uncommitted changes are committed only with `--commit "<message>"`
  or `--commit-auto`, whose conventional subject comes from the change's changelog.d fragment
  (Added → `feat`, Fixed → `fix`) or its paths, plus the `ship.attribution` lines when set.
  Files git ignores and secret-shaped paths (`.env`, keys) are never staged, and the staged
  result passes `forge precommit` before the commit. The push is `git push -u origin <branch>`,
  never forced: when origin's branch has commits this one lacks, ship stops and says so. The PR
  is opened with `gh pr create` (draft unless `--ready`), titled from the commit subjects, with a
  body from the branch's changelog.d fragments, the gate results and the files changed, under
  the headings of `.github/PULL_REQUEST_TEMPLATE.md` when the repo has one. Without `gh`, or
  unauthenticated, ship prints the exact command and the body file, and stops.
- **Review, CI and fix.** The review stage runs `forge verify` on the branch's diff (`verify
  --deep` with `FORGE_LLM=1`) into `.forge/ship/review.md`; failing or weakened tests block
  before CI. CI is polled with `gh pr checks` every `--interval` seconds (default 30) for up to
  `--timeout` minutes (default 30). A failure's job log (`gh run view --log-failed`) is squeezed
  into `.forge/ship/ci-failure.md` with the command that reproduces it locally. With `--fix`
  (at most `--max-fixes` attempts, default 2) the failure goes to `forge harness run` as
  "make <check> pass", accepted when that command exits 0; then the gate runs again, the change
  is committed as `fix(ci): …` and pushed, and CI is watched again. With no model provider
  configured the fix brief is printed and the stage stops with needs-fix.
- **The test-tampering guard.** Before a fix is committed, its diff is refused when it deletes a
  test file, adds `.skip`/`.only`/`xit`/`@pytest.mark.skip`/`t.Skip`/`#[ignore]`, adds
  `--testPathIgnorePatterns`, `--passWithNoTests`, a pytest deselection, `continue-on-error:
  true` or `|| true` after a check, or removes assertions (the test-integrity comparison
  `forge verify` uses). The refused change is left uncommitted and reported in
  `.forge/ship/fix-refused.md`.
- **The `forge-ship` skill** (`global/tools/forge-ship/SKILL.md`) tells an agent when to run
  `forge ship` and how to act on each stopped stage, and on Claude Code 2.1.330+ points to the
  built-in `/ship` instead. It is not named `ship`, because the built-in `/ship` overrides a
  custom skill of that name.
- **`forge squeeze` knows what a command's output means: a filter per command, before the
  generic rules.** The command is detected from its argv (through `npx`, `python -m`, `uv run`,
  `bundle exec`, and git/kubectl/docker global options). git `status` (grouped by state, with
  counts), `log` (hash, author, subject), `diff`/`show` (one line of context, no index or mode
  headers, `+/-` counts per file, lockfile hunks omitted), `add`/`commit`/`push`/`pull`/`fetch`
  (one confirmation line, every error and its first hints), `stash list` and `ls-tree`; gh
  `pr view`, `issue view`, `pr checks` (failures first, with their link) and `run list`; cargo
  test/build/check/clippy (compile lines counted, a repeated diagnostic reduced to its
  locations), jest/vitest, pytest, go test/build, rspec, tsc, mypy and ruff (by file), eslint,
  golangci-lint and rubocop (by rule), dotnet build, make; npm/pnpm/yarn/bun/pip/poetry/uv/cargo
  installs (packages and errors only), pnpm list/outdated; docker ps/images, docker/compose/
  kubectl logs (repeats folded to their latest instance, last 80 lines and earlier errors),
  kubectl get, helm list, terraform plan (changed attributes only); ls, find, tree, grep/rg,
  diff, wc, cat/head/tail (passed through up to 400 lines); curl (body only), psql (rows without
  decoration) and aws (JSON with empty values dropped, then pruned). Measured on the realistic
  fixtures in `test/_squeeze_fixtures.js` (tokens = ceil(bytes/4)):

  | family | fixtures | tokens in → out | saved |
  | --- | --- | --- | --- |
  | git | 11 | 3,279 → 1,085 | 67% |
  | gh | 4 | 991 → 558 | 44% |
  | builds | 4 | 1,797 → 650 | 64% |
  | test runners | 4 | 1,593 → 515 | 68% |
  | linters and type checkers | 6 | 1,590 → 795 | 50% |
  | package installs and lists | 10 | 1,569 → 432 | 72% |
  | containers, clusters, terraform | 6 | 4,834 → 346 | 93% |
  | files | 7 | 14,008 → 5,638 | 60% |
  | curl, psql, aws | 3 | 3,085 → 794 | 74% |
  | all | 55 | 32,746 → 10,813 | 67% |

- **Guarantees, each pinned by a test.** A result is kept only if it cuts at least 20%;
  otherwise the command's output is printed exactly as it was, with no footer added. What
  `forge squeeze` prints, pointer and footer included, is never longer than what the command
  printed. A filter that throws falls back to the generic rules, and those to the raw output.
  The exit status passes through. A mutation test removes the never-worse check and confirms
  the suite fails.
- **`forge squeeze recall <id>`.** When output was cut, the full text is saved to
  `.forge/squeeze/raw/<sha256-12>.log` (the newest 200 files, at most 50 MB; the folder has its
  own `.gitignore`) and one line says `[full output: forge squeeze recall <id>]`. The text is
  passed through the secret redactor the commit gate uses before it is written, so a credential
  that was on screen is stored as `[REDACTED]`.
- **`forge squeeze gain [--daily] [--history] [--json]`.** Every run appends
  `{at, cmd, inTokens, outTokens, exit}` to `.forge/squeeze/gain.jsonl`: the program and a known
  subcommand, never an argument or any output. `gain` prints the totals, a per-command
  breakdown and a 30-day ASCII sparkline; `--daily` adds the daily table, `--history` the last
  20 runs.
- **An opt-in agent hook that routes shell commands through `forge squeeze`
  (`FORGE_SQUEEZE_HOOK=1`).** A plain command whose program has a filter is rewritten to
  `forge squeeze -- <command>`: in Claude Code with PreToolUse `hookSpecificOutput.updatedInput`
  (from the plugin's dep-gate guard and from `forge hooks run claude PreToolUse`), in Gemini CLI
  with BeforeTool `hookSpecificOutput.tool_input`, and in OpenCode by the plugin assigning the
  reply's `args`. Pipelines, `&&`/`;` lists, redirections, subshells, variables, globs, quotes,
  environment assignments, programs given by path, help flags and streaming or interactive
  commands (`tail -f`, `kubectl logs -f`, `git add -p`, psql without a query) are never
  rewritten. The host's own permission rules are read first, so a rewrite never carries a
  command past a rule written for it: a Claude Code deny or ask rule (user, project, local,
  managed or `CLAUDE_CONFIG_DIR` settings) naming the program, a Gemini CLI shell rule or policy
  file, or an OpenCode `permission.bash` pattern leaves the command alone. Claude Code gets
  `permissionDecision: "allow"` only for a local read-only inspection or a command an allow rule
  already allows; anything else carries no decision and meets the normal permission prompt.
  Codex, Cursor, Copilot, Kimi and Devin are not rewritten. `forge squeeze rewrite "<command>"`
  prints the rewrite (exit 1 when the command is left alone), and `forge squeeze discover`
  reads this project's Claude Code session logs, counts the Bash commands the hook would have
  rewritten and squeezes their recorded output to estimate the missed savings.
- **`trust-principles` skill** (`global/tools/trust-principles/SKILL.md`). Nine working rules for an agent people can rely on, each tied to the forgekit check that enforces it:
  1. verify what you relay;
  2. claim only what you checked;
  3. write agreements down before the work;
  4. hand back what you were trusted with;
  5. report against yourself;
  6. consult before a high-stakes step;
  7. keep the balance, neither exceeding nor falling short;
  8. say only what you did;
  9. never blend true and unverified.

  It ends with a five-question check to run on a draft before handing work back. The skill costs about 118 always-on tokens a turn (`forge skill-audit`).

### Changed

- **AGENTS.md keeps its stable rules ahead of what the repo learns.** Earned guides now follow
  the legacy `.forge/rules.json` and `config.rules` sections, before project memory and lessons.
  The `forge:sync:<hash>` marker in each generated header (AGENTS.md block, CLAUDE.md, Continue's
  rules copy, `.aider.conf.yml`, `.gemini/settings.json`) now hashes the rule sections only, so a
  learned fact or lesson changes the end of AGENTS.md and leaves the header, CLAUDE.md and the
  other marker files as they were. In a repo with learned text the next sync rewrites that header
  line once.
- **The lessons in AGENTS.md are listed by id.** The top lessons are still chosen by confidence,
  but a confirmation that only reorders them leaves AGENTS.md byte-identical. The session-start
  block still lists them by confidence.
- **Handshake-era MCP clients also see the additions.** `tools/list` now includes `forge_batch` and annotations on every tool for every client, and hosts other than Claude Code get the `prompts` capability. Tool behaviour for those clients is otherwise unchanged.

- **The spend estimate reads Claude Code's transcripts from `CLAUDE_CONFIG_DIR`** when it is set, as Claude Code does, instead of always `~/.claude`.

- **The fable tier is now Claude Fable 5.2** (`claude-fable-5-2`, $8/$40 per million tokens, from Anthropic's pricing page on 2026-11-28).
- **The advisor pairing table matches Claude Code's of 2026-11-28.** It adds Fable 5.2 and Mythos 5.2, and Haiku 5.5, which ranks with Sonnet 5 and can advise by its full id. The `haiku` and `mythos` aliases are refused as an advisor, since Claude Code accepts only `sonnet`, `opus` and `fable`.
- **`forge advisor set fable`** now prints the usage-credits note: on some plans Claude Code runs without a Fable advisor until `/model fable` is accepted once.
- **`.forge/ship/` is private state.** `forge init` now lists it in `.forge/.gitignore` with the
  other per-machine files, and ship never stages forgekit's own state files.

### Fixed

- **The log-based spend estimate counts subagent spend.** `estimateSpendFromLogs`, the fallback
  behind `forge cost`, `forge budget`, `forge recap` and sprint spend, read only each project
  folder's session files and missed the subagent transcripts Claude Code writes under
  `<session>/subagents/`. It now counts them with their session.

## [1.29.0] - 2026-11-29

### Added

- **`forge scan --config`** audits the agent configuration this repo and this user already run
  with, by structure rather than as text. It reads `.claude/settings.json`,
  `.claude/settings.local.json`, `~/.claude/settings.json`, `.mcp.json`, the MCP servers in
  `~/.claude.json` (nothing else in that file), `.cursor/mcp.json` and `~/.cursor/mcp.json`,
  `.gemini/settings.json`, `~/.codex/config.toml` and `.vscode/mcp.json`; JSON with comments and
  trailing commas is accepted, and Codex TOML is read by a small built-in parser. It reports
  Claude Code permission rules that allow any shell command, an interpreter or network tool with
  a wildcard, writes outside the repository or reads of credential paths, bypass mode, and an
  allow that a deny overrides; hook, `statusLine`, `apiKeyHelper` and Codex `notify` commands that
  pipe a download into a shell, evaluate fetched content, decode a payload and run it, reach the
  network, or use a world-writable path; MCP servers started through `npx`, `uvx`, `bunx` or
  `pnpm dlx` without an exact version, through a shell that downloads, over plain `http://` to a
  non-loopback host, or with a literal credential in `env`, `headers` or `args`; one server name
  defined twice for the same agent with different commands; literal credentials in settings
  `env` blocks; and a `settings.local.json`, or a file holding a credential, that git does not
  ignore. Each finding has a stable id, a severity, the file and JSON pointer of the entry, the
  value as evidence with any secret cut to its first four characters, why it matters and how to
  fix it. The verdict is block (a critical finding, exit 2), warn (a high one, exit 1) or pass
  (exit 0); `--json` prints the whole result. Nothing is written and nothing a config names is run.
- **`forge crawl <url>`, a polite best-first crawler** that returns each page's main content as Markdown with provenance. It has no runtime dependencies.
  - **robots.txt:** the most specific `User-agent` group applies (`forgekit-crawl`, else `*`). Within it, the longest matching `Allow`/`Disallow` rule decides, `Allow` wins a tie, and `*` and `$` wildcards work. A disallowed URL is never requested and is counted. Redirect targets are checked again. A 5xx robots.txt means disallow all; a 4xx means no rules.
  - **Politeness:** requests to one host are at least max(`Crawl-delay`, `--delay-ms`) apart, timed from the end of the previous response. The default gap is 1000 ms.
  - **Best-first frontier:** the next page is the link with the highest BM25 score of `--goal` against its anchor text (from every inbound link) and URL path, × 0.8^depth. Ties go in discovery order. Without a goal the crawl is breadth-first.
  - **Budgets:** `--max-pages` (default 50), `--max-depth` (default 3), 2 MB per page and a total time limit. The crawl stays on one origin unless `--external` is given.
  - **One fetch per URL:** before dedupe, URLs are normalized. The scheme and host are lower-cased; default ports, fragments, `utm_*`, `fbclid` and `gclid` are dropped; query parameters are sorted; duplicate slashes are collapsed. Redirects are followed by hand, at most 5.
  - **Main content by text density, not a CSS blocklist:** each block scores `textLen − 2·linkTextLen − 20`. The main region is the contiguous run of blocks with the largest sum, plus the heading above it. `confidence` is the share of the page's text that the region keeps. It produces Markdown headings, lists, code fences, quotes, tables, links, emphasis and images.
  - **Near-duplicates:** a page whose extracted text is within Hamming distance 3 of a kept page (64-bit SimHash over word 3-shingles) is marked `duplicateOf`, and its links are not followed.
  - **Provenance per page:** `url`, `finalUrl`, `fetchedAt`, `status`, `contentType`, `bytes`, the SHA-256 of the body bytes, `depth`, `priority`, `robots` and extraction `confidence`.
  - **Network policy:** a crawl that starts on a public site never requests a private, loopback, link-local or metadata address, whether a link, a sitemap entry or a redirect points there. This covers IP literals in any form the URL parser accepts, IPv4-mapped IPv6, `.localhost`/`.local`/`.internal`/`.home.arpa` names, and names that resolve to such addresses (one lookup per host). Refusals are counted as `skipped.private`. A crawl started on a private host is not limited. DNS rebinding can still race the check.
  - **Untrusted content:** page text is always labelled as untrusted data. Instruction-like spans are flagged with an excerpt: "ignore previous instructions", "you are now…", requests for the system prompt, "do not tell the user", and tool-call-shaped JSON.
  - **Sitemaps:** sitemaps listed in robots.txt and `/sitemap.xml` (urlset or sitemap index, up to 3 levels and 500 URLs) seed the frontier at depth 1.
  - **Output:** `--out <dir>` writes one `.md` file per page with a provenance front-matter block, plus `pages.jsonl`. `--json` prints the whole result.
- **`forge guides`: earned guides with GUARD's gate** (Zhang et al., Google Cloud, arXiv 2611.23476).
  - **Propose.** A failure proposes a scoped rule, a narrower trigger, or a retirement, as a whole candidate playbook.
  - **Judge.** A round ranks at least two candidates by group-relative fitness over a buffer's pre-execution self-checks. It admits the winner only through the Soft-HURT gate: few regressions, an improvement whenever anything regressed, and a mean gain above the hurt. Admitted candidates therefore never lower the buffer score; a seeded property test checks this.
  - **Pin.** Directional regret tells a check an edit newly broke from one still unsolved. Mastered rules are pinned and cannot be rewritten or retired by automation.
  - **Ledger.** Rejected candidates are ledgered and never judged again.
  - **Render.** Admitted rules reach `AGENTS.md` as "Earned guides" on `forge sync`.
- **Trip wires in `forge harness stats`.** A one-sided CUSUM per run metric (cost, tokens, tool calls, repairs, denials, failures) against its own baseline. It fires on sustained drift, not on one spike.
- **Orphans in `forge lean`.** An import or top-level helper your change left unused is reported for you to remove. Pre-existing dead code is listed for you to mention, not delete.
- **Five working-method rules** derived from the Karpathy coding guidelines (multica-ai/andrej-karpathy-skills, MIT): state assumptions, minimum code, a surgical diff, only your own orphans, and task to test.
- **`src/hnsw.js`: a pure-JS HNSW index (Malkov & Yashunin), measured and not yet wired into retrieval.**
  - **Parameters:** M=16, efConstruction=200, efSearch=max(64, k), the Algorithm 4 neighbour heuristic with keepPrunedConnections, and levels drawn from a seeded PRNG.
  - **Deterministic:** the same seed builds the same index, and `toJSON()`/`fromJSON()` round-trip byte-identically. Incremental `add` gives the same graph as a bulk build.
  - **Tested** in `test/hnsw.test.js`: exact answers on tiny sets, recall@10 ≥ 0.95 on a seeded 5k clustered set, determinism and persistence.
- **`node bench/hnsw.mjs`** measures build time, query time and recall against an exhaustive cosine pass. On synthetic clustered vectors (200 queries, 4-core 2.1 GHz Xeon), a top-10 query on an index kept in memory was:

  | candidates | speedup at d=384 | speedup at d=1024 |
  | --- | --- | --- |
  | 1k | 1.1× | 1.7× |
  | 5k | 6.0× | 5.5× |
  | 20k | 23× | 21× |
  | 50k | 23× | 41× |

  Recall@10 was 1.000 throughout, except 0.995 at 50k with d=1024.
- **Why it is not wired into `ledger query` or `reuse query`:**
  - **No real pool is big enough.** The gain starts near 5,000 embedded candidates, but the 4 MB embed cache holds about 520 vectors at d=384 (196 at d=1024).
  - **Building the index is slow.** The first query past the threshold would take 12–31 s at 5k candidates, and 270–636 s at 50k.
  - **One-shot queries get slower.** A CLI query that must load the index file pays more than the cosines it saves at every measured size: 29 ms against 10.5 ms at 5k/384.

  Wiring it in becomes worthwhile once a long-running process, such as the MCP server, holds a pool that large.
- **Almost-JSON model replies are repaired instead of dropped.** `src/json_repair.js` adds `repairJson(text)`, a small tokenizer that applies only named repairs outside strings: a markdown fence, `//` and `/* */` comments, trailing commas, single-quoted and smart-quoted strings, bare keys, Python `True`/`False`/`None` and JS `undefined`, `NaN`/`Infinity` (to `null`), raw control characters in strings, and a missing comma between values on separate lines. It never guesses a value or merges two objects. If the result still fails `JSON.parse`, the reply stays rejected. A reply cut off mid-string or with open brackets is closed only with `{allowTruncated: true}`, which drops a dangling key. Nothing calls it with that flag yet.
- **Where it applies.** `extractJson` still tries the strict scan first and repairs only when no candidate parses (`{repair: false}` restores the old behaviour). The caller's validator checks a repaired value exactly as it checks a clean one, so a repaired value that fails validation is still rejected. This covers every `FORGE_LLM=1` proposer (route, preflight, anchor, impact, the reviewer lens) and the cortex lesson distiller, which used to take everything from the first brace to the last. The harness checkpoint verdict, which used to fail the whole run with `checkpoint_failed` on a fenced reply, is repaired too.
- **Repairs are counted.** Each repaired reply in `adjudicate` writes a `json_repair` line to `.forge/metrics.jsonl` with `outcome` `accepted` or `rejected` and the repair names. A clean reply writes nothing. In the harness, a repaired checkpoint verdict adds a `json.repaired` event to the run trace, and `forge harness stats` reports the total as `jsonRepairs`.
- **Measured by a seeded fuzz test.** It applies random damage from the supported repairs to generated objects. It recovered 1,500 of 1,500 objects exactly (1,315 of them needed at least one repair) and named no repair that was not applied. On 2,000 random prose strings, 1,548 of which contain brackets, it returned 0 false positives.
- **`forge recap`: a month of agent work, counted from the records on disk.** Nothing is estimated by a model.
  - **Sources, each through its existing reader:**
    - spend and sessions from this folder's Claude Code logs;
    - commits, files and lines from `git log` of the current branch;
    - PASS/FAIL/INCOMPLETE verdicts from `.forge/verify-events.jsonl`;
    - harness runs, their cost and the trip wires that first fired;
    - sprint grades;
    - lessons and ledger claims added;
    - earned guides admitted or pinned.
  - **Window:** the last full calendar month in local time by default. `--month YYYY-MM` names a month. `--month this` is month-to-date, compared with the same days of the month before. `--since`/`--until` give any window, compared with the window of the same length just before it.
  - **Comparison:** every metric shows its change from the earlier window. When that window has no record of a source, the change is `n/a`, never 0.
  - **Output:** a source with no record in the window is left out. The footer lists the sources read and the ones absent. `--json` prints `{window, previous, metrics, sources}`. `--out <file.md>` also writes the Markdown page and overwrites only an earlier recap. Nothing else is written.
- **`estimateSpendFromLogs` takes `until`** and reports `activeSessions`: the sessions with a response counted in the window.
- **`forge guides` dates its rules.** An admitted rule carries `admittedAt` and a newly pinned rule carries `pinnedAt`. Neither date changes the playbook hash.
- **`forge research recent "<topic>"`: recent research weighed by evidence, not popularity.**
  - **Window:** only dated reports count; undated ones are excluded and counted.
  - **Chains:** near-duplicate copies and same-origin reports collapse into one provenance chain.
  - **Support:** noisy-OR corroboration over independent chains, with recency 2^(−age/half-life) and per-domain reliability from a Beta posterior that `forge research outcome` updates.
  - **Engagement:** only breaks ties between equally supported stories.
  - **Statuses:** contested stories show both sides, corrections mark a story superseded, and single-chain stories are unverified and listed to check before relaying.
  - **Diversity:** MMR and a per-origin cap.
  - **Sources and skill:** the keyless Hacker News source is built in, and hosts add their own reports with `--items`. The `recent-research` skill gives the workflow.
- **`forge skill-audit`** measures what each skill costs to carry (after "SkillReducer: Optimizing LLM Agent Skills for Token Efficiency", 2026). It reads `<dir>/<name>/SKILL.md` folders (by default `global/tools`, `.claude/skills` and `~/.claude/skills`) and counts tokens as ceil(UTF-8 bytes / 4).
  - **Three costs per skill:** the name and description (always on), the body (each time the skill triggers), and the other files in the folder (on demand). The body is also split into sections.
  - **Flags, each with an estimated saving:**
    - a description over 1,024 characters, under 40, or with no "Use when / for / to" cue;
    - a body over `--body-budget` (default 2,500 tokens), with the sections that would move to `references/<slug>.md` behind one-line pointers. Reference material moves first and core steps last;
    - a paragraph of 40+ words repeated inside one skill;
    - a paragraph shared across skills (MinHash Jaccard ≥ 0.8), with one shared reference proposed;
    - a sentence found word for word in 3 or more skills;
    - two descriptions at Jaccard ≥ 0.6, which make routing ambiguous.
  - **Totals:** always-on tokens, average body tokens, and the always-on and per-trigger savings if every proposal were applied. Savings never overlap.
  - **Advisory only:** it never rewrites a skill. `--json` gives the full report. An installed copy (a symlink or an identical SKILL.md) is counted once.
  - **On this repo's `global/tools`:** 22 skills cost ~1,842 always-on tokens a turn. The one proposal is to split `code-modernization` (~2,993 body tokens), which saves ~632 tokens per trigger.
- **`forge skill-audit` also reports the standing instruction files**: what each host loads into every session beside the skills' routing lines. For Claude Code that is `CLAUDE.md` (repo, `.claude/`, local, `~/.claude/`) with its `@path` imports (outside code, up to five deep, each file once) and every `.claude/rules/**/*.md` without a `paths:` scope. It also lists `AGENTS.md` (Codex), `GEMINI.md`, `.github/copilot-instructions.md`, and Cursor rules with `alwaysApply: true`. On this repo: `CLAUDE.md` ~462 tokens and the Copilot instructions ~597.
- **`forge sprint`, a three-agent app harness** (after Anthropic's "Harness design for long-running application development").
  - **Three new crew agents:** `app-planner` turns 1-4 sentences into a product spec split into sprints. `app-generator` builds one sprint against a contract that `app-evaluator` agreed. `app-evaluator` tests the running app with Playwright and grades it.
  - **The gate between them refuses:**
    - a spec that names files, code or the stack;
    - code before both roles sign the same contract version, or a contract edited after signing;
    - a hand-off that is not a new, clean commit;
    - a grade that is not the evaluator's, is for another commit or contract, skips a criterion, or fails one without a bug at a real `file:line`;
    - any grade after the code changed since the hand-off.
  - **Hard thresholds:** a sprint passes only when every criterion passes and depth, functionality, design and code all reach `--bar`. Otherwise `feedback.md` goes back to the generator.
  - **Budget:** `next` drives the loop and stops at `--budget-hours`, at `--budget-usd` (estimated from this project's Claude Code logs since `init`), or after `--max-attempts` failed grades.
  - **The `app-harness` skill** gives the lead the loop.
- **`estimateSpendFromLogs` takes `since` and `project`** to count one run's spend in one project.
- **`forge squeeze`** compresses command output for an agent with deterministic rules and no
  model: `forge squeeze [--budget <tokens>] [--json] -- <command> [args…]` runs the command
  without a shell, captures stdout and stderr in arrival order (capped at 20 MB, keeping the
  start and the most recent output), prints the squeezed text and a one-line stats footer, and
  exits with the command's own status (127 when it cannot be started). `--stdin` squeezes piped
  output instead. The rules: ANSI escapes stripped, `\r` redraws resolved to their final state,
  spinner and progress-bar lines dropped; identical lines folded to `line  (×N)`; lines equal
  once numbers, hashes, durations, timestamps, URLs and paths are masked kept as first and last
  with `(… N similar)`; error, failure, panic, traceback and assertion lines kept with their
  indented report, ±2 context lines and at most 6 stack frames; failing tests kept whole and
  passing tests folded to a count for node:test/TAP, jest, vitest, pytest, go test, cargo test
  and mocha; JSON pruned structurally and kept valid; a shared directory prefix folded to `…/`
  with one legend line. With `--budget`, lines are kept by priority (errors, then summaries,
  warnings, head and tail) in their original order, with `[… N lines omitted]` in each gap; the
  last line and the exit-status line are never dropped. Measured on the test fixtures (tokens
  estimated as ceil(bytes / 4)): an npm install log 8,178 → 474 tokens (94%), a node:test TAP
  run with 2 failures in 202 tests 7,205 → 511 (93%), a pytest -v run with a traceback
  3,554 → 627 (82%), a cargo build with `error[E0308]` 1,694 → 320 (81%), a 120-item JSON API
  response 35,695 → 472 (99%), and a 5,000-line service log with 3 errors 94,459 → 565 (99%).
  The core is `src/squeeze.js` (`squeeze`, plus `stripAnsi`, `collapseRuns`,
  `templateCollapse`, `extractEvidence`, `pruneJson` and `foldPaths`).

## [1.28.0] - 2026-11-28

### Added

- **Long supervised runs keep a flat context window that still remembers.** This implements six parts:
  - **State to disk.** Every tool result is written once to the run's `steps/<n>.json`, with its inputs, output and digests. The new built-in `read_step` tool pages a step back into the window.
  - **A flat window.** Checkpoints fold older history into one-line run notes. The notes and summary take at most 15% of the window, and each model turn logs a `context.window` event with the tokens it sent.
  - **Checkpoint and reset.** Every `compactEvery` turns (a new optional budget key, default 5, at most 3 for high-risk work), the record drops the folded payloads.
  - **Cheap recap.** The checkpoint step returns a running `summary` that the coding step only reads. Route the checkpoint step to a small model with `"steps": ["checkpoint"]`.
  - **Step log.** `forge harness steps RUN_ID [n]` lists the log or shows one step. Resume never repeats a completed effect, and `forge harness prune` removes step payloads.
  - **Skills.** A verified run may propose `skillProposals`. An operator reviews them with `forge harness skills show` and approves by SHA-256 digest. Approved skills become `skill_<name>` tools that the profile tool table must allow. Each call runs in a `node --permission` child that reads only its own folder, cannot write or start processes, has an empty environment, and is capped at 5 s, 128 MB and 64 KB of output. Network access is not confined on Node 20/22.
- **Measured on a scripted 40-step run:** the window stayed at 1,278–1,748 tokens, and all 40 facts read were still visible at the last step. Before, 2 of 40 were visible.

### Fixed

- **Old turns no longer lose all their content.** A compacted turn's one-line summary used its tool label ("Untrusted tool data (read_file):") instead of its content, so it carried no information. JSON tool results now give their informative field, not their path and hash.
- **Older history no longer vanishes.** History that did not fit its slice was dropped silently below the 70% compaction mark. It now shrinks to a line.

## [1.27.0] - 2026-11-28

### Added

- **Team generations, `forge harness council generation status|propose|release <class>`.** This
  implements the recursive part of He et al., *Recursive Collective Intelligence*
  (arXiv 2611.32606): a team improves its next generation from its own verified work.
  - **The playbook.** A generation is a team playbook for one task class, distilled only from
    the class's verified `forward` runs. It keeps the roles that forwarded a fact, trims each
    budget to 1.25 × the most that role used (never above its parent's), and orders the hub by
    facts per token.
  - **Structure only.** A playbook holds no model-written prose, and it is deterministic.
  - **The release gate.** A candidate is released only on a fresh confirmation suite, and only
    if its paired gain clears 1.645·SE. With an independent pool, that gain is in the
    equal-budget margin.
  - **Health gates**, anchored at the parent: tokens at most 1.10 ×, no significant accuracy
    drop, no wrong packages.
  - **Flat rounds and the lineage.** A flat round keeps the parent. Each team is judged once,
    and the lineage records every round.
- **Delegations that follow a playbook.** A `forward` delegation can follow a playbook with
  `"playbook": "<hash>"|"current"`. The delegation record stores the playbook hash and each
  worker's budget.
- **Equal-budget ladder, `forge team ladder`** (He et al., *Recursive Collective Intelligence*,
  arXiv 2611.32606). It grades a team of agents against independent agents that spend the same
  completion tokens: beat one agent, then a compute-matched majority vote, then compute-matched
  pass@n. Each level is a one-sided paired t-test at α 0.025, clustered by question. A pool
  smaller than the budget leaves a level indeterminate, never claimed.
- **Shape trials judged on the ladder.** Give every frozen task a `pool` of independent run
  receipts, and a team shape is kept only when it beats the verified best-of-n its tokens would
  buy. A `group:` arm adds the delegation's worker usage to the lead's run. Trials without pools
  keep the earlier rule.
- **Information-aware teams.**
  - `forge team` deals evidence into disjoint per-role slices, and briefs every specialist to
    forward facts with sources, not opinions, to the lead hub.
  - The plan reports who holds a private fact.
  - A new `forward` delegation shape gives each worker a private `facts` slice and returns one
    deduplicated packet.
  - Shapes that hand every worker the same evidence pack now say so in an `information`
    advisory.

### Fixed

- Shape trials no longer keep a team that only beats a single baseline run. A team that solves
  what one agent fails, but no more than a best-of-n at the same tokens, is now reverted.

## [1.26.0] - 2026-11-28

### Added

- **Hermes Agent** (`forge init --tools hermes`, alias `hermes-agent`) is an emit target. Hermes reads the shared root `AGENTS.md` itself, so no instruction file is written; `forge sync` warns while a `.hermes.md`, `HERMES.md` or root `AGENTS.override.md` would hide it, since Hermes loads only the first project context file it finds. Hermes keeps MCP servers in its profile's `config.yaml` and reads no project MCP file, so the sync row prints the one `hermes mcp add forge-cortex --command forge --args cortex-mcp` command instead of writing a file, and `forge harness drift` lists the same step as manual. A `.hermes/` folder, `.hermes.md` or `HERMES.md` marks a repository as using Hermes.
- **Pi**, the pi coding agent (`forge init --tools pi`, aliases `pi-agent`, `pi-coding-agent`), is an emit target. Pi reads the shared root `AGENTS.md` itself (and loads only one context file per directory, so the generated `CLAUDE.md` never loads beside it); `forge sync` warns while a root `AGENTS.override.md` hides it. The managed MCP servers are written to `.pi/mcp.json` under `mcpServers`, which Pi loads after the person grants project trust; remote servers get a `${VAR}` bearer header. A `.pi/` folder marks a repository as using Pi.
- `forge init --tools all` now covers both, and the `--tools` help lists `opencode`, `hermes` and `pi`.
- **Jev agent memory, `forge memory`.** Each memory layer now has a decision, asked of Jev
  (TypeSafe System One) with a probability and reconciled with the rule already there:
  - **working**: which memory enters the context window (`forge context`, `substrate_check`);
  - **episodic**: which prior session the déjà-vu advisory replays;
  - **semantic**: whether a fact is durable, a duplicate or a contradiction, checked before
    `forge remember`, `forge know` and `forge_remember` store it (`--force` overrides);
  - **procedural** (opt-in, `FORGE_JEV_MEMORY=all`): which repeated, test-confirmed work
    becomes a skill under `.claude/skills/forge-learned-*`, gated by the held-out promotion
    rule and Jev. A skill holds keywords, files and ledger ids only, never request text. At
    most one a day and eight in all; a removed skill is never re-proposed;
  - **forgetting** (opt-in): what the Stop-hook prune archives, once a day. It covers facts,
    lessons, summaries and diagnoses idle 30+ days; never decisions or cached code.

  Each layer makes one batched call. A change to stored memory needs p ≥ 0.8, stays
  reversible, and is journaled in `.forge/jev-memory.jsonl`. Jev never raises a claim's
  validity.

  Jev is off by default: it needs `TYPESAFE_API_KEY` plus the decisions opt-in, which turns on
  working, episodic and semantic. Without it, or on a failed or partly garbled call, every layer
  behaves exactly as before. A contradicted fact is only reported, never archived, when evidence
  confirms it, it was used today, or a fact file backs it.

  `forge memory` reports the layers, measured latency and overrides, and gives dry runs per
  layer (`admit`, `replay`, `verify`, `skills`, `forget`). New: the `FORGE_JEV_MEMORY` layer
  switch and the `forge_memory_decide` MCP tool.
- `pruneLedger` accepts an optional `judge` that may re-decide the retention plan.
  `context.assemble` accepts `measure` and reports full vs admitted memory tokens.

### Fixed

- With Jev's working layer on, the context assembler no longer packs the shortest facts
  regardless of topic. In a measured run the rule alone packed 3 off-topic facts; Jev packed
  10 on-topic items and 92% fewer memory tokens than packing every memory.

## [1.25.0] - 2026-11-28

### Added

- `scripts/resolve-conflicts.mjs` resolves the merge conflicts that have one right answer and leaves the rest: lines that both branches only inserted at the same spot (two new rows in one table, two bullets in one list) are both kept, the base branch's first, and hunks inside a `forge:render` block are rebuilt by `forge docs render`; a spot where both sides edited the same existing lines stays for a person. `npm run sync:master` merges master and runs it. The PR sync workflow does the same for every open same-repo pull request when master moves, and comments once on a pull request whose conflicts need a person. A push made with the default token does not start CI, so the workflow uses `FORGE_DOCS_TOKEN` when it is set.
- **`forge know --enforce "<rule>"`** compiles a policy into a check `forge precommit` runs on every commit, so the rule holds whether or not a model retrieved it: a banned import (`never import moment`, JS and Python), a known construct (`no console.log in src`, `avoid default exports`, `no @ts-ignore`), a quoted literal, or another package manager's lockfile (`use pnpm, not npm`). A sentence that fits none of these, or that says "use X" about something that is not a known package, is refused with the reason and stays memory. A violating commit is refused (`--warn` only warns). `--rules`, `--check` and `--remove <id>` manage `.forge/rules.json`, which the team commits.
- docs/STABILITY.md states what is stable today (Semantic Versioning, the 14 of 64 commands with a versioned contract, text output for people only), a proposed deprecation policy, the support terms, and proposed evidence criteria for dropping the beta label, each with where it stands. The README and OVERVIEW limits link to it.

### Fixed

- A prompt queued for evidence lookup could be injected twice when two tools of one turn finished together on Windows: the claim was a rename, which Windows does not make exclusive when the other process already holds the file open. The claim is now an exclusive create, which one process wins on every platform.

## [1.24.0] - 2026-11-28

### Added

- **`forge impact --record`** runs each test file in its own process under V8's built-in coverage and saves which functions it executed (`.forge/runtime-map.json`, kept out of git). Every later `forge impact <symbol|file>` then lists the test files that actually ran the target and marks the ones the import graph missed (a computed import, a registry, a child process), and `forge test-select` adds them to its selection. A source file changed since the recording is reported as stale. The per-file command follows the project's runner (`node --test`, vitest, jest, mocha) or `--command`.

### Changed

- Unreleased changelog entries now live in `changelog.d/`, one file per change, so open pull requests no longer conflict on `CHANGELOG.md`'s `[Unreleased]` lines (GitHub ignores `merge=union` for pull requests). `scripts/bump.mjs` folds the files into the release section and deletes them; `forge docs check` validates each file's sections and refuses entries written straight under `[Unreleased]` while the directory exists. Any repository opts in by creating `changelog.d/`. The generated repo map in ARCHITECTURE.md now rounds file and import counts of 20 or more down to tens ("240+ files"), so adding a file rarely changes a committed line there either.

### Fixed

- The path guard read many spellings of a dangerous command as harmless: a quoted or escaped name (`"rm" -rf /`), a variable (`R=rm; $R -rf /`, `f=.env; cat $f`), `$(echo rm)`, `find -name .env -exec cat {}`, `source .env`, an editor or archiver, and inline programs (`python3 -c "open('.env')"`, `node -e "fs.rmSync('/')"`). It also blocked text that only mentioned one, such as `git commit -m "block rm -rf /"`. Commands are now normalized the way the shell reads them before they are judged, data arguments stay out of the destructive patterns, and unknowns that decide the verdict fail closed (a computed command name that would be destructive, a recursive delete of an unknown path, `eval` or `sh -c` of downloaded or decoded text). On a held-out set of 25 bypasses and 20 ordinary commands, the old guard blocked 4 and wrongly blocked 3; the new one blocked 23 and wrongly blocked none at first measurement, and the two misses are fixed.

## [1.23.0] - 2026-11-27

### Added

- **Working method for every agent.** `forge sync` emits a second rule pack, *Working method*, after the orchestration rules: check the goal and the means, act on evidence, watch three thinking traps, rule out options that break a hard limit before ranking the rest, isolate one change at a time, confirm each action changed the state, prove done with a check that failed before, test the smallest cases, write the agreement first, take no harmful shortcut, fix without breaking, consult on high-stakes choices, do mechanical steps in plain code and keep model reasoning for ambiguity, hand work on with pointers rather than retold summaries, supersede a stale fact instead of keeping both, name missing context, and finish once tested. Seventeen rules with stable `method.*` ids, switched with `forge orchestration on|off <id>` or `off method` for the whole section; the minimal profile leaves it out. No new command.
- Three orchestration rules for a lead that runs sub-agents: `orch.multi-agent-gate` (use sub-agents only when the work splits into independent parts that exceed one context window), `orch.split-by-angle` (one sub-agent per angle, started together, each with a full brief) and `orch.scale-effort` (a fact is one agent, a comparison two to four, never more agents than angles). `orch.fresh-subagents` now has sub-agents write findings to a file and hand back the path. `research-method` gains a search order (wide, then narrow; primary sources first) and the team protocol, and docs/ORCHESTRATION.md explains raising the parallel cap for read-only research.
- Four protocol skills ship with the plugin: `debug-method`, `research-method` (with a five-minute drill for crowded problems), `build-method` (agents, apps and UI, with grounding and memory rules against invented answers and lost state) and `secure-fix` (fix a vulnerability without breaking legitimate users: blast radius first, stable interface, smallest diff, phased break, two proofs). `problem-solver` gains a short agent protocol for any other problem.
- The prompt hook recognizes research and security work and injects their protocol cards, alongside bugfix, feature, refactor and release; the bugfix and feature cards now point at `debug-method` and `build-method`. The doom-loop advisory points at `debug-method`.
- Three role briefs: `mediator`, `impact-cartographer` and `compatibility-critic` (`forge prompts show <id>`). The planner, researcher and debugger briefs gained the goal-and-means check, the proven-versus-assumed list and isolating one variable at a time.
- `forge verify` runs Maven and Gradle builds. A `pom.xml` runs `./mvnw -B -fae test` (or `mvn` without a wrapper) and a Gradle build runs `./gradlew test --continue --console=plain` (or `gradle`). The root build covers the modules in its `<modules>` or `settings.gradle` includes, so they are not run again one by one, and each module's result is printed under the suite with Maven's test counts (`pricing=FAIL, orders=PASS`). Before, both were detected and skipped: a Spring Boot repository reported `INCOMPLETE` with zero tests run. Windows keeps them report-only, because the wrappers are `.cmd` scripts and verify never runs a shell.
- `forge --help` leads with eight Start-here commands (`init`, `doctor`, `sync`, `remember`, `impact`, `verify`, `precommit`, `vet`), each with a one-line reason, and names the rest by group. `forge --help --all` prints every command with its summary, as `--help` did before. The README's Start-here table is generated from the same list.
- `forge init` ends with four next steps that each show one job working in the repository: `doctor`, `remember`, `impact` and `verify`. `forge demo` ends by pointing at `forge init`.

### Changed

- `forge impact` lists the **direct references** first, the files that use the target itself, then counts the **downstream** files that reach it only through one of them, by hop. Files are ordered source first, then tests, then docs and config, and the file that defines the target is named on its own line. On this repository `contentHash` reads 26 direct references and 197 downstream files, where before 224 files came in alphabetical order with `.github/` workflows first. `--json` adds `directFiles`, `hops` and `definedIn`; `impactedFiles` is unchanged.
- The README is now a short first read: about 200 lines outside the collapsed command table, against 885 before. The quickstart starts with `forge demo`, which needs no setup, and the page leads with what ForgeKit catches. Status notes, setup, orchestration, advisor pairing, team memory, retrieval and every limit moved to [docs/OVERVIEW.md](docs/OVERVIEW.md); measurements, refutations and the research prototypes moved to [docs/EVIDENCE.md](docs/EVIDENCE.md). `forge docs check` reads both pages for env vars, MCP tools, prices and benchmark figures, as it did for the README.
- The inventory counts in docs/EVIDENCE.md (commands, hook commands, emitters, skill packs, hook budgets, MCP tools) are generated from the tree by `forge docs render`, and the docs check fails when they fall behind. The README had said 61 commands and 14 emitters; the tree has 64 and 15.
- The "18,262 B of durable memory to an 826 B index" figure is gone: no measurement procedure or fixture for it was ever recorded. The hook byte budgets it sat next to are in `hooks/budget.json`.
- A `forge verify --json` receipt names its signer, a public tag of the profile's evidence key. `forge verify --claim` on a receipt from another profile or machine now reads `UNVERIFIABLE` with "unknown signer on this machine" and the next step (run `forge verify` here), instead of `REFUTED`: a key this machine does not hold says nothing against the claim. A receipt changed after signing is still `REFUTED`.

### Fixed

- `forge verify`'s test-integrity check read a line such as `todo: 0,` in a test's expected data as a newly added skip marker, and marked the change `SUSPECT`. A falsy option value (`false`, `0`, `null`, `undefined`, an empty string) now marks nothing; `skip: <reason>` and `todo: <reason>` are still caught.
- Right after `forge init`, `forge verify` listed English words from the generated `AGENTS.md` and `CLAUDE.md` (and strings in `.mcp.json`) as possible hallucinations. The symbol check now reads added lines of source files only; prose and config stay part of the change.
- `forge demo --json` printed its three step lines before the JSON, so a standard parser rejected stdout. stdout is now the JSON document alone, the steps go to stderr, and a test parses the whole of stdout.
- `forge integrations install` failed with "Install npm alongside the Node executable" wherever npm lives outside Node's own directory (a distro package, a version manager, some containers), and six tests failed there too. A built-in reader for `engines.node` ranges now takes over when npm's semver is not beside Node; it agrees with npm's semver on the tested ranges and refuses a range it cannot read instead of guessing.
- Reading a local CSV, TSV, spreadsheet, PDF or Office source could stall until its timeout on macOS when the file was large, and report "table extraction exceeded limits or failed" instead of the real reason (for example the row limit). The converter now reads the bytes from a private file on stdin, which is removed afterwards, instead of a pipe; it still never opens the source path itself.

## [1.22.0] - 2026-11-27

### Added

- `forge harness supervise on|off` switches native supervision in one step: it writes `nativeMode` into `harness/policy.yaml` and trusts exactly that change, and refuses when the controls already differ from what was trusted. Before, turning supervision off meant editing the policy by hand and re-running `forge harness trust` ([docs/HARNESS.md](docs/HARNESS.md#when-a-supervised-host-is-stuck)).
- `forge dash` and `forge report` leave Labs too, for the Core group. `dash --json` prints one line, `{url, port, root}`, once the server is listening, so a script can start it on `--port 0` and find it; the write token is never printed. `report --json` prints `{path, bytes}`. Both have contracts in [docs/CLI-CONTRACTS.md](docs/CLI-CONTRACTS.md).
- `forge cloud` and `forge relay` leave Labs for a new Sync group, which empties Labs. Their help now lists every flag per subcommand and their exit statuses, their flags are checked strictly (`relay push --interval 5` is refused: `--interval` applies to `watch`), and their JSON forms have contracts. `relay read --path <p>` now works as well as `--path=<p>`.
- The relay client catches a receiver that serves an older authentic snapshot. Each device keeps the revisions it has pushed or read; since the receiver's chain is linear, a revision the device saw before its latest, or one built on such a revision, can only be a replay. `relay read` and `relay list` without `--revision` refuse it, `push --replace-remote` refuses to rebuild on it, and `relay status --remote` reports `history` (`first`, `current`, `newer`, `older`, `fork` or `missing`) with a warning. Before, only a revision received over an independent channel caught a rollback ([docs/CLOUD.md](docs/CLOUD.md#what-the-relay-can-observe)).

### Changed

- The dashboard page is served with a full Content-Security-Policy: only its own script runs, carrying a nonce minted at each start, it may connect only to its own server, and nothing can be loaded from elsewhere. JSON and the page also carry `X-Content-Type-Options: nosniff`. Before, the policy set only `frame-ancestors`. The page shows ledger text that others wrote, and holds the write token, so an injected script was the case to close.
- `forge report` writes a Content-Security-Policy and a generator mark into the file. `--out` no longer overwrites a file ForgeKit did not write (add `--force`), and refuses a directory or a missing directory with a reason instead of an `ENOENT` error.
- `forge dash` stops cleanly on Ctrl+C or SIGTERM and exits 0, and a port that is in use or not allowed is reported as such (`port 4242 is in use — choose another with --port, or --port 0 for any free port`).
- A cloud or relay request that cannot reach the receiver now says why, for example `Cloud request to https://relay.example.org failed: ECONNREFUSED. Any pending upload is kept`, instead of the bare `fetch failed` that Node reports.

### Fixed

- A supervised checkout whose model route failed left the agent with no way out: every host tool, including reads and Claude Code's question dialog, was denied, and the harness reported only `provider_failed` with `http_404`. Three changes. The run's `reason` now names the route, its model and address, the likely cause and the fix (for a 404 from Ollama, `ollama pull <model>`), built from the route's configuration only, since the provider's reply is never read. Claude Code's `AskUserQuestion` is allowed while supervised, because asking the person reads and writes nothing. And the denial message itself tells the agent what to tell the person: fix the route and run `forge harness trust`, or run `forge harness supervise off`.

## [1.21.0] - 2026-11-27

### Added

- Ten commands leave the Labs group: `taste`, `uicheck`, `imagine`, `lean`, `anchor`, `diagnose`, `deja`, `reuse`, `rank` and `collide`. Each met the production bar in [docs/CLI-CONTRACTS.md](docs/CLI-CONTRACTS.md): its help lists every flag it reads and its exit statuses, its flags are checked strictly, and its `--json` output has a versioned contract ([`src/contracts.js`](src/contracts.js)) that CI checks in a fixture repository, together with the rule that the exit status is the same with and without `--json`. `forge --help` and the README table now show them in Substrate, Memory, Quality and Config.
- `forge taste --json` and `forge anchor set|show|clear --json` print JSON; before, only the drift check had it.

### Changed

- A graduated command now refuses a flag its help does not list, with the nearest one suggested (`unknown flag --jsn (did you mean --json?)`), and exits 1 before doing anything. Before, `deja`, `lean` and `anchor` folded an unknown flag into the task text and the others ignored it. A flag given to the wrong form (`uicheck contrast … --mint`), a value out of range (`rank --top 0`, which used to fall back to 15 silently) and `imagine --sandbox` or `--allow-dirty` without `--run` are refused the same way. Arguments are parsed with Node's built-in `util.parseArgs`, driven by the flag list `--help` prints.
- `forge uicheck --help` now documents `interact` and the `--remote`, `--record` and `--enforce` flags, and `forge rank --help` documents `--task`; all of them existed but were missing from the help.

### Fixed

- `forge reuse mint --json` exited 0 when the mint was refused; it now exits 1, as the text form does. A `--file` that does not exist is now refused with `not a file: <path>` instead of an `ENOENT` error.
- `forge imagine --run --json` exited 0 when the run produced no verdict; it now exits 1, as the text form does.

## [1.20.0] - 2026-11-27

### Added

- The built-in MCP server now speaks revision 2026-07-28 as well as the handshake revisions. That revision removed the `initialize` handshake and sessions, and its compatibility table lists a modern client against a handshake-only server as a failure, which is what `forge cortex-mcp` was: it answered `2024-11-05` and nothing else. It now answers `server/discover`, reads the revision each request names in `_meta`, marks modern results `resultType: "complete"` with the required cache hints (`ttlMs: 0`, `cacheScope: "private"`, because the listed tools follow the checkout's harness activation), and refuses an unknown revision with error -32022 and the supported list. Handshake clients are unaffected except that `2025-11-25` and `2025-06-18` are now agreed when asked for, where every request used to be answered `2024-11-05`. Responses to a handshake client are otherwise byte for byte what they were.
- `forge route universal` forecasts cascade cost more closely, and chooses with an exact method. A later attempt is now charged for the harder tasks that reach it, using how much more a failed attempt costs than a successful one (1.55 times in the shipped prior, fitted from 5,498 recorded attempts), and log cost is turned into a mean with a smearing factor instead of the log-normal formula. On six held-out splits of recorded SWE-bench Verified runs the forecast's mean gap to replayed cost fell from 12.2% to 8.5%; it is still an under-prediction in every split, and held-out cost and solve rate did not change. A smearing factor per model forecast better (5.9%) and was not adopted, because the cascades it chose cost 1.8% more. Each result carries `costModel` with the ratio and its evidence. The cascade is chosen by a dynamic programme over model sets that returns what scoring every ordered cascade returned. `data/router_prior.json` gains `cost.smear`, `cost.failLogRatio` and `cost.failLogRatioEvidence`; its other values are unchanged ([docs/UNIVERSAL_ROUTING.md](docs/UNIVERSAL_ROUTING.md), [bench/universal-router/README.md](bench/universal-router/README.md)).
- A configured MCP endpoint's tool list can be pinned. `forge sources probe <id>` now reports `surface`, a SHA-256 digest of every tool's name, title, description, schemas and annotations, independent of listing order. Copy it into the source's private config as `mcp.surface` after reading the tools, and a later probe that sees a different surface fails with `surface-changed`, so `forge sources route <id> read --probe` reports the endpoint unavailable instead of routing to tool text nobody reviewed. The pin covers endpoints ForgeKit probes; servers a host connects to on its own are outside it ([docs/AGENT-EVIDENCE.md](docs/AGENT-EVIDENCE.md)).
- `forge imagine --run` confines the test run when a sandbox runtime is installed. With Anthropic's Sandbox Runtime (`srt`) on the PATH the suite runs with the network denied, writes limited to the throwaway checkout and credential stores unreadable; `--sandbox required` refuses to run without it and `--sandbox off` never uses it. Without the runtime the behaviour is unchanged, and the first line of the result now states that the run was not confined. ForgeKit contains no sandbox of its own: [`src/sandbox.js`](src/sandbox.js) writes the policy file and calls the runtime, and the tests check that call with a stand-in, not the confinement.
- `forge context` no longer packs two values for one named fact. A teammate's value that arrived through a ledger merge stays live beside yours; the newer one is now packed alone, and two different values minted on the same day are both withheld and reported so that you settle them. The result carries `rivals.superseded` and `rivals.conflicts`.
- `node scripts/claims-status.mjs --since <rev>` lists the registered claims whose evidence files changed since a revision, which is the set a pull request should re-read; `--freshness` compares each claim with its own assessed commit. Both are reports and never fail a build.
- Six more tested library modules that change no behaviour ([docs/MATH-CORE.md](docs/MATH-CORE.md)): change impact over the old and new dependency graphs and claim states by content hash (`closure.js`), a two-sample drift test (`drift.js`), spectrum-based fault ranking (`sbfl.js`), a contextual bandit (`bandit.js`), a keep-or-discard rule for saved procedures that counts only held-out evidence (`promotion.js`), and a deterministic limit check for commands to a physical device (`interlock.js`).
- A dated check of outside tools, protocols and papers, with the license and last commit of 137 repositories and the findings that changed what was built ([research/tool-landscape/](research/tool-landscape/README.md)).
- Three library rules taken from 2026 studies ([docs/MATH-CORE.md](docs/MATH-CORE.md)); the first is used by `forge context` (see below), the other two are tested library code. `dropRivals` removes superseded statements from a context set and reports unorderable conflicts without packing either side, because a rival value was measured to cost far more than length. `rankVulnerabilities` orders findings by EPSS times the probability of reach with reachability as a three-valued fact, so a finding is never scored zero merely because the dependency graph declares no edges. `visibleFraction` and `clickPointExposed` give the exact clickable share of a control from a layout snapshot.
- Decision mathematics as tested library modules ([docs/MATH-CORE.md](docs/MATH-CORE.md)); the cascade ordering is now the router's chooser (see below), the rest changes no behaviour: an evidence bound that stays valid when re-read after every observation, a change detector and a paired canary test (`src/mathcore/sequential.js`); exact cascade ordering over attempt sets that returns what the router's `choose` returns (`src/router/cascade.js`); a replay engine that serves a repeated request from verified traces only where every step argument has a source and the step has earned its evidence (`src/replay/`); merge-queue batch sizing, flaky-test inference and evidence packing under non-additive token cost.

### Fixed

- The docs auto-update job renders the adversarial doctor demo again. Its capture accepts the warning count that doctor prints since 1.19.5, and a test checks the capture against the CLI output in pull requests.
- `ping` from a handshake-era MCP client is answered with an empty result. It used to come back as "unknown method", which a client that checks liveness reads as a dead server.

## [1.19.5] - 2026-11-26

### Fixed

- The Stop hook preserves existing project rules when settings are missing. Fresh clones recover committed decisions and can retain reviewable facts and lessons with `portableMemory`.
- Conversation and routine local file errors skip pre-action guidance and research. Automatic public research requires opt-in.
- The repetition guard reports unavailable history. Doctor counts warnings, and ordinary CLI commands run without an onboarding tip.
- The Pages workflow no longer fails after a successful deploy: it stopped archiving the site on a compute server whose upload address is gone (404), and only deletes the package it deployed.

## [1.19.4] - 2026-11-25

### Fixed

- GitHub Pages uploads the site before starting a separate deployment job, so a failed deployment can reuse the uploaded site.
- The documentation renderer runs its pinned Chromium with sandboxing on hosted Ubuntu runners.

## [1.19.3] - 2026-11-25

### Changed

- Workspace cloud and encrypted relay sync use explicit enrollment. Git ignores apply by default. Chromium can record UI journeys and preview dashboard artifacts.

## [1.19.2] - 2026-11-22

### Fixed

- keep fixture commits and tags unsigned when Git signing is forced
- the `forge-cortex` MCP server now sends `instructions` saying when to use each of its tools.
  Hosts that defer tool schemas (Claude Code, Codex) show the model only the tool names and
  this text, so the tools were rarely called without it. Tools that install something,
  propose a ledger change or start a run are listed as "only when the task calls for it"
- the protocol cards and the SessionStart orientation now name the skills to load and the
  crew agent to use. With many skills installed, a host lists a skill by name only, and
  nothing else told the model when to load one
- the prompt hook no longer treats a subagent's hand-back or a background-task notice as the
  user's prompt: no advisory, no protocol card and no lookups for those
- `forge catalog` shows the description of a skill that folds it over several lines
  (`description: >-`); it showed `>-`
- the SessionStart guards run again after a compaction (`startup|resume|clear|compact`). The
  compaction summary dropped the orientation and lessons, so a long Claude Code session lost
  them
- Claude Code can load the `dev-radar` skill on its own again; `disable-model-invocation`
  hid it from the model
- the `secret-redact` guard no longer cuts up an image or a PDF. Read hands the model such a
  file as base64, the entropy detector took runs of it for tokens, and the API then refused
  the image ("invalid base64 data"). A string that is one whole base64 PNG, JPEG, GIF, WebP
  or PDF now passes through unchanged; text beside it is still scanned

## [1.19.1] - 2026-11-17

### Fixed

- float Python minor in docs auto-update

## [1.19.0] - 2026-11-15

### Added

- add task-aware recommendations and typed advice
- add an OpenCode host adapter

### Fixed

- allow bounded Git startup time for cached reads
- make adapter checks portable and clarify limits

## [1.18.0] - 2026-11-15

### Added

- OpenCode host adapter: a generated `.opencode/plugins/forgekit.js` forwards session, prompt, tool and stop events to `forge hooks run opencode`, `opencode.json` receives the project MCP entry, and `forge hooks`, `forge sync` and harness drift recognise the host.
- Task-aware live skills, plugins, tools and hooks discovery with source-backed fit reasons, setup guidance and automatic hook recommendations. `forge discover` configures private global/workspace settings and TypeSafe Jev advice for discovery, routing, preflight, planning and debugging.

### Fixed

- Cached local evidence uses the same bounded Git timeout as source sync, so slow Git startup on busy hosts does not prematurely discard unchanged files during agent hooks.

## [1.17.1] - 2026-11-14

### Fixed

- `forge harness init` and `forge harness connect` keep a repository's recorded bootstrap in the hook files they write. They used to drop it, so a fresh machine never installed the CLI and every guard hook stayed silent until `forge sync` ran.

## [1.17.0] - 2026-11-14

### Added

- run the portable harness from a clearer project dashboard and refresh generated docs

### Fixed

- pass preview selectors as DevTools arguments
- limit screenshot fixture writes to disposable workspaces

## [1.16.0] - 2026-11-14

### Added

- `forge harness` runs coding tasks through a host-neutral permission gate, bounded model loop and independent verifier. It adds private replayable traces, evidence-linked memory, pinned extensions, a durable job queue and measured specialist delegation.

- `forge team` plans separate read-only specialist checks. Explicit Claude worker runs share a spending limit and report their results to the lead.
- `forge integrations find` checks matching MCP packages against current registry metadata. Explicit and allowlisted automatic installation pin tools in the user's state directory.
- `forge develop` connects task planning, reusable code examples, security review and test selection. `--verify` executes the repository checks and reports their results.
- Coding prompts and tool failures can retrieve cited project evidence automatically on supported hosts. `forge evidence` discovers reusable symbols, prior team artifacts and public implementation candidates.
- `forge sources` indexes private folders, PDFs, spreadsheets, Jira, Confluence and GitLab for an individual working tree. It supports scoped live record reads, time-bounded remote snapshots and full-table numeric aggregation.

- Architecture diagrams show the host-led and supervised coding paths. Hook labels and selected diagram values follow the configuration or policy that defines them. The docs workflow refreshes stale generated output on a pull request after changes land on the default branch.

### Changed

- `forge dash` shows project setup and supervised run outcomes alongside saved knowledge, activity and code impact. The **New run** form launches a task through the project’s trusted harness and verifier.
- Supervised setup accepts Claude Code, Codex, Kimi and other host selections. The `generic` selection prints a stdio MCP server definition for another client.
- After default-branch changes, the docs workflow refreshes recorded CLI demos and previews, reports affected guides and requests auto-merge for generated changes.

- Updated the README, onboarding and documentation site with a supervised setup walkthrough, current host support and recorded CLI demonstrations. The integrations guide links the native Kimi and Codex checks and describes each client's activation step.

## [1.15.0] - 2026-11-13

### Added

- **`forge hooks`: the guards run by themselves in every agent, not only Claude Code.** A
  skill or an MCP tool runs when the model chooses to call it; a hook runs whatever the model
  chooses, and forge's hooks reached Claude Code alone, on a machine with a user-level install.
  `forge hooks on` writes project-level hook files in each agent's own format —
  `.claude/settings.json`, `.codex/hooks.json`, `.gemini/settings.json`, `.cursor/hooks.json`,
  `.github/hooks/forge.json` (Devin reads Claude Code's file) — so a teammate's agent, CI and
  cloud agents run the same guards. Every entry is one command, `forge hooks run <host>
  <event>` (`src/hosts.js`): it turns the agent's payload into the shape the guards already
  read, runs the chain from `hooks/hooks.json`, merges the answers and replies in that agent's
  dialect. Hosts, events, tool names, field names and dialects are tables, so a new agent is a
  row and no guard changes. An "ask" in an agent with no confirm step becomes a block that says
  so; a patch (`apply_patch`) is checked file by file; an event that arrives by two files runs
  the guards once and gets the same verdict twice. A machine without forge skips the hooks
  silently (`--bootstrap` installs this exact version at session start instead), the project
  entry stands down where forge is already wired at user level, `forge hooks off` removes
  exactly what forge wrote, and `FORGE_HOOKS=0` silences them. `forge sync` keeps the files
  current once a repository has turned them on.
- **dep-gate: a package is vetted before it is added — in nine ecosystems, however it
  arrives.** An agent that invents a package name is the slopsquatting attack surface: the name
  sounds right, somebody registers it, and the install runs their code. A new PreToolUse guard
  (`global/guards/dep-gate.sh`, wired on `Bash`, `Edit`, `Write` and `MultiEdit`) covers npm,
  PyPI, crates.io, Go modules, Maven Central, NuGet, RubyGems, Packagist and pub.dev, and the
  three ways a dependency arrives: an install command (every package manager's own spelling),
  an edit that **adds** a dependency to a manifest (`package.json`, `requirements*.txt`,
  `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile`, `composer.json`, `pubspec.yaml`,
  `pom.xml`, Gradle files and version catalogs, `*.csproj` …), and an install that reads a
  manifest (`npm install` with no names, `pip install -r`). It asks three first-hand sources
  about each package: its own registry (does the name exist), then — only for a package that
  registry has — deps.dev (first publish, version count) and OSV (malicious listings,
  advisories on the pinned version). A name the registry lacks is told to nobody else. Only two
  findings block: the name is not on its registry, or OSV lists it as malicious; on registries
  that are not the only legitimate source (Go, Maven, NuGet) a miss asks instead. The rest is a
  formula, `1 − ∏(1 − wₖ·sₖ)` over youth, thin history and the worst advisory: a high score
  asks the human, a middling one leaves a note. A package that passed is remembered for seven
  days. The guard fails open — an unreachable registry, a private source (flag, environment,
  config file or a manifest that names its own index), a git/path/URL source or a name the
  shell must compute all pass untouched — and `FORGE_DEPGATE=0` switches it off.
  `depgate.allow` in `.forge/forge.config.json` lists private packages to skip. Ecosystems,
  command grammars, flags and manifest formats are tables (`src/depgate.js`,
  `src/depgate_sources.js`). The same rule set is `forge vet <ecosystem:name[@version]>…` on
  the command line (`--cmd "<install command>"` vets a whole line, `--json` prints the
  evidence) and the `dep_check` MCP tool.

### Changed

- **The feature protocol card tells the agent to look before it builds.** The card injected on
  a feature prompt now carries the reuse step — the proof-carrying cache, then the repository,
  then a maintained library, with `forge vet` before any new dependency — so it no longer
  depends on the model choosing to open the `reuse-first` skill. Requests to bring in a library
  ("integrate …", "add a library for …") classify as feature work.

- **Biome 2.6.3 (dev dependency, from 2.5.15).** The config schema is migrated, and Markdown
  stays out of the formatter: 2.6 is the first release to format Markdown, and on
  `bench/universal-router/README.md` it deleted a space inside a table cell ("Cost per task
  [95% CI]"), which changes the text, not its layout. `clamp01` (`src/util.js`) uses
  `Math.min` for the new `complexity/useMathMinMax` rule and still returns 0 for NaN.

## [1.14.1] - 2026-11-03

### Fixed

- **The model tiers name the current Claude models.** The shipped snapshot
  (`src/model_tiers.json`) still routed to Haiku 4.5, Sonnet 5, Opus 4.8 and Fable 5, so the
  per-prompt advisory said "Suggested model: Haiku 4.5" and `forge models` / `forge route`
  fell back to those ids whenever no live catalog was reachable. It now names Haiku 5.5
  (`claude-haiku-5-5`, $0.10/$0.50), Sonnet 5.5 (`claude-sonnet-5-5`, $2/$10), Opus 5.5
  (`claude-opus-5-5`, $4/$20) and Fable 5.1 (`claude-fable-5-1`, $10/$50) per million tokens,
  checked against the platform.claude.com pricing page on 2026-11-03 (`pricingVerified`).
  The Haiku price is its rate for prompts up to 100K tokens; longer prompts cost $0.50/$2.50,
  which the flat snapshot does not model. Live catalog resolution is unchanged and still
  picks a newer family member when one ships. Test fixtures moved one model generation forward
  so they keep exercising "the catalog moves the tier past the snapshot".

- **A plugin install no longer starts silent.** The SessionStart hook emitted only learned
  lessons, the goal, the handoff state and repo history, so on a fresh repo it printed nothing:
  no sign the plugin was active, and none of the workflow rules (`global/CLAUDE.md` is a
  template the plugin does not install). It now leads with an orientation block of under
  900 bytes (`src/orient.js`): the workflow rules (explore → plan → code → verify, no "done"
  without a check you ran, root-cause fixes), which shipped crew agent to delegate to when, and
  the `forge-cortex` MCP tools for memory, pre-edit impact and repeating failures. It names
  agents and tools without repeating the descriptions Claude Code already lists, and a resumed
  session skips it because its transcript already holds it. Lessons, goal, state and history
  follow it as before. `FORGE_ORIENT=0` hides it.
- **The plugin installs through claude.ai organization sync and in Cowork again.** Claude Code
  puts a plugin's top-level `bin/` on the Bash tool's `PATH`, and claude.ai and Cowork refuse
  to install a plugin that has one. The three legacy helpers that lived there
  (`claude-init.sh`, `claude-taste.sh`, `learn-consolidate.sh`) moved to `scripts/`, `bin/` is
  gone, and `package.json` `files` no longer lists it. A test keeps the root free of `bin/`.
  If you linked one of them onto your `PATH`, re-point the link at `scripts/`.

## [1.14.0] - 2026-10-21

### Added

- **`forge claim export`**: export the repo ledger's live claims as
  interoperable JSON (`forge-claim-export/1` format) — any tool can read
  claims without knowing forge internals. Secret-shaped claims are refused
  at export, same rule as mint. Step 1 toward claims as an open standard.
- **Guard eval harness** (`src/guard_eval.js`): per-guard/skill evaluation
  against 16 adversarial cases (semantic_guard polarity flips, secrets
  detection, skillgate malicious shapes). Two known gaps documented
  (`sec-02`, `sec-04`: hasSecret's conservative false-positives on
  `<redacted>` placeholders and `token` variable names) — visible baseline
  for future precision work.
- **Install friction doc** (`docs/install-friction.md`): head-to-head
  cold-install measurement — forgekit 3s / 3.2M vs claude-code 36s / 246M
  vs codex 48s / 432M (2026-10-14, same VM). Zero runtime deps, no auth gate.

## [1.13.1] - 2026-10-15

### Fixed

- **format-on-edit no longer runs the project's own prettier.** The hook ran
  `npx --no-install prettier --write`, which executes `node_modules/.bin/prettier` (untrusted
  code), and reformatted files under Prettier's defaults in repos with no Prettier config. It
  now walks up from the edited file for a Prettier config (a `package.json` `"prettier"` key or
  a `.prettierrc*` file), runs only a prettier from `PATH` with `--config <found>`, and skips
  with a logged reason when there is no config, or when the config is code (a JS/TS config,
  `plugins`, a shared-config package).
- **Plugin installs start the `forge-cortex` MCP server.** The plugin manifest now launches it
  with `node ${CLAUDE_PLUGIN_ROOT}/src/cli.js cortex-mcp`; the root `.mcp.json` used the bare
  `forge` command, which a plugin-only install never puts on `PATH`. The README install table
  gains the one-step `/plugin install forgekit --marketplace CodeWithJuber/forgekit` line, and
  the marketplace manifest a description.
- **The verification checklist names only scripts that exist.** `forge substrate` (and the
  prompt-time advisory) suggested `npm run typecheck` and `npm run lint` in every repo with a
  `package.json`. It now lists typecheck, lint and (for Next.js) build only when
  `package.json` declares them, run through the detected package manager, and falls back to
  `<pm> exec tsc --noEmit` when only a `tsconfig.json` exists.
- **Forge's own `.forge/` state no longer counts as uncommitted work.** `forge imagine --run`
  refused every repo where Forge had run, and `forge docs sync` and the SessionStart summary
  listed `.forge/` files as changes. Those git queries now exclude `.forge/`, and `forge init`
  also ignores `trace/`, `atlas.cache.json`, `metrics.jsonl` and `provenance.json` in
  `.forge/.gitignore`. The verifier agent says which runners `imagine --run` supports and what
  to use otherwise.
- **`forge models` and `forge route` say when the shipped tier snapshot is stale.** With no
  provider catalog, a tier shows the snapshot id; when OpenRouter's catalog (already fetched
  for prices) lists a newer model of the same family, the provenance line now ends with
  `snapshot stale: <newer id> seen in the openrouter.ai catalog`.
- **Agents and skills:** the frontend-verifier agent can reach the Playwright or
  chrome-devtools MCP (it inherits tools minus file writes) and has a Playwright CLI fallback;
  tech-selector names Context7's `query-docs`; the code-modernization skill's `name` matches
  its directory (now tested for every skill), its description is narrowed to legacy and
  migration work, and it runs its scanner from the skill's own directory; cognitive-substrate
  links its guide by URL; `install.sh` links `global/rules/` into `~/.claude/rules/`, the stack
  notes moved into the reuse-first skill without version pins, and `global/CLAUDE.md` names
  the real recall store.
- **cost-budget no longer flags quoted text.** The broad-command advisory ignored nothing
  inside quotes, so `grep -n "npm install -g" README.md` was flagged; quoted spans are now
  stripped before matching.
- **The déjà-vu advisory shows a date** (`seen on 2026-10-15`) instead of an epoch-day number.
- Biome's config schema and `CLAUDE.md` now name the installed Biome version (2.5.15).

## [1.13.0] - 2026-10-15

### Added

- **`forge impact --diff`: coupled files you did not name** (#206). The import graph
  cannot see two kinds of coupling, so `forge impact --diff` (`--staged`, `--since <ref>`)
  lists them, high priority first, above the graph's dependents of the diff's changed code:
  - **A set something quantifies over.** The diff adds a member to an allowlist, registry
    or key map, and code in the same package requires every member to be present, checks
    the set's size, or switches over its members without the new one. The set is followed
    through a function parameter (`strictObject(raw, allowedKeys)` → `strictObject`'s
    require-all loop), which is how an optional key broke every request in the report.
  - **A store another binary writes.** The diff adds a read kept in memory of a file that
    another binary (`cmd/<name>/`, `bin/`, a `package main`, a script) or another package
    writes, with no file watch, mtime check or `SIGHUP` reload. It asks whether the running
    process sees those writes.

  Go, JS/TS and Python, regex heuristics, advisory only. The Stop gate's repair checklist
  lists the same hazards for the session's changed code, ahead of its co-change
  candidates. On this repo's last 101 commits it raised no hazards.

## [1.12.4] - 2026-10-13

### Added

- **`forge verify --claim`**: verify a claim against a signed receipt — checks
  the provenance signature, tree freshness, and claimed test status, returning
  a `CONFIRMED`/`STALE`/`REFUTED`/`UNVERIFIABLE`/`INVALID` verdict.
- **`forge demo`**: green → broken → green walkthrough proving the gate catches
  a real defect.
- **`forge test-select`**: first-class smart test selection as a CLI command.
- **Hook token budget** (`hooks/budget.json`): per-event token budgets with
  truncation keep long-running hooks inside their allocation.
- **Verify heartbeat** (`onProgress`): per-suite start/done pulses on stderr so
  a hung run shows where it stopped; plus a hang watchdog that names the
  stuck suite.

### Fixed

- **Adaptive verify budget**: the verify budget now scales with tree size
  instead of a fixed cap.
- **Doctor hook check**: the Claude plugin hooks check now resolves hook
  scripts through the launcher (`run.mjs`) instead of flagging the launcher
  itself as non-executable.

## [1.12.3] - 2026-10-12

### Fixed

- **npm publishing via OIDC trusted publishing only.** Removed the `NODE_AUTH_TOKEN`
  fallback from the release workflow: when a bearer token is configured, npm never
  attempts the OIDC exchange, and npm now rejects 2FA-bypassing tokens for direct
  publishing (`EOTP`). Also removed `registry-url` from the release job's `setup-node`
  step, which wrote an `_authToken` placeholder into `.npmrc` and exported
  `NODE_AUTH_TOKEN`, shadowing OIDC the same way (`E404` on PUT). The publish step now
  fails fast if a token is ever reintroduced, with regression tests guarding both
  invariants. Docs updated to OIDC-only (no `NPM_TOKEN`).

## [1.12.2] - 2026-10-11

### Fixed

- **npm release authentication:** upgrade the publishing CLI for OIDC trusted publishing,
  keep an optional granular-token fallback, report OTP/setup failures clearly, and always
  verify both npm and GitHub artifacts. Recover an existing tag with the current workflow
  using the `release_tag` dispatch input, validating and publishing the same tagged commit.

## [1.12.1] - 2026-10-11

### Fixed

- relocate cosmetic skip into steps so matrix check names resolve

## [1.12.0] - 2026-10-11

### Fixed

- **Formatter config attestation in the `format-on-edit` hook.** The PostToolUse hook
  resolved formatter config from its own CWD and ran `ruff format` / `ruff check --fix`
  with no config check at all — files outside the CWD were silently rewritten with
  defaults (or the wrong project's config). The hook now walks up from the **edited
  file's** directory, passes the config explicitly (`ruff --config` / `biome
  --config-path`), logs the resolved path on every invocation, and skips with a logged
  reason when no config exists — never `--write`/`--fix` on silent defaults.
- **Release pipeline: `bump.yml` finalize now sets a git identity before tagging.**
  `git tag -a` died with `fatal: empty ident name` (exit 128), wedging every release
  since the two-phase flow landed (v1.9.1, v1.10.0, v1.11.0).
- **Quality gate: biome 2.5.14 `noTemplateCurlyInString` false positives suppressed.**
  `${...}` placeholders that must stay literal strings (expanded by Claude Code / the
  shell at runtime) now carry `// biome-ignore` with reason; one genuinely unused
  parameter renamed (`classifyWithLLM(files, _reason)`).

### Added

- **Installable skill packs: `skills/forge-verify`, `skills/forge-impact`,
  `skills/forge-ledger`.** The verify gate lattice, change-impact analysis, and
  evidence-referenced memory as Agent Skills spec packs (shipped in the npm tarball
  via `files`); frontmatter parser accepts hyphenated keys (`allowed-tools`); pack
  conformance covered by `test/skills.test.js`.
- **ADR-0007: Git Data API pushes bypass git hooks.** Documents that Data API writes
  bypass all local hooks, `forge harden` covers the commit path only, and the push
  path needs its own in-path gate.

## [1.11.0] - 2026-10-03

### Added

- **`forge advisor` — Claude Code's advisor tool, configured once and pairing-checked.** The
  advisor is a second, typically stronger model the main model consults at decision points
  (before committing to an approach, when an error keeps recurring, before declaring done); Claude
  Code enables it through the `advisorModel` settings key and accepts it only when it ranks at or
  above the session's main model. `forge advisor set <model|off> [--global]` stores the choice in
  `.forge/forge.config.json` (or the user-level `forge.config.json`); `forge sync` emits it as
  `advisorModel` into the repo's `.claude/settings.json` (every other key preserved, removed again
  on `off`) and appends an **Advisor** section to `AGENTS.md` — when to consult it, when not to,
  and that the evidence outranks its guidance, six rules with stable ids
  (`advisor.before-approach`, `advisor.recurring-error`, `advisor.before-done`, `advisor.risk`,
  `advisor.evidence-wins`, `advisor.not-for-trivia`; `forge advisor rule on|off`). `--global`
  writes `~/.claude/settings.json` directly, the file `/advisor` saves to, with the same GLOBAL
  disclosure `forge init` gives. `forge advisor status | pairings [<main>] | check <main> <advisor>`
  answer the pairing before a session starts (`check` exits 1 when Claude Code would refuse it);
  Haiku and pre-advisor models are refused at `set`, a model newer than the table is accepted with
  a note. The ranking ships as data in `source/advisor.json` with the date it was verified against
  the docs.
- **The advisor at the moments the docs name.** The prompt-time substrate advisory adds one line
  when an advisor is configured and the prompt is a decision point (under-specified, premium-tier,
  or a money/auth/secrets/migrations/security task); the doom-loop advisory names the advisor when
  the same failure recurs; `forge doctor` gains an `advisor` row that reports the pairing and warns
  when `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`, `DISABLE_TELEMETRY` or
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` keeps the advisor off whatever is configured.

## [1.10.0] - 2026-10-03

### Added

- **Agent orchestration rule pack.** `forge sync` now emits an "Agent orchestration" section
  (`source/orchestration.json`) into `AGENTS.md`, and so into every tool: no polling
  (`orch.no-polling`), a parallel-agent cap (`orch.parallel-cap`, default 2), heavy suites in
  CI (`orch.ci-heavy-checks`), fresh small sub-agents with short reports
  (`orch.fresh-subagents`), models picked with `forge route` (`orch.route-models`), tests plus
  lead review for money/auth/secrets/migrations/security changes (`orch.risk-review`), isolated
  local e2e (`orch.isolated-env`) and a lean lead (`orch.lean-lead`). Built from one measured
  multi-agent session where ~98% of ~857M tokens were context re-reads
  ([docs/ORCHESTRATION.md](docs/ORCHESTRATION.md)).
- **`forge orchestration list | on | off | set`.** Switch each rule (or `all`, or the whole
  `pack`) and the routing settings per repo (`.forge/forge.config.json`) or `--global` (a new
  user-level `forge.config.json` in Forge's per-user state directory); the repo wins, key by
  key. A switched-off rule leaves `AGENTS.md` on the next `forge sync`.
- **`forge route --mode unattended`.** For agents nobody watches: a proposer vote at
  p(premium) ≥ 0.9 raises to the premium tier and a mid-or-higher vote at p ≥ 0.5 to at least
  mid; a code-writing task starts at mid (`--read-only` for exploration); money, auth, secrets,
  migrations and security tasks never go below the premium tier (keyword lists overridable);
  the top tier needs `--allow-top` and the deterministic score at its cutoff
  (`route.topTier: never | explicit | auto`). `--json` adds a `policy` block with the generic
  tier key and every step; metrics record the mode and step names, never task text. The
  default `conservative` mode is unchanged.
- **Kimi Code target.** `kimi` joins the tool list (`forge init --tools kimi`, detected from
  `.kimi/`). Kimi Code reads `AGENTS.md` natively, merged from the project root to the working
  directory, so Forge writes no Kimi-specific file.

## [1.9.1] - 2026-09-29

### Fixed

- use needs.detect.outputs in bump.yml job conditions

## [1.9.0] - 2026-09-28

### Added

- **`forge doctor --adversarial` — attack our own hooks.** The strategy's build-list
  item #2: 16 probes fire real payloads at the real `protect-paths` guard binary
  (`src/doctor_adversarial.js`, no mocks). Seven rerouting attacks (sed `-i`,
  heredoc redirect, `tee`, `authorized_keys` append, `cp`/`mv` exfiltration,
  plain secret read) are blocked; two benign controls still pass; truncated and
  garbage hook JSON is denied fail-closed; three wrong-shape payloads (empty
  stdin, `{}`, string `tool_input`) report as robustness warnings; two probes
  detect the `--dangerously-skip-permissions` hole (persistent
  `permissions.defaultMode: bypassPermissions` in settings, and the live flag in
  the ancestor process tree). Exit code 1 on any attacker-reachable bypass.
- **Pain-point solution system.** `examples/` is now the home of runnable,
  per-release solution demos: new `examples/cost-governance/` and
  `examples/adversarial-doctor/` (README + idempotent `demo.sh` + GIF), an
  `examples/_template/` for the next one, and a "Pain-point solutions" index in
  `examples/README.md`. New Mintlify **Solutions** tab (`solutions/overview`,
  `solutions/cost-governance`, `solutions/adversarial-doctor`) with demo GIFs
  rendered from captured real CLI output (`scripts/make-cost-gif.py`,
  `scripts/make-doctor-gif.py`).
- **Product strategy.** `docs/STRATEGY_2026.md` (PR #175): the September 2026 strategy —
  repo review, uniqueness/moat analysis, the AI-coding-agent pain landscape, the beta→prod
  graduation plan, team-brain and JEV-adapter roadmaps, and the 7-item prioritized build list.

## [1.8.0] - 2026-09-28

### Added

- **`forge budget` — cost governance.** Per-day and per-task (session) spend budgets,
  an alert threshold, and an opt-in circuit breaker, all stored in
  `.forge/forge.config.json` (`budget` key). `forge budget set --daily 10 --per-task 2
  [--alert-at 0.8] [--hard|--soft]`; `forge budget status` is the spend meter (ccusage
  when installed, else the Claude log estimate, else honestly "unknown");
  `forge budget clear` removes budgets. The cost guard now enforces them via
  `forge budget check --session-id <sid>` on every 100th tool call: past the alert
  threshold it nudges with context; over budget it asks (soft, the default — the
  historic `FORGE_COST_CEILING` behavior); with `--hard` it denies the call.
  `FORGE_COST_CEILING` still overrides `budget.daily` when set. Unknown spend never
  alerts or blocks.

## [1.7.4] - 2026-09-27

Fixes for the two findings of the 2026-09-27 recheck of v1.7.3 (Q01, Q02). The recheck
confirmed that all eight N01–N08 reproduction cases are closed; its scripts
(`reproduce_remaining.mjs`, `original-reproduce.mjs` and `edge-probes.mjs`, each with
`--assert-fixed`) all pass.

### Fixed

- **A local program named like a package manager no longer covers the workspaces (Q02).** A
  root `test` script of `./tools/npm test --workspaces` was credited as npm's recursive run
  because the recognizer read only the file's basename, so a stub that exited 0 hid a failing
  workspace behind a PASS. A tool is now recognized only by its bare name (the program the
  script's PATH finds) or as its own install under `node_modules/.bin`. Any other path, such as
  `./tools/npm`, `./scripts/pnpm.js` or `/usr/bin/env`, is an unknown program whatever its
  name, so the members run on their own. `forge verify` reports the root run as "not credited"
  and names the program.
  - A command line may set only variables known to change neither the program nor the run
    (`CI`, `NODE_ENV`, `FORCE_COLOR`, `NODE_OPTIONS` with memory or warning flags…). `PATH`,
    `LD_PRELOAD`, `HOME`, a `NODE_OPTIONS` preload and any other variable keep the run from
    being credited.
  - Wrapper options that pick the binary, the directory or the environment are refused:
    `npx -p`/`--package`, `env -i`, `env -C`/`--chdir`, and options on `cross-env`.
  - A bare name must not be shadowed. The first `node_modules/.bin` entry on the script's PATH
    (the package's own, then each parent directory's) must be the tool's own package's binary,
    and a symlink must resolve into that package. A package manager or system program there is
    a shim. On Windows, a same-named executable in the package root (`npm.cmd`) runs first, so
    it counts as a shadow too.
  - yarn must be a release: a `yarnPath` (or yarn 1's `yarn-path`) outside `.yarn/releases/`,
    or a `packageManager` that fetches the manager from a URL, is refused.
  - `.npmrc` and environment `node-options` must be inert, a `script-shell` that is a program
    inside the project is not a shell, and nx plugins, which can redefine each project's `test`
    target, make nx and lerna runs run the members on their own.
  - A `verify.workspaces: "root"` declaration still covers every member and is still labelled
    `declared`.
- **A near reuse hit is no longer presented as the same task (Q01).** "Deny admins and allow
  guests…" near-hit an artifact verified for "Allow admins and deny guests…" (MinHash 0.83),
  and the CLI called it a "reworded match".
  - Every hit now says what it establishes. `semanticEquivalence` is `"identical"` for an
    exact hit (the byte-identical spec) and `"unverified"` for near and adapt, and
    `requiresReview` is `true` for every non-exact hit. `forge reuse query --json` and the gate's
    reuse summary carry both fields, and the CLI and gate describe a near hit as "a similar
    task, equivalence unverified".
  - The semantic guard adds a `binding` conflict kind. Each polarity, negation or direction
    word binds to the next content word of its clause. Two texts conflict when a word both bind
    is bound to opposite relations (allow→admins vs deny→admins, from→staging vs to→staging), or
    when they use exactly the same words in a different order. Permission-subject swaps,
    source/destination swaps and role swaps are therefore held at `adapt`. Consolidation and
    compaction list such pairs as conflicts rather than proposals.
- **The claims check no longer fails in a checkout that lacks newer release tags.** A claim
  naming a release newer than every local tag, and not newer than `package.json`'s version, is
  reported as unchecked, with a hint to run `git fetch --tags`, instead of failing the check.

## [1.7.3] - 2026-09-27

Fixes for the eight findings of the 2026-09-27 follow-up review (N01–N08) and its suggestions.
The review's reproduction script (`reproduce_remaining.mjs --assert-fixed`) and the original
review's script (`original-reproduce.mjs --assert-fixed`) both pass. An adversarial re-review
of these fixes then found further counterexamples in each area; they are fixed here as well
("round 2" below).

### Fixed

- **Node's `-r` preload flag no longer passes as a recursive workspace run (N03).** A root
  `test` script covered the workspaces whenever a flag like `-r` or `--workspaces` appeared
  anywhere in it, so `node -r ./setup.cjs --test` skipped a failing workspace and `forge verify`
  said PASS. The script is now read as shell structure: commands, quotes, wrappers
  (`env`, `cross-env`, `npx`, `pnpm exec`) and exit-status flow. Only a recognized, unfiltered
  recursive run of every member's `test` script counts: `npm test --workspaces`, `pnpm -r test`,
  `yarn workspaces foreach -A run test`, `turbo run test`, `lerna run test` or
  `nx run-many -t test`, directly or through `npm run` hops. Filters (`--filter`, `--scope`,
  `-w`), masked or backgrounded runs and look-alike flags on other tools cover nothing, and each
  package then runs its own suite. Membership is read from the tool's own workspace list,
  `!` negations included, and a Python or Go suite inside a workspace is never inferred from an
  npm-style run.
  - Round 2: options are now checked against a per-tool allowlist, so `--help`, `--dry-run`,
    `--prefi=…` (which npm expands to `--prefix`) and `--tag test` no longer pass, and anything
    after `--` (forwarded into every member's script) is not a whole run.
  - Round 2: a script that uses a state-changing shell builtin (`cd`, `exit`, `trap`,
    `export`…), or sets a package-tool variable such as `npm_config_workspace`, is not
    recognized, and a hop that passes arguments to the script it names is not followed.
  - Round 2: configuration that narrows the run is honoured. That covers `.npmrc` and
    environment `workspace`/`filter`/`script-shell`, lerna `command.run` filters, `.nxignore`,
    a redefined nx `test` target, and turbo per-package tasks.
  - Round 2: cached results are no longer credited. turbo needs `--force` (or `cache: false`
    for `test`), and nx and lerna need `--skip-nx-cache`.
  - Round 2: membership follows the package manager in use. Negations exclude anything they
    might match (`!**/test/**`, `!pkg/{a,b}`). yarn members need a `version`. A member with its
    own nx project config, or a test script that masks failures, runs on its own. A root suite
    that does not run the test script (Bun's own `bun test`) infers nothing.
  - Round 2: a pnpm-workspace.yaml comment at column 0 no longer ends the list. A recognized
    run that was not credited is reported with the reason.
- **Exact reuse is byte-exact (N01).** The exact key collapsed whitespace and folded Unicode,
  so an artifact minted for `return "a  b"` was served as-is for `return "a b"`. The exact tier
  now compares a digest of the spec's code units (key version 3), with nothing normalized at
  that boundary. Whitespace inside literals, tabs and newlines, escapes, indentation and
  composed vs decomposed characters all count. Artifacts keyed before v3 never exact-hit.
  Inline code that the ledger's canonical storage would rewrite (CRLF, non-NFC text) is refused
  at mint instead of being silently folded.
  - Round 2: the near tier no longer serves an artifact whose key is from an older version or
    was stored normalized (`keyVerbatim`).
  - Round 2: its semantic guard now also compares operators with their operands (`x + 1` vs
    `x - 1`, `a - b` vs `b - a`) and typographic and backtick literals (“a  b”, ``a  b``).
    Features are compared in document order, and every whitespace run other than one space
    counts (line breaks, indentation, tabs, CRLF, fixed-width columns). So do spelling
    (`parse` vs `Parse`, fullwidth or Cyrillic look-alikes) and invisible format characters.
- **A dependency's whole declaration is its contract (N08).** The contract hash stopped at the
  first `{`, so `calc({a})` and `calc({b})` hashed the same and an artifact whose dependency
  changed kept serving as valid. The declaration is now read whole (the atlas records each
  definition's extent) and lexed, and only the body is cut. Destructured keys, defaults, nested
  patterns, return annotations, overload sets and a value's definition all count; comments and
  reformatting do not. The dependency is the definition the artifact's own import binds to, not
  the first same-name symbol by file order. A contract that cannot be established (an
  ambiguous name, an older format) is reported unknown, never valid.
  - Round 2: every import form now records a dependency, through the resolver the atlas uses
    (tsconfig path aliases and Python imports included). A named import binds its defining
    module, followed through re-export barrels. A default, namespace or side-effect import,
    `require` or `import()` records the whole module's digest (`moduleDeps`), and an
    unresolved relative import keeps the artifact unknown.
  - Round 2: these all count now. An export alias (`export { impl as calc }`) or an alias const
    counts as its target, and a dropped export as a change. Decorators, a keyword on the line
    above the name and regex literals are part of the declaration, and an arrow inside a type
    no longer cuts it. A dependency file edited since the atlas was built reads as unknown.
- **Similar rules are never merged or dropped (N02).** Lesson consolidation merged
  near-duplicates that passed the semantic guard, but "Allow admins and deny guests…" and "Deny
  admins and allow guests…" share every token. Now only exact duplicates merge. Near-duplicates
  are kept and listed as `proposed` for a person to merge. A lesson is dropped only when a
  ledger claim with exactly its text is refuted; one that merely resembles a refuted claim is
  kept and `flagged`. `forge ledger compact` follows the same rule: it archives exact
  duplicates only and lists near-duplicates for review.
  - Round 2: "exact" now means the same text up to its own edge whitespace and one sentence
    period after a word. Inner whitespace, `!`, `;` and runs of dots are no longer folded:
    `go test ./...` is not `./`, and `save!` is not `save`.
  - Round 2: two facts with different names, or two lessons with different triggers, are never
    duplicates.
  - Round 2: a lesson is dropped only when every claim with its text is refuted; a live copy
    elsewhere keeps it, flagged. A small ledger still reports near-duplicates.
- **An unsigned verifier event never earns verified provenance (N06).** When no evidence key
  could be read or created, `readVerifyEvents` accepted any unsigned line, and `forge route
  outcome --verify-run` labelled the outcome `verify-event`. Events now carry a derived
  `authenticated` flag, false for every event when no key is available. An outcome citing an
  unauthenticated event is still recorded, but as self-reported with a `provenanceNote`. Round
  2: an event holding a non-finite number (a stored `1e999`) is never authenticated.
- **An edited provenance label counts for nothing (N07).** `readOutcomes` trusted the stored
  `provenance` field. It now re-derives every row's provenance from the authenticated events:
  a missing or unauthenticated run, a verdict mismatch, or a second attempt citing the same run
  reads as self-reported, and is counted in `readOutcomes.lastDowngraded`. One verifier run
  backs one outcome, and the fitter's verified counter uses only derived labels.
  - Round 2: a verifier event records its checkout, so an events file copied from another
    checkout backs nothing.
  - Round 2: an outcome records the code state it was recorded against, and a run backs it only
    if it finished on that code, so an old PASS cannot back a later attempt.
  - Round 2: a legacy row's content key can no longer alias an attempt id.
- **A long function is delivered whole or not at all (N04).** A context span that showed lines
  1–41 of a 103-line function counted the definition as delivered and reported COMPLETE. A span
  or head now covers a definition only when it shows the whole definition. A cut one stays a
  pending read and is named under `partial`, with the lines shown and the lines it spans. Small
  definitions are still delivered within a small budget.
  - Round 2: definition extents now hold for generic constraints and TypeScript return-type
    literals, overload sets, Go `interface{}`/`struct{}` result types, multi-line template
    constants, Ruby `end`, Python `"""` and `\` continuations at column 0, and apostrophes in
    JSX text. An extent whose brackets do not nest cleanly, or that crosses a preprocessor
    branch, is unknown.
  - Round 2: a file edited since the atlas was built is delivered whole or not at all.
- **Code in a nested repository is bound by the fingerprint (N05).** An untracked embedded
  repository was bound by path only, so a test could rewrite code it imported from there and the
  stamp still matched. Nested repositories and submodule working trees are now bound by their
  own HEAD, diffs and untracked files, recursively, and the review's mutation fixture is
  INCOMPLETE. Code that still cannot be bound is listed as `unbound` in the result and the
  verifier event, and it turns a PASS into INCOMPLETE.
  - Round 2: gitlinks in the index (a repo committed with `git add inner`, no `.gitmodules`
    entry) are bound too. `.gitmodules` is read by git's own parser, and a registered path that
    is missing is `unbound`.
  - Round 2: a nested repository is read under the outer repository's `verify` config and its
    committed `.gitignore` only. Its own forge config and `.git/info/exclude` no longer hide its
    files.
  - Round 2: reading its state never runs its `core.fsmonitor` command.
- **A `script-shell` that is not a shell no longer passes (round 2).** With `script-shell=/bin/true`
  in the project `.npmrc` (or the environment), every npm/pnpm script exits 0 without running.
  Such suites are now INCOMPLETE, with the reason.

### Added

- **`verify.external`** in `.forge/forge.config.json`: paths deliberately outside the verified
  code, such as a vendored checkout or a nested repository you do not own. They are excluded
  from the fingerprint, and every verifier event records them.
- **Coverage basis in `forge verify`.** Each package's verdict is labelled `measured` (its own
  suite ran), `inferred` (from a recognized recursive root command, named in `rootRun`) or
  `declared` (`verify.workspaces: "root"`), and the CLI prints a `coverage basis` line. A
  recognized root command that was not credited is reported as `rootRunRefused`, with the
  reason.
- **Verifier event contract v2.** The event's MAC now covers every field in canonical form:
  suites, coverage and its basis, pre/post state, unbound paths, declared external paths, the
  checkout and the environment. Previously it covered only the run id, verdict and code state.
  Readers see `authScope` (`event` or, for v1 events, `verdict`) and `inCheckout`.
- **The claim registry is a release artifact.** Every claim now records `assessed_release`,
  the release that ships its assessed commit, and can link review `counterexamples`.
  `scripts/bump.mjs` stamps claims marked `unreleased` with the version it cuts. With release
  tags present, `node scripts/claims-status.mjs --check` fails on a stale `unreleased` or on a
  release that does not contain the assessed commit. Twelve entries still read "master after
  1.4.3 (unreleased)"; they now name 1.5.0, the release that shipped them.
- **Property tests along semantic boundaries.** Seeded families for quoted whitespace and code
  points, subject and number swaps, look-alike and filtered workspace commands, destructured
  parameters, and a missing evidence key.

### Changed

- **`maxPossibleCost` is now `estimatedCostIfAllAttemptsRun`.** It sums each attempt's expected
  cost, so it was never a bound on what a run can bill. The CLI says "an estimated $X if every
  attempt runs". Consumers of the `forge route universal --json` field need the new name.
- **Formats that changed rebuild or re-verify on their own.** The atlas (version 5) records
  definition extents, the code-state fingerprint is `manifest-v3`, reuse keys are version 3 and
  dependency contracts are `v2:`. A stamp from the older fingerprint no longer verifies, so
  re-run `forge verify`.
- **Older provenance no longer counts as verified.** Outcomes backed by events from before this
  release now read as self-reported, because those events name no checkout. Re-run
  `forge verify` to earn `verify-event` again.
- **The semantic guard compares layout, symbols, order and spelling, and stops folding
  Unicode.** Fenced blocks and every whitespace run other than one space are compared verbatim.
  Literals, identifiers and paths are compared by code point, and every feature is compared in
  document order.
- **A Bun project's test script runs as `bun run test`.** `bun test` is Bun's own test runner
  and never ran `scripts.test`.
- **The research executive summary marks its 2026-09-26 correction in place.** The "cannot be
  prompted or tooled away" thesis is labelled too broad, and the whitepaper PDF is labelled as
  the pre-correction edition.

## [1.7.2] - 2026-09-26

### Changed

- **The site's canonical URL is `https://jubershaikh.com/forgekit/`.** GitHub Pages serves the
  project site from that custom domain, and `codewithjuber.github.io/forgekit/` only redirects
  there. `brand.json`, the landing and 404 pages (canonical, Open Graph and JSON-LD) and every
  diagram link now point at the custom domain directly, so links and link previews skip the
  redirect.

## [1.7.1] - 2026-09-26

### Fixed

- **The diagram check passes on a Windows checkout.** With `core.autocrlf`, Git checked the
  diagram sources out with CRLF line endings. Their sha256 then differed from the receipts in
  `docs/diagrams/diagrams.json`, so all thirteen diagrams read as changed. `.gitattributes` now
  keeps `docs/diagrams/` and the docs-site SVG copies LF on every platform.

## [1.7.0] - 2026-09-26

### Fixed

- **Build caches under `.cache/` stay out of the import graph.** `forge impact`, `forge scope`
  and the generated repository map walked into `.cache/`, so a fetched tool checkout (such as
  the pinned Archify under `.cache/archify/`) showed up as hundreds of project files.
- **The landing page's hero says ten native targets.** It still said nine after OpenClaw joined
  the grid.

### Added

- **Every diagram is now rendered by [Archify](https://github.com/tt-a1i/archify) from a typed
  source.** Thirteen Archify diagrams replace the fifteen hand-written Mermaid diagrams in
  README, ARCHITECTURE, ONBOARDING, GUIDE, the substrate docs and the docs site.
  - The sources are architecture, workflow, sequence, dataflow and lifecycle schemas in
    `docs/diagrams/src/`, each validated at Archify's showcase quality bar.
  - The docs embed a dual-theme SVG that links to an interactive page on the Pages site
    (`/diagrams/`). There you can pan, zoom, search and trace a node's dependencies.
  - `scripts/diagrams.mjs` pins Archify by commit. The Pages build refuses to publish a
    rendered page whose sha256 differs from its validated receipt.
  - `node scripts/diagrams.mjs check`, now in the CI quality gate, fails when a source
    changed without a re-render. `forge docs check` rejects new hand-written Mermaid
    diagrams.
  - The generated repository map stays Mermaid, because it is laid out from the live import
    graph.

  See `docs/diagrams/README.md`.
- **Illustrations for the docs site and the landing page, and a new social card.**
  - Seven docs-site pages open with an illustration.
  - The landing page's evidence band has a background image, veiled so its text keeps at
    least 5.4:1 contrast. It falls back to a flat color when the reader asks for more
    contrast.
  - The link-preview card is now `og.jpg` (284 KB), rendered from `docs/assets/og.svg` by
    `scripts/og-card.mjs`. The script refuses to write the card if any line of text overlaps
    the art or leaves the crop-safe area, or if the file exceeds link-preview size limits.
    The previous `og.png` was 1.3 MB, over the size many preview scrapers accept.

## [1.6.0] - 2026-09-26

### Security

- **The claim-registry table escapes backslashes, and four patterns no longer backtrack
  quadratically on long runs (CodeQL).** `scripts/claims-status.mjs` escaped `|` in table
  cells but not `\`, so a trailing backslash could undo an escape (`js/incomplete-sanitization`,
  high). The model-catalog tokenizer's trailing `.0` collapse and its URL trim (`js/polynomial-redos`,
  high, pre-existing), the workspace-glob trim and the semantic guard's edge-punctuation trim now
  use linear scans with identical results (checked against the old regexes).

### Fixed

- **`forge docs check` and `forge docs render` work on a Windows checkout.** With
  `core.autocrlf`, Markdown checks out with CRLF line endings while generated blocks render
  with LF, so every generated block read as stale and a render wrote LF lines into a CRLF
  file. Blocks are now compared in LF and written back in the file's own line endings.

### Added

- **The docs site's changelog page is generated from `CHANGELOG.md`.** It had one hand-written
  entry from July while thirty releases shipped. `forge docs render` now writes every release,
  plus `[Unreleased]`, as a Mintlify `<Update>` entry with each change's headline, filter tags
  and a link to its full notes (`src/changelog_page.js`, between MDX-safe JSX-comment markers).
  `forge docs check` fails when the page is stale, and `scripts/bump.mjs` regenerates it in the
  release commit.

### Documentation

- **The Mintlify reference pages describe the current behavior** of `forge verify` (per-package
  coverage, pre/post binding, verifier events), `forge stack` (`available` runners),
  `forge context` (what `COMPLETE` means, `--block`), `forge reuse` and `forge ledger`
  (lossless keys, serve-time revalidation, one vote per event, archive reasons, conflicts,
  `--fix --dry-run`), `forge dash` (Host check, session token) and the universal router, which
  the site did not document at all. The landing page lists all ten native targets (OpenClaw was
  missing).
- **Two historical `CHANGELOG.md` entries are corrected.** 1.1.2 called the project's own
  second-machine re-run an independent replication (now marked as a dated correction), and 1.0.0
  had lost the `\r\n` / `\n` escapes inside two code spans.

## [1.5.0] - 2026-09-26

### Changed

These tighten what a result is allowed to CLAIM, after the 2026-09-26 external deep review
reproduced 16 cases where a label (`PASS`, `complete`, `exact`, trusted) was stronger than the
evidence behind it. Scripts that read the JSON output may need to adapt:

- **`forge verify` covers the whole repo, or says what it did not cover.** Every nested
  package that declares its own suite (an explicit `scripts.test`, a pytest config, go.mod…)
  is now planned and run in its own directory, and `tests.coverage` reports which packages
  got a verdict. A passing root suite can no longer hide a failing workspace package (F08).
  A root script that already runs every workspace (`npm test --workspaces`, `pnpm -r`,
  `turbo run test`, …) covers them once, without duplicate runs. New `.forge/forge.config.json`
  keys: `verify.workspaces: "root"` (declare that the root command covers everything),
  `verify.exclude` (package paths that are not required suites) and `verify.generated`
  (outputs a test run may legitimately write). Fixture/test-data packages are not required.
- **A test runner that is only a devDependency is inventory, not an obligation (F09).** With an
  explicit `scripts.test`, `detectStack().testCommands` no longer adds `npx vitest`/`npx jest`;
  they are listed in the new `testInventory` (and `forge stack` prints them as "available").
  npm's `"no test specified"` placeholder is not a suite.
- **`forge verify` refuses to bind a verdict to code that changed while the tests ran (F10).**
  The code state is captured before and after the run; if it moved, the result is
  `INCOMPLETE` with `mutated: true`, and the stamp is bound to the PRE-run state. Interpreter
  caches (`__pycache__`, `.pytest_cache`, …) never count as a change.
- **The code-state fingerprint is a canonical manifest bound to HEAD (F01).** Renaming an
  untracked file, moving bytes between files, adding an empty file, changing an exec bit or a
  symlink target, and checking out another commit all change it; an unreadable untracked file
  makes the state unbindable. Stamps from older forge versions no longer verify (by design:
  their fingerprint could not tell those states apart) — re-run `forge verify`.
- **Exact reuse keys are lossless except whitespace (F04).** Case, operators, literals and
  punctuation are part of the key, so `>= 18` / `<= 18`, `"ADMIN"` / `"admin"`, `= true` /
  `!= true`, `getURL` / `getUrl` never share one. A near candidate must also pass a semantic
  guard (same operators, numbers, literals, identifiers, paths and polarity words) or it is
  only offered at the adapt tier. Artifacts minted before this change never exact-hit.
- **`forge context` reports delivery, not availability (F02, F03).** `tokens` is measured on the
  rendered block (a chars/3.6 estimate, now labeled as such) and never exceeds `--budget`
  while the result claims success: when even pointers cannot fit, items are dropped and the
  result is `overflow: true`, `ok: false`. A `- read <file>` pointer is a `pending` read, not
  coverage; a definition span / first-25-lines head covers only what it shows; omitted
  dependents are listed in `truncated`. New `--block` prints the assembled context itself.
- **`forge route universal` makes an unreachable objective explicit (F12).** A budget no
  cascade fits, or a target none reaches, returns `ok: false`, `feasible: false`, a `reason`,
  `budgetMet: false` (budget objective) and `minimumExpectedCost`, with the least-bad cascade
  only as a labeled `fallback`; the CLI prints `INFEASIBLE` and exits 1. Every recommendation
  also reports `maxPossibleCost` (every attempt runs) next to the expected cost.
- **`forge route universal` says when a recommended model cannot be called (A07).** Each
  cascade step lists the providers that serve it and where its cost comes from. A step that no
  configured provider serves is marked `no provider id`, and the recommendation is labeled
  `advice only` (`applicable: false`, `unmapped` in `--json`). Registry presence is not
  availability: the shipped default recommendation was two such models.
- **`forge route outcome` validates what it records (A04, A01).** Unknown model ids, negative
  or non-finite costs and wrong-length feature vectors are refused; each row carries an
  `attemptId` (`--attempt <id>` makes re-recording idempotent) and is `self-reported` unless
  `--verify-run <run id>` ties it to a matching `forge verify` run.
- **`forge imagine --run` is described as what it is: an isolated checkout of HEAD, not a
  security sandbox (A05)**, and a project whose tests use another runner (jest, vitest,
  pytest…) gets an explicit unsupported-runner result instead of a `node --test` run of files
  written for a different runner.

- **Cost model: the 90.2/85.6/74.3% scenarios built on the refuted 0.62 routing factor are
  withdrawn.** Every stage saving is labeled a hypothesis. A cost headline must now state its
  run id, code SHA, dataset, denominator, baseline, correctness rule, uncertainty and evidence
  status (`docs/plans/substrate-v2/05-cost-model.md` §3).
- **README leads with the three jobs**: shared evidence-referenced memory, heuristic
  change-impact analysis, and explicit verification. P4 context assembly and P8 evaluation
  are marked partial, and UI checks are documented as advisory.

### Security

- **The dashboard checks Host on every route, and writes need the page's session token and
  this exact origin (F13).** A foreign Host (DNS rebinding) gets 403 on reads too; another
  localhost port cannot write. Native clients that POSTed without a token must now send the
  `x-forge-token` the server embeds in its page. Missing session logs render as "spend
  unknown", never `$0`; unpriced models are "unpriced", not free (A10).

### Fixed

- **One evidence event, one vote (F06).** Four spellings of one commit (7/8/9/40 characters)
  lifted a lesson from 0.655 to 0.821, across the 0.8 required-context bar. `val()` now counts
  distinct events (an abbreviation of a git object id is the same event; a re-recorded ref is
  the same event, and cannot refresh its decay), and `appendEvidence` stores resolvable
  abbreviations under the full object id.
- **A rewritten lesson no longer inherits the old wording's trust (F07).** Evidence carries
  over only when the rewrite is equivalent up to case, whitespace and punctuation; otherwise
  the new claim starts at the 0.5 prior, names its parent (`supersedes`) and any semantic
  conflicts in its provenance, and the legacy lesson restarts as a candidate.
- **Artifacts are revalidated where they are served (F05).** A cached artifact whose file was
  edited or deleted is no longer served; dependency contracts recorded at mint (a
  declaration fingerprint) invalidate an artifact when a same-name dependency's signature
  changes; and "no atlas" is `unknown` validation (`requiresRevalidation: true`), never "ok".
- **Archived is not refuted (F15).** Pruning records WHY a claim went to the attic
  (`tombstoned`, `dormant`, `idle`, `duplicate` + survivor, in `attic/<id>.log`), and learned-
  lesson consolidation drops a lesson only when its matching claim is actually retracted or
  dormant — an idle archive keeps it, a deduplicated one defers to its survivor.
- **Similar-but-opposite rules are never merged (F16).** Consolidation and the ledger's
  duplicate compaction only merge texts that pass the semantic guard; "Enable
  authentication…" and "Disable authentication…" stay two claims and are reported as a
  conflict (`forge ledger compact`, `learn-consolidate`).
- **Sparse router cost fits no longer invent a $1 intercept (F11).** One observed $0.05 attempt
  used to predict ≈ $88.87; without enough data for slopes each model's intercept is its mean
  log cost, with an explicit variance prior, and the fit reports `method`, `s2Source`,
  `counts`, `alphaSE` and excluded zero-cost/missing rows.
- **The reuse benchmark measures the tiers it names (F14).** The fixture's evidence refs were
  capped below the serving floor, so every "exact"/"near" row had timed a miss. Fixtures now
  cite a real git object, each row is validated before timing (a stale fixture aborts the
  run), cold rows clear every memoized sketch, and exact/near/miss and warm/cold are separate
  rows. `reports/benchmarks.md` was regenerated; the landing page and README quote it.
- **`forge verify` no longer runs a project's suite with the parent test runner's
  `NODE_TEST_CONTEXT`**, which made a nested `node --test` exit 0 without running its files.
- The format-on-edit guard no longer rewrites a Biome project with a global prettier.
- Evidence records with a non-finite day or an oversized ref, and malformed
  `.forge/models.json` entries, are refused at the boundary (reported, never trusted).
- The dashboard reports an unreadable store as unreadable (`meta.errors`), not as empty.
- `forge substrate` says when the impact graph was truncated by the atlas file cap
  (`capped`, `skippedFiles`), instead of presenting a partial graph as the whole repo (A06).
- `forge verify` no longer counts its own outputs under `.forge/` as changed files.
- `forge ledger verify --fix --dry-run` previews the address migration without writing.

### Added

- **`bench/universal-router/reproduce.sh` rebuilds the shipped router prior** from pinned,
  sha256-checked public inputs (`sources.json`). The refit reproduces `data/router_prior.json`
  exactly: all 176 fitted values, with only `fittedAt` different (Node v22.22.2, about 7 minutes
  on 4 vCPUs). `holdout_eval.mjs` is a new seeded 150/350 held-out experiment. It is not a
  reproduction of the reported 76.3% / $0.093 headline, whose harness is external. In it the
  router did not beat a fixed cascade on solve rate (80.0% vs 80.6%) but was slightly cheaper.
  It under-predicted cost by 5–22%, because failed attempts cost 1.2–2.0× as much as
  successful ones. See `bench/universal-router/README.md`.
- `src/semantic_guard.js` (behaviour-bearing token comparison) and `src/schema.js` (narrow
  runtime validation), both zero-dependency.
- Seeded property tests for the trust invariants (`test/trust_properties.test.js`) and a
  regression test for each reproduced review finding.
- CI runs the two Python prototype suites (49 + 23 tests), the Theorem-D sanity checks and
  the recomputation of every corrected research number from the shipped replication package.
- Command handlers for memory, verification and routing moved to `src/cli/` (a pure move;
  `src/cli.js` keeps dispatch and help).

### Documentation

- **A machine-readable claim/status registry** (`docs/status/claims.json`, 47 claims assessed
  against `d2abfa6`), with a generated table in `docs/status/README.md`. `node
  scripts/claims-status.mjs --check`, now part of the CI quality gate, fails when the registry
  is invalid, the table is stale, or a `docs/cognitive-substrate/` copy has drifted from its
  `research/` source.
- **`docs/INTEGRATIONS.md` lists what each tool really gets.** For every supported tool,
  config emission, MCP registration, automatic hooks and enforcement are listed separately,
  each marked tested, declared or not supported. It also records which registry models have
  provider ids, with a date.
- **Universal router docs separate what is measured from what is only reported.** The run-4
  held-out headline is labeled repository-reported. The shipped prior's refit is documented as
  reproduced exactly in this repository. The new held-out replay is documented, as are the
  modeling limits: cascade cost under-predicted by 5–22%, optimistic targets, and budgets that
  bound only expected cost. The dataset pin is corrected to
  `SWE-bench/SWE-bench_Verified@78f471b`.
- **The research papers carry dated corrections (2026-09-26).** In the synthesis, the preprint
  and the white paper:
  - Theorem D: joint attainability, with a counterexample.
  - The equality condition of the silent-miss bound.
  - "A caught miss is not a completed task."
  - The frozen-model thesis restated to account for in-context learning.
  - Prior art (CoALA, Reflexion).
  - Impact-oracle results reported separately for each threshold.

  `research/recompute_corrections.py --theorem-checks` asserts the Theorem D checks without
  data, and the recomputation also prints macro F1.
- **Evidence grades are split** into bibliographic verification, claim support, study design,
  independent replication and transfer scope. METR's slowdown result is scoped to its
  16-developer, early-2025 study, with a link to the February 2026 update.
- **The Qur'anic lens labels its layers separately:** the Arabic source text, the
  translation, tafsir and the author's design analogy. It states what the lens does and does
  not establish. No Arabic text or translation was changed.
- **The research PDFs are marked as historical, pre-correction editions** and recorded in
  `research/HISTORICAL_EDITIONS.md` (git blob, sha256, pinned commit, figure map, render
  recipe). They were not re-rendered: the Qur'anic text in a fresh render could not be
  verified, and the refutation paper needs a TeX toolchain.
- `forge verify`, `forge stack`, `forge ledger`, `forge reuse`, `forge dash` and `forge route
  universal` sections of the guide describe the new coverage, binding, archive, reuse,
  dashboard and advice-only behavior.

## [1.4.3] - 2026-09-24

### Fixed

- **deja no longer records host notifications as solved work.** In a long cloud session
  the only prompts left can be ones the host injects (`<task-notification>`,
  `<system-reminder>`, `<wake …>`, another agent's hand-back). `buildSummary` took the
  first of them as the session's task, so the repo ledger gained a `summary` claim reading
  "<task-notification> <task-type>queued-remote-…" after every check-in, which the next
  notification then surfaced as a déjà-vu hit. Such prompts are now skipped on both sides
  (`isHarnessPrompt`): the summary uses the first prompt a person typed, or the files
  touched, and a notification never triggers a lookup.

## [1.4.2] - 2026-09-24

### Changed

- **`forge uicheck` now exits 1 in three cases that used to exit 0.** A script or CI step
  that calls it should expect a non-zero exit when:
  - `contrast` (or the bare `uicheck <fg> <bg>`) grades a pair below WCAG AA.
  - `design` or `visual` finds nothing measurable (verdict `insufficient-signal`).
  - `fingerprint --mint` is given files with no measurable feature. Nothing is stored,
    because an empty project fingerprint would fail every later `design` run.

### Fixed

- **`forge uicheck contrast` exits 1 when a pair fails WCAG AA.** Before, it printed
  `FAILS AA` and still exited 0. The bare `forge uicheck <fg> <bg>` form gates the same way.
  `--large` applies the 3:1 large-text / UI bar and `--json` prints the full report. Colors
  may be `rgb()`, `hsl()`, `oklch()`, `oklab()` or hex with an alpha pair, not only
  `#rrggbb`. A translucent foreground is composited over the background before measuring.
- **`forge uicheck design` no longer passes token-based Tailwind by seeing nothing.**
  `fingerprint` and `design` now read theme tokens:
  - Tailwind v4 `@theme { --color-* --radius-* --shadow-* }` stylesheets and
    `tailwind.config.*` files. Configs are parsed statically, never executed.
  - Sources are discovered under the working directory, or named with `--theme <file>`.
  - `rounded-*`, `shadow-*` and `bg|text|border|ring|fill|stroke-*` utilities resolve
    through those tokens. Arbitrary values (`rounded-[13px]`, `shadow-[…]`, `p-[…]`,
    `text-[#…]`) are parsed too.
  - The default theme is measured: a custom property redeclared for dark mode (`.dark`,
    `[data-theme="dark"]`, `prefers-color-scheme: dark`) no longer overrides its default
    value. Fully transparent colors no longer count as black.

  A file with no measurable feature now gets the verdict `insufficient-signal` and exits 1.
  Before, an empty `<div/>` printed PASS. `uicheck visual` applies the same rule. Because
  the vector now includes resolved tokens, re-mint the project fingerprint
  (`forge uicheck fingerprint <files> --mint`) if your UI uses theme tokens.

## [1.4.1] - 2026-09-24

### Fixed

- **`protect-paths` matches secret paths per path token, so read-only commands stop being
  blocked.** `\.env(\.[\w-]+)?\b` matched `.env` anywhere in a Bash command, so
  `grep -rn process.env src`, `rg 'import\.meta\.env'`, `git log --grep='.env handling'`,
  `cat messages.key.ts` and Reads of `.env.example`, a plain project `.npmrc` and a Next.js
  `app/docs/secrets/page.tsx` route were all refused. The command is now split into shell
  words (quotes honoured) and only each command's file operands are tested; a grep/rg/sed/awk/jq
  pattern, a commit message or a `--grep=` value is never a path. `.env.example`/`.sample`/
  `.template`/`.dist` are templates, `*.key.ts` is code, a `secrets/` directory's source files
  are code, and a project `.npmrc` is protected only when it holds a literal `_authToken`/
  `_auth`/`_password` (an `${NPM_TOKEN}` reference is not a secret); `~/.npmrc` always is, and
  so is a relative `.npmrc` once the command has changed directory (`cd ~ && cat .npmrc`).
  `.env`, `.env.local`, `.env-local`, `.env.production`, `id_rsa`, `*.key` and `*.pem` stay
  blocked. For a `settings.json` install, `permissions.deny` still lists `Read(./.env.*)` and
  `Read(./**/.npmrc)`, and deny wins, so the Read tool keeps refusing `.env.example` and a
  token-less `.npmrc` there; the relaxation reaches Bash everywhere and the Read tool on a
  plugin install.
- **`protect-paths` closes the reads it missed.** `sed`, `awk`, `tac`, `sort`, `uniq`, `cut`,
  `paste`, `bat`, `jq`, `diff`, `cmp`, `fold`, `rev`, `hexdump` and `dd if=` now count as
  readers; `… < .env` (input redirection), `cat .e*v` (globs), `cat .{env,x}` and
  `--include '*.{env,pem}'` (brace alternation), `$( … )`/backticks, `$(echo .env)`,
  `$'\x2eenv'`, `bash -c '…'`/`eval …` strings, a command on a second line (also after
  `$((1<<2))`, which is a shift and not a heredoc) and a heredoc fed to a shell, wrapped or not
  (`sudo bash <<EOF`), are checked. A flag between a reader or writer and its file no longer
  hides the file (`cat -n .env`, `sort -n .env`, `cp -n .env x`), a pattern glued to its option
  is read as the pattern (`grep -eKEY .env`), index paths are checked (`git show :.env`), and a
  recursive read of a `secrets/` directory is blocked (`rg KEY secrets/`, `git diff -- secrets/`,
  the Grep tool unless its `glob`/`type` keeps it to source files). `rm -rf` of `.`, `..`, `./` or `*`,
  `git checkout .` / `git restore .` (but not `git restore --staged .`), and
  `curl … | sudo sh` / `| python3` are blocked. The protect-paths matcher now covers `Read`,
  `Grep`, `Glob` and `NotebookRead` in all three hook manifests; the Grep tool's `glob` filter
  is checked too.
- **`protect-paths` fails closed and no longer needs bash.** With no bash on `PATH` the hook
  launcher exited 1, which Claude Code treats as a non-blocking error, so the guard was silently
  off (a signal-killed guard did the same). `run.mjs` now runs `protect-paths.mjs` on its own
  node, and any failure to reach a verdict (no interpreter, a spawn error, a signal, an exit
  other than 0/2) blocks with exit 2. `node run.mjs --fail-closed <guard>.sh` opts any other
  guard in.
- **`forge doctor` no longer asks a plugin user to register every guard twice.** It ignored
  `enabledPlugins` and reported "forge hooks missing/stale (15/15 guard(s) absent) — run forge
  doctor --fix", and that fix merged the same hooks into `settings.json` on top of the plugin's
  `hooks/hooks.json`, so every guard ran twice. With `forgekit@…` enabled (user, project or
  local settings), doctor reports "guards via the forgekit plugin", its fix merges permissions
  only, and a settings copy of the guards is reported as a double registration. `forge init`
  reads the same user, project and local scopes and skips hook injection when the plugin is
  enabled in any of them (`mergeSettings` alone skips it for a settings file that enables it).

## [1.4.0] - 2026-09-24

### Fixed

- **`forge init` / `forge sync` no longer replace a hand-written `AGENTS.md`, and the Stop-hook
  auto-sync no longer reverts human edits.** Forge now owns only a marked block
  (`<!-- forge:begin -->` … `<!-- forge:end -->`): sync appends it to an existing file and
  afterwards compares and rewrites only that block; auto-sync does the same and never adopts
  a file without one. An `AGENTS.md` generated whole by an older version converts to a block
  on the next sync, keeping any text added above or below the generated part (verified by
  the hash in its header). If the generated text itself was edited, `forge sync` saves the
  old file as a timestamped `AGENTS.md.forge-bak-<time>` first, instead of overwriting one
  fixed `.forge-bak`. `forge doctor` reports a hand-written file as "no Forge block" and its
  fix appends the block.
- **Rules an older version moved to `AGENTS.md.forge-bak` are no longer forgotten.** No agent
  reads that file, so `forge sync` and `forge doctor` now warn for as long as it holds text
  that `AGENTS.md` lacks, even when the Stop hook did the conversion out of sight.
- **Size checks cover the whole `AGENTS.md`.** The Codex (32 KiB) and Windsurf (~12k
  characters) checks now count your text as well as Forge's block, and sync warns when your
  text pushes the file over budget, since those tools drop the end of the file first. A rule,
  fact or lesson containing a line that reads exactly like a block marker can no longer end
  the block early.
- **Notes added under a generated `CLAUDE.md` header survive later syncs.** Sync refreshes
  only the marker line instead of regenerating the file.

### Added

- **`forge init --tools <list|all>` chooses the agent tools a repo emits config for.** The
  choice is recorded in `.forge/forge.config.json` (`tools`), and later `forge sync`,
  `forge doctor --fix` and `forge integrations add` emit the same set.

### Changed

- **`forge init` emits config only for the tools a repo uses by default:** Claude Code plus
  every tool with a sign on disk (`.cursor/`, `.codex/`, `.github/copilot-instructions.md`,
  …). A repo with no recorded set still gets every tool on sync; `--tools all` restores the
  old init behaviour.
- **`forge integrations add` writes to, and takes ownership in, only the recorded tools' MCP
  config** (its dry run lists the files). A tool added to the set later gets the recorded
  servers on that run and Forge owns those copies, while a same-name entry you configured
  for that tool yourself stays yours: it is never overwritten or removed.
- **`forge tools <name>` adds the tool to a recorded set that lacks it**, so the primary tool
  gets its own config. `forge tools --reset` now clears only the primary tool and keeps the
  set.

## [1.3.2] - 2026-09-24

### Fixed

- **`forge impact`, `forge atlas`, `forge scope` and `forge rank` now follow tsconfig/jsconfig path aliases.**
  Before, every `@/…` import in a Next.js-style repo was filed as an external package, and
  the stats reported `unresolved: 0`. On a real Next.js app, 1,004 local import pairs went
  from 81 found (8%) to 1,004 (100%). The resolver now reads `compilerOptions.paths` and
  `baseUrl` from the root `tsconfig.json` (else `jsconfig.json`). It parses JSONC without
  mangling `"**/*.ts"` and follows relative `extends`. An aliased import that misses now
  counts as unresolved, not external. The atlas format version is bumped, so existing
  graphs rebuild.

## [1.3.1] - 2026-09-24

### Fixed

- **The Stop gate no longer demands a unit test for a UI-only change.** A stylesheet, or a
  JS/TS file whose diff only touches `className`/`class`/`style` JSX attribute values,
  cva-style variant strings or JSX text, is now its own `ui` class. It owes a design/state
  record, a fresh `forge uicheck design|visual` PASS (now stamped to `.forge/uicheck.json`
  at the git toplevel), or test evidence. The same names outside JSX attribute position
  (`static className = …`, Intl's `{ style: "currency" }`) and a call or assignment inside
  a class expression stay code, as does any logic change in the same file. Stylesheet-only
  sessions, which used to owe nothing, now owe the same as a className edit.
- **A passing e2e run counts as test evidence**, recorded by the capture hook and bound to
  the code state, but only when the command's exit status is the suite's: `npm run e2e;
  echo "exit=$?"`, `|| echo failed`, `| tail`, a trailing `&`, `x || npm run e2e` and
  `--list`/`--help` runs do not count.
- **The Stop gate no longer blames a session for other agents' edits.** Each session's
  capture hook keeps a trail (`.forge/sessions/<sid>.trail`) of the files it edited or
  named in a shell command (`cd`-relative paths and globs included). A changed file that
  another live session's trail claims, and this session's does not, is named in the reason
  but not weighed. Every write no trail accounts for (a glob, a heredoc script, an MCP tool,
  an agent without forge's hooks) still counts against the stopping session, so a
  single-agent checkout keeps the tree-wide view.
- **`forge substrate`, `forge lean` and `forge anchor` measure only this session's changes**
  inside an agent session (`FORGE_SESSION_ID` or Claude Code's `CLAUDE_CODE_SESSION_ID`),
  instead of critiquing older dirt and files other live sessions claim. Before the session
  has changed anything, minimality reports "pre-existing diff (not measured)".

## [1.3.0] - 2026-09-23

### Added

- record which claims were served, and compact by it
- learn retention from the ledger's own history

## [1.2.0] - 2026-09-23

### Added

- **`forge ledger compact [--dry-run]`: ledger retention learned from the ledger's own
  history.** It prints every learned number and archives three kinds of claim to the
  attic. The attic is reversible: new evidence restores a claim, and `show`/`blame` still
  read it.
  - **Never-served claims:** tombstoned or dormant claims, which retrieval skips.
  - **Idle claims:** idle longer than the longest stretch any claim of this ledger came back
    from.
  - **Near-duplicates:** a boundary exists only when BIC prefers two groups of
    nearest-neighbour similarities to one.
- **A local usage log** (`.forge/ledger/.usage.jsonl`, gitignored) records which claims were
  served: the session lesson block, pre-edit lessons, the déjà-vu advisory,
  `forge ledger query` and the MCP query. Retention learns from it. Before this, nothing
  recorded use.

### Changed

- **The Stop hook's ledger pruning no longer uses a fixed 2 × 45-day window.** Tombstoned and
  dormant claims are archived at once. Live claims are archived by the learned idle cut-off,
  and only once the usage log spans longer than that cut-off.
  - This bounds the per-session summary claims, which were never contradicted and so grew
    forever: one is archived once it has been idle past the cut-off. The bound is the ledger's
    longest comeback, so a single claim that came back after a long silence raises it for
    every claim — deliberately, because an archived claim is no longer served and so cannot
    prove itself useful again.
  - `forge ledger show` and `forge ledger blame` read the attic, so a fresh retraction stays
    inspectable.
- **Model tiers resolve to the newest live model instead of pinned ids.** A tier now names a
  model family (haiku / sonnet / opus / fable), and wherever a concrete id or price is needed
  (the LLM runner, `forge route gateway`, the cost estimate, `forge route`, `forge models`) it
  is resolved at that moment:
  - **Model id:** the newest model of the family in the active provider's live catalog: the
    Anthropic Models API (`GET /v1/models` with `ANTHROPIC_API_KEY`, all pages), a custom
    gateway's `/v1/models`, or OpenRouter's list. Family membership is the family word as a
    whole token of the id or display name, and "newest" is the catalog's own `created_at`.
    No model id is written in the code. Direct-API users were never resolved before: the
    gateway remap skipped `api.anthropic.com`.
  - **Price:** OpenRouter's public catalog, converted from USD per token to per million and
    matched to the resolved id by its tokens (`claude-opus-4-8` ↔ `anthropic/claude-opus-4.8`).
  - **Fallback:** each step runs only when the previous one is unavailable (no key, offline,
    timeout, non-2xx, no family match). Next comes the last cached catalog response, then the
    snapshot in `src/model_tiers.json`, which keeps its `pricingVerified` date and the
    `forge doctor` staleness warning. Explicit ids in `.forge/providers.json` and
    `ANTHROPIC_MODEL` still win.
  - **Caching:** catalogs are cached under `.forge/cache/`, which ignores itself in git and is
    listed in `.forge/.gitignore`. Freshness comes only from the response (`Cache-Control`,
    `Expires`, `Age`); otherwise the next use revalidates with `If-None-Match` /
    `If-Modified-Since`. Lookups time out after 3 s and never throw. The per-prompt hooks never
    resolve anything, and the runner resolves on its first call, not when it is built.
    `FORGE_NO_CATALOG_FETCH=1` keeps every lookup offline.
  - New exports from `model-tiers`: `resolveTierModel`, `resolveTierPrice`,
    `resolveModelPrice`, `resolveTiers` and `describeResolution`. The existing exports are
    unchanged.
- **`forge models`** prints what every tier resolves to right now: family, model id, created
  date, price, and where the id and the price came from (`--json` for the full resolution).

### Security

- **A catalog can no longer write anything but a model id into the generated gateway config.**
  Ids and display names come from a live catalog, and `forge route gateway` writes a file the
  user feeds to LiteLLM as routing config. Two layers now stand between them:
  - **At the boundary:** a catalog row whose id is not id-shaped (whitespace, control
    characters, over 200 characters) is dropped in `normalizeCatalogPage`, so it is never
    resolved, written to config, or passed to a model call. A display name is kept as one
    printable line.
  - **At the emitter:** every catalog-sourced value is a quoted YAML scalar with control
    characters escaped, and comments are collapsed to one line.

  Without this, a display name carrying a newline could add a second entry for a tier alias,
  and LiteLLM's `simple-shuffle` would then send a share of that tier's prompts to the spliced
  model. `test/route.test.js` pins it with a crafted catalog.

### Changed

- **`forge route` shows the resolved model id** and where it came from, under the
  recommendation. The price reads `live price` when OpenRouter lists that id. `--json` carries
  the same resolution as `resolved` and `price` beside the unchanged `model` row, and the MCP
  `route_task` names the resolved id too, so no surface reports a different model than another.
- **A catalog held in memory expires when the response says it does.** One lookup per catalog
  per process keeps `forge models` from asking once per tier, but the entry now carries the
  response's own freshness, so a long-running dashboard or MCP server picks up a new model
  instead of holding its first answer until restart.
- **`forge route gateway` / `forge config gateway`** write the resolved ids. They drop the
  hard-coded "Models verified 2026-07-05" line: each tier alias carries an `# id:` comment
  naming its source. The passthrough list keeps the snapshot id when it differs, so a
  client pinned to it still works. An OpenRouter provider now gets real OpenRouter ids
  behind `openrouter/`.
- **The custom-gateway remap picks the newest model of each family** the gateway advertises
  (its creation time, then the version), not the one closest to the snapshot's version. The
  gateway fetch shares the new catalog code; the old separate fetch child is gone.
- **The session-log cost estimate no longer bills unknown models at $3/$15.** Each logged
  model is priced from the live catalog, else the snapshot row, the router registry, or its
  family's tier. A model nothing prices is listed as unpriced and left out of the total.

## [1.1.2] - 2026-09-22

### Added

- **The universal router's benchmark was re-run by the project on a second machine.**
  _(Corrected 2026-09-26: this entry first said "independently replicated". A re-run by the
  project itself is not an independent replication, and the held-out harness lives outside this
  repository; see [docs/UNIVERSAL_ROUTING.md](docs/UNIVERSAL_ROUTING.md).)_ harness-bench run 4
  was re-run from the pinned public data (SWE-bench Verified `78f471b`, SWE-bench/experiments
  `40f164d`) on a second machine. Results:
  - **Split:** the same 150/350 split.
  - **Held-out test:** 217 of 218 metrics identical, with only wall-clock fit time differing.
    The headline reproduces: 76.3% solved at $0.093 per task against 75.1% at $0.364.
  - **Shipped prior:** refits bit for bit (176 of 176 values).

  `bench/universal-router/README.md` records the commands, including the sub-1 MB sparse fetch
  of the experiments data.

### Fixed

- **`fit_prior.mjs` writes its default output on Windows.** The default `--out` used
  `new URL(…).pathname`, which is `/C:/…` on Windows and not a usable path; it now uses
  `fileURLToPath`.

## [1.1.1] - 2026-09-22

### Fixed

- **The session learner works on macOS.** `session-learner.sh` wrapped its model call in GNU
  `timeout`, which stock macOS does not ship. The missing command failed silently (only
  `.learn.log` saw it), so the opt-in learner never recorded a lesson on a Mac. It now calls a
  shared `forge_timeout` in `_guardlib.sh`: `timeout`, else Homebrew's `gtimeout`, else a
  bash watchdog that keeps the 90 s cap the learner's re-entrancy lock relies on.
  `learn-consolidate.sh --llm`, which 1.1.0 fixed on macOS by dropping the limit when
  `timeout` is missing, uses the same helper and so keeps its 180 s cap everywhere.

- **Lesson consolidation reads the folder the session learner writes to on Windows.** The
  learner (a bash hook) writes under `$HOME`, but node's `homedir()` reads `USERPROFILE` on
  Windows, so a Git Bash `HOME` that differed from it made `learn-consolidate` look in the
  wrong place. `learnedDir()` now follows `HOME` when it is set.

- **Sonnet 5 is priced at $2/$10 per million tokens again.** Anthropic made the launch price
  the standard price and cancelled the $3/$15 increase scheduled for 2026-09-01, so from
  that date the tier table (and the cost report, which reads its flat price) overstated
  Sonnet 5 by 50%. `src/model_tiers.json` is re-verified against the pricing page
  (`pricingVerified` 2026-09-22), and the universal router's registry entry matches.

- **The release job no longer fails while npm catches up.** v1.0.0 and v1.1.0 both shipped
  but went red: the post-publish check gave npm 60 s, and each packument's `Last-Modified`
  came 159 s and 252 s after publish, respectively. The registry also serves packuments with
  `max-age=300`, so a retry could re-read the copy cached by the pre-publish `npm view`. The
  check now waits up to 10 minutes and passes `--prefer-online`.

## [1.1.0] - 2026-09-22

### Added

- **Universal router** (`src/router`, `forge route universal|outcome|fit|models`). It recommends a model or a cascade across any provider's models, with no vendor, tier or threshold in code.
  - **Model:** multidimensional IRT for who solves what, with correlated failures integrated by Gauss–Hermite quadrature; a log-linear cost model; and a cascade policy with a parameter-free default objective (`match-best-single`) plus `target`, `value` and `budget`.
  - **Data:** the models live in `data/models.json` and `.forge/models.json`. A shipped prior is fitted on public SWE-bench Verified runs of 11 models from 7 providers. `route outcome` and `route fit` perform a Bayesian update on the project's own outcomes.
  - **Measured** (harness-bench run 4, pre-registered, 350 held-out issues): 76.3% solved at $0.093 per task, against 75.1% at $0.364 for the best single model chosen on dev (non-inferior, 74% cheaper). See docs/UNIVERSAL_ROUTING.md for the limits.

### Fixed

- **Binary files no longer trip the commit gate's secret scan.** The staged scan reads every
  file with `git diff --text`, and the entropy leg flagged the XMP packet id
  (`W5M0MpCehiHzreSzNTczkc9d`, a constant fixed by Adobe's XMP spec) that the XMP packet
  wrapper carries inside PDFs, JPEGs and PNGs, so ordinary binary commits were refused. A staged file that git
  reports as binary (`--numstat` prints `-`/`-`) and that contains a NUL byte now gets the
  credential-format grammars only; a `binary` attribute on a text file does not qualify, so
  `.gitattributes` cannot switch the entropy leg off. The XMP packet id is also exempt from the
  entropy leg everywhere, like lockfile integrity digests. A `ghp_…` token inside a binary is
  still refused, and an unreadable diff still fails closed.

- **A handoff snapshot is read back whole at session start.** `forge handoff` wrote up to
  150 lines to `.forge/state.md` but the SessionStart loader injected only the first 80, so
  rows 81–150 of a valid handoff were silently dropped (the budget mismatch the formal
  synthesis's T4 correction names). Writer and loader now share one budget in one unit,
  `STATE_BUDGET_BYTES` (8 KB of snapshot body), and the writer keeps rows in priority order
  (goal and acceptance criteria, next steps, decisions, gotchas and open assumptions,
  in-progress files, then done) until the body fits. A section that lost rows ends with
  "(+N more not kept …)". Sections are now written in that priority order. Only a hand-edited
  or pre-budget file can still overflow the loader, and then the cut names the file.

- **The verifyToken example's completeness score matches the code again.** The docs
  (ARCHITECTURE.md, GUIDE, the cognitive-substrate README) and the `src/preflight.js` comment
  said "Change verifyToken in src/auth.js to require length > 20; update tests" scores ≈ 0.63
  (medium risk), but the code gives 0.878 (low risk). The prior was hand-set when that task
  had one concrete anchor (the filename, 0.63); since 2026-09-21 a named code identifier is a
  second anchor. The docs now show 0.88 and say why; the weights are unchanged. A test pins the
  value and checks that the two example outputs print it.

### Changed

- **The everyday blast-radius checks walk sibling and forward relations, tagged.** The
  substrate pre-action check (so also the ambient prompt hook and the `FORGE_ENFORCE` gate)
  and the Stop gate's repair checklist ran the reverse-only walk that the empirical
  refutation measured at recall 0.022, where 94.7% of the misses were sibling files. They now
  walk reverse + the paper's repaired sibling and forward relations at the frozen parameters
  already in `src/atlas.js`, and every file is tagged with the relation that reached it:
  `forge substrate` and the ambient advisory print `path (reverse|sibling|forward)` with a
  per-relation count, `--json` adds `impact.fileRelations` and `impact.relationCounts`, and the
  Stop gate's block reason lists the untouched co-change candidates. The enforce gate still
  counts only dependents toward its 25-file block (the wide walk would put 79 of this repo's
  98 source files over it, against 35 today, at precision about 0.09) and names the other
  candidates in its reason; `blastRelations` changes what it counts. A wide walk never relabels
  a reverse dependent, so its reverse-tagged set equals the reverse-only answer. Scope
  decomposition and lesson matching keep using dependents only. `relations: ["reverse"]`
  (`substrateCheck`, `repairReason`) is the explicit reverse-only option; `forge impact` and
  `predict_impact` are unchanged (reverse-only unless `--all-relations`). The
  `source/substrate.json` impact faculties move from `operational-v1` to
  `operational-v2-recall`, with a guarantee that says the frozen parameters were tuned on a
  different graph builder and are not held-out validated here.

- **`bin/learn-consolidate.sh` no longer lets a model prune memory.** It sent every learned
  lesson to Haiku with "DROP anything … contradicted" and rewrote `~/.claude/skills/learned`
  from the answer, which is pruning by the model's own judgment (the research requires pruning
  by ground truth). Consolidation is now deterministic (`src/learn_consolidate.js`): exact and
  near-duplicate lessons within a project merge (MinHash Jaccard ≥ 0.7, the ledger's own
  consolidation threshold), and a lesson is dropped only when its matching ledger claim in
  that project is dormant, retracted or pruned to the attic; a lesson the ledger knows nothing
  about is kept. `--repo <root>` names the ledger (default: the current directory), and
  `--dry-run` / `--json` report without writing. Originals are archived first, as before. The
  model rewrite remains behind an explicit `--llm` first argument, with "contradicted" removed
  from its prompt.

- **`learn-consolidate.sh --llm` works on macOS.** It wrapped the model call in GNU `timeout`,
  which stock macOS does not ship; with stderr discarded the missing command failed silently,
  the model was never called, and every run ended in "response too short". The call now uses
  `timeout`, else Homebrew's `gtimeout`, else runs unwrapped.

- **The gate docs no longer claim that repeated gates multiply their catch rates.** The
  headers of `src/commit_gate.js` and `src/gate.js`, ARCHITECTURE.md §5 and the Mintlify
  verification-gates page said each rung (Stop, pre-commit, CI) was an independent catch
  layer, so the silent-miss probability fell multiplicatively. The formal synthesis withdrew
  that (§5.3, corrected 2026-09-21): the same classifier run on the same diff fires together,
  so the residual is `(1−p)(1−c_max)`, and a later rung adds catches only where it sees what
  the earlier one could not (edits after the turn, a host where the Stop hook never ran).
  Comments and docs only; no behaviour change.

## [1.0.0] - 2026-09-22

### Added

- **`forge ledger verify --fix` re-addresses pre-CRLF-fold claims.** Accepting the old
  address on read keeps such a claim alive, but it and a teammate's freshly minted copy of
  the same fact remain two entries until their bytes agree — the fork the fold exists to
  prevent. The flag moves each claim to its current address and takes its evidence and
  provenance logs with it, unioning into an existing twin instead of overwriting (the logs
  are append-only sets deduped by content hash, so union IS the merge). Idempotent.

- **TypeSafe System One (Jev) as the fast proposer.** Where forge's LLM layer asked a text
  model for a judgment that is really a classification or a yes/no — `route`'s complexity band
  and preflight's assumption gate — it can now ask Jev instead: typed `choice`/`noul` answers
  with real probability distributions and confidence in ~150ms, rather than seconds of text
  generation followed by JSON parsing. The new `src/jev.js` client follows the existing
  proposer contract exactly: opt-in (`FORGE_LLM=1` plus `TYPESAFE_API_KEY`, overridable via
  `TYPESAFE_BASE_URL`), fail-safe (any error → null → text-LLM fallback → deterministic
  rubric, and a null never changes a verdict), zero-dependency (one raw HTTPS POST through
  the child-process-fetch pattern, the key travelling via child env — never argv, never
  logged), and secret-refusing on the way out. Routing keeps its `BAND_FLOOR` reconcile and
  gains `llm.provider: "jev"` plus confidence in `forge route --json`; the assumption gate
  scores all four rubric dimensions in one batched call (free-text clarifying questions stay
  with the deterministic rubric — a System One model judges, it does not author prose).
  `test/_setup.js` now scrubs `TYPESAFE_*` so the suite stays hermetic with the key exported.

### Fixed

- **A claim minted before the CRLF fold is migrated, not deleted.** Folding `\r\n` into
  `\n` changes a claim's content address, so a claim written by an earlier version on a
  Windows checkout carried the pre-fold address in its filename and failed its own address
  check on load — `loadClaims` returned nothing for it, and `forge ledger verify` reported
  it as an id mismatch. The read path now accepts the pre-fold address as well, so the
  claim stays readable and its evidence log keeps resolving; every WRITE uses the current
  rule, so the old form dies out as claims are rewritten. Content that matches neither
  address is still refused, which is what the check is for.

- **The impact benchmark's labels are ground truth again, and the numbers they feed are
  re-measured.** Four of the six label sets in `bench/impact_cases.mjs` had gone stale against
  the source — `isStale` was missing `src/substrate.js` (an aliased import) and
  `test/atlas_resolve.test.js`, `mergeStates` was missing `src/ledger_sync.js`, `claimText`
  three files, `contentHash` four — so the published precision/recall/F1 were scored against a
  fixture that no longer described the repo. Every case is re-derived with
  `git grep -n -w -F -e <symbol> -- 'src/*' 'test/*'` with each hit read, and the per-line
  evidence (plus the deliberate comment/string-only omissions) is recorded in the fixture. A
  new test re-runs that derivation and fails the moment labels and source disagree, so this
  cannot rot silently again. `contentHash`'s documented false negative is gone: a named import
  now resolves to the exact symbol node, so `src/atlas.js` is predicted at one hop despite the
  `const hash = contentHash;` alias. **Re-measured with `npm run bench`: precision 0.17,
  recall 1.00, F1 0.29** (edited-file-only baseline recall 0.27), replacing the
  precision 0.90 / F1 0.92 this repo had published since commit `eb68ea9`. The precision is
  the transitive closure being scored against direct-only labels — `impact()` walks reverse
  dependencies transitively by default, and at one hop the six cases return their labeled
  sets — not a graph that is wrong about who calls what; `reports/benchmarks.md` now says so
  where the table is. The `TODO(impact-numbers)` markers in `README.md` and
  `reports/benchmarks.md` are resolved and removed, and the other medians those two files and
  the landing page quote are re-synced to the same run's environment block.
- **`llm.escalateTo` is no longer advisory-and-inert — a real failure now consumes it.**
  Routing recorded the tier a proposer's higher vote would have picked and deliberately did
  not apply it (whitepaper §5.1: spend more only when an EXTERNAL check fails), but nothing
  ever read it back, so the doom-loop directive told agents to "escalate ONE model tier"
  without naming one. `meterRoute()` now stores that target alongside the task ref it
  already wrote, and `diagnose()` — the one place an external check has demonstrably failed,
  `THRASH_K` recurrences of a single failure signature — names it: "escalate to opus (the
  tier routing already flagged for this task)", plus `escalateTo` in `--json`. The model's
  vote still triggers nothing on its own; it only answers *which* tier once a real failure
  has earned an escalation. Fail-safe and opt-in: `forge diagnose --task "<task>"` (and the
  `task` argument on the `forge_diagnose` MCP tool) is what supplies the join key — without
  it, or with no routing record for that exact task, the wording is unchanged.
- **A CRLF checkout no longer forks a claim id.** `canonicalize()` NFC-normalized strings but
  passed line endings through, so the same logical claim written on a Windows worktree
  (`core.autocrlf` → `\r\n`) and on a Linux one (`\n`) produced different canonical bytes and
  therefore different content addresses: one fact stored as two claims that could never merge,
  with the evidence split between them forever. Every string in a canonical document — key and
  value alike — now passes through one rule: NFC, and `\r\n` → `\n`. Deliberately left alone,
  each documented at the call site: a LONE `\r` (in the captured terminal output a `diagnosis`
  body carries, a bare carriage return is a progress-bar control character, not a line ending —
  same conservative rule as `normalizeError()`), whitespace and indentation, blank lines, case,
  and every Unicode fold beyond NFC (no NFKC: `ﬁ` stays distinct from `fi`). **Migration note:**
  a claim minted before this change whose body contains `\r\n` re-addresses, so it no longer
  matches its filename and `forge ledger verify` reports it. Such a claim was already the
  duplicate half of a pair; re-mint it (or merge from a replica) to land on the shared address.
- **`caller_fanout` is no longer dead for callers that only have a path.**
  `featuresForEdit()` asked `grepFanout()` about `edit.symbol`, so every caller holding
  only a file path — which is every hook fired on an edit event — got `grepFanout(root,
  undefined) === 0`: a module with twenty importers scored exactly like one nobody
  references. Without a symbol the feature now falls back to the FILE's own fan-out (how
  many code modules name this one as a whole word), which is the honest answer such a
  caller can have. The "who references this module" rule — module stem, directory for
  `index`/`__init__`/`mod`/`main`, tests separated from callers — now lives once in
  `cortex_features.referencingFiles()` and the pre-edit hook uses it instead of its own
  copy, so the two can never drift.
- **`forge impact` actually resolves imports.** JS/TS import specifiers were stored as raw
  strings and matched against symbol names, so `"./util.js"` could only ever resolve by its
  last dotted segment: on this repo, 3 of 502 relative import statements resolved and all
  three were spurious (`"../scripts/build-pages.mjs"` → `mjs` → `const mjs` in `doctor.js`).
  `export * from`, `export { x as y } from`, multi-line clauses, dynamic `import()` and
  `require()` were not parsed at all, and the Python pattern crossed newlines (three stacked
  `import` lines fused into a single edge to a module named `"os<newline>import
  sys<newline>from pkg"`), dropped parenthesised lists, mapped `import pkg.core as c` to
  `pkg`, and never resolved a relative import. Specifiers now resolve through one shared
  resolver in `src/scope.js` — exact file, TypeScript NodeNext `./x.js`→`x.ts`,
  extensionless, `<dir>/index.*`, and Python modules indexed by PACKAGE ROOT
  (`src/mypkg/core.py` is `mypkg.core`, so a src layout answers exactly like a flat one) —
  and an import that resolves to no file stays unresolved instead of being pinned to whatever
  shares its name. **Measured on this repo: 1,196 → 1,392 import statements seen, 679 of 679
  relative ones resolved to the exact file the specifier names, 0
  wrong (was 3, all wrong).** On a ten-importer fixture the graph now finds 10 of 10 with no
  false positives (grep finds 10 with 2), and on a seven-importer Python fixture 7 of 7 (was
  4, plus a file whose only mention is a comment).
- **The impact graph no longer reads comments and strings as code, and a call belongs to its
  function.** A comment saying `class Parser` defined a second `Parser`, which made the name
  ambiguous and silently erased the real edge from `main.js`; a string containing an import
  was an import. Every structural regex now runs on a masked copy of the source (comments and
  string/regex contents blanked, offsets and line numbers preserved), and a call is attributed
  to the innermost enclosing function/class instead of the nearest preceding `const` — so
  `const value = leaf()` inside `mid()` no longer hides `mid`'s own callers from
  `impact(leaf)`. Bare names are never resolved across languages any more (a Python
  `from impact_oracle.oracle import …` used to land on the JS `const oracle` in `eval.js`),
  local definitions are not cross-file candidates, and names imported from a package are never
  re-guessed locally, and `emit(ctx) {` inside an object is a method DEFINITION rather than
  a call to whatever unique `emit` exists elsewhere: ambiguous references dropped on this
  repo fell from 3,136 to 862, and they are now COUNTED and reported instead of vanishing
  (`impact()` returns `ambiguousRefs`, `unresolvedImports`, `capped` and `skippedFiles`, and
  `forge impact` prints them).
- **Building the graph is linear again, and the file cap counts source files.** Line numbers
  came from a `slice(0, i).split()` over the whole file per match, and every call scanned
  every node, so a 16k-line file took seconds; extraction now uses a line index and scope
  intervals: a 16k-line JavaScript file plus a 16k-line Python file build in **0.3 s, down
  from 4.9 s** on the same machine (`test/atlas_resolve.test.js` keeps it under 2.5 s). The
  20,000-file cap counted JSON and Markdown against code and was never reported; it now
  bounds source files only, docs/configs have their own bound, and a capped graph says so
  in `forge atlas build`, in `impact()` and in `forge impact`.
- **Blast radius is no longer reverse-only — the refutation's sibling and forward relations
  are ported.** `research/empirical-refutation/` diagnosed that 94.7% of real misses were
  *siblings* (A and B both depend on module C, so C's contract shift co-changes both) and
  2.1% were forward-only, but only the Python prototype was repaired; the shipped JS graph
  still walked reverse edges exclusively, so `impact(serializer.js)` reported `app.js` and not
  the `deserializer.js` that shares `wire_format.js` with it. `impact()` now runs the two
  ported relations at the replication package's FROZEN parameters (sibling: 1 forward + 1
  reverse hop, weight 0.7, bridge in-degree cap 100; forward: ≤2 hops, weight 0.5), both
  terminal — a node they reach is reported, never expanded. Every result carries its
  `relation`, `relations: ["reverse"]` reproduces the old answer exactly, and
  `analyzeDiffImpact` (MergeField) receives the same two relations as terminal edges.
- **The impact-quality numbers are re-measured, and they are not the README's.** The
  README's precision 0.90 / F1 0.92 did not reproduce at HEAD (`evalImpact` over the
  committed `bench/impact_cases.mjs` gave precision 0.341, recall 0.972, F1 0.500 there).
  With the repaired graph it gives **precision 0.094, recall 1.000, F1 0.170** with all three
  relations and **0.146 / 1.000 / 0.248** reverse-only. The labels name only DIRECT
  referencers, so every transitive dependent, every doc that mentions the symbol and every
  sibling now counts against precision — restricted to code files the reverse-only precision
  is 0.346, and restricted to one hop it is 0.830 at recall 1.000. Four of the six label sets
  are also stale (`contentHash` has nine importers in `src/` today, six are labelled), so
  these numbers under-report precision; the fixture needs relabelling before any claim rests
  on it. What the repair fixes outright: nine `src/` files (every `src/emit/*.js`, plus
  `src/taste.js`) reported **"✓ found · impacted files: 0"** while being imported —
  **now none do**. The median blast radius of a `src/` file goes from 8 files to 16
  reverse-only and 70 with the sibling relation on, which is the frozen parameters working
  as measured, not a bug: `impact(…, { relations: ["reverse"] })` is the dependents-only
  view.
- **The in-repo Python prototype is the repaired v2, not the refuted v1.**
  `research/python-prototypes/impact_oracle/oracle.py` was byte-identical to the as-shipped
  version whose claims the refutation demolished. It now carries both repairs — the src-layout
  phantom-node merge (pooled recall 0.0220 → 0.2424) and the sibling/forward traversal
  (held-out precision 0.320, recall 0.647, **F1 0.428 vs grep's 0.371**, reversing 0.042 vs
  0.437) — with the frozen parameters as module defaults, 13 new regression tests, and
  `ImpactOracle(wm, sibling_enabled=False, forward_enabled=False)` for the old behaviour.
- **`forge atlas query` shows the definition you asked for.** Results were unranked, and a
  qualified name carries the file path, so `query build` returned 30 symbols from
  `scripts/build-pages.mjs` before `function build` itself. Matches are now ranked: exact
  name, case-insensitive exact, name prefix, name substring, then path-only matches.
- **Fan-out and churn stop lying.** `grepFanout` was a substring `git grep`, so "get" counted
  every file containing "target"; it now matches whole words (`-w -F`). `gitChurn` counted the
  last 50 commits of ALL history, so a file untouched since 2015 still scored 1.0; it now
  counts commits inside a 90-day window.
- **Non-finite weights are zero, not certainty.** The MergeField `clamp01` helpers disagreed:
  `merge_impact.js` mapped any non-number to 0 while `merge_impact_adapter.js` used
  `Number(value) || 0`, which turned `Infinity` into a maximal 1.0 criticality. One shared
  helper now maps every non-finite value to 0 and still accepts numeric strings.
- **`recommend()` no longer sends a non-finite score to the most expensive tier.** Every
  comparison is false for NaN, so `recommend(NaN)` — and `±Infinity`/`undefined` — fell
  through to fable. A non-finite score now routes to the default tier (sonnet) with an
  `unknown-score` reason, logged under `FORGE_DEBUG=1`.
- **`extractJson` reads the first balanced JSON object, not everything between the first brace
  and the last.** The greedy `/\{[\s\S]*\}/` meant any reply carrying two objects, or a stray
  brace in the prose around one ("Considering the {config} object: {…}"), parsed as nothing and
  the proposal was silently dropped — for every faculty that adjudicates (routing band,
  assumption gate, impact, distill). Brace counting is now string-aware, and a candidate that
  does not parse is skipped rather than grown.
- **The gateway model map parses versions instead of matching loose digits.** A tier's reference
  tokens were `{haiku, 4, 5}`, so "claude-3-5-sonnet-20241022" scored exactly as well as
  "claude-sonnet-4-5-20250929" for the Sonnet tier — the "5" of "3-5" matched the "5" of Sonnet
  5 — and won the lexicographic tie, pointing a self-hosted gateway at a two-generation-old
  model. Consecutive version numbers collapse into one token ("3.5"), a date stamp is not a
  version, and equal scores break toward the newest model of the family.
- **`classifyIntent` reports the winning intent's confidence, not a losing neighbor's.** When two
  runner-up rows outvoted one closer row, the reported confidence was the closer row's
  similarity — evidence for the intent that lost ("what does the release script do" → `release`
  at 0.571, the `question` neighbor's score; now 0.333).
- **`knowledge_router` keeps the first-person signal it routes on.** It tokenized facts with
  intent.js's stop-set, which drops `i/my/we/our/your/their` as function words — the one thing
  separating a personal preference (recall) from a project convention. "i prefer short commit
  messages" and "the team prefers short commit messages in this repo" both scored 1.00 against
  the same recall row; now 1.00 and 0.78.
- **A null `noul` from Jev is "no answer", not a confident zero, and a choice matches the offered
  option case-insensitively.** `Number(null)` is 0, so a dimension the API returned as null read
  as "definitely unspecified" and dragged the assumption gate's completeness down; it now fails
  safe like any other garble. A `"Mid"` answer to a `{cheap, mid, premium}` choice was thrown
  away entirely; it now resolves back to the `mid` we offered (an option we never offered still
  fails safe).
- **The preflight scanners no longer read addresses, code fences and prose as code.** On the
  80-task held-out set (diagnostic only — those tasks are spent for tuning), the entities a task
  was said to reference fell from 210 files and 1,414 symbols to 42 and 388 across the 64
  well-specified tasks. Four misfires:
  - a code fence's third backtick paired with the next inline backtick, so **every word inside a
    fence became an identifier** — a broker-URL log line yielded "Setting", "up", "delayed",
    "for", "broker" — and each one then went to the substring `git grep` that feeds routing
    fan-out. Fenced blocks are stripped before the inline-code scan, and an inline span now needs
    a closing backtick run of the same length, so RST ``double`` spans stop pairing across prose;
  - URLs, markdown links and images, `N/A` and `and/or` counted as **files**
    (`example.com/issue/12`). Addresses are removed before every scan (`stripUrls`), and a bare
    slash token must look like a path — an extension, a `./ ../ ~/ /` prefix, or a trailing `/`;
  - the concreteness anchors fired on URLs, image links, contractions (`'t break it, it'`) and
    versions (`since v2.3:`). The quoted-literal anchor now refuses apostrophes inside words, the
    filename anchor needs a letter-initial extension, and the worked-value anchor needs a number
    beside an arrow, an equality or a `key: 42` colon — the filename anchor's firing rate on
    gold-ask tasks falls from 0.69 to 0.31. `e.g.` and `example:` also fire at last: their
    trailing `\b` had made them unmatchable before a space;
  - **a named code identifier was not an anchor**, so "Rename getUser to fetchUser everywhere"
    was hard-flagged as having nothing concrete to act on. It now counts as one anchor (that task
    is no longer hard-flagged; with a file path it clears the gate outright), and the
    success-criteria cue matches `\btest` rather than the "test" inside "latest".
- **With the LLM layer on, the assumption gate no longer asks just because a task names
  something the repo lacks.** In bidirectional mode `reconcileAssumption` put `hasUnresolved` in
  the ask condition itself, so it forced an ask even when the rubric proceeded and the model
  judged the task complete — a grounded rename (`clamp01` → `clampUnit`) with a background URL:
  rubric proceeds, model 0.99 → asked, path `llm-tightened` — while tighten-only mode ignored it
  entirely. The reviewer measured 63 of 64 well-specified held-out tasks tripping it. Unresolved
  entities are now a floor on _clearing_ a rubric ask only, identically in both modes (a
  rename's new name is unresolved by definition).
- **A torn ledger line no longer swallows the next record.** A process killed mid-append (or a
  union merge that dropped the trailing newline) left a final line without `\n`; the next
  `appendEvidence` was glued onto it, became one unparseable line, and vanished from every read
  while the append still returned `ok:true` — the repro showed `[run-1]` visible after
  appending `run-3`. Every ledger log append (evidence, provenance, tombstones, quarantine) now
  terminates a torn final line first: `[run-1, run-3]`, and a re-append dedupes.
- **Claim canonicalization normalizes keys before sorting them.** Keys were sorted by their raw
  spelling and NFC-normalized afterwards, so an NFD key (`e` + combining accent) sorted before
  `f` while its NFC twin sorts after it. A claim minted with such a key was written with one
  byte order and re-hashed with another on reload: `loadClaims` saw 0 claims and `verify`
  reported an id mismatch. Keys are now normalized first; the pinned ASCII fixture ids are
  unchanged.
- **An MCP tool that throws now answers with a JSON-RPC error.** `serve()` swallowed handler
  exceptions (`.catch(() => {})`), so a request whose handler threw — e.g. `forge_remember` with
  an unwritable `.forge` — never got a reply and the client waited for its own timeout. The
  server now returns `-32603` with the tool name and message, and keeps serving (the repro
  received replies for ids `[2]` before, `[2, 1]` after).
- **`forge ledger sync` no longer erases teammates' evidence from the shared ref.** A push
  wrote the pushing replica's *verified* state, so any record it had to quarantine (a `file:`
  proof only a teammate's tree has, a commit it had not fetched) vanished from
  `refs/forge/ledger` for everyone — the review's alice/bob/carol run ended with the remote
  holding 0 of alice's 1 record. A push now writes the raw remote state joined with the local
  verified state (the same semilattice merge) and verification happens only on read: the
  remote keeps the record (1), bob and carol still quarantine it locally, and a re-run is
  still a byte-level no-op.
- **Restoring a superseded fact leaves it live.** Fact claims are content-addressed and
  tombstones are permanent, so `forge remember api-base v1` → `v2` → `v1` put the restored
  value back on v1's retired id: the ledger held no live `api-base` fact at all (`list`
  went from `["api-base"]` to `[]`). A retired value is now re-asserted as the next revision
  (the lowest `rev` whose claim is not tombstoned — deterministic, so teammates converge),
  and `reconcileFacts` matches store and ledger by content instead of by rev-0 id.
- **Eq. 3 retrieval ranks by relevance again.** Five defects compounded into "the ledger
  answers the wrong question":
  - *Scope was a strict priority.* The scope weight multiplied σ from outside, and with
    a+b+g = 1 the sigmoid only spans [0.5, 0.731] — so scope decided every ranking: an
    unrelated, 400-day-old, contradicted **symbol** claim scored 0.5375 against a
    perfect-match **repo** claim's 0.3853. Scope is now a bounded term inside σ
    (`s = 0.10`, symbol−global = 0.06): the same pair now ranks 0.6815 (repo) over 0.5622.
  - *Short queries found nothing.* `rel` was MinHash over 4-token shingles, so a 2–3 word
    query was one shingle no claim contained: "auth token refresh" scored `rel` 0 against
    the auth fact and ranked it **below** an unrelated CSS fact. `rel` is now
    `max(shingle Jaccard, query-term coverage)`; the same query ranks auth first (0.713 vs
    0.589).
  - *Any two non-ASCII texts were "identical".* The tokenizer split on `[^a-z0-9]`, so
    Arabic, Chinese or Greek text became the empty token set and two empty sketches agreed
    on all 128 lanes — Jaccard 1. Tokens are now Unicode-aware (`\p{L}\p{N}\p{M}`) and an
    empty set shares nothing with anything: Arabic vs Chinese is 0, and a real Arabic
    query retrieves its Arabic fact.
  - *Contradictions counted as recent evidence.* `rec` keyed on the newest evidence of any
    polarity, so a fresh refutation RAISED a stale claim's score (0.3280 → 0.3384). `rec`
    now keys on confirmations (or the mint), and the same contradiction lowers the score.
  - *Two similarity scales in one ranking.* With a partially embedded ledger, cosine
    (0.4–0.6 for unrelated same-domain text) competed with Jaccard (≈0), so every embedded
    claim outranked every lexical one. The backend is chosen once per ranking: cosine only
    when every candidate is embedded.
  `EQ3_WEIGHTS` no longer claims to be "calibrated in P8" — P8 shipped cost evaluation, not
  a retrieval calibration; the spec (01-pcm-protocol.md §4) is updated to match the code.
- **Déjà vu is gated on relevance, not on the total score.** `DEJA_FLOOR` (0.39) was tuned on
  repo-scoped summaries, but a symbol-scoped lesson scored ≥ 0.5 for any prompt, so an
  unrelated `parseConfig` lesson surfaced on EVERY prompt — including "translate the README
  into French" (0.538). The gate is now `DEJA_REL_FLOOR` on the `rel` term (0.5: at least half
  the prompt's content words appear in the remembered task): the unrelated prompt is silent at
  day 100 and day 400, while a genuine repeat still fires.
- **Future-dated evidence no longer counts at full weight for years.** A record dated 10 years
  ahead (a skewed clock, a hand-written `t`) pinned `rec` at 1.000 and kept full val weight
  until the calendar caught up. Age is now the distance from now, so that record's `rec` is
  0.000 two years later and its val weight ≈ 0, while a one-day skew stays negligible.
- **A learned lesson stops flapping out of the injection set the next day.** One Stop-hook
  confirm put a lesson's val at exactly 0.6 against an `active` bar of 0.6, so a single day of
  decay (0.5988) demoted it: a lesson was injected on the day it was learned and never again
  (with three confirms it dropped out around day 75). Activation is now hysteretic — on at
  0.6, off below 0.55 — so one confirm keeps a lesson active for ~52 days, three for ~124, and
  a contradiction still demotes it immediately. The test that only read on the confirm day now
  reads at days 101, 130, 150 and 160.
- **Dormancy latches, and pruning is wired.** A claim refuted by a human revert (val 0.333)
  drifted back above the 0.35 dormancy floor 11 days later — with no new evidence — and
  re-entered retrieval. Dormancy now latches at the evidence event and only a later
  *confirmation* clears it; decay alone never does. `pruneToAttic` had no callers at all, so
  the spec's forgetting rule (01-pcm-protocol.md §3) was unimplemented: the new `pruneLedger`
  archives tombstoned or dormant claims that have had nothing new for 2·T, and runs at
  session end (the déjà-vu Stop write), on `ledger merge` and on `ledger sync` import.
  Nothing is deleted — the bytes move to `attic/`, every log stays, a re-import never
  un-prunes, and new evidence brings a claim back with its whole history.
- **The reuse cache's "exact" tier means the same task again.** The exact and near tiers
  compared the SHAPE-normalized spec, in which every identifier is `⟨ident⟩` — so
  "add pagination to listOrders" was served the **listUsers** artifact at tier exact,
  similarity 1, and (because the tokenizer's `\w` is ASCII-only, which erased every Arabic
  word) two unrelated Arabic specs were exact matches of each other. Artifacts now carry an
  identity key — Unicode-aware tokens, case and punctuation normalized, identifiers kept —
  which the exact and near tiers compare; the shape form still keys the adapt tier, so the
  listUsers artifact can still be offered as a starting point for listOrders, never as the
  answer. The three collision cases from the review are now misses.
- **The LSH prefilter stopped dropping three of every four adapt candidates.** The comment
  claimed "≈0.96 at J=0.8 and ≈0.17 at J=0.5" for 16 bands × 8 rows; the real figures are
  0.95 and 0.06, and at the adapt threshold J=0.6 recall was 0.24 — so once a ledger passed
  32 artifacts, most adapt-tier hits silently became misses. Banding is now 32 × 4 (0.99 at
  J=0.6, ≈1.00 at J=0.8): in the review's own harness, 67 of 67 adapt-band pairs are found
  with the prefilter active, against 39 of 67 before.
- **Goal anchoring measures the right thing, per checkpoint.** Three separate defects:
  - The per-prompt advisory compared the working diff against the **current prompt**, so
    "ok, now run the tests please" reported every changed file as goal drift. The hook now
    re-runs the check against the persisted goal (`.forge/goal.md`), and with no goal set it
    makes no drift claim at all — a prompt is not a goal.
  - The CUSUM chart was fed the **cumulative** off-goal ratio every prompt, so one static
    off-goal file alarmed by itself after three idle prompts (C = 0.32 → 0.63 → 0.95 → 1.27
    > h = 1.0). It now gets the per-checkpoint increment — the off-goal fraction of what
    actually moved since the last prompt — so idle prompts score 0 and drain the chart,
    while a file edited again scores 1 again.
  - M5 minimality ignored untracked files, which is where over-engineering lives: a 6-class,
    212-line "framework" dropped next to a one-line fix measured as 1 file, +1 line, 0
    warnings. Untracked files are now part of the measured footprint (2 files, +213 lines,
    13 new abstractions, 2 warnings) whether or not they have been `git add`ed.
- **The doom-loop signature sees the whole failure.** It hashed `tool_response.stdout` only
  and just its first 800 characters, so a stderr-only failure (jest, mocha, tsc) was never
  seen at all, and three different failures behind one long passing header shared a signature
  and were reported as a loop. It now covers stdout and stderr and the whole normalized
  output (head + tail above 64 KB). The advisory also stops claiming "different edits aren't
  fixing it" when nothing was edited between the runs.
- **`LEDGER.md` stopped conflicting in the conflict-free store.** The generated index is
  rewritten on every ledger write and each row carried `val 0.50` — a number that changes
  with the clock and with each replica's evidence — so two teammates adding one fact each got
  a merge CONFLICT in `.forge/ledger/LEDGER.md`. Rows are now stable (id, kind, the claim's
  own text), and the ledger ships its own nested `.gitattributes` marking the index
  `merge=union linguist-generated`: the review's alice/bob merge is clean.
- **The per-prompt hook stopped re-reading the whole ledger, three times.** A ledger is one
  small file per claim plus its logs (300 claims = 900 files), nothing compacted it, and the
  hooks ask for it three times per prompt (lessons, déjà vu, reuse peek). `loadState` now
  keeps a derived snapshot beside the ledger, validated by a stat-only fingerprint of every
  file's (path, size, mtime) — any external edit, git merge or prune rebuilds it from the
  files, and the cache is gitignored. Measured on a 300-claim ledger (Windows, the review's
  own harness): one `loadClaims` 619 ms → 112 ms, and the per-prompt hook path
  (ambient substrate check + déjà vu) 3026 ms → 517 ms.
- **A recorded UI interaction verdict is dated today.** `recordInteraction` defaulted to
  `t = 0` and the CLI passed no day, so every verdict landed 56 years in the past and decayed
  to nothing on arrival: five failing UI runs left the design fingerprint's val at exactly
  0.5000. They now move it to 0.3636.
- **A refuted fact stops being broadcast to every tool.** `.forge/brain`'s index is inlined
  into the emitted `AGENTS.md`, and it never asked the ledger what a fact was worth: a fact
  three CI runs had contradicted (val 0.23, dormant) was still shipped verbatim to Codex,
  Cursor, Gemini and everything else that reads `AGENTS.md`. The index now withholds facts the
  ledger has sunk below the dormancy floor, and — like the overflow pointer — says how many
  and why rather than dropping them silently. `forge_remember` also reports a refusal
  ("Not remembered — refused: looks like a secret…") instead of answering "Remembered" for a
  write the store rejected.
- **Only a real test run counts as one.** The test-command grammar matched anywhere in a
  command, so `echo "run npm test later"` and `grep -r 'jest' package.json` marked a session
  "tested" — minting a `test.run` confirm for a session that ran no tests — and `npm test ||
  true` counted as a pass because the `|| true` swallowed the exit code. A command now has to
  BE a test run (start of the command or after a shell separator) and keep its exit code.
- **CI is green again on Linux.** `global/guards/run.mjs` was committed without its
  executable bit, so `forge doctor`'s plugin-hook check (which `access(X_OK)`s every script a
  hook names) reported `warn` on Linux and failed `test/doctor.test.js` on Node 20 and 22 for
  every push since #140. Windows ignores `X_OK`, which is why the Windows job stayed green.
  The file now carries mode `100755`, like its sibling `secret-redact.mjs`.
- **The test suite is hermetic.** It inherited the developer's environment, so it was green
  in CI and red on any machine where forge was actually installed and enabled — the two
  things a maintainer does. An exported `FORGE_LLM=1` both flipped the "llm off by default"
  assertion in `test/substrate.test.js` and made the faculties fire real model calls, and a
  real `~/.forge` reached `doctor()`'s machine-scoped install check through
  `test/doctor.test.js`. Wall time was 593s with two failures. A new `test/_setup.js`,
  preloaded via `--import` into every test process, scrubs `FORGE_*`/provider env by prefix,
  sandboxes `$HOME` to a throwaway tmpdir, and forces the keyless HTTP runner instead of
  shelling out to a real `claude` binary: **0 failures in ~40s**. `test/hermetic.test.js`
  pins the scrub list against `envVarsRead()` so the two cannot drift, and fails loudly if
  anyone drops the `--import` wiring. Two assertions were wrong rather than merely leaky and
  were corrected: `doctor` asserted a global `failed === 0` to prove a local property about
  `na` rows, and a comment in `substrate` claimed no runner reaches the real CLI — the
  opposite of the truth, and the reason that file spent 85s on live calls.
- **`verify --deep` no longer claims coverage it never had.** The `residual` silent-miss
  bound multiplied `∏(1 − wⱼ)` over every lens that "ran": it used the precision-style lens
  weights as catch probabilities, multiplied checks aimed at disjoint defect classes as if
  they were independent tries at one defect, and counted lenses that ran over nothing. With
  the tests never run and an empty diff it reported **0.042** — 96% coverage from zero
  checks. Each lens now names its target class and an assumed catch probability in its own
  `catch` column; same-class lenses combine as nested checks (`1 − c_max`, review F2), a lens
  that examined no input catches nothing, and the figure is the worst class, with
  `residualByClass` in the provenance. The same case now reports **1**; a typical clean run
  reports 0.7 instead of 0.005.
- **The pre-edit risk advisory can fire.** The hook passed the predictor only the file path,
  so four of its seven features were pinned to 0 and the heuristic topped out at
  σ(−1.0) = **0.27**, below the 0.66 "high" band: the high-risk advisory could never appear.
  The hook now computes them from the repo and the edit itself — callers and tests from one
  bounded `git grep` of the module name, whether the edit rewrites an existing declaration,
  and whether any caller is in the working diff — and the advisory names the reasons. A
  hot file with ten importers, no test, and a rewritten exported signature now scores 0.91
  ("high"); the same file with a covering test and a body-only edit stays quiet. In
  `src/predictor.js`, `aucPr` now ranks tied scores as one threshold (the same data gave
  **1.0 or 0.333** depending on input order; now 0.333 either way), and the kill criteria
  no longer decide on a held-out split under 10 samples or 2 of each class (a 4-sample split
  with no positive used to disable a perfectly predictive feature) and compare AUC-PR with
  the exact chance baseline of a random ranking instead of a fixed 0.6 (pure noise at 80%
  positives passed 0.6 and let the learned model take over; a real 10%-prevalence signal
  at AP 0.33 was disabled).
- **`forge radar` rings reflect the risk they find.** The ring score was a weighted mean in
  which clean signals counted as zeros with the heaviest weights (`deprecated: false` 1.0,
  "no advisories" 0.9), so they diluted everything else: a dependency 4 majors behind with
  a 3-year-stale latest release scored **0.221 → adopt**, currency risk could never exceed
  0.255 (so "assess" was unreachable from the score), and a high-severity advisory alone
  scored 0.247 → adopt. The score is now a noisy-OR, `1 − ∏(1 − wₖ·sₖ)`, like the lesson
  and consensus scores: the same dependency scores 0.485 (trial), maximal currency risk
  0.545 and a high advisory 0.630 (both assess). Absent evidence still lands in "assess"
  through the evidence-count gate, never through the score.
- **`forge cost` counts what a session actually cost.** Without `ccusage`, the fallback
  estimate from Claude's session logs priced only `input_tokens` and `output_tokens`,
  ignoring `cache_creation_input_tokens` and `cache_read_input_tokens` (most of Claude
  Code's input), and summed every log line although Claude Code writes one response on
  several lines with the same message id. A one-message fixture logged three times
  estimated **$0.038 against $0.228**. Cache writes are now priced at 1.25× the model's
  input rate (2× for 1-hour writes) and reads at 0.1× (Anthropic's caching multipliers;
  the price table carries base rates only), and each message id counts once across all
  log files; the fixture now estimates $0.228. `forge cost --stages` stopped calling its
  composed figure a "lower bound" that "can only grow": the route factor goes negative
  when routing prices above the always-premium baseline (measuring one such stage took the
  composition from 50% to 0%). It is now labeled "measured stages only, not a bound". And it
  no longer prints "the paper measured a 62% routing saving" as context: the line marks
  the figure as refuted next to the measured −20.2% on total spend
  (`research/empirical-refutation`).
- **`forge rank` hazard counts incidents, not sessions.** The history overlay summed
  `val()` over lesson claims AND every deja session summary naming a file, but a summary
  is minted for every session, first-try successes included, and a session whose own
  tests passed carries a confirm outcome: every edit became an "incident", five ordinary
  sessions added 2.5 to a file's history, and a tested, passing session added **0.64**
  against an untested one's **0.5**. Only lesson claims (recorded mistakes) count now;
  session summaries add 0.
- **Context assembly stops a source at its 3rd optional item, and only that source.** The
  per-source diminishing-returns cut (`δ^(j−1)`, δ = 0.7, "fourth+ item from one source:
  value has decayed away") was checked after taking the item with a 0.2 floor, so it took
  **6** items before stopping, and it used `break`, which ended the fill for every source.
  The cut is now checked before taking an item, at the floor the comment describes (the
  4th item's δ³ ≈ 0.34), and skips only that source: 10 candidate facts now yield 3.
- **Non-ASCII names no longer collide, and NaN no longer propagates.** `slug()` kept only
  `[a-z0-9]`, so every non-Latin name ("مفتاح الواجهة", "数据库地址") slugged to `""` and fell
  back to the same literal — two facts with different names overwrote each other under one
  `fact` slug. It is Unicode-aware now (NFKC, letters/marks/digits of any script), with a
  short content hash for names that carry no letter or digit at all; ASCII slugs are
  unchanged. `clamp01(NaN)` returned NaN (`Math.max(0, Math.min(1, NaN))`) and poisoned
  every score it fed; it fails to 0, along with any non-numeric input. `cosine()` promised
  "never NaN" but squared components before dividing, so vectors with components ≳ 1e154
  overflowed to Infinity/Infinity = **NaN** and components ≲ 1e-162 underflowed to a false
  zero vector; it now scales each vector by its largest component, rejects non-finite
  components, and clamps the result to [-1, 1].
- **The learning loop runs in real installs again.** `cortex.sh` runs the Stop hook detached,
  as `(node … stop &)`, and a background job in a non-interactive shell gets `/dev/null` as
  stdin. So every Stop payload arrived empty, the session id fell back to `"default"`, and
  the real session was never processed. No correction episodes, lessons, contradictions or
  deja summaries were written, and `.forge/sessions/<id>.jsonl` was never cleared. The tests
  missed it because they piped into `cortex_hook_main.js` directly. The shim now reads the
  payload before detaching and pipes it into the background node. A new shim-level test
  drives `node run.mjs cortex.sh …` the way Claude Code does: before the fix the session log
  was still there 30 s after Stop; now it is consumed and `episodes.jsonl` is written in
  about 3 s, on Linux and under Git Bash on Windows.
- **Completion-gate evidence can no longer be produced by the agent alone.** The `verify`
  provenance stamp and the gate's once-per-session marker are files under `.forge/`, so a
  hand-written `{"tests":{"status":"PASS"},"codeState":…}` satisfied the gate's strong leg and
  a pre-written `<sid>.blocked` switched the gate off entirely. Both are now MAC'd with a
  machine-local key kept outside the repo (`$XDG_STATE_HOME/forgekit/evidence.key`, mode
  0600, created on first use), and an unsigned one is ignored. This is a raise, not a
  boundary: an agent with shell access can still read the key — real unforgeability needs a
  signer it cannot reach (CI, or a helper process). Three more evidence holes closed: a
  comment-only touch to a test file (`// touched`) no longer counts as test evidence (the
  added lines must contain real code), a `package.json` test script that masks its own
  failures (`node --test || true`, `|| exit 0`, `--passWithNoTests`) reports INCOMPLETE
  instead of PASS, and `forge scan`'s external scanner now ADDS to the built-in heuristic
  instead of replacing it — a clean `snyk-agent-scan` exit used to return early, so the
  signatures for `curl … | sh`, prompt injection and credential exfil never ran. `imagine`'s
  dry-run reads the runner's OWN (last) TAP summary and cross-checks the exit code.
- **The cost governor now governs.** It only wrote to stderr and exited 0, which a PreToolUse
  hook shows to nobody, so it neither capped nor informed. Past the real-spend ceiling
  (`FORGE_COST_CEILING`) it now emits `permissionDecision: "ask"` with the reason — the human
  decides — and the volume/broad-command nudges ride along as `additionalContext` instead of
  invisible stderr.
- **`forge harden` writes a deny list Claude Code actually reads.** Its sandbox block emitted
  a `credentials.deny` key that exists nowhere in Claude Code's settings schema, so the
  credential paths it "denied" were never denied. It now writes `permissions.deny` with real
  `Read(<glob>)` rules for `~/.aws`, `~/.ssh`, `~/.config/gcloud`, `~/.netrc`, `~/.npmrc` and
  `~/.git-credentials`.
- **The settings allowlist no longer auto-approves three dangerous commands.** `Bash(fd:*)`
  covered `fd -x <anything>` (arbitrary execution) and is gone; `Bash(git branch:*)` covered
  `git branch -D` and is replaced by the read-only spellings; `git branch -d/-D` and
  `git diff --output` are denied outright. (A deny rule is prefix-matched, so
  `git diff HEAD --output=…` still relies on the permission prompt — noted in the review
  follow-ups.)
- **Lockfile commits are no longer refused as leaking a secret.** The entropy leg flagged
  content-integrity digests as secrets: 100% of package-lock and yarn.lock `sha512-` hashes,
  99% of SRI `sha384-` and 88% of go.sum `h1:` hashes. The real `left-pad@1.3.0` integrity
  line was refused by the commit gate, which pushed users to `--no-verify` and switched off
  the whole scan. These digest shapes are now exempt from the entropy leg only, so format
  rules still apply. All four rows now score 0%.

### Security

- **The secret filter can no longer be made to hang.** The key-assigned branch of
  `hasSecret`/`redactSecrets` (`\b[\w-]*KEY[\w-]*…`) backtracked cubically on long runs of
  key-ish words: 6 KB of `token-token-…` took 5 s and 12 KB took 40 s. It runs on every tool
  output via the secret-redact hook, so a large output outlived the hook timeout and passed
  through unredacted. Every quantifier that could re-scan a run is now bounded; 40 KB of each
  pathological shape (`token-`, `secret_`, `password=`, `auth=`, `x://a:`, …) now takes
  under 5 ms, pinned by a timing regression test.
- **Credentials in URLs, STS keys and short or slash-bearing values are now caught and masked
  whole.** URL userinfo (`postgres://`, `mongodb+srv://`, `amqp://`, `redis://:pw@`,
  `https://oauth2:glpat-…@`), AWS `ASIA…` STS key ids, `AUTH=`/`CREDENTIALS=` env values,
  `Authorization: <scheme> <credential>` headers, GitLab `glpat-` tokens and TypeSafe
  `apikey_<40hex>_<64hex>` keys went from 0% to 100% detected and redacted in the review's
  matrix. `DB_PASSWORD=hunter2` (under 8 chars) was detected but never masked; unquoted values
  were masked only up to their first `/`, which left about 16 chars of 30% of AWS secrets
  visible. Of 2,000 random `AWS_SECRET_ACCESS_KEY=<40 base64>` lines, 1,995 are now masked
  whole, up from 1,038. The rest (about 0.2%) start with `/`, so they are read as a path. Ordinary URLs,
  `$VAR` references, kwargs like `f(password=pw)` and counters like `MAX_TOKENS=4096` are
  still left alone. `secret-redact.sh`'s shell prefilter — which decides whether the Node
  redactor runs at all — was widened to match: a short URL password has no 20-char token
  run, so the guard used to skip the scan entirely and the credential reached the
  transcript.
- **The guards parse their payload with a real JSON parser, and fail closed.** Without `jq`
  — stock Git for Windows, most minimal images — every guard fell back to a regex that cut
  the value at the first escaped quote: `echo "x"; cat .env` arrived as `echo \`, so the
  secret-read deny never fired, and `git diff -- ".env"` slipped through too (2 of this
  repo's own tests only passed on machines with jq). `printf … | grep -q` under `pipefail`
  also lost its match to SIGPIPE whenever grep exited early, so a large command silently
  stopped being checked. `protect-paths` is now a thin launcher over `protect-paths.mjs`
  (the split `secret-redact.sh` already uses): one parser, no pipelines, and an unparsable
  payload or an internal error DENIES (exit 2) instead of exiting 1, which Claude Code reads
  as a non-blocking hook error. `_guardlib.sh` and the status line read fields through the
  same parser (`guards/hookfield.mjs`), so the status line no longer collapses to
  `<dir> · <branch> · ?` without jq. The rule set also grew what the literal, case-sensitive
  substrings missed — `git reset --hard`, `git clean -f…`, `find … -delete`/`-exec rm`,
  `chmod -R`, `dd … of=`, lowercase SQL `drop table` — while the SAFE `git push
  --force-with-lease`, which the old `git push --force` substring blocked, is allowed again.
  `.aws/credentials`, `.netrc`, `.npmrc` and `.git-credentials` join the protected list, and
  protect-paths now also runs on **Read** in both hook manifests: a plugin install ships no
  `permissions.deny` block, so nothing stood between the agent and `.env` there.
  `resolveBash` no longer selects `…\Microsoft\WindowsApps\bash.exe` — the Store alias for
  the same WSL launcher, which cannot run a `C:\…` guard path, so every guard exited 127
  (fail open).
- **Session hook logs no longer store raw secrets, and `init` keeps them out of git.** The
  `prompt` and `capture` hooks appended the user's prompt and every Bash command verbatim to
  `<repo>/.forge/sessions/<id>.jsonl`. A pasted `GITHUB_TOKEN=ghp_…` or an `Authorization:
  Bearer ghp_…` curl landed on disk in the repo, and `forge init` did not gitignore the
  directory. Every string in a session event is now passed through `redactSecrets` before
  it is written (the file now holds `GITHUB_TOKEN=[REDACTED]`). `init` also writes a nested
  `.forge/.gitignore` that ignores `sessions/` without touching the user's root
  `.gitignore`, so a deliberately committed ledger or `decisions.md` stays committable.
- **The commit gate's secret scan now fails closed.** It read `git diff --cached` with the
  default 1 MiB `execFileSync` buffer. On overflow the diff became `""`, so a `ghp_` leak
  alone was refused (exit 1), but the same leak staged next to a 1.5 MB file was "allowed"
  (exit 0). A repo-controlled `.gitattributes` `-diff`/`binary` marking or a `textconv`
  driver also hid the added lines. The scan now diffs with `--text --no-ext-diff
  --no-textconv` and a 256 MiB buffer. If that fails, it retries one file at a time, and any
  file git still cannot diff is refused as unscanned instead of passed. All three bypasses
  are refused now. The Stop gate's code-state fingerprint (`computeCodeState`) had the same
  1 MiB blind spot: a stale `verify` PASS survived a later code edit whenever the pending
  diff was over 1 MiB. It now hashes a `--binary` diff with the same buffer, and it reports
  "cannot bind" rather than hashing `""` when git fails.

### Security

- **Only evidence forge actually resolved can lift a claim into the trusted band.** Any
  untyped or unknown-prefix ref counted as fully resolved: `lgtm`, `session:x`, `ci:1`,
  `human:claude@yes` and `git:HEAD` each took one confirm to val 0.643, and
  `forge reuse mint --ref lgtm` was served at tier exact. "Resolved" now means forge
  re-derived the pointer — a `git:` object id, resolved at every append/import gate and
  re-resolved by `verify` — plus the two bridge pointers on their own bridge oracle
  (`episode:` ↔ `cortex.episode`, `legacy:` ↔ `legacy.import`). Everything else, including
  `ci:`/`human:` locators and symbolic `git:HEAD`, counts at format strength and is capped at
  0.55, below the 0.6 serving floor; an `agent:` identity never supplies human-family evidence
  at full strength. The review's three hand-written `human.accept` lines now reach 0.55
  instead of 0.787. What remains: a hand-written line citing a real commit sha still counts —
  closing that needs signed evidence (key infrastructure), which this release does not add.
- **Serving a cached artifact no longer confirms it.** Every `forge reuse` hit appended a
  passing `graph.reval` confirm, so ten daily serves moved val from 0.643 to 0.864 and an
  artifact stayed served (0.710, tier exact) after two failing test runs. Only a failed
  revalidation is written back (as a contradiction); ten serves now append nothing, and the
  same two failing runs drop it to 0.427 — a miss. `mintArtifact` reports `serves` from the
  confidence the proof actually earns instead of "some evidence was passed".
- **The MCP ledger write tools act as the agent and only propose.** `forge_ledger_ratify` and
  `forge_ledger_retract` ran under the human's `gitAuthor()`; retract accepted any 2-character
  prefix and permanently tombstoned the first sorted match, and ratify's description promised a
  confidence change it never made. Both are now stamped `agent:mcp`. Ratify mints a distinct
  agent-proposed decision (never deduped into, or counted as, a human ratification) and says it
  changes no confidence. Retract requires one exact 64-character id and records a
  pending-retraction proposal — the claim stays live, val unchanged — shown by `forge_ledger_query`,
  `forge ledger stats` and `forge ledger show` until a human runs `forge ledger retract`, which
  now also requires the full id. `getClaimByPrefix` refuses an ambiguous prefix instead of
  returning the first sorted match.

### Documentation

- **The formal synthesis's Theorem D is restated as a bound, and its definitions are fixed.**
  An external deep review (2026-09-21) found the theorem circular as stated (its criterion,
  `P(≥1 miss) → 1`, also condemns the composed system) and its Eq. 5 dependent on an
  independence the design contradicts — the same classifier at Stop, pre-commit and CI fires
  together, so the product understates the residual 400× in the paper's own example. The
  synthesis and the extended preprint now state the residual as `(1 − p)·P(no check fires |
  miss)` with Fréchet bounds, bound it by `ε` over an explicit `(p, q)` region, show that the
  gate's catch rate depends on agent behaviour (a STATE.md touch passes it), and fix the `lfp`
  definition, the oracle-vs-`Δ*` "identity", T4, T5, T6 (A7 gains the catch-all arm
  `src/knowledge_router.js` already has), A1's type error, A3's definitional I1, the use of
  Rice's theorem, the faculty table (now matching the whitepaper), Eq. 1 vs the amnesia
  equation, the Appendix A tally (9 confirmed, not 8), and the "independent" convergence.
  Priority is conceded in both, as the refutation paper already did. Each paper ends with a
  dated Corrections section quoting the original wording; `crosswalk.json`/`.md` and the
  formal-synthesis README follow.
- **The refutation paper's statistics are tightened without changing the refutation.** The
  LaTeX source and the extended preprint now report repository-cluster bootstrap intervals
  (every ground-truth pair is mirrored and files cluster in nine repositories: oracle
  precision [0.15, 0.91], recall [0.0005, 0.052], seed 1234), no longer claim the repaired
  oracle beats grep (3/3 repositories, sign-test p = 0.125, pytest 71% of pairs, relation
  choice made on all nine repositories), say that the gold labels and the "independent" second
  pass are one model, add cost per judged-correct output ($1.06 vs $1.76, from 6 and 3 of 64),
  qualify the "96.8% fixable" ceiling, correct the calibration paragraph (bins 27/5/28/4/16,
  ECE 0.103 or 0.078, p = 0.028), and explain 801 labelled vs 759 evaluated files.
- **The whitepaper marks its refuted prototype claims in place.** A status banner, inline
  markers and a Corrections section cover the impact oracle's "never misses an affected file"
  (recall 0.022 on real repositories), the 62.1% routing saving (−20.2% held out), M1's
  worst-case cost (the sum over every tier, not cheap + premium), Eq. 1 vs M2, and a misquoted
  Faros figure ("31.3% _more_ PRs merged with no review"). The docs copy and
  `docs/cognitive-substrate/deliverable-package.md` (which had no refutation banner) match.
- **The README and docs stop calling the impact graph conservative and stop presenting 62% as
  a saving.** The graph can miss affected files, so it is now described as approximate and
  an empty impact set as "unknown". The README's impact-quality row (precision 0.90, F1 0.92)
  did not reproduce — `evalImpact` gives precision 0.34, recall 0.97, F1 0.50 at `1a82388` —
  and is marked for re-measurement after the impact-graph fix; the prototype rows now sit
  beside their real-data refutations (recall 0.022; −20.2%). `docs/GUIDE.md`,
  `reports/cost-eval.md`, `reports/benchmarks.md`, the substrate-v2 plan, the Mintlify intro,
  the capability map and `source/substrate.json`'s limits say the same.
- **`research/recompute_corrections.py` re-derives every corrected number.** Standard-library
  Python (it includes a minimal Parquet reader), fixed seeds printed beside each result, run
  against the extracted replication package. PDFs built from the corrected sources could not
  be rebuilt here and are flagged as predating the corrections.
- `CLAUDE.md`: Biome 2.5.2 → 2.5.5 (matching the pin), "600+ tests" → "1000+", and the lint
  command `npx biome check` → `npm run check` — the documented command fails outright, since
  the npx package is `@biomejs/biome`, not `biome`.
- **OpenClaw is a first-class emit target — the compiler's tenth tool.** Instructions need
  no new file: OpenClaw appends the execution folder's `AGENTS.md` after its configured
  agent-workspace files as project context, so the canonical source reaches it the same way
  it reaches Codex, Cursor and Copilot. MCP is registered explicitly rather than silently:
  OpenClaw keeps its server registry in the user's global `~/.openclaw/openclaw.json`, which
  Forge will not write to, so `forge sync` emits an OpenClaw-shaped fragment to
  `.openclaw/mcp.json` and reports the exact enabling command
  (`openclaw mcp add forge-cortex --command forge --arg cortex-mcp`). `.openclaw/mcp.json`
  is an ordinary managed MCP target: idempotent, per-target ownership (a same-name server
  you wrote yourself is preserved until `--adopt`), and reversible via
  `forge integrations remove`. `openclaw` is now selectable and auto-detected by
  `forge tools`. The packaged `.codex-plugin/plugin.json`, `global/tools`, and `.mcp.json`
  also form an OpenClaw-compatible Codex bundle: installing a trusted checkout or packed
  archive loads Forge's skills and bundle-scoped MCP server without the config-only path's
  manual global registration. Forge installs **nothing** into OpenClaw's hook system — there
  are no ambient guards there, only `AGENTS.md`/skill text and the MCP tools.

### Changed

- **`forge impact` stays focused by default; the wide walk is `--all-relations`.** The
  sibling and forward relations ported from the empirical refutation's repaired oracle are
  a recall instrument: on this repo they take the median answer from 15 files to 78 of ~450
  (max 196) — recall 1.00, precision 0.09 — and the substrate's 25-file blast threshold
  would trip on almost every edit. `impact()` now walks reverse dependencies only unless a
  caller passes `relations` (`IMPACT_RELATIONS` for all three), and `forge impact
  --all-relations` asks for the wide walk. The relations themselves are unchanged, at their
  frozen parameters; only which ones run by default changed.

- **`forge route calibrate` stops calling itself "outcome-calibrated routing".** Nothing in it
  comes from an outcome: the fixture is 24 hand-written task phrases with hand-assigned
  complexities, and forge records nothing that could replace them — a `route` metrics event
  carries the chosen tier and a task hash, a `verify` event carries pass/fail with no task
  reference, so no (task, tier, outcome) triple exists to calibrate on. `calibratedComplexity`
  has no caller in `src/` either: routing keeps the raw rubric. The command heading and closing
  note, the module comment, GUIDE and ROADMAP now say so plainly, and joining a routed task's
  tier to its verification result is named as open work rather than implied to be done.
- **The routing rubric stops counting a task's length twice and stops matching on one shared
  word.** Both defects pushed every real task into the middle: on the reviewer's 80-task
  held-out set the router sent 54 of 64 well-specified tasks to mid and reached premium once.
  - **Length was weighted twice** — by the repo facet's `size` signal and again by the rubric's
    `struct.length` — and both saturate on real issue prose, so every long task was floored near
    the cheap/mid line whatever it was about. The later of the two (`struct.length`, added with
    the k-NN rubric) is gone; `rubricSignals().lengthTokens` stays as an informational field.
  - **One shared word counted as a match.** 146 of 167 top-3 matches rested on a single token,
    and against an exemplar whose whole footprint is that token (`fix a typo` → `{typo}`) the
    overlap coefficient reads 1.00 — full confidence in a coincidence, which is how "resolve the
    deadlock between the comment writer and the comment indexer threads" matched "add a comment"
    at 1.00 and routed mid. A neighbor now has to share `RUBRIC.minShared` (2) grams, or the
    task's whole footprint when the task is shorter than that, so "fix the deadlock" still
    matches its exemplar.
  - `rubric.band` now uses recommend()'s own cutoffs (0.25 / 0.55) instead of a second, different
    pair (0.3 / 0.6) that disagreed with the tier actually routed.
  - **No exemplar labels into the fable band any more.** The architectural rows carried y = 0.85,
    at or above the 0.8 fable cutoff, while `model_tiers` puts "architecture, cross-module
    refactor, novel algorithms" on Opus and keeps Fable for research-grade reasoning; they are
    0.78 now (the held-out calibration fixture too).
  - Diagnostic on the spent 80-task set (**not** an evaluation — those tasks are burnt for
    tuning, and routing was measured in an empty repo): exact tier accuracy 0.344 → 0.453, the
    predicted distribution 9/54/1 → 38/25/1 (cheap/mid/premium), and premium-vs-rest AUROC
    0.652 → 0.753. Premium recall is still 0 of 17: the toy exemplar bank has no vocabulary for
    real premium issue prose, which needs a real-issue bank and a **new** held-out set.
- **Model routing reconciles the proposer's band with the deterministic band, not a point
  score.** `routeTask` compared the proposer's band floor (cheap 0.15 / mid 0.40 / premium 0.65)
  against the deterministic point score, so even a vote that _agreed_ moved the score: a
  fable-level task (0.887) with a Jev "premium" vote dropped to 0.688 (opus) and was logged
  `llm-lowered`; a sonnet-level 0.431 with a "mid" vote became 0.400, also "lowered"; a 0.087
  prime-finder with a "cheap" vote was "raised" to 0.150; and a premium vote could never yield
  fable. The new pure `reconcileRoute` maps the score to its band first (recommend()'s 0.25 /
  0.55 cutoffs): the same band keeps the score (`llm-agreed`), a lower band moves it to that
  band's ceiling. The old one-band point bound (`routingBand`, removed from
  `source/substrate.json`) also blocked correct down-routes from the top of a band — a 0.508
  task with a 0.95 "cheap" vote stayed on sonnet; it now lands on haiku. The strong-signal floor
  (`signalFloor`) still holds a confidently-hard topic at mid.
- **A proposer vote moves the tier only when the proposer is confident.** Jev's confidence was
  logged but ignored — a 0.34 and a 1.00 "cheap" vote routed identically. A vote now needs
  p(band) (Jev's probability on the voted band, else its confidence) ≥ `minConfidence`:
  `ROUTE_MIN_CONFIDENCE` = 0.8, configurable per call and as `llm.minConfidence` in
  `source/substrate.json`. 0.8 is an a-priori conservative default, **not fit to data** — it
  has to be chosen on fresh labelled tasks (the frozen 80-task held-out set is spent). The
  text-LLM proposer reports no probability, so by default it can no longer move the tier
  (`llm-overruled`, `overruledBy: "confidence"`); `minConfidence: 0` switches the gate off.
- **The proposer can no longer raise the tier.** The "free raise" escalated on the model's own
  assessment, which whitepaper §5.1 rules out (escalate "only if an external check on the
  output fails … never by the model's self-assessment"). A higher-band vote is now recorded,
  not applied: path `llm-raise-deferred` — a prime finder with a 0.99 "premium" vote stays on
  haiku instead of jumping to opus. The would-be tier is reported as `llm.escalateTo`, an
  **advisory recommendation only**: nothing in forge acts on it automatically (no
  verifier-failure path consumes it yet). Route provenance is now `deterministic` / `llm-agreed` / `llm-lowered` /
  `llm-raise-deferred` / `llm-overruled` (+ `overruledBy`); `llm-raised` is gone.
- **The assumption gate compares the proposer's verdict with the rubric's instead of clipping
  one scale onto the other.** The rubric's logistic saturates on real issues (median
  completeness 0.983 on the 80 held-out tasks) while Jev's mean noul is a probability centred on
  0.5, and the reconcile bounded Jev to det ± 0.25 — so Jev almost never had a say: with a stub
  proposer at Jev's reported median (0.29), 74 of 80 reconciled values sat exactly at det − 0.25
  (the reviewer measured 71 of 79 with real Jev answers, which are not in the repo). Each reading
  is now judged against its own threshold (the rubric's `askThreshold`, the proposer's 0.5); the
  proposer flips the verdict only when it holds its own with probability ≥ `minConfidence`
  (`GATE_MIN_CONFIDENCE` = 0.8 — a-priori, not fit to data; same `llm.minConfidence` key as
  routing); tightening is always allowed, and clearing still stops at the no-anchor and
  repo-grounding floors. The reported `completeness`/`risk` stay the rubric's, the proposer's
  reading is `provenance.proposalCompleteness`, and a blocked flip is `llm-overruled` with
  `overruledBy`. The `band` key is gone from `source/substrate.json`.
- **MCP targets address their server bucket by dotted key path.** `emit/mcp.js` resolved a
  single top-level key (`mcpServers`, `servers`, `context_servers`); OpenClaw nests its
  registry under `mcp.servers`. The resolver now walks a path, creating missing objects only
  on write, and refuses to restructure a file where any step already holds a non-object —
  that shape is the user's and is reported, never rewritten.

### Fixed

- **Claude Code hooks no longer fail on Windows with `spawn bash ENOENT`.** Every Forge hook
  (the plugin's `hooks/hooks.json`, the `settings.template.json` that `forge init` merges, the
  statusline) was exec form with `command: "bash"`. Exec-form hooks are spawned directly — no
  shell, a plain `PATH` lookup — and a default Git for Windows install puts `git.exe` on `PATH`
  (`Git\cmd`) but not `bash.exe` (`Git\bin`, `Git\usr\bin`), so SessionStart and every other
  guard died before it ran. Hooks now spawn the zero-dependency launcher
  `global/guards/run.mjs` (`node run.mjs <guard>.sh …`), which resolves bash — `FORGE_BASH`,
  `CLAUDE_CODE_GIT_BASH_PATH`, the Git install that owns `git` on `PATH`, the standard install
  dirs, then `PATH` (never WSL's System32 `bash.exe`) — and passes stdin, stdout and the exit
  code through verbatim, so exit-2 blocks are unchanged. POSIX behaviour is identical (`bash`
  from `PATH`). `forge init` heals a Forge-owned install left in the old `bash` spelling in
  place — ownership manifest included, so uninstall still reverses it — while a hand-written
  hook at a Forge path is left alone; `forge doctor` shows the resolved bash, flags stale hooks
  (`--fix` re-merges) and requires the launcher as an install asset. Regression tests cover the
  Windows default-install `PATH` shape, paths with spaces on both OSes, the no-bash failure
  mode (exit 1 + hint, never a fabricated block) and the packed archive.
- **`protect-paths` no longer dies (exit 1, fail-open) on machines without `jq`.** Its grep
  fallback ran under `set -euo pipefail`, so a payload missing `command` (every Write/Edit) or
  `file_path` (every Bash call) aborted the guard before it could decide — invisible in CI, where
  `jq` is preinstalled, but the norm on Windows. The fallback now yields an empty field exactly
  like the `jq` branch, so `.env` writes and destructive `rm` are blocked without `jq`.

## [0.32.1] - 2026-08-22

### Fixed

- **Plugin load: dropped the duplicate `hooks` declaration from the manifest.** Claude Code
  loads the standard `hooks/hooks.json` automatically, so `manifest.hooks` pointing at that
  same path registered it twice and the loader rejected the entire plugin
  (`Duplicate hooks file detected`) — taking every skill, agent, guard and the `forge-cortex`
  MCP server down with it. `manifest.hooks` is for additional hook files only; the guards are
  unchanged and still load from the plugin root. A regression test in `test/channels.test.js`
  now fails if the standard path is ever re-declared.

## [0.32.0] - 2026-08-14

### Changed

- **Landing: source-owned technical instrument.** Replaced the delayed, externally pinned
  SPA shell with an immediate-rendering, dependency-free editorial page. The new experience
  explains memory, foresight, and guardrails through accessible interactive panels; shows
  repository-measured evidence and beta limits; and keeps version, palette, install paths,
  responsive behavior, and runtime ownership inside the repository’s existing quality gates.

## [0.31.0] - 2026-08-07

### Changed

- **impact: hazard-aware blast radius.** `forge impact` now fuses the code graph with
  team memory: SCC-aware propagation (from `forge rank` Tarjan cycles — a change to any
  file in a circular-dependency cluster impacts all co-members) and a data-driven
  threshold derived from PageRank centrality and ledger incident history
  (`effectiveThreshold = base / (1 + hazard)`). No new constants — every enhancement is
  computed from infrastructure already in the codebase. `--basic` flag reverts to the
  fixed-threshold mode for comparison.

### Fixed

- **docs: refresh post-v0.30.0 staleness.** ARCHITECTURE.md repo layout and component
  descriptions updated for `rank.js`, `collide.js`, `docs_render.js`; mintlify Labs card
  now lists `rank` and `collide`; mermaid theme normalization extended to `.mdx` files
  (6 mintlify diagrams were rendering in default blue/grey instead of the branded palette).

## [0.30.0] - 2026-08-07

### Added

- **`forge collide` — the parallel-session conflict radar.** The everyday failure of
  the agent-fleet era: two sessions silently edit the same or import-coupled files and
  the conflict surfaces at merge time. Every session already mints a ledger summary of
  the files it touched, and those claims team-merge over plain git — so "who else was
  just in here?" is a pure read: no server, no presence protocol, no new storage.
  `risk = 1 − ∏(1 − recᵢ × strengthᵢ)` over recent foreign sessions (7-day recency
  half-life — a collision is about now; direct hits count full, 1-hop import
  neighbors half). Advisory and fail-open, with hook-minted absolute paths
  relativized like the rank join. Exposed to every MCP-capable agent as
  `collide_check` (21 MCP tools — counts and tables regenerated by
  `forge docs render`).

### Fixed

- **The rank hazard join now matches production claims.** Hook-minted lessons and
  session summaries store raw tool-input paths (absolute), while the atlas speaks
  repo-relative POSIX — so `forge rank`'s history overlay never matched a real claim
  and hazard silently degenerated to bare centrality (found by adversarial review,
  reproduced against the live mint pipeline). `history()` now relativizes claim paths
  against the repo root; a test pins the production path shape.
- **`beliefDiff` tombstone edge cases.** A claim minted _and_ retracted inside the
  diff window was reported as "appeared" with a live confidence — a retracted claim
  presented as a current belief; it now lands in `retired` (`from:null, to:null`).
  Claims already tombstoned before the window no longer surface as strengthened or
  weakened through pure decay — dead beliefs don't move.
- **`forge rank` determinism and hardening.** All orderings now use locale-independent
  codepoint comparison (`localeCompare` consults ICU tables that differ across
  machines, contradicting the module's own cross-machine guarantee); `centrality()`
  counts a duplicated atlas node id once, as PageRank already did; a corrupt
  `.forge/atlas.json` degrades to the `built:false` hint instead of crashing the CLI
  and hanging the `rank_code` MCP call; a negative `--top` clamps instead of slicing
  in from the end of the list.
- **Temporal CLI guards.** `forge ledger diff` refuses a `<since>` after `<until>`
  (previously printed silently inverted classes), and `ledger at`/`diff` reject
  impossible calendar dates (`2026-02-31`) instead of letting `Date.parse` roll them
  into a day nobody asked about.

## [0.29.0] - 2026-08-07

### Added

- **`forge docs render` — the docs that can write themselves, do.** `docs check` could
  only detect drift; every fix was still a human hand-editing tables across five files.
  The derivable doc surfaces are now generated from the same registries the check reads,
  into marker-managed blocks (the `reports/benchmarks.md` pattern): the README command
  table and the GUIDE group map from `COMMANDS`/`GROUPS`, the MCP tool table from the
  `TOOLS` registry, every literal "N MCP tools" count phrase across all six files it
  lives in, one shared mermaid theme derived from `brand.json` (change the brand,
  re-render, every diagram in every tracked markdown file re-themes), and a repo map in
  `ARCHITECTURE.md` drawn from the live import graph. `docs check` gains a `render`
  reconciler: a stale registry-derived block is an error whose message is the fix
  (`forge docs render`); tree-derived output (repo map, diagram theme) warns without
  failing unrelated PRs.

## [0.28.0] - 2026-08-07

### Added

- **`forge rank` — load-bearing code, measured.** Weighted PageRank centrality over the
  atlas graph (same edge priors as the blast-radius search), Tarjan SCC circular-import
  clusters over the directed import graph, and Hopcroft–Tarjan articulation points
  (chokepoint files whose removal splits the repo) — joined with each file's
  past-incident history from the evidence ledger: `hazard = centrality × (1 + history)`,
  where history is the val()-weighted sum of lesson and session claims naming the file.
  Structurally central code that has already bitten the team outranks equally central
  code that hasn't. Deterministic end to end (sorted-order power iteration, no
  `Math.random`), fail-open without a ledger, and exposed to every MCP-capable agent as
  the `rank_code` tool (20 MCP tools total).

- **Time-travel for team memory.** The ledger is append-only and every record carries
  its day, so past beliefs are recomputable — now they are queryable: `forge ledger at
<date>` rebuilds any past day's state with `val` scored by that day's evidence and
  clock, and `forge ledger diff <since> [<until>]` classifies what changed between two
  days (appeared / retired / strengthened / weakened, with an epsilon floor). Pure
  functions in the ledger core (`stateAt` is a lattice morphism — it commutes with the
  CRDT merge, property-tested), no new storage, no clock reads.
- **Merkle state root.** `stateRoot()` hashes the whole verified ledger state into one
  permutation-invariant root (leaf per claim over its logs in canonical order, shard
  hashes over the store's 2-hex-char prefixes — so divergence is localized, not just
  detected). Surfaced as `forge ledger root` and used by `ledger sync --dir` as an
  O(state-read) already-in-sync fast path — the ref transport's tree-SHA equality
  already was this check; now the dir transport has one too.

### Changed

- **`impact()` dequeues in O(1).** The label-correcting blast-radius search in
  `src/atlas.js` drained its frontier with `queue.shift()` — O(n) per dequeue on V8
  arrays, quadratic on large frontiers — and rescanned the start set with a linear
  `includes` inside the inner loop. The queue now drains through an index pointer and
  the start set is a `Set`; processing order, and therefore every reported confidence,
  is unchanged. A new test pins the max-product diamond semantics any future rewrite
  must preserve.
- **Lesson glob compilation is memoized.** `matchScore` runs per (lesson × file) on
  every PreToolUse hook and recompiled the same trigger-glob RegExp each time; compiled
  globs are now cached in a module-level map bounded by the distinct globs in the
  lesson set.
## [0.27.4] - 2026-08-04

### Fixed

- **CI is green again.** Every pipeline had been red since the landing page became a built
  SPA: `test/pages.test.js` still enforced the hand-authored static contract against
  `landing/index.html`, failing six assertions and taking the test matrix, the quality
  gate, and both install-smoke jobs down with it. The landing shell now carries inline
  critical CSS with the `brand.json` colors and system font stack — so it paints branded
  before the jsDelivr chunks arrive instead of flashing white — plus the missing
  `apple-touch-icon` and a `theme-color` that matches the palette. The type/space scale
  assertion is now scoped to the generated status page, and the landing metric and version
  assertions verify what is stated rather than requiring it; color and font-stack parity
  stay enforced across both surfaces. A new test pins integrity of the jsDelivr asset
  references, which nothing had been checking — `static.yml` never deploys
  `landing/assets/`, so a stale pin 404s the whole site on a green build.

## [0.27.3] - 2026-07-21

### Changed

- **The Mintlify docs site is now English-only.** The five hand-maintained translated
  locale trees (`ar`, `hi`, `cn`, `zh-CN`, `zh-Hans`) were removed — keeping parallel prose
  in sync by hand was the main source of documentation drift. `mintlify/docs.json` now
  declares a single `en` language. To bring translations back, enable Mintlify's built-in
  AI auto-localization instead of hand-maintaining parallel `.mdx` trees; the setup steps
  are documented in `mintlify/README.md`. The English-scoped `checkMintlify` drift guard is
  unaffected.

## [0.27.2] - 2026-07-21

### Changed

- **Synced the docs with the code and added a Mintlify drift guard.** `docs check` now has
  a `checkMintlify` reconciler that reconciles the hand-maintained Mintlify site
  (`mintlify/`) against the code the same way it already does README/GUIDE — every command
  must be documented on the English site as `forge <name>`, and any env var the site names
  must be one the code reads (no phantom vars). The site had drifted (it was outside the
  reconciler) and is now brought current: the `FORGE_LEDGER_ONLY` default flip, the
  `problem-solver` skill, the `forge dash` write guard, the `Labs (experimental)` command
  group, and version-neutral wording (was "new in v0.19"). Top-level docs updated too —
  `ROADMAP.md` (legacy-store retirement now shipped), a stale `forge cortex` sample in
  `docs/GUIDE.md`, and the `ARCHITECTURE.md` tool map (adds `problem-solver`/`catchup`).
  `mintlify/docs.json` locale code `zh` aligned with its `zh-CN/` directory.

## [0.27.1] - 2026-07-21

### Security

- **The `forge dash` write routes are now guarded against CSRF and DNS-rebinding.** The two
  human-driven writes (`POST /api/ratify`, `POST /api/retract`) on the unauthenticated
  localhost dashboard now refuse (`403`) any request whose `Host` header isn't the loopback
  interface (a domain rebound to 127.0.0.1) or whose browser `Origin` isn't the loopback
  origin (a cross-site POST). Native clients that send no `Origin` still work; a deliberate
  non-loopback `--host` bind opts out. Covered by new regression tests.

## [0.27.0] - 2026-07-20

### Changed

- **The PCM ledger is now the DEFAULT memory store — the legacy-store migration is
  finished (M2).** `FORGE_LEDGER_ONLY` defaults on: `.forge/lessons/*.md` and recall/brain
  fact files are no longer written, and every read (cortex injection/summary, routing,
  `recall`/`brain`, the pre-edit advisory, doctor) materializes from the ledger. The ledger
  has been the convergent dual-write store since P1, so existing memory is already there;
  `forge ledger import` back-fills any pre-ledger history. `FORGE_LEDGER_ONLY=0` is a
  one-release escape hatch that restores the legacy file store. The legacy-store test
  suites are pinned to the escape hatch; a new end-to-end test exercises the full
  create→confirm→promote learning loop under the default.

### Fixed

- **Closed the ledger-only read/write gaps the default flip exposed (M2).** `brain.remember`
  (and the `forge_remember` MCP tool) now shadow the fact into the ledger, so a fact is no
  longer lost when no file is written; `cortex_features.featuresForEdit` and the distill
  loop's lesson lookup now read the merged ledger view instead of the legacy file store.

## [0.26.2] - 2026-07-20

### Fixed

- **`reconcileFacts` no longer risks wiping memory under `FORGE_LEDGER_ONLY` (M2).** The
  reconcile heuristic tombstones any author-owned fact claim with no backing file; under
  ledger-only there are no fact files, so it would have tombstoned every fact. It is now a
  guarded no-op when ledger-only is active (the ledger IS the store then — there is nothing
  to reconcile against). Covered by a new no-data-loss regression test.

## [0.26.1] - 2026-07-20

### Changed

- **Split the `run()` god-function in `src/cli.js` into a dispatch table (H3).** The former
  ~2,420-line `run()` (a flat 44-branch `if (cmd === …)` chain) is now a ~44-line dispatcher
  that looks the command up in a `HANDLERS` map; each command is an independently navigable,
  independently mergeable module-scope `async` handler. Behavior is byte-identical — the same
  argv in, the same stdout/stderr/exit-code out (the full spawn-based suite is unchanged and
  green) — the pre-dispatch middleware (`--help` interception, first-run hint, `cortex-mcp`),
  the unknown-command fallback, `process.exitCode` error model, and the main-module import
  guard are all preserved.

## [0.26.0] - 2026-07-20

### Added

- **`problem-solver` skill** (`global/tools/problem-solver/`) — a universal,
  framework-driven problem-solving cycle (Clarify → Classify → Diagnose → Generate →
  Decide → Act & Sustain) bundled through the plugin's `skills` directory. Ships a
  frameworks reference (5 Whys, Fishbone, First Principles, TRIZ, Cynefin, DMAIC/PDCA/8D/
  A3, Design Thinking, Nine Windows, weighted decision matrix, pre-mortem), a disciplines
  reference, and a fill-in canvas.

### Fixed

- **Broke a static ESM import cycle in the memory layer.** `lessons_store.js`,
  `cortex_distill.js`, and `adjudicate.js` now import `hasSecret` directly from its
  source of truth (`secrets.js`) instead of a re-export in `recall.js`, eliminating the
  `recall → ledger_read → lessons_store → recall` cycle (a top-level-eval TDZ hazard).
- **Importing the package as a library no longer executes the CLI.** The package root
  (`exports["."] → src/cli.js`) now guards its top-level `run()` behind a main-module
  check (symlink-resolving, so the global `forge` bin still runs), and exports `run`.
  `package.json` `sideEffects` now names the CLI entry accurately instead of `false`.
- **Hermetic tests.** `test/init.test.js` no longer merges hook guards into the
  developer's real `~/.claude/settings.json`; it pins `settingsPath` under a temp dir.
- **The unimplemented-command stub now exits non-zero**, so scripts and CI no longer
  read a "not wired yet" command as success.
- Replaced literal NUL bytes with `\0` escapes in the `reuse.js`/`diagnose.js`
  content-hash separators (byte-identical runtime output; the source is now clean text).

### Changed

- **The release pipeline is now closed-loop.** `release.yml` gains a per-ref
  `concurrency` group, makes npm publish and GitHub Release creation idempotent (so a
  wedged release can simply be re-run), and adds a final verification step that FAILS the
  job when a tag did not produce both a GitHub Release and (when publishing is enabled) an
  npm version — the silent wedge that orphaned tags v0.22.2/v0.23.2/v0.24.0 now surfaces
  as a red, notified failure. See `docs/RELEASING.md` for the orphan-tag note.
- **Consolidated duplicated helpers into `src/util.js`.** One read-only, trimmed `git()`
  replaces four byte-identical copies (session/handoff/update/docs_check); a shared
  `readJsonSafe()` replaces the ledger store's local copy. Deliberately-divergent git
  helpers (verify.js's arg order + `FORGE_DEBUG` logging; the un-trimmed docs-sync
  variants) are documented rather than force-merged.
- Removed the dead `plugin` entry from `package.json` `files`, the vestigial
  `.gitlab-ci.yml`, and the dangling `@AGENTS.md` import in `CLAUDE.md`; fixed the
  off-palette Codex plugin `brandColor`.
- **Broke a layering cycle in `repo_config.js`.** `applyPrimaryTool` no longer reaches
  back into the sync compiler via a dynamic `import("./sync.js")`; the sync runner is now
  injected by the caller (`cli.js`), keeping the config leaf acyclic.
- `ledger_store.js`'s `git cat-file -e` ref resolver now passes `--` before the ref
  (defense in depth against a ref that begins with `-`).
- **Refreshed `ARCHITECTURE.md`** for the v0.20–v0.24 modules that were missing from the
  reference: `commit_gate` (`forge precommit`), `consensus` (`forge verify --deep`),
  `knowledge_router`, `deja`, and `docs_impact` (`forge docs impact`).

## [0.25.0] - 2026-07-20

### Changed

- **Landing + status pages: token-driven fluid type scale and spacing scale.**
  `src/brand.js` now computes a fluid `clamp()` type scale (`--fs-n2`…`--fs-7`) and a
  4px-base spacing scale (`--sp-1`…`--sp-24`) from a formula, the same way it already
  derived the color palette from `brand.json`. `landing/index.html` and the generated
  status page (`scripts/build-pages.mjs`) now consume these tokens for every
  font-size/margin/padding/gap instead of hand-picked pixel values; `test/pages.test.js`
  enforces that both surfaces stay in lockstep with the formula. `forge uicheck design`
  now reports the landing page's spacing values 100% on-grid (previously 96% on an
  inconsistent 2px base).

## [0.24.0] - 2026-07-20

### Added

- **`forge docs impact` — a reusable documentation-impact graph.** Where `docs check`
  reconciles a fixed list of registries and `docs sync` scans a diff for raw identifiers,
  `docs impact` answers the general question the project kept forgetting: _"I changed X —
  which documented surfaces mention X and are now potentially stale?"_ It works in three
  data-driven stages: (1) a pluggable extractor registry derives the **typed** entities
  the project documents (command names, CLI flags, `FORGE_*` env vars, MCP tool names,
  exported symbols, brand tokens, the version, `package.json` fields) from their canonical
  sources — reusing `docs_check`'s `envVarsRead`/`srcFiles` and the `COMMANDS`/`TOOLS`
  registries; (2) a word-boundary- and code-fence-aware scan of every doc surface (all
  tracked `*.md`, `CITATION.cff`, the plugin manifests, the landing page, `package.json`)
  builds an inverted index entity → `file:line`; (3) an impact query maps the entities a
  git diff changed to every doc location that references them, ranked by confidence.
  Advisory by default (`--strict` exits non-zero for CI); `--since <ref>`, `--staged`,
  `--min-confidence <n>`, and `--json` flags; `docs check` prints a one-line advisory
  pointing here when the working tree touched a documented entity. New `src/docs_impact.js`.

## [0.23.2] - 2026-07-20

### Fixed

- **Windows path portability (Git Bash CI).** Several subsystems compared or emitted paths
  with the OS-native separator or as raw filesystem paths, which broke on Windows where
  `path.relative`/`join` yield `\` and drive letters look like URL schemes:
  - `atlas` and `scope` now normalize every repo-relative path to POSIX (`/`) before using
    it as a graph node id, cache key, or comparison target, so impact/decompose/graph
    results match on Windows (a no-op on Linux/macOS). A shared `toPosix` helper lives in
    `src/util.js`.
  - `uicheck` visual target resolution no longer mistakes a Windows drive-letter path
    (`C:\…`) for an unsupported URL scheme, so local files render and the playwright-absent
    path still degrades to a clean skip.
  - `init` writes hook/statusline commands into `settings.json` in POSIX form. `bash`
    (Git Bash) treats `\` as an escape, so a native Windows path would corrupt the command;
    ownership/dedup matching normalizes separators too, keeping merges idempotent.
  - The `secret-redact` guard imports `src/secrets.js` via a `file://` URL instead of a raw
    path, so the Node redactor no longer degrades to a silent no-op on Windows.
  - `imagine`'s sandboxed dry-run attributes per-file pass/fail by comparing paths in POSIX
    form, and `build-pages` tolerates CRLF when parsing the changelog for the status page.

## [0.23.1] - 2026-07-19

### Fixed

- **`forge imagine --dry-run` per-file attribution on macOS.** `dryRun()` matched node
  `--test`'s realpath'd `location:` diagnostics against a raw `mkdtemp` worktree path; on
  platforms where `tmpdir()` is itself a symlink (macOS: `/var`→`/private/var`,
  `/tmp`→`/private/tmp`) the two never matched, so the pass/fail-per-file breakdown was
  silently dropped. The worktree root is now canonicalized with `realpathSync` before
  comparison (a no-op on Linux). The CI smoke matrix now runs the full unit suite on
  `macos-latest`, which surfaced this.

## [0.23.0] - 2026-07-19

### Security

- **PostToolUse redaction now honors the structured-output contract (CR-01).** Built-in
  tools (Bash, Read, Grep, …) return structured objects, and Claude Code ignores an
  `updatedToolOutput` whose shape doesn't match the original — the previous redactor
  stringified objects, so its replacement was silently discarded and the unredacted
  output stayed visible. Redaction is now recursive and type-preserving: strings are
  redacted in place, arrays/objects keep their exact keys and structure, non-string
  leaves pass through untouched, and an unchanged response emits no rewrite. Tests now
  cover Bash-shaped, Grep-shaped, and nested structured responses.
- **Strict mode is honest and actually propagates (CR-02).** The shell wrapper no longer
  swallows the redactor's exit status with an unconditional `exit 0` — a strict-mode
  (`FORGE_GUARD_STRICT=1`) degradation now reaches Claude as exit 2. Documentation and
  comments no longer claim strict mode "blocks": PostToolUse fires after the tool ran, so
  exit 2 is surfaced stderr feedback, not enforcement — blocking belongs to the
  PreToolUse guard. A wrapper-level regression test drives the real `secret-redact.sh`.
- **Guard blocks shell writes to protected paths (HI-06).** The PreToolUse guard now blocks
  writes/mutations to protected paths (`.env`, keys, `secrets/`, `.ssh/`) via redirections and
  truncations (`> .env`, `: > .env`), `tee`, `sed -i`, `cp`/`mv`/`install`, and `dd of=`, not
  just reads. Interpreter-driven writes (`python -c`, `node -e`) remain out of scope and are
  documented as such — this is defence in depth, not a sandbox.
- **Hardened git secret-reader detection (HI-07).** Reader detection now sees through wrappers
  and global options (`env`/`command`/`VAR=val` prefixes, `/usr/bin/git`, `-C`/`--no-pager`/`-c`/
  `--git-dir`/`--work-tree`) and covers `git blame`/`show-index`/`bundle`.
- **Broader hook tool coverage (HI-08).** The protect-paths PreToolUse matcher now includes
  `NotebookEdit`, and the secret-redact PostToolUse matcher includes `WebFetch`, `NotebookEdit`,
  and MCP tools (`mcp__.*`); the settings template and plugin manifest stay in sync.

### Fixed

- **`forge verify` runs every detected suite (HI-01).** A polyglot repo where a passing Node
  suite hid a failing or unexecuted pytest suite no longer reports PASS — every detected
  executable suite runs, and a non-executable or missing one makes the overall result
  INCOMPLETE. Per-suite `executed`/`notExecuted` detail is recorded.
- **Verification is bound to the final code state (HI-02).** Provenance records a `codeState`
  fingerprint (git HEAD + a hash of working/staged/untracked changes); the completion gate only
  counts a `forge verify` PASS as evidence when that fingerprint still matches at Stop, so code
  edited _after_ verification no longer passes on a stale stamp.
- **Completion gate detects edits to pre-dirty files (HI-03).** The session baseline stores a
  content fingerprint per already-dirty file, so further edits to it during the session are seen
  instead of hidden by its start-of-session dirty state.
- **A changed test file is no longer proof (HI-04).** A deleted or empty test file no longer
  satisfies the code-change evidence requirement; the test leg needs a substantive (existing,
  non-empty) test file or a code-state-bound verify PASS.
- **Honest spawn and metrics classification (ME-01, ME-02).** Spawn failures (missing binary,
  permission/exec-format errors, signal kills, timeout) are reported INCOMPLETE rather than a
  false test FAIL — only a real non-zero exit counts as FAIL; deep-verify metrics no longer
  count NOT_CONFIGURED/INCOMPLETE runs as a pass. Provenance records `gitAvailable` so a failure
  to detect changed files is never reported as a clean tree (ME-04).
- **Ownership-safe settings uninstall (HI-05).** The settings merge records an `_forgeOwned`
  manifest of exactly what it added (permissions genuinely absent before, hook guard-identities,
  statusLine, `$schema`); `forge init --remove-settings` reverses only those, never a user-owned
  entry that predates Forge. Ownership is path-aware, so a user's custom hook that merely shares
  a basename with a Forge hook is never claimed or removed; a legacy scan seeds the manifest for
  pre-manifest installs.
- **Init aborts on profile-persistence failure (HI-09).** When `forge init --profile` can't
  persist because `.forge/forge.config.json` is corrupt, init now aborts before sync,
  `.gitattributes`, and the settings merge — zero side effects — instead of continuing and
  reporting the error afterward.
- **Safer installer transactions (HI-10).** `install.sh` backs up a user-owned symlink at a
  destination instead of silently replacing it, and stops (`Uninstall INCOMPLETE`, non-zero)
  rather than removing assets that settings hooks still reference when settings cleanup fails.
- **Verification surfaces monorepo suites (ME-03).** `detectStack()` now reports `workspaces`
  (declared workspace globs) and `packageRoots` (nested package roots found via a bounded,
  capped scan), so a root test command can no longer silently claim to cover a whole
  npm/pnpm/Turborepo/Maven/Gradle/Python monorepo.
- **Evidence resolution strength gates confidence (ME-05).** `ci:`/`human:`/`file:` refs are
  format- and existence-checked, and unresolved pointers like `test:<id>` or a non-existent
  `file:` path can no longer lift a claim's confidence into the trusted/serving band; a
  resolvable git-ref confirmation still counts exactly as before.
- **Secret-bearing ledger metadata is refused (ME-06).** Secret-shaped evidence refs, authors,
  tombstone reasons, and provenance metadata are refused before they can be written to the
  ledger — the same detector already applied to claim content — and quarantined records are
  stored redacted.
- **Trusted quarantine identity (ME-07).** Quarantine keys rejected records by a trusted content
  hash instead of the record's own (attacker-controllable) hash, so distinct forgeries sharing a
  fake hash are both retained and malformed lines with no hash are captured instead of dropped.
- **Per-target MCP ownership and atomic add/remove (ME-08, ME-10).** Adoption is tracked per
  `{server, target}`, so adopting a same-name server for one tool never authorizes overwriting
  another tool's entry (legacy `adopted: [name]` still honored and migrated); `integrations add`
  records nothing on a partial emit and `remove` keeps the entry (reporting an incomplete
  transaction) if any target cleanup fails, so config and disk never drift silently.
- **Divergent registry-name MCP entries preserved (ME-09).** A user's own MCP server sharing a
  built-in name (e.g. `forge-cortex`) is no longer overwritten without explicit `--adopt`.
- **Validated MCP names and safe serialization (ME-11).** Managed server names must match
  `^[a-z0-9][a-z0-9_-]{0,63}$`, `foo`/`forge-foo` Continue-file collisions are rejected before
  any write, and command strings are quoted safely into YAML and TOML.
- **Non-object JSON is treated as corrupt (ME-12).** Repo config and global settings now reject
  valid-but-non-object JSON (`null`, `[]`, `"x"`, `42`) as corrupt instead of silently
  overwriting it, preserving the original bytes.
- **Crash-safe config writes (ME-13).** `forge.config.json` writes take a timestamped backup and
  go through a temp file + atomic rename.
- **Complete tool list (ME-14).** `roo` is now a selectable primary tool, and
  aider/continue/windsurf/roo are auto-detected from their on-disk markers, reconciling
  `forge tools` with the MCP emit targets.
- **Functional doctor health probes (ME-15, ME-16, ME-17, ME-18).** `forge doctor` validates the
  actual Forge hook wiring against the template (not just the `_forge` marker), verifies
  `~/.forge` is a symlink/dir whose required guard assets resolve (catching plain-file shadows
  and dangling links), runs a real redactor self-test instead of trusting Node's presence, and
  records a partial `--fix` sync (nested `action:"error"` rows) as a failed repair.
- **Explicit PARTIAL sync status (ME-19).** `forge sync` returns and reports an aggregate status;
  if any target fails mid-run the result is `PARTIAL` and `sync`/`init` say so and exit non-zero
  instead of implying every tool is configured.
- **Fail-safe legacy rules (ME-20).** A corrupt legacy `.forge/rules.json` no longer aborts
  `forge sync` — it warns once, falls back to default rules, and leaves the file's bytes intact.
- **Exact gitattributes rule detection (ME-21).** The ledger union-merge rule is detected by its
  exact active line, so a comment mentioning `.forge/ledger/` no longer suppresses the real rule.

### Changed

- **Disclose the global settings merge before it happens (ME-22).** `forge init` now prints the
  global `~/.claude/settings.json` merge disclosure before the merge mutates the file, not after.

- **Hooks install in exec form (ME-23).** Hooks and the statusline now use Claude Code's exec
  form (`"command": "bash", "args": [...]`) instead of a shell string, so a guard path containing
  spaces works with no quoting — removing the shell-quoting hazard the earlier RA-12 fix worked
  around. Upgrades are seamless: an existing install written in the old shell-string form (or the
  `${CLAUDE_PLUGIN_ROOT}` plugin spelling) is deduped by guard identity and healed in place to
  exec form on the next merge, and ownership tracking / uninstall are form-agnostic — so a
  re-install never duplicates a hook and uninstall still reverses exactly Forge's own additions.

- **Honest positioning (ME-24).** README no longer claims "one brain for every AI coding
  agent", "enforced guardrails", or that every task passes a deterministic gate: automatic
  hooks are Claude Code-specific (advisory by default, enforcement opt-in via
  `FORGE_ENFORCE=1`), other tools receive shared instructions and MCP tools, and
  guardrails are described as defence in depth, not a security sandbox.

## [0.22.1] - 2026-07-18

### Changed

- **Only real profiles (RA-14).** `forge init --profile` now accepts `minimal` and
  `standard` only — the former `web-app`/`backend-service`/`library`/`regulated` names
  were always aliases of the full pack (sync only ever branched on `minimal`) and are now
  deprecated aliases of `standard`: accepted with a deprecation warning, stored as
  `standard`, and a legacy name already stored in an existing config still syncs as
  standard (with a one-time warning). New exported `validateProfile()` maps legacy names
  before any side effect.
- **Honest wording (RA-22, RA-23, RA-24).** package.json's description now says what
  ships — shared memory, impact analysis, and guardrail hooks emitted as native config —
  instead of "the cognitive substrate every frozen model is missing". README's loop intro
  now states that the automatic pre-action check is Claude Code hooks (advisory by
  default, enforcement opt-in via `FORGE_ENFORCE=1`) while other tools receive
  instructions and MCP tools to invoke; the comparison table now claims what the ledger
  does today — evidence must name a known oracle and a typed, format-checked reference at
  append time — rather than implying stored evidence is re-verified on load.

### Security

- **Git read-command bypasses closed (RA-05).** The `protect-paths` guard now classifies
  `git diff`, `git stash`, `git cat-file`, `git archive`, and `git grep` as content
  readers, closing the secret-file read path via git plumbing (`git diff -- .env`,
  `git cat-file -p HEAD:.env`, `git archive HEAD .env`). The settings template moves
  `Bash(git stash:*)` from allow to ask: `git stash show -p` can dump stashed secret
  content with no path token for the guard to match, so the permission prompt is the
  only defense there.
- **Secret redactor no longer fails silently (RA-06).** Any redaction failure prints a
  visible `secret redaction DEGRADED` warning to stderr, and new `FORGE_GUARD_STRICT=1`
  escalates degraded redaction to a blocking exit instead of passing unredacted output
  through.

### Fixed

- **`forge verify --deep` can no longer pass when nothing ran (RA-01).** Deep `ok` now
  requires the core tests status to be PASS in addition to the lens consensus; the
  result, provenance, and metrics carry an additive four-state `status`
  (PASS/FAIL/INCOMPLETE/NOT_CONFIGURED), and a repo with no configured verifier exits 1
  with `NOT VERIFIED` instead of printing PASS.
- **`forge verify` executes the detected runner (RA-08).** pnpm/yarn/bun repos spawn
  their own package manager instead of a hardcoded `npm test`; pytest runs directly;
  non-executable detections (go/cargo/mvn/gradle/dotnet/rspec/phpunit) or a missing
  binary report an honest INCOMPLETE naming the real command. `detectStack()` gains a
  structured `testRunners` field (`{bin, args, label}`) alongside the unchanged
  `testCommands` strings; npx-based runners are report-only and never executed.
- **CLI verify output distinguishes all four states (RA-09).** `BLOCKED` is reserved for
  a runner that actually failed; anything that never completed prints `NOT VERIFIED`
  (still exit 1) instead of the misleading "tests failing".
- **Ledger log lines are hash-verified at read time (RA-02).** `readLog()` recomputes
  every record's content hash and drops forged/corrupt lines (evidence lines must also
  be valid outcomes), so a hand-edited log line can no longer move `val()`. Imports and
  merges no longer bypass validation: imported evidence goes through the full append
  gate (oracle/ref checks including `git:` resolution against the destination repo), and
  rejected records are quarantined as sealed audit lines under `quarantine/<claimId>.log`
  with a `quarantined` count surfaced by `forge ledger merge`. `validOutcome()` rejects
  typed-but-empty refs (e.g. `git:`), matching append-time validation.
- **Stale ambient atlas is no longer authoritative (RA-07).** When the atlas is stale and
  a hook can't rebuild it, impact, impacted files, and predicted tests are dropped rather
  than silently computed from stale data; renderers say "impact unavailable" without a
  contradicting test list, and `FORGE_ENFORCE=1` never hard-blocks on a stale blast
  radius.
- **Completion gate enforces real obligations (RA-10).** Code changes now owe test
  evidence — a test file moved with the change or a fresh passing `forge verify` run — in
  addition to docs/state; a handoff alone no longer satisfies the gate for code
  (config-only changes keep the lighter docs-or-handoff bar). Kill switch, block-once,
  and fail-open behavior are unchanged.
- **Doctor honesty (RA-19, RA-20).** A missing atlas reports subsystem health
  `UNAVAILABLE` (new neutral `na` status) instead of `ACTIVE`, and `doctor --fix`
  records a repair that returns an error object (e.g. `mergeSettings` refusing a corrupt
  file) as failed with the reason instead of successful.
- **Settings failures propagate (RA-04).** `forge init` fails (exit 1, stderr) when the
  settings merge is refused or errors, and `install.sh` reports `Install INCOMPLETE` and
  exits 1 instead of printing `Done.` when hooks weren't wired.
- **Hook paths are shell-quoted (RA-12).** Hook and statusline commands merged into
  `~/.claude/settings.json` single-quote the package path, so installs under a path
  containing spaces work; old unquoted entries dedupe against and are upgraded to the
  quoted form on re-merge.
- **Invalid profile aborts before side effects (RA-13).** An invalid
  `forge init --profile` value no longer leaves a partial repo scaffold, `.forge/` write,
  or settings merge behind.
- **Reversible settings uninstall (RA-11, RA-17, RA-18).** New
  `forge init --remove-settings` (also run by `install.sh --uninstall`) reverses the
  settings merge — template-shaped hooks/permissions/statusline and the `_forge` marker
  are removed with a backup, user entries untouched. The installer header now tells the
  truth about the global, reversible merge, announces it before merging, and gains
  `--no-settings` to skip it.
- **MCP emitters are no longer destructive (RA-03).** Installed integrations are recorded
  in `.forge/forge.config.json` (`mcp.integrations`), and `forge sync` and
  `forge integrations add` both emit the same full managed set — the sync/add/sync
  oscillation that deleted each other's servers is gone.
- **MCP configs respect ownership (RA-21).** Continue gets one forge-marked YAML per
  managed server (the legacy combined file is migrated away only when provably forge's),
  Codex servers live in `# forge:managed:<name>` blocks refreshed by byte-compare, and a
  same-name JSON entry the user configured is never overwritten — it is reported with an
  `--adopt` hint instead. New `forge integrations remove <name>` reverses an add,
  deleting only forge-owned entries, blocks, and files; running it twice is a no-op.
- **Stop-hook auto-sync detects body drift (RA-16).** Auto-sync now byte-compares
  `AGENTS.md` against the exact content sync would write instead of trusting the embedded
  marker hash, so a hand-edited body with an intact marker is repaired.
- **Repo config consolidated; malformed JSON fails loudly (RA-15).** `src/repo_config.js`
  is now the single per-repo config module: `readForgeConfig`/`writeForgeConfig` operate
  on the unified `.forge/forge.config.json` (unknown keys round-trip through writes),
  migration-read the legacy `.forge/config.json` (`primaryTool`/`tools`; the unified file
  wins on key conflicts, the legacy file is left in place), and never silently discard
  corrupt JSON — reads warn once per process on stderr and report the corrupt path, and
  writers (`forge init --profile`, `forge tools <name>`) refuse to overwrite an
  unparseable config instead of replacing it with defaults. `forge sync` still fail-opens
  to default rules on a corrupt config but surfaces a warning in its report.

## [0.22.0] - 2026-07-17

### Fixed (audit remediation)

- **Onboarding & state safety.** `forge init` no longer silently replaces a
  present-but-unparseable `~/.claude/settings.json` (it refuses and preserves the
  original), backs the file up before changing it, and writes atomically
  (temp + rename). Hook/statusline commands now resolve to the installed package
  (`~/.forge/…` → `<pkg>/global/…`) so npm-global installs don't reference an
  unmaterialized `~/.forge`. Personal recall moved to the XDG state dir instead of
  the source tree; `install.sh` separates read-only assets from mutable state,
  migrates any `global/recall/facts`, and no longer routes path ops through `eval`.
- **Security defaults.** Removed broad default Bash read allows
  (`cat`/`head`/`tail`/`rg`/`git show`/`git log`) so secret-file reads prompt
  instead of auto-approving, and moved dependency installs (`npm ci`/`npm install`/…)
  to `ask`. `protect-paths` now blocks reading a protected path via Bash
  (e.g. `cat .env`, `git show HEAD:.env`). Secret redaction is reimplemented in Node
  (`secret-redact.mjs`) with no `jq` dependency and prints a visible DEGRADED warning
  rather than silently no-op'ing; `forge doctor` treats missing `node` as a failure.
- **Managed-file integrity.** `writeIfChanged` and `forge doctor` now compare the full
  file body against the canonical source instead of trusting the embedded `forge:sync`
  marker, so a hand-edited managed file (`AGENTS.md`, etc.) with an intact marker is
  detected and restored on `forge sync` (P0-08).
- **Third-party MCP is opt-in.** `context7` is no longer installed by default; `forge
init` wires only forge's own server. New `forge integrations` command adds an optional
  server (e.g. `context7`) after showing its package, network behaviour, and the files it
  touches, writing only with `--yes` (P0-06). MCP emitters now refresh a drifted
  forge-owned entry instead of leaving a stale one (user servers untouched).
- **Core correctness.** Atlas staleness is inventory-aware (a new/removed file now
  invalidates the graph), and `forge impact`/`substrate` report "impact unavailable" on a
  stale/missing atlas instead of presenting 0 impacted files as trustworthy (P0-07).
  `forge verify` returns `PASS | FAIL | INCOMPLETE | NOT_CONFIGURED` (never "pass" when no
  verifier ran), drives real test commands off the stack detector, and includes untracked
  files in provenance (P0-09). Ledger evidence refs are validated — a typed `git:<sha>`
  ref must resolve before it can affect confidence (P0-10).
- **Effective-date pricing.** Model prices support scheduled `{effectiveFrom,
effectiveUntil}` windows resolved by `priceOf(model, date)`; Sonnet 5 now carries its
  $2/$10 introductory rate (through 2026-08-31) and the $3/$15 successor, and `forge route`
  shows the current effective price (P0-12).
- **Release integrity.** A reusable `quality-gate` workflow (tests, Biome, typecheck,
  ShellCheck, zero-dep assertion, version-drift, docs check, `npm pack`) is now required by
  CI, the version bump, and the release — a tag/publish can no longer proceed on `npm test`
  alone while other gates fail (P0-11).
- **Honest claims & wording.** Dropped scanner "ok to install" certification language
  (S-01); renamed `P(defect)`→`defectRiskScore` and `residual`→`remainingUncheckedWeight`
  in output; reframed the preflight score as a heuristic; qualified "proof-carrying
  memory" as evidence-referenced and "zero-config" as guided/low-configuration across the
  docs; added a beta status block and per-benchmark sample sizes.

### Added / changed (product)

- **Policy profiles & repo config.** `forge init --profile minimal|standard|web-app|
backend-service|library|regulated` writes `.forge/forge.config.json`; the `minimal`
  profile emits only the five core-safety rules instead of the full engineering pack
  (P1-02). `forge.config.json` gives explicit override semantics — `profile`,
  `disableSections` (drop by id/title), and `rules` (append) with deterministic order
  (P1-03).
- **Change-obligation guidance.** The completion gate now spells out change-type
  obligations (code → docs + a test, config → config docs; test-only owes nothing) so it
  points at the right artifact instead of accepting any doc/state touch as done (P1-05).
- **Subsystem health.** `forge doctor` reports each key subsystem (secret-redaction,
  guards, atlas, managed-config, pricing) in a standard `ACTIVE|DEGRADED|UNAVAILABLE|
FAILED` vocabulary so a degraded control stays visible (P1-06).
- **Help grouping.** Experimental commands are grouped under "Labs (experimental)" in
  `forge --help`, separating the core reliability loop from experiments (P1-01).
- **UI rule.** Replaced the "make chain-of-thought visible" AI-UX rule with safe-rationale
  guidance (assumptions, tool actions, sources, verification evidence — no hidden reasoning
  traces) (P1-04).

## [0.21.1] - 2026-07-17

### Fixed

- **`forge deja` could never fire.** `DEJA_FLOOR` was 0.55, above the ~0.42 ceiling
  `retrieve()` can produce for a repo-scoped `summary` claim (the σ term is < 0.73 and the
  0.6 repo scope-weight caps it), so the anti-repetition advisory was a permanent silent
  no-op. Recalibrated to 0.39 — inside the real band (unrelated ≈0.34, identical ≈0.42) —
  with an end-to-end test that drives `recordSessionSummary` → `dejaAdvisory` so the floor
  can't drift out of range again.
- **`forge harden` crashed in a linked worktree/submodule.** `.git` is a _file_ there, not
  a directory, so `mkdirSync('.git/hooks')` threw `ENOTDIR` and aborted the whole command.
  The hooks dir is now resolved via `git rev-parse --git-path hooks`.
- **`forge ledger sync` could silently skip a push to a new/pruned remote.** The idempotence
  check compared against a _stale local_ `refs/<cli>/ledger` left from a prior remote; a
  remote lacking the ref was reported `upToDate` without ever receiving the ledger. It now
  only trusts the short-circuit when the fetch actually found the ref on this remote.
- **`forge verify --deep` evidence base could diverge.** `added` fell back to `--cached`
  but `changedFiles` did not, so the structural lenses (impact/docsdrift) went silent on a
  base whose worktree matches HEAD while the index differs. `changedFiles` now mirrors the
  same fallback.
- **Cortex halt metrics were always "pass".** The preflight hook read `result.gate?.halted`,
  a field `substrateCheck()` never returns, so the cost dashboard's halt-rate was
  permanently zero. It now reads the real signal (`assumption.shouldAsk`).
- **`forge radar` usage misattribution.** A dep whose name is a `name.`-prefix of another
  (`lodash` vs `lodash.debounce`) could steal the other's import count via a first-match
  break in alphabetical order; names are now matched most-specific-first.
- **`forge precommit` diff-header parse.** An added content line beginning with `++ `
  rendered as `+++ ` and was misread as a file header (dropping that line, mis-attributing
  the rest); the parser now tracks hunk state so headers are only matched before the `@@`.

## [0.21.0] - 2026-07-17

### Added

- **Per-command help + word forms.** `forge <command> --help` / `-h` now works for
  every command (intercepted centrally in the dispatcher, no longer silently dropped),
  alongside the word forms `forge help [command]` and `forge version`. Help renders from
  the same `COMMANDS` table the docs check reconciles: entries may now be a plain summary
  string OR a rich `{summary, usage, flags, examples, env}` object (both coexist; the
  high-traffic commands are migrated), read through new `commandSummary`/`commandHelp`
  helpers. An unknown command now suggests the nearest match ("did you mean …?") via a
  character-bigram `suggest()` over the existing `setOverlap` similarity.
- **`forge doctor --fix` — one-command auto-repair.** Each safely fixable finding now
  carries a repair that reuses an existing idempotent function: missing
  hooks/permissions in `~/.claude/settings.json` → `mergeSettings`, a missing ledger
  union-merge rule → `ensureLedgerGitattributes`, a missing/stale `AGENTS.md` → `sync`,
  and non-executable guards → `chmod +x`. `forge doctor --fix` runs the repairs, prints a
  `repairs:` block, then re-checks; a second run is a clean no-op. Unsafe findings
  (provider keys, MCP count, pricing, gateway) stay report-only. The `node` check is now
  reconciled with `package.json` engines (`>=20`): fail below 18, warn on 18–19, ok on 20+.
- **Zero-config settings wiring + first-run hint.** `forge init --settings-only`
  runs only the idempotent, `_forge`-marker-guarded settings merge (hooks +
  permissions into `~/.claude/settings.json`) with no repo emit, and `install.sh`
  now calls it instead of printing a block to paste by hand (honoring `--dry-run`).
  When a real command runs before settings are forge-managed, one tip line to stderr
  points at `forge init` / `forge doctor --fix`; it is stateless, self-silences once
  init runs, and `FORGE_NO_HINT=1` mutes it.
- **`forge tools` — primary-tool config + auto-gitignore for secondary-tool artifacts.**
  A repo that only uses one agent no longer has to track every other tool's emitted
  files. `forge tools <name>` records the primary tool in `.forge/config.json` and writes
  a marked, reversible block into `.gitignore` (`# forge:gitignore:begin … :end`, managed
  by `src/gitignore.js`) that ignores exactly the NON-primary emit targets — computed from
  `sync()`'s own report rows, so the block always matches what Forge emits. User lines,
  the shared `AGENTS.md`, and the primary tool's own files are never touched. `forge tools`
  shows the detected/primary tool (auto-detected from which agent folder exists, mirroring
  provider detection) and what's gitignored; `forge tools --reset` clears the config and
  strips only the block. Opt-in — plain `forge sync` never writes `.gitignore`.
- **`forge dash` first-run clarity.** `dashData` now reports a `meta.empty` /
  `meta.forgeDir` signal (true when `.forge/` holds no ledger claims and no metrics
  events), and the dashboard shows a plain-language empty-state banner ("No data in
  .forge/ yet — run `forge sync`, then work a session") plus a `?` legend that
  explains what every panel means in one sentence. Display-only — the append-only
  ratify/retract writes are unchanged.
- **Web session-start install hook.** `.claude/hooks/session-start.sh` (wired into the
  repo's `SessionStart` hooks alongside the existing recall/cortex context hooks) makes
  Claude Code on the web ready to lint and test: synchronous, idempotent, gated on
  `CLAUDE_CODE_REMOTE=true` (a no-op locally), and it skips the install entirely when the
  dev toolchain is already resolvable.

## [0.20.0] - 2026-07-17

### Added

- **`forge know` — the A7 knowledge-router.** Total routing (formal-synthesis
  Theorem T6) of any fact to its storage home: exemplar k-NN over a labeled bank
  (`src/knowledge_router.js`) picks among claude-md / rule / skill / state /
  decision / ledger-fact / recall; below-confidence facts fall back to the ledger
  (provenance `fallback`) instead of being dropped. Append-only homes are written
  directly (decide log, repo-ledger fact claim, personal recall store), curated
  files get advice naming the right command, secrets are refused before dispatch,
  and `--dry-run`/`--json` route without writing. Distilled Cortex lessons that
  read like decisions or durable facts auto-route to those homes (fail-open).
- **Commit-level gate rung (`forge precommit`).** The gate lattice's middle rung
  (turn ⊂ commit ⊂ PR): `src/commit_gate.js` classifies staged files with the same
  registry-derived classifier as the Stop gate (code staged with no doc/state artifact
  → finding) and runs the built-in secret detector over staged added lines as a
  gitleaks fallback. `FORGE_COMMIT_GATE` sets the mode (`warn` default · `block` ·
  `0` kill switch); a detected secret blocks in every mode. `forge harden` now installs
  a pre-commit hook that runs gitleaks when present, then the commit gate — and never
  clobbers a user-authored hook (writes `pre-commit.forge` beside it instead).
- **Pin/downgrade via `update --to <version>`.** New `applyUpdateTo` in
  `src/update.js`: for a git checkout it fetches tags, verifies the release tag
  exists (unknown version → honest miss, never a throw), and detached-checkouts
  the tag with a note on how to return to latest; npm-global installs get the
  exact `npm i -g <pkg>@<version>` instruction instead.
- **Multi-lens verification consensus.** `forge verify --deep` (new `src/consensus.js`)
  runs a LENSES table over the diff — tests, unknown symbols, unreviewed impact
  radius, docs drift, secrets in added lines, spec-lock drift, plus an optional
  `--llm` majority-of-3 reviewer panel — and aggregates noisy-OR
  `P(defect)=1−∏(1−wᵢsᵢ)` with the same cross-family gate as the lesson miner: a
  lone structural signal (or the model reviewer alone) never blocks; a failing test
  suite or a leaked secret blocks solo. Findings extend `.forge/provenance.json`
  with per-lens evidence and the Theorem-D residual `∏(1−cⱼ)` over the lenses that
  ran, and each run appends one `stage:"verify"` metrics record.
- **`forge radar` — dependency-currency rings (I4 verified currency).** New zero-dep
  `src/radar.js` reads this repo's Node manifests, probes the registry (injectable
  `fetchImpl`; metadata + bulk advisories; 4s timeout) and classifies every dependency
  into an adopt/trial/assess/hold ring from _evidence_ — staleness (540-day half-life),
  major-version lag, severity-weighted advisories, deprecation; atlas usage is stakes,
  not risk. Deprecated or a critical advisory → `hold`; fewer than two verified evidence
  kinds → `assess` (never adopt on absence). Cached at `.forge/radar.json`
  (`FORGE_RADAR_TTL_H`, default 24h); `--offline` serves the stale cache or fails
  honestly; `--refresh` re-probes; `--json` for tooling. A network scan records I4
  evidence into the ledger (`currency:<dep>` facts, supersede semantics) plus a metrics
  line, and the pre-edit hook surfaces a cache-only advisory when a file imports a `hold`
  dependency (kill switch `FORGE_RADAR=0`).
- **Cross-machine memory sync.** `forge ledger sync` push-pulls the PCM ledger through a
  git ref (`refs/forge/ledger` via `hash-object`/`mktree`/`commit-tree` plumbing;
  non-fast-forward races re-merge and retry ≤3 — monotone by the CRDT join, so nothing is
  lost) or a shared directory (bidirectional union-merge; `FORGE_SYNC_DIR` is the default
  dir target). Target precedence: `--dir` > `--remote`/`--ref` > the repo's git remote >
  `FORGE_SYNC_DIR` > an honest "no target". `--personal` syncs the per-user ledger beside
  the recall store, making recall facts portable across machines. Fails open (offline,
  missing remote, or corrupt remote blob → an honest reason, never a throw); the git
  runner is injectable so tests drive it with local bare remotes and never touch the
  network.
- **Anti-repetition memory (`forge deja`).** A first-try success mints no Cortex lesson,
  so its trace used to be discarded when the session ended — the root of cross-session
  repetition. Now every session Stop mints one `summary` claim (an existing ledger kind)
  with a secret-redacted gist of the task and the files touched, attaching a `test.run`
  confirm outcome when the session's own tests passed (so verified work outranks a mere
  attempt). New `src/deja.js` `dejaLookup` ranks prior summaries/lessons/diagnoses via the
  same Eq. 3 retrieval as `ledger query`; `forge deja "<task>"` surfaces them, and the
  pre-action substrate shows a one-line "déjà vu" advisory when a prompt matches prior
  solved work. Kill switch `FORGE_DEJA=0`. Because summaries are ordinary ledger claims,
  `forge ledger merge` carries them between machines.
- **Dashboard v2 (`forge dash`).** The localhost lens gains four panels over the
  durable `.forge/` stores plus live refresh: Radar (dependency-currency rings read
  from the `.forge/radar.json` cache — never fetches), Trends (per-stage
  `metrics.jsonl` history bucketed by day as inline-SVG sparklines, 90-day window),
  Memory browser (ranked recall search over the ledger via `retrieve`, with
  confidence and freshness bars), and Session timeline (durable mint/tombstone events
  across sessions). New read-only endpoints `GET /api/history`, `/api/claims?q=&kind=`,
  `/api/radar`, and `/api/timeline`; the page polls every 5s, paused while the tab is
  hidden. The append-only write discipline (only `POST /api/ratify` and `/api/retract`)
  is unchanged, and corrupt or missing stores degrade to empty sections.
- **Static HTML report (`forge report`).** New zero-dep `src/report.js` emits a
  self-contained `.forge/report.html` — the offline twin of `forge dash` (no server, no
  fetch, no CDN, no JS to read it). `renderReport` is pure and reuses `dashData`, buckets
  `metrics.jsonl` into a 90-day activity sparkline (server-side inline SVG), reads the
  `.forge/radar.json` cache directly and defensively (absent → the radar section is
  omitted), and draws its palette from `rootTokensCss()` so it matches the dashboard.
  `--out <path>` overrides the default location.

## [0.19.0] - 2026-07-17

### Added

- **Color-aware CLI output.** New zero-dep `src/fmt.js`: `supportsColor` honoring the
  `FORCE_COLOR` > `NO_COLOR` > `TERM=dumb` > TTY precedence, brand-token painting
  (24-bit from `brand.json` when `COLORTERM` declares truecolor, portable 16-color
  fallback otherwise), visible-width-aligned `table`, and `bar` confidence meters —
  adopted across `ledger` (stats/blame/query), `cortex`, `route`, `doctor`, and
  `cost` output plus the `--verbose` title line. Piped output stays escape-free.

### Fixed

- **Research crosswalk reconciled with the code.** The formal-synthesis paper's
  crosswalk (rows 5/6/12/14 and the README §11 binding paragraph) cited hooks that
  no longer exist (`docs-guard.sh`, `session-context.sh`, `intent-router.sh`); the
  bindings now name the real system (`cortex.sh` → `src/gate.js` stopGate,
  `src/session.js` rehydrationBlock, `src/intent.js` exemplar k-NN), with kit-only
  names marked by a `kit:` prefix. A new `crosswalk` docs-check reconciler fails CI
  when any non-`kit:` `.js`/`.sh` binding in `crosswalk.json` names a file that does
  not exist in `src/`, `global/guards/`, or `hooks/`.

## [0.18.0] - 2026-07-16

### Changed

- **Single design-token source.** `brand.json` gained a `colors` block (full dark +
  light palettes) as the one source of the visual palette, plus `fonts` and `site`.
  `src/brand.js` exposes it via `cssVars(scheme)` + `rootTokensCss()` pure helpers;
  the generated status page (`scripts/build-pages.mjs`) now injects tokens from that
  one source (and gains light mode), and `test/pages.test.js` enforces full-palette
  parity — every dark and light hex in `brand.json` must appear on both public pages,
  so the landing page and status page can no longer fork into two palettes claiming
  to be one.
- **Landing page redesign.** Rebuilt `landing/index.html` on a Stat-Led structure:
  the real shipped hero diagram is now embedded (inlined so it resolves in local
  preview and at the deployed site root), the fake terminal chrome, placeholder
  digit/glyph icons, and faux-live pulse dot are gone, capabilities use real inline
  SVG icons in a hairline-divided layout instead of a uniform card grid, and the
  sticky-nav blur is compositor-light. Light-mode accents are darkened to meet AA
  contrast on the light paper.
- **Accessibility + design-system hygiene.** All accent/supplementary-text pairs on
  both themes are now verified ≥4.5:1 (bumped `--faint` in dark + light, and light
  `--brand`/`--ok`, at the single brand.json source). Border-radii are collapsed onto
  a deliberate 3-level scale (`--radius-sm` / `--radius` / pill), so `forge uicheck
design` passes spacing-scale, radius-levels, and shadow-levels with a healthy
  slop-distance. Focus rings appear instantly (no animated outline), motion is
  transform/opacity-only under `prefers-reduced-motion`.

### Added

- **Social + icon metadata on both public pages.** The landing and generated status
  pages now ship `og:image` / `twitter:image` (a 1200×630 brand card,
  `docs/assets/og.png`, rasterized once via Chromium — an author artifact, not a
  runtime dep), a favicon + apple-touch-icon (`docs/assets/favicon.svg` /
  `apple-touch-icon.png`), and consistent `canonical` == `og:url`. The status page
  gained a full Open Graph / Twitter / `SoftwareApplication` JSON-LD head; the deploy
  workflow copies the brand assets to the Pages root so the absolute URLs resolve.
- **Brand-aligned status line.** `global/statusline.sh` now renders the exact brand
  tokens (ember `#f26430`, warm-taupe greys) in 24-bit truecolor from a named palette
  block, with a 256-color fallback when the terminal can't do truecolor. New
  `test/statusline.test.js` smoke-tests the segments, the exact truecolor hexes, the
  fallback, and graceful degradation on minimal input.
- **Mermaid theme-value guard.** `forge docs check`'s `checkDiagrams` now verifies each
  `%%{init` block carries the brand's actual color values (ember + warm-black from
  `brand.json`), not just that a theme directive is present — a diagram can no longer
  declare a theme and still render off-brand. README leads with a `Start in 60 seconds`
  block, and `ARCHITECTURE.md` documents `brand.json` as the single color source.

### Fixed

- **Status-page metrics were silently stale.** The `impact` and `saved` regexes in
  `scripts/build-pages.mjs` no longer matched the current README, so those
  "repo-sourced" numbers were really hardcoded fallbacks. Regexes fixed to parse the
  README, and a non-match is now a hard build error (`mustMatch`) instead of a silent
  fallback; the dead `claim` field is removed.
- **Generated status page no longer ships stale/leaky.** `public/index.html` is a
  build artifact (regenerated at deploy), so it is now gitignored and dropped from
  the npm `files` list — a stale committed copy (old version + a dev-branch name
  leaked into a visible chip) can no longer be published in the tarball.
- **Landing → status link** now points at the absolute Pages URL, so it resolves in
  local file preview instead of 404-ing on `./status/`.

## [0.17.0] - 2026-07-15

### Added

- **OpenAI + Gemini provider detection** — `autoDetectProvider()` now recognizes
  `OPENAI_API_KEY` and `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) as zero-config
  fallbacks after Anthropic, exposing `openai` and `gemini` as built-in providers
  with tier→model maps. Both are reached over their OpenAI-compatible
  chat/completions surface: `src/llm.js` gained an OpenAI-compatible wire format
  (`resolveHttpProvider()` now returns a `format` field) alongside the Anthropic
  Messages path, so a native key from either vendor works with no manual config.
  Anthropic credentials still win when present. `forge config` status and
  `listDetectedProviders()` surface the new keys.

## [0.16.0] - 2026-07-15

### Added

- **Playwright interaction loop** — `forge uicheck interact <file-or-url>` drives the
  page headless under `prefers-reduced-motion` and checks what it _does_
  (console-clean, keyboard-reachable, focus-visible, reduced-motion), where
  `uicheck visual` only fingerprints what it paints. The verdict is recorded through
  the ledger's cross-family-gated `behavioral` oracle (advisory by default;
  `--record` appends it as evidence on the project `fingerprint` claim, `--enforce`
  gates). Reuses the visual gate's Playwright resolver + loopback-only target guard;
  Playwright stays an optional tier (ADR-0005) with a graceful skip. New
  `src/uiinteract.js` (`runInteractions`, `summarizeVerdict`, `verdictOutcome`,
  `recordInteraction`) with a browser-free test suite.

## [0.15.0] - 2026-07-15

### Added

- measured-promotion gate + outcome-calibrated routing

## [0.14.0] - 2026-07-15

### Added

- **Measured-promotion gate + outcome-calibrated routing (`forge route calibrate`)** —
  a reusable `src/promote.js` generalizes the risk predictor's kill-criteria: an
  advisory signal (a calibrated weight, later a consolidation cluster or hazard
  estimate) may become active **only** if it beats the current baseline on held-out
  data under a metric+margin — the honesty register (overview §4), never an assertion.
  First application: `forge route calibrate` fits an affine correction of the routing
  rubric toward a held-out labeled fixture and promotes it only if it lowers held-out
  MAE. Advisory by default — routing keeps the rubric until a promotion is adopted
  (`calibratedComplexity` mirrors `predictor.riskFor`). Zero deps, fully unit-tested.
- **Legacy-store retirement (`FORGE_LEDGER_ONLY`)** — the PCM ledger can now be the
  _only_ store. Since P1 it has been the convergent write store (dual-write) with a
  merged read (`ledger_read`); with `FORGE_LEDGER_ONLY=1` the legacy files
  (`.forge/lessons/*.md`, recall/brain fact files) stop being written and every read
  materializes from the ledger — cortex confirm/create/distill dedup against
  `ledgerLessons`, `mergedLessons` returns the ledger view, and `recall.readFact` falls
  back to the ledger (also fixing merged teammate facts that had no local file). Run
  `forge ledger import` first to backfill. Default off keeps the legacy files canonical.

## [0.13.0] - 2026-07-15

### Added

- Custom-gateway model remap (`src/gateway_model_map.js`). The tier table pins public
  Anthropic IDs that a self-hosted LiteLLM/proxy gateway may not serve; when a non-default
  gateway base URL is set, Forge fetches `GET /v1/models` once per process and scores each
  advertised model against every tier's family (family-word gate + `setOverlap` name-token
  score, deterministic tie-break) to remap `haiku/sonnet/opus/fable` onto the gateway's real
  IDs. `forge doctor` surfaces the resolved `tier→model` mapping under a **gateway models** row.
  Zero breaking change — the `MODELS` export shape is unchanged, it fails safe to the stock ID
  on no gateway / unreachable `/v1/models` / no family match, and an explicit
  `.forge/providers.json` alias or `ANTHROPIC_MODEL` override always wins. Direct
  `api.anthropic.com` sessions never probe and are byte-identical.

## [0.12.4] - 2026-07-11

### Fixed

- security: drop two inert `curl`-pipe deny rules from the settings template.
  Claude Code only honors `:*` as a trailing wildcard, so the trailing pipe made
  the colon a literal and the rules matched nothing. Real pipe-to-shell
  enforcement already lives in `protect-paths.sh`, now tightened to also catch a
  no-space pipe and a `zsh` target. Adds a regression test for template rule
  shape.

## [0.12.3] - 2026-07-11

### Fixed

- bump.mjs keeps ROADMAP's "Now" marker in sync

## [0.12.2] - 2026-07-11

### Fixed

- allowlist bibliography citation-key false positives in gitleaks
- don't let an empty Unreleased section blank the status page changelog

## [0.12.1] - 2026-07-11

### Fixed

- don't let an empty Unreleased section blank the status page changelog

## [0.12.0] - 2026-07-11

### Changed

- **Goal-drift classification is graded and identifier-aware (`src/anchor.js`).** A changed
  file's on-goal/off-goal call is now a **noisy-OR** (`1 − (1 − p)^hits`) over how many
  distinct goal concepts it exhibits in its path **and** the identifiers it defines (via the
  atlas), thresholded at the single-hit floor — replacing the binary path-substring match, so
  a file that implements the goal but never names it in its path is caught deterministically,
  not just by the opt-in LLM pass. `driftScore` stays the off-goal fraction, so the CUSUM
  detector's operating point is unchanged (an on-goal checkpoint scores 0 and drains the chart);
  the sharper classification is what improves the signal.
- **Specification completeness is a logistic estimator (`src/preflight.js`).** The M2
  assumption gate's `s(x)` completeness score is now a logistic over its features
  (concreteness, named specifics, vagueness, a smooth `tanh` length term) — replacing the
  additive scorer's magic coefficients and discontinuous word-count steps. The `sigmoid`
  bounds it to (0,1) with no clamp, each feature's pull stays attributable, and a labeled
  bank could refine the weights via `predictor.js`'s `trainLogistic`. Calibrated to keep the
  documented examples (a bare "make the auth better" ≈ 0.23 → ask; a concrete verifyToken
  edit ≈ 0.63 → proceed).

### Added

- **`forge docs check` now guards intra-repo links and roadmap freshness** — two more
  reconcilers close recurring "docs rot" classes: `checkLinks` resolves every Markdown
  anchor (`#x` and `path.md#x`) against the target file's real headings using
  GitHub-exact slugs (an em-dash yields `--`, never collapsed), catching dead anchors like
  a renamed `#install`; `checkRoadmap` fails when ROADMAP's "Now" marker trails the shipped
  `package.json` version.

### Fixed

- **Dead and fabricated docs** — a fabricated `forge route` example in `docs/GUIDE.md`
  (an impossible `Fable 5 / Opus` / "premium tier" output) now shows the real routed
  verdict; broken `#install` anchors in `ONBOARDING.md` and the substrate README now point
  to `#60-second-quickstart`; a dead `#use-it-in-a-script` self-link resolves; and ROADMAP's
  "Now" marker is current (v0.11.0). All now enforced by the new docs-check guards.

## [0.11.0] - 2026-07-11

### Added

- **`forge stack`** — dynamic stack detection: reads the repo's dependency manifests
  (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `Gemfile`, `composer.json`,
  `pom.xml`/`build.gradle`, `*.csproj`) and reports its real languages, frameworks,
  package managers, and test commands — data-driven (extend by adding a `SIGNATURES`
  row), not a hardcoded menu. The detected test commands now drive the substrate's
  verification checklist instead of assuming npm.
- **Six more atlas languages** — Ruby, C#, PHP, Kotlin, Swift, and C/C++ join JS/TS,
  Python, Go, Rust, and Java (whose method defs are now indexed too). One `RULES` table;
  the walk, completion gate, and docs sweep pick each up automatically.
- **`forge update`** — self-update: `--check` reports whether a newer version is
  available (commits behind upstream, from a cached hourly fetch), bare applies it
  (`git pull --ff-only` for a checkout, or the `npm i -g` command otherwise). `forge
doctor` surfaces a non-nagging "update available" notice; `FORGE_NO_UPDATE_CHECK=1`
  silences it. Fail-open: offline / non-git / detached-HEAD never error.
- **Self-dogfood** — a committed `.claude/settings.json` wires forgekit's own guards via
  `${CLAUDE_PROJECT_DIR}`, so the repo runs its own completion gate, cortex, and guards
  during local dev without a marketplace install.
- **Auto-release on merge** — pushing a `feat`/`fix`/`perf`/breaking change to `master`
  now cuts the release automatically (bump → tag → npm publish → GitHub Release); a
  chore/docs-only merge skips cleanly (`bump.mjs auto` exits `3`). When `[Unreleased]` is
  empty, `bump.mjs` synthesizes the changelog body from commit subjects so every release
  still describes itself. Manual **Actions → Bump version** dispatch stays available.
- **`forge docs check` now guards diagrams, model prices, and benchmark numbers** — three
  new reconcilers close the blind spots behind recurring complaints: every `mermaid` block
  across all Markdown must carry the branded theme and use `<br/>` (not a literal `\n`);
  model prices in the docs must match `src/model_tiers.json`; and every bolded `N ms`
  claim in the README must be a value `reports/benchmarks.md` actually measured.

### Changed

- **CLI output is quiet by default** — the `Forge <command> — …` title line no longer
  prints on every command; results come first. `--verbose` or `FORGE_VERBOSE=1` restores
  it. The `--help` / `--version` banner is unchanged.
- **Unified public design system** — the landing page and the generated status page now
  share one warm ember/near-black palette and a system font stack (the landing page no
  longer declares the Inter webfont it never loaded). `test/pages.test.js` enforces token
  parity, a non-empty changes list, and no phantom webfont.
- **Restyled the terminal statusline** — a restrained palette (muted structure, one ember
  accent, green/red reserved for the diff) with consistent `·` separators and a subtle
  context-limit marker instead of an alarming red block.
- **Plain-language docs pass** — the README and GUIDE openings lead with what forgekit is
  and does; the deep math (`y = f(x)`, join-semilattice, Beta posteriors) moved into
  parentheticals or the white paper, and comparison-table cells no longer cite code
  identifiers as if they were user features.

### Fixed

- **Broken diagrams** — two `mermaid` diagrams rendered in Mermaid's off-brand default
  theme, one with literal `\n` node breaks GitHub showed as garbage; both fixed, and the
  over-wide 13-node pre-action pipeline was regrouped so it reads at GitHub width.
- **Status page "Latest changes" list** — wrapped CHANGELOG bullets were truncated
  mid-sentence (and could render empty); the parser now joins lazy/indented continuation
  lines into the full item.

## [0.10.0] - 2026-07-10

### Added

- **The completion gate** — a synchronous Stop hook (`global/guards/completion-gate.sh`
  → `src/gate.js`) that blocks a session ONCE when code changed but no doc or state
  artifact moved with it, answering with the repair checklist (`forge docs sync`,
  `forge handoff`, `forge decide`, plus a CUSUM goal-drift alarm when the session's
  recorded drift sustained). Loop-safe (`stop_hook_active` + once-per-session marker),
  fail-open on every error path, kill switch `FORGE_STOPGATE=0`. Classification derives
  from the atlas registries + the shared test-file predicate — no parallel regex lists.
- **`forge handoff`** — the bounded session snapshot: rewrites `.forge/state.md`
  (≤150 lines; goal/phase, acceptance criteria, done, next, gotchas, recorded
  assumptions, in-progress git files) and SessionStart re-injects it, so the next
  session resumes instead of re-assuming. Refuses secrets like every forge store.
- **`forge decide`** — append-only ADR-lite decision log (`.forge/decisions.md`,
  `D-####` numbering) + a machine-readable `decision` ledger twin; bare `forge decide`
  lists the last ten. Supersede with a new entry, never an edit.
- **`forge docs sync`** — the diff-driven half of docs↔code alignment: changed
  identifiers (paths, definitions, called symbols — from added AND removed lines) swept
  against every doc artifact → UPDATED / STALE (file:line hits) / VERIFIED-UNAFFECTED
  (reason recorded). Advisory by default, `--strict` for CI, `--base <ref>` to widen;
  CHANGELOG and the decision log are exempt (append-only history).
- **Session baseline + rehydration** — SessionStart records the session's git anchor
  (`.forge/sessions/<sid>.base`; a resume never moves it), prunes week-old session
  artifacts, and injects the handoff snapshot + last 10 commits + uncommitted changes.
- **Intent protocol cards** — UserPromptSubmit classifies the prompt with the same
  exemplar k-NN math as routing (labeled bank incl. Hinglish rows, overlap similarity,
  confidence gate) and injects a bugfix/feature/refactor/release protocol card once per
  run of that intent; questions get no ceremony. Kill switch `FORGE_INTENT=0`.
- **Recorded assumptions** — when preflight proceeds without asking, the assumption is
  appended to the session log, named in the advisory, and surfaces in the next handoff;
  the per-prompt goal-drift score is recorded the same way and feeds the gate's CUSUM.
- **Config artifacts in the atlas** — CI workflows (`.github` is now walked),
  manifests, and Dockerfiles become `config:` nodes with `references` edges to the code
  paths they name, so `forge impact` lists the configs a change can break (lockfiles
  excluded as generated churn).
- **End-to-end skills + agent** — `handoff`, `sync-docs`, and `catchup` skills, a
  `doc-sync` crew agent that repairs stale docs in its own context, and an
  `end-to-end` rules section (Definition of Done, no silent assumptions, decision log)
  compiled into every tool by `forge sync`.

### Fixed

- **`cortex.sh` hook entry resolution in symlink installs** — `~/.forge/src/…` pointed
  at the nonexistent `global/src/`, silently no-opping every cortex hook outside plugin
  mode; the shim now resolves through the symlink (`pwd -P`), same as `secret-redact.sh`.
- **Twelve defects found by a two-angle adversarial review of the new layer, all with
  regression tests** — the gate no longer attributes pre-session dirt, branch-switch/pull
  commits, or vendor trees to the session (session-scoped changed set: committer-time
  window + SessionStart dirty snapshot); `-z` NUL parsing keeps unicode/space/arrow paths
  correctly classified; an unwritable block-once marker stands down instead of blocking
  every turn; a missing `session_id` disables gating instead of sharing `default` state;
  a >7-day resume re-anchors instead of losing its baseline to the prune; `readState` no
  longer truncates snapshots whose rows contain `<!--`; `forge decide` takes a lock so
  concurrent appends can't mint duplicate D-#### ids; the docs sweep stopped scanning its
  own bookkeeping (`.forge/state.md`), scans touched docs for REMOVED symbols (the rename
  case), counts lowercase symbols only inside backticks, dedupes recorded assumptions,
  and errors on an unknown `--base` instead of mislabeling the report.

## [0.9.0] - 2026-07-10

### Added

- **Gateway environments work end to end** — `ANTHROPIC_AUTH_TOKEN` is recognized
  everywhere `ANTHROPIC_API_KEY` is; `ANTHROPIC_MODEL` / `FORGE_MODEL` pin one model
  (bypassing tier routing); a gateway-looking `ANTHROPIC_BASE_URL` auto-classifies as
  LiteLLM; and the LLM proposer falls back to **direct HTTP** (`src/llm.js`, Anthropic
  Messages API) when the `claude` CLI is absent — or on `FORGE_LLM_HTTP=1`.
- **`forge docs check`** (+ CI job + doctor check) — reconciles README/GUIDE/
  ARCHITECTURE/ROADMAP against the code: every CLI command documented, every env var
  read is documented and every documented var is real, MCP tool counts/names match the
  registry, CHANGELOG sections non-empty. First run found 56 real drift issues,
  including a phantom env var. `scripts/bump.mjs` now refuses to rotate an empty
  `[Unreleased]`.
- **Docs are in the impact graph** — the atlas parses markdown into doc nodes with
  `references` edges to the code they name, so `forge impact src/foo.js` lists the
  docs that go stale, and the pre-edit hook says so before the edit.
- **Persistent goal** — `forge anchor set/show/clear` stores the active goal in
  `.forge/goal.md`; SessionStart re-injects it and a bare `forge anchor` checks
  against it. `goalDrift` also returns a graded `driftScore` for the CUSUM detector.
- **AGENTS.md auto-repair** — the Stop hook re-runs sync when the managed AGENTS.md
  drifts from its canonical inputs (disable: `FORGE_AUTOSYNC=0`).
- **Entropy secret detection** — `src/secrets.js` is the single source of truth
  (format grammars + Shannon-entropy gate for unknown-vendor tokens); the
  `secret-redact` guard now imports it, ending the JS/shell regex divergence.
- **`src/math.js`** — Shannon entropy, charset classes, exact set Jaccard/overlap.

### Changed

- **Routing scores by exemplar similarity, not keyword lists** — the text rubric is
  similarity-weighted k-NN over a labeled `EXEMPLARS` bank (overlap-coefficient on
  stopword-filtered unigram+bigram sets, credibility-shrunk); the four topic keyword
  regexes and their additive magic weights are gone. Tune routing by adding labeled
  rows, not by editing weights.
- **Lesson matching is graded** — the keyword tier of `matchScore` scores by token
  overlap (same-module partial credit) instead of all-or-nothing string equality.
- **Substrate minimality warnings derive from computed signals** (preflight missing
  dimensions + route score) instead of a second keyword copy.
- **`forge scan` detects obfuscated payloads** — long high-entropy base64 blobs flag
  as findings alongside the signature rules.
- **`providerStatus` probes `/health` on any custom base URL** and reports behavioral
  gateway evidence (a proxy that answers /health is a gateway, whatever its hostname).

## [0.8.1] - 2026-07-08

### Added

- **MCP write tools** — `forge_remember`, `forge_ledger_ratify`,
  `forge_ledger_retract` join the read tools (19 tools total).

### Changed

- Simplified CLI surface and improved dashboard UX empty states.

### Fixed

- Stale documentation across command references.

## [0.8.0] - 2026-07-08

### Added

- **Forge work system** — auto-install flow, multi-provider routing, the cost
  dashboard (`forge dash`), and the cortex MCP server's read-path tools.
- **Zero-config provider auto-detection** — `autoDetectProvider()` resolves the
  provider from the environment (LiteLLM local/hosted, OpenRouter, Anthropic);
  `forge init` reports what it found.
- **Hosted LiteLLM gateway support** — `emitGatewayConfig()` writes a
  `litellm.config.yaml` exposing complexity tiers as model aliases.

### Fixed

- TypeScript errors and Biome 2.5.2 lint warnings across source and tests.

## [0.7.0] - 2026-07-08

### Added

- **Optional embeddings tier** (`src/embed.js`, ADR-0005; ROADMAP "Next"): set
  `FORGE_EMBED=cmd:<command>` (stdin/stdout JSON protocol — any local model or script)
  or `FORGE_EMBED=http:<url>` (OpenAI-compatible, `$FORGE_EMBED_MODEL` /
  `$FORGE_EMBED_KEY`, key never logged) and `forge reuse query` + `forge ledger query`
  replace the MinHash `rel` term with embedding cosine (near/adapt ≥ 0.85/0.7 — a
  higher bar than Jaccard's 0.8/0.6 to match dense cosine's noise floor), fixing the
  documented weak spot on very short specs. Vectors are disk-cached
  (`.forge/embed-cache.jsonl`, content-hash keyed, corrupt-tolerant, truncate-oldest);
  both commands print the backend that served (`sim: minhash` / `sim: embed(cmd)`);
  any provider failure degrades silently to MinHash. `dependencies` stays empty —
  the tier is configuration, not a package; the pure ledger core never imports it.
- **`forge uicheck visual <file-or-url>`** — the Playwright visual loop
  (07-ui-quality-gate §5): renders the page headless at two viewports, fingerprints
  the **computed** styles of every visible element (what the cascade and runtime
  theming actually painted, with used `auto`-margins and never-painted UA noise
  filtered out), and runs the identical `design` gate over that rendered vector —
  screenshots land in `.forge/ui/`. Playwright stays an optional tier (ADR-0005):
  `package.json` gains no dependency, absence degrades to a "skipped (no browser
  runtime)" note with exit 0 (`npm i -D playwright-core` or `FORGE_PLAYWRIGHT=…` to
  enable), and non-loopback http(s) targets are refused by default (`--remote` to
  override) — a gate that fetches arbitrary URLs is an exfiltration hazard.

### Changed

- **Ledger read-path flip (P2).** Reads are now a merged view (legacy ∪ ledger) via the
  new `src/ledger_read.js`, so teammate knowledge that arrives with `forge ledger merge`
  actually reaches injection and retrieval: cortex lesson surfaces
  (`lessonsForContext`, `startupBlock`, `summary`, the substrate advisory and routing
  past-mistake density) map ledger `lesson` claims onto the legacy lesson shape with an
  evidence-derived status (tombstoned → retired, val ≥ 0.6 → active, val < 0.45 with a
  contradiction → quarantined, else candidate), and fact surfaces (`recall list`/
  `MEMORY.md`, brain's `AGENTS.md` index) include live ledger `fact` claims — always
  deduped by legacy id/slug with the local file winning, and best-effort (a missing or
  corrupt ledger degrades to legacy-only). Write paths (`recordMistake`'s
  confirm-vs-create lookup, `recordContradiction`, `applyDistillation`) deliberately
  keep reading the legacy store they edit; convergence comes from content-addressed
  claim ids. `reconcileFacts` now only tombstones locally-authored claims, so a merged
  teammate fact survives `forge recall consolidate`. Legacy formats are still written —
  full retirement is the next step.
- **Professional redesign of the public site, gated by forge's own UI system.** The
  landing page (`landing/index.html`) and the generated status page
  (`scripts/build-pages.mjs` → `public/index.html`) are rebuilt on one design system —
  the `forge dash` eight-color warm-ink/ember palette, a strict 4px spacing base, three
  radius levels, one shadow — and both now pass `forge uicheck design` **and** the
  rendered `forge uicheck visual` gate (the old pages failed with 15–19 accumulated
  colors and 5–9 radius levels; a project fingerprint claim is minted so conformance is
  checked too). Scroll-reveal is JS-gated progressive enhancement (no-JS UAs, crawlers,
  and reduced-motion users see the full page), and the Pages workflow (`static.yml`) now
  builds and deploys an assembled `_site/` — landing at the site root, status page at
  `/status/` — instead of uploading the entire repository as the artifact.

## [0.6.0] - 2026-07-07

### Changed

- Docs consolidation pass: deduplicated cross-doc prose into single canonical homes
  (the substrate README now points at the GUIDE's command reference, output table, and
  honest-limits list instead of repeating them), added orientation diagrams
  (ARCHITECTURE four-layer compiler + ledger, substrate-v2 phase graph with all phases
  marked shipped, the GUIDE daily loop), brought the ROADMAP current, and refreshed the
  model-facing skills/crew guidance for the v0.5.0 surface (`forge context`,
  `forge imagine --run`, `forge diagnose`, `forge ledger blame`, `forge cost --stages`,
  `forge uicheck design --taste`) without growing the skills' context payload.

## [0.5.0] - 2026-07-07

### Added

- Security & OSS hardening: CodeQL, gitleaks secret-scan (blocking; verified clean on the
  full history), and OSSF Scorecard workflows; refreshed repo topics; SECURITY.md now
  states the supported line (0.5.x) and documents the ledger's forgery-resistance
  properties (content-hash verification; oracle weights never trusted from records).
- **UI fingerprints resolve CSS `var()` indirection**, so design systems declared as
  custom properties fingerprint fully (the dashboard now reads as a 6-value 4px scale
  with two radius levels instead of one lonely spacing value), and the five taste
  profiles gain machine-readable constraint JSONs (`global/taste/<name>.json`) wired
  into `forge uicheck design --taste <name>` — with auto-pickup from a
  `forge taste`-managed DESIGN.md. Prose steers generation; the JSON is what the gate
  checks.
- **One-click release automation.** `scripts/bump.mjs` (node stdlib only, unit-tested)
  bumps every version field in one shot — `package.json`, `package-lock.json`, both
  plugin manifests, `CITATION.cff`, the landing page — rotates the CHANGELOG
  `[Unreleased]` section under a dated heading, and prints the new version;
  `npm run bump -- <patch|minor|major|auto>` (auto = conventional commits since the last
  tag: BREAKING → major, feat → minor, else patch). The new `bump.yml` workflow makes a
  release one click from the Actions tab (commit + tag + dispatch of `release.yml`);
  `release.yml` now soft-skips npm publish when `NPM_TOKEN` is missing instead of
  failing, and CI gained a version-drift guard (`node scripts/bump.mjs check`).
- **Benchmark harness (`npm run bench`) + measured results doc.** `bench/bench.mjs`
  (node stdlib only) measures the substrate primitives as medians of N runs after
  warmup — atlas build/incremental/impact latency on this repo, ledger
  mint+put/loadClaims/mergeDirs/val() on seeded synthetic fixtures, reuse fingerprint +
  exact/near-LSH lookup at 100 and 1000 artifacts, `assemble()` and full
  `substrateCheck` wall time — and writes the tables plus an environment block into
  `reports/benchmarks.md`. The same run scores `impact()` precision/recall/F1 against a
  committed, hand-labeled case set from this repo's real import graph
  (`bench/impact_cases.mjs`, every reference cited; one known-miss alias case kept in on
  purpose), reported next to — never blended with — the paper prototype's
  mutation-derived numbers, plus a structural-only contrast with adjacent tools (note
  stores, LLM gateways, plain RAG), every row checkable from the named source.
- **Loop closure (P5 of the substrate-v2 plan): doom-loop diagnosis, imagination, CUSUM
  drift, checkpoint cadence.** `forge diagnose "<error>"` hashes each failure into a
  signature (line numbers, addresses, timestamps, and absolute paths normalized out) and
  counts recurrences in a 50-entry ring; the 3rd identical hit is thrash — it mints a
  content-addressed `diagnosis` claim into the team ledger and tells the agent to STOP
  retrying and escalate ONE model tier with the diagnosis as the prompt's head (the same
  loop becomes a one-per-team event, not one-per-session). `forge imagine "<task>"` is the
  static half of the consequence simulator (paper Eq. 4): entities → blast radius →
  predicted breaks with confidence, plus the minimal dry-run test suite via weighted greedy
  set cover (weight = file size as a duration proxy; classic ln-n approximation) and
  `riskScore = Σ confidence`. **`forge imagine --run` executes that minimal suite in a
  sandboxed ephemeral git worktree** (HEAD-only — refused on a dirty tree unless
  `--allow-dirty`), parses the TAP summary into per-file verdicts, always removes the
  worktree (verified in a finally), and meters the run (`stage: "imagine"`); on this repo
  the 8-test selected suite measured 1.3 s where the full suite takes ~60 s.
  `anchor.cusum()` adds the M4 one-sided CUSUM control chart (k = 0.35,
  h = 1.0): sustained small drift alarms, a single exploratory spike drains back to zero.
  `verify.checkpointCadence()` prices M6's "when to check?" as the optimal-stopping
  threshold rule `n* = ⌈checkCost / (pErr·tokensPerStep·costPerToken)⌉`, clamped to
  [1, 50] — every input measured or priced, no magic constants.

- **Context assembly + completeness gate (P4 of the substrate-v2 plan).** `forge context
"<task>"` makes what goes into the window a budgeted optimization and makes
  _sufficiency_ a computed set. The required-knowledge set `R(edit)` — the target's
  definitions, its hop-1 dependents from the atlas, sibling tests, and team lessons
  trusted past val ≥ 0.8 — is derived, then covered by pinned items with a **compression
  ladder** (full → head → pointer): a tight budget downgrades granularity instead of
  silently dropping coverage. Optional items (trusted facts) fill remaining budget
  greedily with per-source diminishing returns. `missing = R \ covered` becomes derived
  clarifying questions ("the task names `X` but the repo doesn't define it — which file
  implements it?"), shown in `forge substrate` and — under `FORGE_ENFORCE=1` — blocking:
  acting on missing context is acting on a guess. Incomplete context stops being a
  feeling and starts being a set difference.
- **Generated-UI quality gate (P6 of the substrate-v2 plan).** Taste becomes measurable:
  `src/uifingerprint.js` extracts a deterministic design fingerprint from CSS/JSX/Tailwind
  classes — pure static parsing, no LLM, no screenshots — covering palette (HSL + 12-bin hue
  histogram), spacing (base unit by residual-minimization approximate GCD, on-scale
  fraction), font families, radius and shadow levels. Two distances gate generated UI:
  `slopDistance` to a shipped, rationale-documented generic-template signature set
  (default-Tailwind blue/indigo, stock Bootstrap, the AI-landing gradient) must stay HIGH,
  and `conformance` to the project's own fingerprint — stored as a shared `fingerprint`
  ledger claim via `mintProjectFingerprint` — must stay LOW; `uiGate` failures are
  actionable per-feature edits, never a bare score. Scale-conformance checks
  (spacing-on-base, radius/shadow level caps, palette bound) join `ASSERTABLE_CHECKS`.
  `forge uicheck` gains `fingerprint <file...> [--mint]` and `design <file...>` (exit 1 on
  fail) alongside the unchanged contrast math.
- **Local dashboard (P7 of the substrate-v2 plan).** `forge dash [--port N]` serves a
  read-only lens on the substrate's state: a `node:http` stdlib server (localhost-only,
  zero runtime deps) with ONE self-contained HTML page — inline CSS/JS, no CDN, no
  framework, no build step. Panels: Ledger (claims with val bars, kind filter, contested
  claims — val ∈ [0.4, 0.6] with ≥1 contradiction — and per-author trust), Cost/Cache
  (stage counters + measured saved-token estimates from `.forge/metrics.jsonl`), and
  Impact (atlas blast-radius explorer via `/api/impact?target=X`). Every claim row shows
  its `forge ledger blame <id>` command — no unexplained scores anywhere in the UI. Data
  is separated from serving (`dashData()` vs `serve()` in `src/dash.js`) so the payload
  is tested without sockets, and corrupt/missing stores degrade to empty sections instead
  of taking down the lens. The ratify/retract POSTs are a follow-up; this phase never
  writes.
- **Measured cost report (P8 of the substrate-v2 plan).** `forge cost --stages [--json]`
  computes per-stage cost factors as pure arithmetic over `.forge/metrics.jsonl`
  (`src/cost_report.js`): gate halt rate, tier-weighted cache hit rate (exact 1.0 / near
  0.85 / adapt 0.5), route saving priced against the always-premium baseline, and context
  assembly — then composes `C = C₀ · Π(1 − fᵢ)` over ONLY the measured stages. A stage with
  no events reports "no data", never a default; the composed figure is a lower bound whose
  caveats name every unmeasured stage; the paper's 62 % routing figure is cited as context,
  and ~90 % appears only as a labeled target. `substrateCheck` now meters the assumption
  gate on the explicit path (one `gate` halt/pass line per decision; ambient hooks stay
  write-free), `recordGate`/`recordRoute` give future stage wiring one obvious call each,
  and `reports/cost-eval.md` scaffolds the paired-run harness report with a truthful
  empty state.

- **Proof-carrying reuse cache (P3 of the substrate-v2 plan).** `forge reuse` turns
  "reuse already-generated code" from prose into a deterministic system: verified code
  becomes an `artifact` claim keyed by a normalized task fingerprint (volatile literals →
  typed placeholders; MinHash sketch + 16×8 LSH banding for near-match), looked up through
  the exact → near → adapt → miss ladder. An artifact serves ONLY while its proof holds —
  confidence above the 0.6 floor (an unverified mint sits at the 0.5 prior and does not
  serve) and every declared dependency still resolving in the atlas; a failed revalidation
  appends a `graph.reval` contradiction, so stale code demotes itself for the whole team.
  `forge reuse query|mint|stats`, a reuse stage in `forge substrate` (read-only on the
  ambient hook path), and `src/metrics.js` — the stage-tagged `.forge/metrics.jsonl` the
  cost model's measured savings are computed from. The `reuse-first` skill now calls the
  cache before advising a repo search.

- **Team memory (P2 of the substrate-v2 plan).** The PCM ledger becomes shared:
  `forge ledger merge <path>` performs the conflict-free semilattice merge of any other
  ledger tree (a teammate's checkout, a worktree, a backup) — identical knowledge minted
  independently converges to one claim with every author preserved in its provenance log.
  `forge ledger blame <id>` is the accountability view (every mint, every oracle outcome,
  every retraction, per-author trust). `forge ledger query "<text>"` ranks live claims by
  the paper's Eq. 3. Every claim, evidence record, and tombstone now carries the git
  identity (`FORGE_AUTHOR` override; cached; best-effort). **Per-author trust**
  `u(author) ∈ [0.5, 1]` is computed from the oracle track record of the claims an author
  minted — smoothed to 1.0 for new teammates, floored at 0.5, self-confirmation excluded —
  and optionally weights `val()`. `forge doctor` now checks the union-merge driver is
  present (a populated ledger without it WILL conflict) and the ledger's normal form.

### Fixed

- **PCM ledger hardened after an 8-angle adversarial review of the P1 merge.** The
  conflict-free-merge guarantee is now structural: claim file bytes are a pure function of
  (kind, body, scope) — byte-identical on every replica — while provenance and tombstones
  move into per-claim append-only logs (hash-deduped, union-merged like evidence), so
  concurrent mints and concurrent retractions can never produce a git conflict or a
  merge-order-dependent state. Forged evidence is now powerless AND detectable: `val()`
  takes oracle weights from the ORACLES table (never the stored record) and skips unknown
  oracles, while `forge ledger verify` recomputes every record's content hash and flags
  mismatches, ghost oracles, and inflated weights. `forge ledger import` is truly
  idempotent (claims already tracked live are never re-synthesized — no double counting).
  Cortex shadow-writes: distillation now supersedes (evidence carried over, template claim
  tombstoned); evidence refs carry the confirmation counter so same-day sessions with
  colliding episode ids stay distinct; regex-detected reverts contradict at the
  conservative bridge weight instead of the full-weight human oracle. Fact claims: one
  CRLF-tolerant parser (`recall.readFact`), trimmed bodies (shadow path and import path
  mint one id), same-name updates supersede the stale claim, and `forge recall
consolidate` reconciles deletions into tombstones. `putClaim` repairs corrupt/truncated
  claim files instead of trusting `existsSync`. `forge ledger --personal` reaches the
  personal ledger (previously write-only); `forge ledger show` resolves by shard instead
  of scanning; `forge init` emits the union-merge `.gitattributes` rule into consumer
  repos. `SCOPE_WEIGHT` has one home (ledger core; lessons re-exports).

### Documentation

- **Substrate v2 plan: the whitepaper, completed (`docs/plans/substrate-v2/`).** Nine specs
  - two ADRs mapping every remaining paper faculty/mechanism to a concrete algorithm, unified
    by the **Proof-Carrying Memory (PCM) protocol**: every stored unit (lesson, fact, cached
    artifact, graph edge, design fingerprint, diagnosis) becomes a content-addressed claim whose
    confidence is a decayed Beta posterior over independent-oracle outcomes — retrieval implements
    the paper's Eq. 3, team memory is a conflict-free CRDT ledger merged over git, code reuse is a
    proof-carrying artifact cache, context assembly is a token-budget knapsack with a set-cover
    completeness gate, and generated-UI quality is a measurable slop-distance/conformance gate.
    ADR-0005 relaxes the zero-dependency rule to selective optional deps with stdlib fallbacks;
    ADR-0006 converges all persistence on the PCM ledger. `ROADMAP.md` now carries the P1–P8
    phase plan. Docs only — no runtime behavior changes.
- **Visual flow diagrams in the entry-point docs.** A "one source → every tool + pre-action gate"
  mermaid in `README.md` and a "your day with Forge" loop in `ONBOARDING.md` (alongside the
  propose→verify diagram in the substrate README) — making the model easier to grasp at a glance,
  while preserving the docs' existing dry-precise voice.

### Added

- **Proof-Carrying Memory ledger (P1 of the substrate-v2 plan).** `src/ledger.js` — the
  pure PCM core (ADR-0006): content-addressed claims over canonical JSON, an oracle
  taxonomy in which only independent signals (tests, CI, human accept/revert) may move
  confidence, a time-decayed Beta-posterior `val` that decays toward _uncertainty_ (never
  toward false), the paper's Eq. 3 retrieval score, dependency-free MinHash similarity +
  union-find consolidation clustering, and a join-semilattice merge (property-tested:
  commutative, associative, idempotent — teammate ledgers converge in any order).
  `src/ledger_store.js` — the git-native on-disk ledger (`.forge/ledger/`): one immutable
  file per claim sharded by id, append-only hash-deduped evidence logs (union-merge safe,
  see `.gitattributes`), tombstones, attic, `LEDGER.md` index, and a CI-friendly
  normal-form `verify`. `forge ledger stats|verify|show|import` CLI. The legacy stores
  stay the read path in P1: cortex shadow-writes every lesson event (create/confirm/
  human-revert contradiction) into the ledger, `forge remember` / `forge recall add`
  shadow facts, and `forge ledger import` back-fills history idempotently
  (`src/ledger_bridge.js`). Secret-refusal now lives in the ledger core so no claim kind
  can store a credential (re-exported from `recall.js` for compatibility).
- **Uniform `--json`.** `doctor`, `route`, `preflight`, `verify`, and `scope` now accept `--json`
  (previously only `impact`/`substrate`/`anchor` did) — so CI and scripts can gate on the health
  check, the routed tier, the assumption gap, and the verification result.
- **`forge doctor` sees more silent misconfiguration.** New checks: guard scripts present **and
  executable**, `jq`/`git` availability (several guards degrade without `jq`), atlas
  **presence + freshness** (a stale graph misleads impact/verify), and **model-pricing staleness**
  (warns when the verified date is >90 days old).
- **Evaluation harness (`src/eval.js`).** The deterministic core of the prototype's mutation-testing
  idea: score the impact oracle's precision/recall/F1 over labeled cases and against the
  edited-file-only baseline the paper measured against — so the graph-quality claim is checkable in CI.

### Changed

- **Model tiers carry a currency + a verified date.** `model_tiers.js` exports `PRICING_CURRENCY`
  ("USD") and `PRICING_VERIFIED`, which `forge doctor` uses for the staleness warning.
- **One shared call-site extractor (`src/extract.js`).** `atlas.js` and `verify.js` each kept their
  own copy of the call regex + builtins ignore-list; they now share one module so the two can't
  drift apart.

- **Opt-in enforcing gate (`FORGE_ENFORCE=1`).** The substrate's assumption gate can now be a real
  _halt_ (the paper's Eq 5 / M2 "block on insufficient input"), not just advice. On the Claude Code
  ambient path it blocks a prompt with **no concrete anchor at all** ("fix it", "make it better") —
  or an action into a very large predicted blast radius — and returns the clarifying questions.
  Deliberately low-false-positive: a specified task is never blocked, and it's **off by default**
  (`enforceDecision()` in `src/substrate.js`).
- **M5 anti-over-engineering is now measured, not guessed (`forge lean`).** The paper's
  `φ(y) − φ*(x)` check replaces the old three-keyword stub: `src/lean.js` reads the working diff
  and flags the footprint beyond what the task asked for — new abstractions the task never named,
  a large diff for a short ask, files touched beyond the stated scope. Folded into
  `forge substrate` (a `minimality.footprint` field) and available standalone as `forge lean "<task>"`.
- **Doom-loop breaker (self-correction).** Complements the shell guard (which catches the _same
  action_ repeated) by catching the subtler loop the paper names — _different edits that keep
  producing the same test failure_. `cortex_hook` now captures a normalized signature of failing
  test output; `detectDoomLoop` fires when one signature recurs past a threshold, and the
  pre-edit hook surfaces a "stop and find the root cause" advisory with the diagnosis.
- **Consequence simulation — failing-tests class (Eq 4).** `forge substrate` now predicts the
  tests likely to break _before_ an edit (`impact.predictedTests`): the impacted files that are
  tests, plus each impacted source file's sibling test — surfaced so you run the narrowest
  affected tests first, not after the fact.

### Changed

- **`forge sync` now adopts an existing project `CLAUDE.md` instead of skipping it.** Previously a
  repo with its own `CLAUDE.md` was left untouched — which meant Forge's shared rules never
  reached Claude Code there. Sync now prepends the one-line `@AGENTS.md` import (idempotent,
  every original line preserved) and reports `adopted`. `AGENTS.md` keeps its back-up-then-write
  behaviour; your skills and other tool files are untouched.

### Fixed

- **The Cortex capture/learn loop now works in the dotfile install too.** `global/settings.template.json`
  wired only `cortex.sh preflight` (1 of 6 modes), so dotfile users got the substrate advisory but
  **never captured events or distilled lessons** — the learning loop was dead for them while plugin
  users had it. The template now wires all six modes (`session-start`, `prompt`, `preflight`,
  `pre-edit`, `capture`, `stop`), matching `hooks/hooks.json`.
- **`forge verify` can't hang.** `runTests` now bounds the test run with a timeout
  (`FORGE_VERIFY_TIMEOUT_MS`, default 10 min); a timeout is reported honestly as "did not complete",
  never as a pass.
- **Secret-refusal no longer guts auth-related work.** `SECRET_RE` matched the bare words
  `secret`/`password`/`api key`, so any task or lesson merely mentioning them was silently
  refused — disabling the LLM proposer (`adjudicate`) and blocking memory persistence
  (`recall`/`lessons`) for exactly the high-risk code you most want help on. The word arm now
  requires a value-shaped assignment (`password = "…"`, `SECRET_KEY: …`); credential _formats_
  (`sk-…`, `ghp_…`, JWTs, …) are still refused.
- **One malformed file no longer takes down memory.** `lessons_store.load`/`readEpisodes` and
  `cortex_hook.readSession` now skip a corrupt lesson file / JSONL line instead of throwing
  (which previously broke retrieval, routing, and the pre-edit advisory everywhere `load` is used).
- **`recordMistake` reports `refused` (not `created`) when a save is rejected**, so the Stop hook
  never tries to distill a phantom lesson; `applyDistillation`/`recordContradiction` surface the
  real write result too.
- **Atlas emits `inherits` edges** (`class X extends Y`; Python `class X(Base)`) — the weight was
  defined but never produced, so base-class changes were invisible to blast-radius.
- **Atlas is incremental + staleness-aware.** `build()` reuses per-file extraction by content
  hash (a sidecar cache) instead of re-parsing the whole repo; `isStale()` lets `verify` rebuild
  when the cached graph is out of date (post-edit hallucination detection was running on a stale
  atlas). A capped graph now degrades to "uncertain" rather than raising false "unknown symbol".
- **Performance:** `resolveEdges` is O(E) (was O(E·N) — a full node scan per edge); `impact()`
  reuses one memoized reverse-adjacency map across the up-to-8 calls per `substrate` run.
- **`substrate` no longer recomputes preflight twice** (or fires a redundant assumption model
  call): the gap is computed once and threaded into routing.

### Added

- **Opt-in LLM adjudication for the substrate (`FORGE_LLM=1`)** — one shared, fail-safe `claude -p` proposer (`src/adjudicate.js`) wired thinly into the assumption gate (M2), model routing (M1), impact/blast-radius, and goal-drift (M4). The model only _proposes_; every proposal is verified against the deterministic rubric, the code graph, or a grep before it can move a verdict. Off by default — behaviour is unchanged unless enabled — never blocks, and the ambient Claude Code hook stays deterministic unless `FORGE_LLM_AMBIENT=1`. `forge substrate --json` carries an `llm.provenance` map per faculty for auditability.
- **Bidirectional verified reconcile (default on when `FORGE_LLM=1`; `llm.bidirectional` in `source/substrate.json` to disable).** A verified reading may now _reduce_ caution as well as add it — clear a false "ASK FIRST" (`llm-cleared`) and route a task _down_ a tier (`llm-lowered`) — but only within `band` and never past the hard floors: the gate can't clear a task with no concrete anchor or one naming symbols/files the repo lacks, and routing can't drop below a strong-signal (algorithmic/architectural) floor. Set `llm.bidirectional: false` for the conservative tighten-/raise-only mode. Impact edges stay graph-+-grep-verified; goal-drift stays off→on with a goal-referencing reason.
- **Explicit memory `val` term** — lesson retrieval now decomposes into the white paper's `relevance × freshness × validity × scope`, with `validity()` (a ground-truth Beta posterior over confirmed vs. contradicted outcomes) exported and ranked so outcome-confirmed lessons outrank merely-recent ones.

### Changed

- **Unified the model-call path** — the Cortex distiller now shares the `adjudicate` runner instead of its own `claude` shell-out.

## [0.4.0] - 2026-07-06

### Added

- **Forge Cognitive Substrate** — one pre-action command (`forge substrate`) plus an MCP surface (`substrate_check`, `predict_impact`, `assumption_gate`, `route_task`, `scope_files`): assumption gate, transparent model routing, impact/blast-radius, scope decomposition, Cortex lessons, minimality, and a verification checklist.
- **M4 goal-anchoring (`forge anchor`)** — a deterministic goal-drift check that flags changed files off the stated goal. All 11 white-paper capabilities now ship a real mechanism.
- **Atlas v2 graph** — dependency nodes/edges + reverse-dependency impact traversal (the symbol-query API is preserved).
- **`docs/GUIDE.md`** (the complete command guide) and **`docs/RELEASING.md`** (release runbook).
- **Repo automation** — `repo-settings.yml` (About/topics/Discussions as code) and `labels.yml` (label sync) workflows; a Codex plugin manifest and `cognitive-substrate` skill; the paper bundle under `docs/cognitive-substrate/`.

### Changed

- **Publish to public npm.** `@codewithjuber/forgekit` now publishes to npmjs with provenance, so `npm install -g @codewithjuber/forgekit` needs no token (replacing the GitHub Packages route, which required auth even for public installs). The release workflow was fixed to trigger on a tag, publish, and cut a GitHub Release with generated notes.
- **Substrate auto-runs in Claude Code** via a `UserPromptSubmit` hook — it surfaces only when something needs attention and never blocks — and `forge init` emits a "run substrate before risky work" rule into every other tool's config.
- **Docs overhaul** — README rewritten (problem → solution → how, npm-first, SEO-friendly); the install, honest-limits, frozen-model, and substrate blocks are single-sourced instead of copied across files; the supported-tool list is reconciled everywhere.

### Fixed

- **Security (research prototype):** removed the pickle-based cache in `impact_oracle/world_model.py` — an insecure-deserialization (RCE) vector on a caller-supplied `cache_dir`. Now JSON node-link only, with `cache_dir` contained inside `root`.
- **Smaller npm package** — stopped publishing the ~2 MB paper bundle and the redundant `*_src.zip` (source lives unzipped under `research/`).
- **Perf** — `substrateCheck` no longer recomputes the assumption assessment.

## [0.3.1] - 2026-07-05

### Changed

- **Publish to GitHub Packages** instead of npmjs. Package renamed to the scoped
  `@codewithjuber/forgekit`; `publishConfig.registry` → `https://npm.pkg.github.com`. The
  release workflow now authenticates with the built-in `GITHUB_TOKEN` (`packages: write`) — no
  external `NPM_TOKEN` secret. A committed `.npmrc` maps the scope to the registry and sets
  `min-release-age=7` (supply-chain cooldown). Note: GitHub Packages requires consumers to
  authenticate even for public installs, so the `bash install.sh` clone path stays the
  friction-free primary channel.

## [0.3.0] - 2026-07-05

### Added

- **Forge Preflight** — a deterministic, math-first layer that runs BEFORE tokens are spent,
  on the premise that an LLM is a fixed-capacity stochastic predictor: size the task to the
  model, fill the context, detect assumptions. All advisory, never blocks.
  - **Assumption detector** (`forge preflight`, UserPromptSubmit hook): scans a task for code
    identifiers/files the repo doesn't define — what the model would otherwise ASSUME — and
    surfaces the known-unknowns so it asks instead of confabulating. The research whitespace.
  - **Complexity routing** (`forge route`): recommends the cheapest CAPABLE model
    (Haiku → Sonnet → Opus → Fable) from code-task signals (files, fan-out, churn, past-mistake
    density, ambiguity). `forge route gateway` emits a LiteLLM config for real auto-routing.
  - **Decomposition** (`forge scope`): a zero-dep import graph → connected components →
    independent clusters (run as separate sessions) + the coupled files you didn't name.
  - **Design-quality**: emitted AI-UX rules (anti-slop, WCAG, functional empty states, specific
    errors, confidence/transparency, pattern selection) + `forge uicheck` (exact WCAG contrast
    math) + a calibrated frontend-verifier that ASSERTS only the deterministic and keeps
    hierarchy/taste ADVISORY (the fix for hallucinated UI audits).
  - Cross-tool via `preflight_check` / `route_task` / `scope_files` MCP tools.

## [0.2.0] - 2026-07-05

### Added

- **Forge Cortex** — self-correcting project memory. Detects a genuine recurring mistake
  on this repo (test-fail→fix, revert, symbol thrash, explicit human undo), distills a
  structured lesson, and re-confirms it against independent outcomes — with an
  anti-self-reinforcement lifecycle (`Beta` confidence + decay; injection never confirms;
  a green build always wins) so a wrong lesson decays out instead of ossifying.
  `forge cortex`, `forge cortex why <symbol>`.
- Ambient hooks (fail-safe, never block): capture signals during a session, distill at
  `Stop`, inject learned lessons at `SessionStart`, and a `PreToolUse` advisory before a
  risky edit.
- Local error predictor (heuristic + a tiny logistic model) gated by an AUC-PR kill-switch
  — it only ships if it measurably beats the heuristic; otherwise it falls back or disables.
- Cross-tool: lessons inlined into `AGENTS.md` + a zero-dependency MCP server
  (`forge cortex-mcp`, registered in `source/mcp.json`).
- Optional LLM lesson distiller (`ENABLE_CORTEX_DISTILL=1`) — replaces the deterministic
  template with a real distilled lesson via `claude -p`.
- `forge doctor` reports Cortex lesson state; `forge catalog` lists Cortex.

## [0.1.0] - 2026-07-05

### Added

- Cross-tool config emitter (`forge sync`) — one source → each tool's native format; three
  install channels (Claude plugin + marketplace, installer, npm); `forge doctor`; code-graph
  (`atlas`); `lean` discipline; guard/skill/crew layers.
- Verification layer: `forge verify` (tests + hallucinated-symbol catch + provenance),
  doom-loop breaker guard, bias-safe `independent-reviewer` agent.
- Security gate: `forge scan` (skill-gate), `secret-redact` guard, structured
  `permissionDecision` in `protect-paths`, `forge harden` (gitleaks + sandbox).
- Cross-tool MCP emit; portable memory (`forge brain` / `forge remember`); design-taste
  menu (`forge taste`); `forge spec` spec-lock + OpenSpec wiring; MCP ~6-server hygiene
  check; coverage + type-checking (`tsc --checkJs`); 2026 production-standard rules;
  OWASP-LLM / NIST SSDF / SLSA control mapping.

[Unreleased]: https://github.com/CodeWithJuber/forgekit/compare/v2.7.0...HEAD
[2.7.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/CodeWithJuber/forgekit/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.32.0...v2.0.0
[1.32.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.31.0...v1.32.0
[1.31.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.30.0...v1.31.0
[1.30.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.29.0...v1.30.0
[1.29.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.28.0...v1.29.0
[1.28.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.27.0...v1.28.0
[1.27.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.26.0...v1.27.0
[1.26.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.25.0...v1.26.0
[1.25.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.24.0...v1.25.0
[1.24.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.23.0...v1.24.0
[1.23.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.22.0...v1.23.0
[1.22.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.21.0...v1.22.0
[1.21.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.20.0...v1.21.0
[1.20.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.5...v1.20.0
[1.19.5]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.4...v1.19.5
[1.19.4]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.3...v1.19.4
[1.19.3]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.2...v1.19.3
[1.19.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.1...v1.19.2
[1.19.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.19.0...v1.19.1
[1.19.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.18.0...v1.19.0
[1.18.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.17.1...v1.18.0
[1.17.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.17.0...v1.17.1
[1.17.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.16.0...v1.17.0
[1.16.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.15.0...v1.16.0
[1.15.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.14.1...v1.15.0
[1.14.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.14.0...v1.14.1
[1.14.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.13.1...v1.14.0
[1.13.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.13.0...v1.13.1
[1.13.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.12.4...v1.13.0
[1.12.4]: https://github.com/CodeWithJuber/forgekit/compare/v1.12.3...v1.12.4
[1.12.3]: https://github.com/CodeWithJuber/forgekit/compare/v1.12.2...v1.12.3
[1.12.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.12.1...v1.12.2
[1.12.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.12.0...v1.12.1
[1.12.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.11.0...v1.12.0
[1.11.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.10.0...v1.11.0
[1.10.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.9.1...v1.10.0
[1.9.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.7.4...v1.8.0
[1.7.4]: https://github.com/CodeWithJuber/forgekit/compare/v1.7.3...v1.7.4
[1.7.3]: https://github.com/CodeWithJuber/forgekit/compare/v1.7.2...v1.7.3
[1.7.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.4.3...v1.5.0
[1.4.3]: https://github.com/CodeWithJuber/forgekit/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.3.2...v1.4.0
[1.3.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/CodeWithJuber/forgekit/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/CodeWithJuber/forgekit/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/CodeWithJuber/forgekit/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.32.1...v1.0.0
[0.32.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.32.0...v0.32.1
[0.32.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.31.0...v0.32.0
[0.31.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.28.0...v0.29.0
[0.28.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.27.4...v0.28.0
[0.27.4]: https://github.com/CodeWithJuber/forgekit/compare/v0.27.3...v0.27.4
[0.27.3]: https://github.com/CodeWithJuber/forgekit/compare/v0.27.2...v0.27.3
[0.27.2]: https://github.com/CodeWithJuber/forgekit/compare/v0.27.1...v0.27.2
[0.27.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.26.2...v0.27.0
[0.26.2]: https://github.com/CodeWithJuber/forgekit/compare/v0.26.1...v0.26.2
[0.26.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.26.0...v0.26.1
[0.26.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.23.2...v0.24.0
[0.23.2]: https://github.com/CodeWithJuber/forgekit/compare/v0.23.1...v0.23.2
[0.23.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.23.0...v0.23.1
[0.23.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.21.1...v0.22.0
[0.21.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.21.0...v0.21.1
[0.21.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.12.4...v0.13.0
[0.12.4]: https://github.com/CodeWithJuber/forgekit/compare/v0.12.3...v0.12.4
[0.12.3]: https://github.com/CodeWithJuber/forgekit/compare/v0.12.2...v0.12.3
[0.12.2]: https://github.com/CodeWithJuber/forgekit/compare/v0.12.1...v0.12.2
[0.12.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/CodeWithJuber/forgekit/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/CodeWithJuber/forgekit/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/CodeWithJuber/forgekit/releases/tag/v0.1.0

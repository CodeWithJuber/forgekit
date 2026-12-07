# @codewithjuber/agent-harness

Runs a coding task through a model you choose, under a policy your team reviewed: the policy
decides every tool call, risky calls wait for a person, one spend ledger caps cost across
processes, a verifier decides whether the task is done, and every step is recorded in a trace
you can replay and audit. A command line, `agent-harness`, and a library. Node.js 22 or later, ES
modules only, no npm dependencies; Python 3 for some features (see "When Python is needed").

Not yet published to npm. The install line below is what it will be once it is. The same core
exists in forgekit as `forge harness`, which adds host wiring, jobs, extensions, skills, memory
and forgekit's verify gate.

## Who it is for

People who want to point a model at a repository with limits they can read and enforce, rather
than give an agent their shell. The model reaches the project only through three tools:
`list_files`, `read_file` and `write_file` (plus, with Code Mode on, `run_script`, which calls
those same tools from a sandbox). There is no tool that runs a command.

## How a run works

1. `agent-harness init` writes `harness/` in the project: `policy.yaml`, `routing.yaml`,
   `budgets.yaml`, `jobs.yaml` and `lockfile.json` (JSON, which is also valid YAML).
2. A person reviews them and runs `agent-harness trust`.
3. `agent-harness run "<task>" --accept "<criterion>"` sends the task to a model route. Each tool
   call the model makes passes the policy gate; each step, decision and result is recorded.
4. When the model says it is done, the verifier decides. Only a passing verification ends a run
   with status `done`.

The default route is a local Chat Completions server, `http://127.0.0.1:11434/v1` with model
`qwen2.5-coder:7b`, free and with no key; start one yourself, or add your own routes to
`harness/routing.yaml` (any endpoint that speaks Chat Completions with tool calls).

## Safety model

This is what the copied files do (`src/harness_config.js`, `harness_router.js`,
`harness_policy.js`, `harness_spend.js`, `harness_tools.js`, `harness_codemode.js`,
`harness_sandbox.js`, `harness_verify.js`, `harness_trace.js`); read them for the details.

- **The policy is bound by a trust digest.** `trust` records the SHA-256 of `policy`, `routing`,
  `budgets` and `jobs` for this checkout, outside the project. A run, `status` or `resume` with
  controls that differ from the trusted digest is refused ("Review harness/ and run
  agent-harness trust in this worktree"), so a checked-in policy from someone else does nothing
  until a person here reviews and trusts it. `init` trusts on its own only the files it has just
  created.
- **Remote routes need a pinned fingerprint.** A route's fingerprint is the SHA-256 of all its
  settings, plus `@VARIABLE` when it names the variable that holds its API key. Every route but
  the built-in local default must have its fingerprint (`agent-harness routes` prints it) listed
  in `FORGE_HARNESS_TRUSTED_ROUTES`; the key variable is read only after the pin matches. A route
  URL must be `https` (`http` only on loopback) with no user, password, query or fragment.
- **The policy decides every tool call.** Each profile (`coder`, `reviewer`, `researcher`,
  `analyst`, `browser`) has a trust stage from 1 to 7 and a tool table (`denied`, `restricted`,
  `approval`, `allowed`, `sandbox`). A tool not named in the table may only make bounded reads;
  early stages refuse writes, and anything irreversible needs stage 5. Arguments are checked
  against the tool's schema (an unsupported schema keyword fails closed) and the tool's own
  validator. The default `coder` profile reads freely and writes under restrictions.
- **Approvals.** A call that needs one stops the run with status `approval_pending`. The approval
  is bound to the run, profile, attempt, tool and exact arguments; it expires (10 minutes by
  default), is used once, and can require two or three different people (`--by <name>`). One
  denial denies. Arguments that look like a secret are refused rather than stored for review.
  Grant with `agent-harness approvals grant <id>`, then `agent-harness resume <run-id>`.
- **One spend ledger, one daily ceiling.** Before each priced model call, the harness reserves
  the call's maximum cost in one SQLite ledger in the user state folder, in a transaction that
  locks the ledger for writing, so parallel processes and worktrees cannot overspend together.
  The daily ceiling counts every project of this user for the UTC day; the project ceiling is
  shared by its worktrees. Both, and each run's cost budget, default to 0 in
  `harness/budgets.yaml`, so a priced route is refused until you set them. A call the provider
  refuses up front (HTTP 400, 401, 403, 404, 422 or 429) is charged nothing; any other failure,
  and a crash before the call is settled, keeps the whole reservation.
- **Tools stay inside the workspace.** Paths are workspace-relative; `..`, names that start with
  a dot, symbolic links, hard-linked files, files the protect-paths rules treat as secrets (`.env`
  files, keys, credentials), `harness/`, `node_modules` and the user state folder are refused.
  Files are text up to 128 KiB. A write refuses secret-shaped content, must name the SHA-256 of
  the file it replaces (`null` creates a new file and never replaces one), and is published
  atomically.
- **The sandbox for Code Mode.** With `codeMode: true` in the policy, the model may send one
  script instead of many tool calls. It runs in a fresh JavaScript context inside a separate
  Node.js process under the permission model: no file access, child processes, workers, addons
  or WASI, an empty environment, a 128 MB heap, imports refused and the network APIs removed.
  Every tool call it makes passes the same gate, and the parent kills it at its time, call or
  output limit. A Node.js without the permission model runs no script.
- **A verifier that fails closed.** The default verifier, `receipt`, accepts only a signed test
  receipt, and file `assertions` must first rule out the project's test suites; both need forge's
  verify gate, which this package does not have, so **both fail closed here**. The one verifier
  that can pass a run in this package is a **pinned container check** (`verifier set` or
  `--verifier`): Docker or Podman, an image pinned by `sha256` digest and already pulled, run
  offline (`--network=none`), read-only, as user 65534 with every capability dropped and memory,
  CPU and process limits, over a copy of the files git lists (without `.git`, `harness/`, secret
  and credential files). A library caller may instead pass its own `receipt` adapter to
  `runHarnessCore`.
- **Replayable, audited traces.** Each run is recorded event by event, each event's digest
  covering the one before, with tool output redacted before it is kept. `replay <id>` checks the
  chain (it catches corruption and truncation, not someone who can rewrite the state folder);
  `replay --rerun <id>` runs the recorded run again against the current harness with every tool
  output served from the trace, writing and running nothing, and exits 1 when the outcome
  differs; `audit <id>` fails when a registered tool never ran. A run marks each effect before it
  starts, so after a crash `recover <id>` reports an interrupted action instead of repeating it.
- **A kill switch.** A pause set for this project (by `forge harness pause`) stops runs here too;
  a pause record that cannot be read counts as a pause.

### Where state is kept

Everything but `harness/` lives in the user state folder: `$FORGE_HOME`, else
`$XDG_STATE_HOME/forgekit`, else `~/.local/state/forgekit`. It must be outside the project. The
folder is forgekit's on purpose: this package and `forge harness` share the trust records,
approvals, run traces and the one spend ledger, so a daily ceiling covers both.

- `harness-activation/<hash>.json`: the trusted digest of each checkout (and `.verifier`, a bound
  container check);
- `harness/<hash>/approvals/`: approvals and their decisions;
- `harness-runs/<hash>/`: run records and their steps;
- `harness-spend/spend.sqlite`: the spend ledger.

## When Python is needed

Python 3 with SQLite, found on `PATH` outside the project and run isolated (`-I -B`), for:

- **YAML syntax** in `harness/*.yaml` (also needs PyYAML). JSON needs nothing, and `init` writes
  JSON. Without it: "Install PyYAML for YAML syntax or supply a JSON document".
- **The spend ledger**: any route with a price, and `stats`. Without it a priced call fails with
  `spend_ledger_unavailable` and `stats` exits 1.
- **The native denial audit** that `stats` reads, which only forgekit's host hooks write.

Without Python, JSON controls, free routes and every other subcommand work. `git` on `PATH` is
needed for the spend ledger and the container check; `docker` or `podman` for the container
check.

## Install

```sh
npm install @codewithjuber/agent-harness
```

## Usage

### Command line

Run it in the project (the git checkout that holds the current folder):

```sh
agent-harness init
agent-harness routes
agent-harness verifier set container.json
agent-harness run "Fix the retry bug" --accept "Retry tests pass"
agent-harness approvals list
agent-harness approvals grant <approval-id> --by alice
agent-harness resume <run-id>
agent-harness show <run-id>
agent-harness replay --rerun <run-id>
```

| Subcommand | What it does |
| --- | --- |
| `init` | Write `harness/` and trust it when it created all five files. |
| `trust` | Trust the current controls for this checkout. |
| `status` | The trusted controls: mode, profiles, digest, effort and model profiles. |
| `routes` | Each route with its fingerprint and whether it needs a pin. |
| `verifier [show]`, `verifier set <container.json>`, `verifier clear` | The container check bound to this checkout. |
| `run "<task>" [--accept "<criterion>"]… [--id <id>] [--profile <name>] [--priority P0-P3] [--verifier <spec.json>]` | Start a run. |
| `resume <id> [--verifier <spec.json>]` | Continue a stopped run (for example after an approval). |
| `show <id>`, `steps <id> [<n>]` | The run record; its steps, or one step. |
| `replay <id> [--rerun]`, `audit <id>`, `recover <id>` | See "Safety model". |
| `expect <id> <expected.json>` | Check the tools the run called against `{mode: "exact" \| "in-order" \| "any-order", steps: [{tool, args?, optional?}], allowExtra?}`. |
| `stats`, `prune` | Run and spend statistics; drop the payloads of finished runs older than 30 days (their digests stay). |
| `approvals [list]`, `approvals get <id>`, `approvals grant\|deny <id> [--by <name>]` | Approvals for this project. |

Every subcommand prints JSON. Exit status: `0` when done; `1` when a run ends in any status but
`done`, an audit, rerun or `expect` check fails, or on any error, which is printed as one line
starting `agent-harness:`. `agent-harness --help` lists the subcommands and `--version` prints
the version.

### Library

```js
import { runHarnessCore } from "@codewithjuber/agent-harness";
import { initHarness } from "@codewithjuber/agent-harness/config";
import { harnessRouteFingerprint } from "@codewithjuber/agent-harness/router";
import { auditHarnessRun, replayHarnessRun } from "@codewithjuber/agent-harness/trace";

initHarness(root); // harness/ written and trusted
const run = await runHarnessCore(
  root,
  { task: "Close the sample ticket", acceptance: ["ticket.txt contains closed"] },
  {
    verifier: {
      mode: "container",
      runtime: "docker",
      image: "registry.example.org/team/check@sha256:<64 hex digits>",
      command: ["/bin/sh", "check.sh"],
    },
  },
);
run.status; // "done" only when the container check passed
replayHarnessRun(root, run.id).verifiedChain; // true
```

The fourth argument of `runHarnessCore` takes adapters, each of which only adds to a run:
`receipt` (`{check, suites}`, your own verify gate), `memory`, `slices`, `extensions` and
`skills`. `./config` exports `initHarness`, `trustHarness`, `loadHarnessConfig`,
`localVerifier` and `harnessBudget`; `./policy` `approvalStore` and `defaultHarnessPolicy`;
`./router` `harnessRouteFingerprint` and `describeHarnessRoutes`; `./verify`
`createHarnessVerifier` and `validateContainerVerifier`; `./trace` the run records.

## Network use

Only to the model routes in `harness/routing.yaml`; the default route is on loopback. The
container check runs with networking off and never pulls an image.

## Files it writes

`harness/` (by `init`), the files the model writes through `write_file` (with a short-lived
lock and temporary file named `.forge-write-…` beside each one), and the user state folder
above. The container check works in a temporary folder named `forge-harness-check-…` and names
its container `forge-harness-<uuid>`.

## Environment variables

- `FORGE_HARNESS_TRUSTED_ROUTES`: the reviewed route fingerprints, comma-separated.
- The variable each route names in `apiKeyEnv`: that route's API key, read after its pin matches.
- `FORGE_HOME`, `XDG_STATE_HOME`, `HOME` (`USERPROFILE` on Windows): where the user state folder
  is.
- `PATH`: where `git`, `python3`, `docker` and `podman` are found; entries inside the project
  are skipped.
- `XDG_RUNTIME_DIR`: passed to the container runtime.
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in `--help`.

The `FORGE_` names are forgekit's on purpose, so one setting serves `forge harness` and this
package. The copied files also hold code that reads `FORGE_DEBUG`, `FORGE_AUTHOR` and
`FORGE_LEDGER_ONLY`; neither the command line nor the exports reach it.

## Limits

- No host wiring, supervision of Claude Code or other agents' own tools, jobs, council,
  extensions, approved skills, memory or controls report: those are `forge harness`. The
  `nativeMode` and `hosts` keys in `policy.yaml` have no effect here.
- Two messages name subcommands this package does not have: a route that cannot be reached
  suggests `agent-harness supervise off`, and `init` over existing files suggests
  `agent-harness connect --hosts`. Neither is needed without host wiring.
- No command-running tool. A task that needs tests run needs the container check to run them.
- The container check's passing path is tested only with Docker and an opt-in image; in this
  package's own test run that test is skipped.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `agent-harness`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to start a supervised run,
show what it did and list what waits for approval. Granting approvals and trusting controls
stay with the person. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install agent-harness@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/`, `global/` and `test/` are copied unchanged from it, and `package.json`,
`brand.json`, `bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please
open issues and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/agent-harness/blob/main/LICENSE).

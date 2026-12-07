# Supervised coding runs

ForgeKit can run a task through a model, a gated tool registry and a verifier. The CLI, local dashboard, ForgeKit MCP server and job worker use the same executor. A run ID identifies its task, decisions, tool calls, usage and final evidence. A model saying it has finished starts verification.

[![A supervised task branches into a policy-checked tool call or verification, with a bounded repair path](diagrams/supervised-run.svg)](https://jubershaikh.com/forgekit/diagrams/supervised-run.html)

## Start with your coding hosts

Use a checkout of the project you want to work on. Install this version of the ForgeKit CLI on your PATH. Use Node 22+ and a Python installation outside the project with SQLite support. The Codex configuration check uses Python 3.11+ for TOML. Generated control files use JSON syntax, which is valid YAML. Install PyYAML for the selected interpreter if you want to use indented YAML syntax.

```sh
forge harness init --hosts claude,codex,kimi --supervised
forge harness status
forge harness drift --hosts claude,codex,kimi
forge harness routes
```

Select only the clients used by this checkout. With `forge harness init --supervised`, ForgeKit uses recorded host choices or detects project configuration. A new checkout with no host markers receives generic MCP setup. Use `--hosts generic` explicitly for a client with its own stdio configuration. `forge harness init` also supports CLI-only work.

Fresh initialization creates five files under `harness/` and records a private activation for this checkout. Review version-controlled configuration from another checkout, then run `forge harness trust` locally. Review and repeat trust after changing the four control files. The lockfile uses separate per-extension approval. To add hosts to an existing trusted harness, run `forge harness connect --hosts claude,generic`. Existing host choices and the project’s current mode are preserved. When it adds host names, the command writes the policy as JSON-compatible YAML. To switch an existing host-led project into supervised mode, change `nativeMode` in `harness/policy.yaml` to `supervised`, review the change and run `forge harness trust`.

| File | What the team chooses |
| --- | --- |
| `policy.yaml` | Profiles, stages, tool permissions, native host mode, optional memory scopes, trusted extension hooks, and the optional base effort and per-model profiles. |
| `routing.yaml` | OpenAI-compatible Chat Completions endpoints, model IDs, step types, strength, request limits, prices and, where needed, the effort a route takes. |
| `budgets.yaml` | Per-priority turns, tokens, elapsed milliseconds, tool calls, cost, repairs and context window, plus daily and total project spend ceilings. |
| `jobs.yaml` | Cron jobs, missed-run behavior and named condition or authenticated webhook triggers. |
| `lockfile.json` | Names, exact versions, workspace directories and reviewed digests of extension packages. |

Use `--supervised` for a project whose native pre-tool hooks should send work through ForgeKit. The ordinary `parallel` mode leaves the existing coding client in charge while the CLI and MCP harness remain available. A native hook can mediate the events the host actually sends. An editor operation, shell, provider call or another MCP client outside that channel still has its own permissions and billing.

| Host | Activation and boundary |
| --- | --- |
| Claude Code | Open the trusted checkout with the ForgeKit CLI on PATH. Project hooks are in `.claude/settings.json`. Enable the project’s `forge-cortex` entry in `.mcp.json` if Claude prompts. Check the connection in the client with `/mcp`. |
| Kimi Code | Trust the workspace. Run the printed `/plugins install /absolute/path/to/forgekit` command, then `/reload`. The native plugin is per user. The project MCP file is `.kimi-code/mcp.json`. |
| Local Codex | Open a trusted project and inspect the generated commands in `/hooks`. The MCP config and native hooks are under `.codex/`. |
| Gemini CLI, Cursor, Copilot | Select the host at setup. ForgeKit translates the supported pre-tool events into the client’s deny or allow response. Trust, reload, cloud availability and tool naming are client-specific. |
| Other stdio MCP hosts (`generic`) | Copy the registration printed by setup into the client. It runs `forge` with arguments `["cortex-mcp"]` and `FORGE_ROOT` set to the checkout’s absolute path. Connect to the server in that client. For a shell-only agent, invoke `forge harness run` from the checkout. |

In supervised projects the ForgeKit MCP server accepts those two harness tools. An MCP run accepts `task` and an optional array of `acceptance` strings. Approval administration, extension review, route trust and memory sharing are operator commands. The client hook fixtures and the read-only drift check exercise six host dialects. A green drift report establishes the managed entries on disk. The [host matrix](INTEGRATIONS.md) records separate native-client delivery results.

The [native acceptance results](INTEGRATIONS.md#supervise-a-coding-run) record client versions, first-prompt delivery and blocked writes.

### Check a normal prompt

After starting a model route and configuring verification, ask the host an ordinary project question such as “Find the retry limit in this repo and report its source.” In Claude Code, Codex and Kimi, look for the run tool in the client transcript. In another stdio client, call `forge_harness_run` with `{"task":"Find the retry limit","acceptance":["Report the limit and its source"]}`. Use the returned ID with `forge_harness_status` as `{"id":"<run-id>"}`. External shell or editor actions are mediated only when the host supplies a supported hook.

Run `forge dash` from the checkout to inspect host setup. With a trusted harness and a running model route, choose **New run**, enter the task and optional acceptance criteria, then choose **Start run**. Follow its ID in **Runs**. A setup check tests configuration. A completed run also has a verification outcome. [Dashboard guide](GUIDE.md#project-dashboard)

### Hook coverage by host

The table comes from ForgeKit’s host adapters. Each cell shows the client event that implements the behavior. A dash indicates that the adapter has no matching event with that capability. For a generic MCP client, invoke the two supervised tools directly.

<!-- forge:render:host-hooks:begin (generated by `forge docs render` — do not edit) -->
| Host           | Adds context at prompt submission | Checks tools before execution                              | Adds context after a tool failure | Snapshots state before compaction |
| -------------- | --------------------------------- | ---------------------------------------------------------- | --------------------------------- | --------------------------------- |
| Claude Code    | `UserPromptSubmit`                | `PreToolUse`                                               | `PostToolUseFailure`              | `PreCompact`                      |
| Codex          | `UserPromptSubmit`                | `PreToolUse`                                               | —                                 | `PreCompact`                      |
| Gemini CLI     | `BeforeAgent`                     | `BeforeTool`                                               | —                                 | `PreCompress`                     |
| Cursor         | —                                 | `beforeShellExecution`, `beforeMCPExecution`, `preToolUse` | `postToolUseFailure`              | `preCompact`                      |
| GitHub Copilot | —                                 | `preToolUse`                                               | `postToolUseFailure`              | `preCompact`                      |
| Kimi Code      | `UserPromptSubmit`                | `PreToolUse`                                               | —                                 | `PreCompact`                      |
| OpenCode       | `UserPromptSubmit`                | `PreToolUse`                                               | —                                 | —                                 |
| Devin          | `UserPromptSubmit`                | `PreToolUse`                                               | —                                 | —                                 |
<!-- forge:render:host-hooks:end -->

### What the hooks add to a native session

Beside the gates, the hooks carry the harness changes LangChain measured on Terminal Bench 2.0
(52.8% to 66.5% with the model held fixed: loop detection, a pre-completion check, local context,
budget warnings, build and verify guidance), plus post-edit diagnostics and a compaction
snapshot. Each is model-visible context, never a new block, and each has its own switch. A host
sees the context of the events that can carry it (the table above; Kimi's post-tool events
cannot, so its tool-time nudges are not shown):

| Moment | What the model reads | Switch |
| --- | --- | --- |
| Session start (not a resume) | The stack, the test command and `forge verify`, a map of the working directory, and the node, python3, git and test-runner versions | `FORGE_LOCAL_CONTEXT=0` |
| After an edit | The edited file's diagnostics, the first 40 lines; after the 4th edit of one file (then every 4th), a nudge to re-read the error and the task and change approach | `FORGE_EDIT_DIAGNOSTICS=0`, `FORGE_LOOP_THRESHOLD` |
| Any tool call | At 50%, 75% and 90% of a time or tool-call budget, once each; a message queued with `forge steer` from another terminal | `FORGE_SESSION_MINUTES`, `FORGE_SESSION_TURNS`, `FORGE_STEER=0` |
| Before compaction | Nothing: the goal, edited files, last failure, decisions and open todos are written into `.forge/state.md`, which the compacted session reads back | `FORGE_COMPACT_SNAPSHOT=0` |
| Stop, when code changed | The once-per-session block also quotes the first request and the goal, and asks for a check of each requirement against what actually ran | `FORGE_SPEC_CHECK=0` |

The rules (`source/rules.json`, synced into `AGENTS.md`) describe the same loop: Plan & Discover,
Build (tests if none exist), Verify (run the tests, read the full output, compare against the
task, not your own code), Fix. [Details and limits](GUIDE.md#claude-code--fully-ambient)

The OpenCode row identifies the forwarded event, not proof of model-visible context.
In the OpenCode 1.18.31 smoke check, `experimental.chat.system.transform` ran but its appended
context did not reach the model. See the [integration matrix](INTEGRATIONS.md) for the CLI
dependency and advisory-only Stop handling.

## Select and verify a model route

The default route is the local Chat Completions endpoint at `http://127.0.0.1:11434/v1`, model `qwen2.5-coder:7b`. Start a compatible server and install that model yourself, or configure a route for your own model. Initialization makes no download or paid call. Endpoints must support the tool-call message format. Runtime credentials come from the environment variable named by the route.

After editing routing, run `forge harness trust` and inspect `forge harness routes`. A custom route requires its exact reviewed fingerprint, including a custom loopback route. Set `FORGE_HARNESS_TRUSTED_ROUTES` to the printed fingerprint, or a comma-separated list. For a route with `apiKeyEnv`, the printed pin includes `@VARIABLE_NAME`. Rotating the value in that variable preserves the pin. Changing its name requires reviewing the new pin. A paid deployment also needs positive per-run, daily and total project ceilings, with explicit input and output prices. Reservations account for parallel processes and linked worktrees. An ambiguous provider response can consume its entire reservation. Usage and estimates depend on the configured route prices.

For a repeatable fixture without a paid provider, run the following in the ForgeKit source checkout. The router test starts an ephemeral HTTP server on loopback, captures the outbound Chat Completions request and returns a structured tool call. The loop tests use synthetic models and controlled verifiers. The default route need not be running for either test.

```sh
node --test --import ./test/_setup.js test/harness_router.test.js test/harness_loop.test.js
```

## A first verifiable run

This example uses a new disposable Git repository with the local model route running. The task has one observable requirement. Because this example repository declares no test suite, the operator can bind its verifier to a specific file assertion.

```sh
git init -q
forge harness init
printf '%s\n' '{"status":"ready"}' > issue.json
cat > check-ready.json <<'JSON'
{
  "mode": "assertions",
  "runId": "ready-example",
  "task": "Read issue.json and report its status.",
  "acceptance": ["status equals ready"],
  "assertions": [
    {"criterion": 0, "path": "issue.json", "jsonPath": ["status"], "equals": "ready"}
  ]
}
JSON
forge harness run "Read issue.json and report its status." \
  --id ready-example --accept "status equals ready" --verifier check-ready.json
forge harness show ready-example
forge harness replay ready-example
```

Read `status`, `reason`, `evidence` and `usage` together. For a dedicated registry smoke run use `forge harness audit RUN_ID`. It returns a nonzero status and lists any registered tool that the run never executed. A focused task can pass its own verification with tools still unused. A completed file assertion proves the listed property. For a normal project with tests, choose an appropriate verifier.

| Verifier | Evidence and usage |
| --- | --- |
| Default `receipt` | Run `forge verify` on a checkout whose tests you trust. The harness accepts an authenticated passing suite receipt for the current checkout and code state. A subsequent edit invalidates that proof. The receipt identifies the suites and their exit results. A run in a worktree (a parallel job or an eval attempt) has no receipt of its own. It is verified by the project checkout's receipt only while the worktree is the same commit with no edits, so the receipt never vouches for a worktree's edits. A task that edits files needs the `container` verifier, in a worktree as in the checkout. |
| `assertions` | The operator supplies the task, run ID, ordered acceptance list and exactly one assertion per criterion. Supported checks compare exact UTF-8 bytes, SHA-256 or a JSON path and value. Declared project suites require the receipt or isolated executable verifier. |
| `container` | Supply a pinned OCI image and explicit command, for example `{"mode":"container","runtime":"docker","image":"registry.example.org/team/review@sha256:<64-hex-digest>","command":["/bin/sh","check.sh"],"timeoutMs":30000}`. Substitute an actual preloaded image digest and a check present in the checkout. The verifier runs a temporary copy under a non-root identity with resource limits and network disabled. The image must already contain the dependencies its check needs. A missing runtime, changed input, timeout or failing exit is a failed verification. |

Use `--verifier path/to/spec.json` for a single CLI run. For repeated edits through MCP or a background worker, `forge harness verifier set container.json` binds a reviewed container verifier privately to this worktree. Inspect it with `forge harness verifier show` and remove it with `forge harness verifier clear`. The [verifier tests](../test/harness_verify.test.js) include a real Docker check gated by `HARNESS_REAL_CONTAINER=1` and a preloaded pinned image.

### Expected tool calls

A run can pass its verifier by a route you did not intend: it skipped the read it should have
made, or ran a tool it should not need. `forge harness expect RUN_ID expected.json` checks the
calls a recorded run made against the ones you expected, and exits 1 when they do not match.

```json
{
  "mode": "in-order",
  "allowExtra": true,
  "steps": [
    { "tool": "read_file", "args": { "path": { "match": "^src/.*\\.js$" } } },
    { "tool": "list_files", "optional": true },
    { "tool": "write_file" }
  ]
}
```

- **Modes**, as in Vertex AI's trajectory metrics: `exact` (the same calls in the same order,
  nothing else), `in-order` (the expected calls in this order, others allowed between them only
  with `allowExtra`), `any-order` (each expected call once, in any order). In `in-order` and
  `any-order`, an extra call is one that matches no expected step; a repeat of an expected call
  is not extra. `allowExtra` with `exact` is refused.
- **Steps**: `tool` is required; `optional: true` lets a step be missing; `args` compares each
  named argument with an exact value or `{ "match": "<pattern>" }`.
- **Patterns** use a regular-expression subset (literals, `.`, classes, `\d \w \s` and their
  negations, groups, `|`, `* + ? {n,m}`, `^ $`) run by forgekit's own matcher, whose time is
  linear in the input: no pattern can hang the check. Backreferences, lookaround, `\b` and flags
  are refused by name. Limits, all hand-set: 256 characters per pattern, a repeat count of 1000,
  2048 matcher states, 8192 compile steps, 4096 characters of argument value.
- **Reading the run**: calls the gate denied are left out, and so are the loop's own advisor
  consultations. Arguments that were cut or broken by redaction read as unreadable, and any
  argument check on them fails. A missing or pruned run is an error, not a pass.

The result gives `pass`, a `score` (matched required steps over required steps), and the
`missing`, `unexpected` and `outOfOrder` steps.

### When a supervised host is stuck

In a supervised checkout the host's own tools, including reads and the shell, are denied, so an agent cannot repair a broken model route itself. When `forge_harness_run` fails with `provider_failed`, its `reason` names the route, its model and address, the likely cause and the fix, built from the route's configuration only (the provider's reply is never read). An HTTP 404 from the default Ollama route usually means the model has not been pulled: `ollama pull qwen2.5-coder:7b`. Claude Code can still ask you a question while supervised; it cannot do anything else.

From a terminal in the checkout, either repair the route or hand the tools back to the host:

```sh
forge harness routes            # what the harness would call
# edit harness/routing.yaml, then
forge harness trust
# or, to work without the harness for now
forge harness supervise off     # back on later: forge harness supervise on
```

`supervise off` writes `nativeMode: parallel` into `harness/policy.yaml` and trusts exactly that change in one step. It refuses when the controls already differ from what was trusted, so it never trusts some other, unreviewed edit. The CLI harness (`forge harness run`) keeps working with supervision off.

## Gates, approvals and recovery

The default tool registry provides `list_files`, `read_file` and `write_file`. Writes use a matching previous SHA-256, or an explicit expected absence for a new file. The tools enforce scope, protected locations, symlinks, size and schema checks. An extension can add a reviewed read-only reference tool. The package does not expose a general-purpose terminal or deploy action to the model.

The gate evaluates the requested profile, stage (1–7), action risk and configured level. Levels are denied, restricted, approval, allowed and sandbox. An executor requesting the sandbox level must supply the corresponding containment. Trust and stage movement use evidence scoped to the installed route and actor profile. An approval binds the run, action, canonical arguments and policy, and expires. To handle a pending run:

```sh
forge harness approvals list
forge harness approvals get APPROVAL_ID
forge harness approvals grant APPROVAL_ID
forge harness resume RUN_ID
```

Use `deny` in place of `grant` to reject. For an interrupted process, `forge harness recover RUN_ID` inspects the writer and saved checkpoint. A checkpoint between operations can be resumed. A crash with a provider or effectful operation in flight reports an unknown outcome for reconciliation. Replaying the trace performs no tool calls. Use `forge harness stats` for run and project spend summaries and `forge harness prune` to remove eligible aged payloads while retaining audit digests.

## Memory and context

The model receives the task and acceptance criteria, applicable rules, ranked workspace slices and retrieved records inside a bounded context. Compaction pins the task, criteria and last verified result. SQLite stores episodes, semantic claims, procedures, links and an append-only history. The certainty levels L1, L2 and L3 distinguish inference, observation and qualifying proof. Secret-shaped content is refused. A proposed claim cannot become proven merely by citing unrelated passing tests.

```sh
forge harness memory stats
forge harness memory recall "retry policy"
forge harness memory review
forge harness memory history CLAIM_ID
forge harness memory graph CLAIM_ID 2
```

An operator can correct or contradict an item and inspect its history. For explicit sharing use `forge harness memory share CLAIM_ID team --team platform` or `forge harness memory share CLAIM_ID personal --personal`. These are scopes of the local memory database. Team replication, corporate identities and multi-user ACLs need a separate deployment. Existing Jira, Confluence, GitLab and document mirrors have their own identity scopes and refresh behavior. [Source configuration](AGENT-EVIDENCE.md)

### Long runs: a flat window that still remembers

A long run does not carry its transcript. It writes each step down and carries a short record:
1. **State to disk.** Every tool result is written once to the run's `steps/<n>.json`, with its inputs, output and digests. The window keeps it verbatim only until the next fold. The model can page any step back with the built-in `read_step` tool. An audit does not require that tool to have run.
2. **A flat window.** Each fold leaves **run notes**, one line per step: the tool, its target, and the result's first informative line (`step 12: read_file src/http.js: export const retries = 3;`). The notes take at most 15% of `contextTokens`, newest first. Older history that does not fit its slice shrinks to a line instead of vanishing. Every model turn logs a `context.window` event with the tokens it sent, so a flat window is checkable per run.
3. **Checkpoint and reset.** Every `compactEvery` turns (default 5, and at most 3 for high-risk work), the checkpoint folds all but the two newest history entries into notes and drops their full text from the record.
4. **Cheap recap.** The same checkpoint call returns a `summary` of what the run has established so far, citing step numbers. The coding model only reads that summary, which leads the notes slice; it never reads the transcript. To have a small model write it, give the checkpoint step its own route in `harness/routing.yaml` with `"steps": ["checkpoint"]`. A checkpoint that omits the summary keeps the previous one.
5. **Step log and resume.** `forge harness steps RUN_ID` lists the step log, and `forge harness steps RUN_ID 12` shows one step in full. A resumed run continues from its last durable checkpoint and never repeats a completed effect. A crash with an effect in flight is reported for reconciliation rather than replayed. `forge harness prune` removes step payloads together with the record's.

On a scripted 40-step run, the window stayed at 1,278–1,748 tokens, and all 40 facts read were still visible at the last step. Before these changes, 2 of 40 were visible, and the record held every payload.

### Code Mode: one script instead of many tool round trips

Models write code that calls tools more reliably than they emit long chains of separate calls, and the results in between do not need to pass through the model's context. Code Mode gives a run one extra tool for this, `run_script`. It is off by default. To turn it on, set `"codeMode": true` in `harness/policy.yaml`, review the change and run `forge harness trust`. A profile can still deny `run_script` by name.

The model sends `{code, description}`. `code` is an ES module whose default export is `async (tools) => result`:

```js
export default async (tools) => {
  const { entries } = await tools.list_files({ path: "logs" });
  const pages = await Promise.all(entries.map((e) => tools.read_file({ path: `logs/${e.name}` })));
  return pages.flatMap((p) => p.content.split("\n").filter((l) => l.startsWith("ERROR")));
};
```

- **The tools object.** It has one async function for each tool the run's policy shows, with the same name and argument object, plus `read_step` and `tools.log(...)`. `console.log` does the same as `tools.log`. A refused or failed call rejects with an `Error` whose `code` is `denied` or `failed`, and which carries `tool`, `reason` and `step`. Catch it to carry on, or let it end the script. `run_script` is not in the object, so a script cannot start another one. The system prompt describes the API and lists a JSDoc signature for each function, generated from the tool's `inputSchema`.
- **The same path as a direct call.** Each call goes to the harness over stdio, as newline-delimited JSON with ids. It passes the input hook, the policy gate and profile, the budget and the output hook. It counts against `toolCalls` and gets its own step file with `via: "run_script"` and `scriptStep`, numbered in the order the calls started. At most 4 calls run at once. A script cannot pause, so a call that needs human approval is refused inside it; make that call directly.
- **What comes back.** The model reads the script's status, a count and a one-line ledger of its calls (`#5 read_file ok 1203B; #6 write_file denied`), its log lines and its returned JSON. All of it fits within `scriptMaxOutputBytes`. The returned value gets the space the ledger and logs leave, and is cut to its head and tail when it does not fit. The full inner outputs stay in the step files. Page one back with `read_step` or `forge harness steps RUN_ID N`.
- **Containment.** The script runs in a fresh V8 context that holds only JavaScript built-ins: no `process`, `require`, `fetch`, timers or `Buffer`. Imports and code generation from strings are refused, and only strings cross into the context. The context runs in a separate Node.js process under the permission model. That process has no file access, no child processes or workers, an empty environment and 128 MB of heap, and it is killed at the time limit. On Node 20 to 24 the permission model does not confine sockets, so network access is refused in two layers.
  - **The context.** It is a realm of its own, created without a host object (`vm.constants.DONT_CONTEXTIFY`, or a null-prototype sandbox on older Node 20). No path through `globalThis`, `Object` or any function constructor leads to the host's `Function`.
  - **The process.** Before any script runs, it drops `fetch`, `WebSocket` and the module loaders (`process.getBuiltinModule`, `binding`, `dlopen`).

  An escape test pins the first layer. Before the fix, a script climbed from `globalThis.constructor` to the host's `Function` and opened a socket to a local server.
- **Budgets.** A budget class in `harness/budgets.yaml` can set `scriptTimeoutMs` (default 30000), `scriptMaxCalls` (default 50) and `scriptMaxOutputBytes` (default and maximum 20000, the cap of any tool output). A request can lower these limits but not raise them. A script that runs past its time is killed and reported as failed, and the run carries on. Calls past `scriptMaxCalls` are refused without running.
- **Telemetry.** Each script logs a `codemode.script` event with `calls`, `denied`, `errors`, `ms`, `returnedBytes` and `innerOutputBytes`. `forge harness stats` totals `scripts` and `scriptTokensSaved`, estimated per script as ceil(innerOutputBytes/4) − ceil(returnedBytes/4). The estimate counts tool output only. It leaves out the tokens of the script itself and the context resent on the turns a script replaces.

In the test fixture, a script listed 8 log files of about 3 KB each, read them all and returned the 2 error lines. Its 9 calls produced 28,244 bytes of output and the model read a 404-byte result, so an estimated 6,960 tokens (99%) stayed out of the window.

## Advisor

A cheap executor model runs the loop. A strong advisor model is consulted only at the moments that matter, within a budget. The executor drafts and the advisor checks, as in speculative decoding. Calls are routed by need, as in a mixture of experts. The advisor's guidance is kept in the run notes, which is a form of distillation. This is the harness's own advisor and works with any host. `forge advisor` configures a different feature, the advisor tool inside Claude Code.

The advisor is off unless `harness/policy.yaml` has an `advisor` key. Its model must be served by a route in `harness/routing.yaml` that takes the `advisor` step. List the step (or `*`) in the route's `steps`, or name the route in `chains.advisor`. Review the change, then run `forge harness trust`. `forge harness status` shows the resolved advisor, or `null`.

```json
"advisor": {
  "model": "big-model-id",
  "provider": "strong",
  "maxCalls": 3,
  "maxTokens": 12000,
  "triggers": ["ask", "failure", "loop", "checkpoint", "final"]
}
```

| Key | Meaning |
| --- | --- |
| `model` | Required. A model ID that a route serves. |
| `provider` | The id of the route that serves the model. Set it when more than one route serves that model. |
| `maxCalls` | Consultations per run, 1–50, default 3. Every trigger draws on this count. A malformed answer's single retry is part of the same consultation. |
| `maxTokens` | The most tokens one advisor call may use, 256–1,000,000, default 12000. It is also capped by what the run has left. |
| `triggers` | Which moments consult the advisor. The default is all five. |

Loading the controls refuses an unknown key, a value out of range, a model no route serves, or an ambiguous or ineligible route.

| Trigger | When it fires |
| --- | --- |
| `ask` | The executor calls the `ask_advisor` tool with `{question, context?}`. The tool is offered only with this trigger, and a profile can deny it by name. Once the run has used `maxCalls`, the tool returns a refusal that says so. |
| `failure` | The same tool fails twice in a row. A success, or a different tool failing, resets the count. |
| `loop` | The same tool is called with the same argument digest for the third time. A fourth identical call still ends the run as `stuck_repeat`. |
| `checkpoint` | A checkpoint returns the verdict `correct`. A `stop` verdict ends the run, so it is not advised. |
| `final` | The executor offers a final answer, and the advisor reviews it before the verifier runs. `revise` sends its fixes back to the executor for another round. `accept` passes the draft to the verifier, whose result decides the run. |

- **The brief.** The advisor reads a compact brief: the task and acceptance criteria, the running summary, the last 12 step notes, at most 600 characters of the last verification, the trigger reason and the executor's question or draft. It never receives a full tool output. It can name a step number for the executor to read with `read_step`.
- **The answer.** Advice is `{assessment, nextSteps[], risks[], stop?}`. A final review is `{verdict: "accept"|"revise", reasons[], fixes[]}`, and `revise` needs at least one fix. An almost-JSON answer is repaired as the checkpoint verdict is, then validated in the same way. A malformed answer is retried once with the reason. A second malformed answer is dropped and logged. A failed provider call is logged and not retried. An advisor failure never fails the run.
- **Untrusted, never permission.** Advice reaches the executor as a labelled message. The label says it is another model's output, grants no permission and cannot change the policy, tools or budgets. The advisor's calls carry no tools, and any tool calls in its reply are ignored. Every tool call still goes through the gate. `stop: true` is passed on as a suggestion to finish. It does not end the run.
- **Steps and notes.** Each consultation is a step with `via: "advisor"`, its `trigger` and `outcome`. `ask_advisor` steps use the tool's name, and the harness's own consultations use `advisor`. The step's note joins the run notes when the history is folded. `ask_advisor` does not take the gate's executor path, and a script cannot call it. An audit does not require it to have run.
- **Accounting.** Advisor calls go through the same router, trust pins and spend ledger as the executor, pinned to the advisor's route. Their tokens and cost are added to the run's `usage.tokens` and `usage.costUsd`. They are also counted separately in `usage.advisorCalls`, `usage.advisorTokens` and `usage.advisorCostUsd`. Each call may use only what the run's budget has left. A call that reaches the token or cost limit ends the run as `budget_exhausted`. A call cancelled in flight is charged its whole reservation.
- **Telemetry.** Each consultation logs `advisor.consulted` with `trigger`, `outcome` (`advice`, `accept`, `revise`, `dropped` or `failed`), `tokens`, `costUsd`, `ms`, `attempts` and `step`. A trigger that fires with no budget left logs `advisor.refused` with the reason. `forge harness stats` adds `advisorCalls`, `advisorTokens`, `advisorCostUsd`, `advisorCostShare` (advisor cost as a share of all run cost), `advisorTriggers` and `advisorFinal` (counts of `accept` and `revise` verdicts). Retention keeps the trigger, outcome and spend.

With no advisor configured, a run's events, usage fields and tools are the same as before. A test pins this against an existing scenario's event sequence. The [advisor tests](../test/harness_advisor.test.js) check when each trigger fires, the `maxCalls` refusal, draft, revise and accept, and a failed verification after an `accept`. They also check the retry, advice that claims to grant permission, and separate accounting against the budget.

## Budget notes, effort per step and model profiles

These are the loop's share of the harness changes LangChain measured on Terminal Bench 2.0 (52.8% to 66.5% with the model held fixed). The host hooks carry theirs, listed under [What the hooks add to a native session](#what-the-hooks-add-to-a-native-session).

**Budget notes.** Each budget the run was given counts down: steps (`turns`, every model call counts), time (`milliseconds`), `tokens`, tool calls (`toolCalls`) and cost (`costUsd`). At 50%, 75% and 90% of one, the next coding turn reads a note saying what is left of it, once per threshold: `6 steps left: finish the required work and verify.` A jump past two thresholds says only the higher one. Budgets that cross on the same turn share one note, in that order: `4 min / 1200 tokens / 3 tool calls / $0.40 left: finish the required work and verify.` A budget the run was not given gets no note, so a run started with no budget gets none, and a cost budget of 0 (free routes only) is not counted down. `forge harness run` passes its priority class from `budgets.yaml`, which sets all of them. Each crossing logs `budget.warned` with `budgetName` (`steps`, `time`, `tokens`, `tool calls` or `cost`) and `threshold`. These notes replace the earlier one that every turn repeated from 70% of any budget.

**Effort per step (the reasoning sandwich).** Set a base level in `harness/policy.yaml`, for example `"effort": "high"`, then run `forge harness trust`. Without it, no effort is sent. The run's opening turn (planning), every checkpoint, and the turn that reads a failed verification run one level higher (`high` becomes `xhigh`, and `max` stays `max`). The coding and tool turns in between run at the base. An advisor's final review is a verify step, and its other consultations are checkpoints. LangChain measured this shape: xhigh, high, xhigh scored 66.5%, against 63.6% for high throughout and 53.9% for xhigh throughout.

The router sends the level in the field the route's endpoint takes, clamped to the levels its model accepts: the highest one at or below the level asked for.

| Route | Field | Levels |
| --- | --- | --- |
| `api.anthropic.com`, Claude Fable, Mythos 5.x, Opus 5.5/5/4.8/4.7, Sonnet 5.5/5, Haiku 5.5 | `output_config.effort` | low to max |
| `api.anthropic.com`, Claude Opus 4.6, Sonnet 4.6, Mythos Preview | `output_config.effort` | low, medium, high, max |
| `api.anthropic.com`, Claude Opus 4.5 | `output_config.effort` | low, medium, high |
| `api.openai.com`, `gpt-5` family (`-mini`, `-nano`, `-codex`), `o3`, `o3-mini`, `o4-mini` | `reasoning_effort` | low, medium, high |
| Any other route or model (Claude Sonnet 4.5 and Haiku 4.5 included) | none | — |

A route can declare what it takes, `"effort": {"field": "reasoning_effort", "levels": ["low", "medium", "high"]}`, or refuse effort with `"effort": false`. The declaration is part of the route's fingerprint, so re-pin it after adding one. A route without one keeps its fingerprint. `forge harness routes` shows each route's `effort`. Every model call logs `effort` and `effortFor` (`plan`, `code`, `checkpoint` or `verify`) on `provider.started`, and the level actually sent on `provider.completed`. The router also records it on each route attempt. Retention keeps both.

**Model profiles.** A profile is chosen by the model id the run's coding steps go to first: a worker's assigned route, else the head of `chains.code`, else the cheapest route for the code step. Built-in profiles are matched in order: `claude` (`claude-*`, `*/claude-*`, `anthropic.claude-*`), `openai` (`gpt-*`, `o1*`, `o3*`, `o4*` and their `*/` forms), then `default` (`*`). The first match wins. Override or add profiles with `modelProfiles` in `harness/policy.yaml`:

```json
"modelProfiles": [
  {"name": "claude", "sandwich": false},
  {"name": "local-coder", "match": ["qwen*"], "prompt": "Read a file before you edit it.",
   "tools": {"deny": ["write_file"]}, "levels": {"plan": "high", "code": "medium"}}
]
```

| Key | Meaning |
| --- | --- |
| `name` | Required. A built-in name replaces only the fields given; a new name is checked before the built-ins. `default` always comes last and matches `*`. |
| `match` | A model-id pattern or a list of up to 16. `*` matches any run of characters, case is ignored, and the whole id must match. Matching never uses a regular expression, so a pattern with many stars cannot stall a run. Required for a new name. |
| `prompt` | An addendum to the run's rules, at most 4,000 characters, never secret-shaped. |
| `tools` | `{allow?, deny?}` tool names, matched exactly (case counts). They only narrow what the policy shows. An empty `allow` is refused: leave it out to keep the policy's tools. A hidden tool is unknown to the gate, and an audit does not require it. |
| `budgetWarnings` | `false` turns the budget notes off. |
| `sandwich` | `false` runs every step at the base level. |
| `levels` | Explicit levels for `plan`, `code` (the base, in place of the policy's `effort`), `checkpoint` and `verify`. |

Loading the controls refuses an unknown key, a wrong type, a duplicate name or a level off the scale. The run records the profile as `modelProfile: {name, digest, model}` on `run.planned` (and `run.resumed`), and in the summary `forge harness run` and `forge harness show` print. `forge harness status` lists `effort` and the profiles in match order.

## Rerun a recorded run against the current harness

`forge harness replay --rerun RUN_ID` runs a recorded run again through the harness as it stands now, then compares the two outcomes. Use it after you change `harness/policy.yaml`, the budgets, a model profile or the loop itself: the old runs show what the change does before you trust it. The rerun reads `harness/` as it stands, so it works before `forge harness trust` too.

What is played back and what decides:

| Part of the run | In a rerun |
| --- | --- |
| The model | Its recorded turns are played back in order: the tool calls each turn asked for, with their arguments from the step files, and the answer. Checkpoint verdicts replay as `continue`, or `stop` where the recorded run stopped for drift. Each turn bills the tokens and cost it was recorded with. No model is called. |
| Tools | Every output is served from the step file of the same call (tool name and argument digest), and a recorded failure fails again. No executor is called, so no file is written, no command runs and nothing reaches the network. A call that has no recorded output (a call the old policy denied and the new one allows) fails with "No recorded output", which shows up as a difference. |
| Verification | The recorded verdicts are served in order. No check runs. |
| Approvals | Answered as the recorded run's approvals were decided: granted, denied, expired, or still pending. |
| Policy, gate, argument validators, budgets, repeat limit, model profile | The current ones decide, as in a live run. The validators read the workspace as it is now. |
| The rerun's own record | Kept in memory and dropped. No run record, step file or approval is written. |

The result holds `recorded` and `rerun` outcomes: status, usage (turns, tool calls, repairs, tokens, cost), the executed calls (tool, argument digest, failed), the denials and the verification results. `differences` lists each field that differs, with the first unequal entry of a list, and `same` is true when there is none. The command exits 1 when the outcomes differ. `notReplayed` names what the trace could not supply:
- arguments cut at 4,000 characters or changed by redaction (the call is played with what was kept, and the gate usually refuses it);
- the text of an answer that failed verification;
- advisor consultations;
- harness extensions, which are not loaded because loading one runs its code;
- elapsed time, so the time budget does not bind a rerun.

A pruned run has no tool outputs left and is refused. The [rerun tests](../test/harness_rerun.test.js) record a run that writes a file and runs a command, then rerun it. The workspace and the private state directory are byte-for-byte unchanged, and neither tool's executor is called. The tests also cover a stricter policy and a smaller budget showing up as differences, a repaired run with its checkpoint, and the CLI.

## Learning from failures

`forge traces analyze` clusters the failure signals of past work and proposes rules and lessons for a person to accept. It reads three sources:
- the compact summary the Stop hook keeps for each session in `.forge/trace/sessions.jsonl` (failed commands, failed test runs, edits per file, correcting messages, completion-gate blocks);
- every harness run (failed tool steps, `write_file` edits, failed verifications, denied approvals and `forge harness revert` records);
- Claude Code's transcripts of this project, which stand in for the summary of a session they cover: the 50 most recently written files, the last 5 MB of each, never a link or anything but a regular file.

Every key and example passes the repository's secret redactor where it is made and again when it is clustered (paths by the credential formats only). A matched span reads `[redacted]`, so no credential-shaped text reaches `sessions.jsonl`, `proposals.json`, a proposal's text, its cluster label or its accept command. Neither file is written through a link: `.forge`, `.forge/trace` and the files must be a plain directory and single-linked regular files (made `0700` and `0600`), so a checkout that commits one as a symlink gets no summary instead of having its target appended to.

Clusters are keyed by kind and a normalized key (the command's head, an error's first line with its paths and numbers folded, a file path, a gate row, a correcting phrase), so the same traces always give the same clusters. A cluster seen at least `--min` times (default 2) gets a proposal. Proposals are saved to `.forge/trace/proposals.json` and printed with a `forge remember` command that accepts them. The analysis never applies one. [GUIDE](GUIDE.md#forge-traces-analyze--learn-from-failures-across-sessions)

## Skills and extensions

For an extension under `extensions/retry/`, place this `plugin.json` beside `references/guide.md`. Its tool reads only the reviewed bytes of that reference.

```json
{
  "name": "retry",
  "version": "1.0.0",
  "source": "Platform team",
  "license": "MIT",
  "description": "Retry contract reference",
  "tools": [{"name":"guide","reference":"references/guide.md","description":"Read the retry contract"}]
}
```

```sh
forge harness extensions inspect extensions/retry
forge harness extensions pin extensions/retry --digest REVIEWED_SHA256
forge harness extensions list
forge harness extensions remove retry
```

Review the digest and inspection report before pinning. Changing any included file changes the digest. A skill uses `skill.json`, `SKILL.md` and a `triggers` list such as `["retry","backoff"]`. Instructions enter context when the task matches. Omit `hosts` for a portable skill, or select a host-specific skill on the CLI with `forge harness run "<task>" --host kimi`. Bundles can declare event subscriptions and bounded hooks such as `{"point":"agent.tool.before","action":"veto_contains","value":"restricted-staging"}`. A critical hook requires `policy.trustedHooks` to list that point under the extension name. The bus times handlers, records errors, removes registrations and quarantines a release on its third handler failure. The inventory reports review and inactivity dates. Human review, a private approval and a project lock pin authorize this release. Existing [integration selection](V2-IMPLEMENTATION.md) handles separate npm, MCP and local-executable integrations. Executable plugin lifecycle code and remote reputation feeds are outside this declarative loader.

### Skills a run proposes

A recurring sub-task can become callable code, so the next run starts with a toolbox. Every step of that path needs a person:
- **Propose.** Only a **verified** run may propose. Its final JSON answer adds `skillProposals: [{name, description, triggers, inputSchema, code}]`. `code` is an ES module whose default export takes the arguments and returns JSON. The parameters are a closed set of up to 8 strings, integers, numbers or booleans. A proposal lands as a candidate (`skill.json`, `SKILL.md`, `skill.mjs`) in private state, never as a tool.
- **Review and approve.** `forge harness skills show <name>` prints the manifest, the exact code and its SHA-256. Approve only those bytes with `forge harness skills approve <name> --digest <sha256>`. An approved skill whose files change later is withdrawn until it is reviewed again.
- **Allow.** An approved skill is offered as `skill_<name>` with risk `execute`, so the profile tool table still decides. Leave it out and the policy hides it. Name it `"sandbox"` to run calls without a per-call approval, or `"approval"` to require one.
- **Run confined.** Each call runs in a separate Node.js process under the permission model. The process can read only its own folder; it cannot write, start processes or workers, or read the environment, which is empty. It gets 5 s, 128 MB of heap and 64 KB of output. Without a permission model, the call is refused.
- **What is not confined:** Node 20 and 22 do not confine network access, so the code review is the control for that.

```sh
forge harness skills list
forge harness skills show add-numbers
forge harness skills approve add-numbers --digest REVIEWED_SHA256
forge harness skills reject add-numbers      # drop a candidate
forge harness skills remove add-numbers      # drop an approved skill
```

## Jobs and multi-agent decisions

One worker dispatches one eligible item via `jobs work` (up to N at once with `--parallel N`, below). A system timer or CI scheduler must actually call `jobs tick` and `jobs work` with the correct project, account and model access. Example manual enqueue:

```json
{
  "key":"retry-review-01",
  "priority":"P2",
  "request":{"task":"Inspect retry behavior","profile":"reviewer","acceptance":["Record the passing retry suite"]}
}
```

Save that file as `job.json`, then use `forge harness jobs enqueue job.json`, `forge harness jobs work` and `forge harness jobs list`. For a scheduled review set `jobs.yaml` to `{"jobs":[{"name":"nightly-review","cron":"0 3 * * *","missed_runs":"run_once","task":"Inspect retry behavior","owner":"platform","profile":"reviewer"}],"triggers":[]}`, review and trust it, then schedule the tick and worker commands. Cron is evaluated in UTC. Conditional and signed webhook intake enqueue named work with delivery deduplication. An approval-required background call parks the job. Grant the exact approval, release the job with `forge harness jobs release JOB_ID`, then run the worker. Leases and effect checkpoints bound retries.

`forge harness jobs work --parallel N` runs up to N queued jobs at once (N from 1 to 16). Each job runs in its own git worktree, `.forge/worktrees/jobs/<job-id>` on the branch `forge/jobs/<job-id>`, branched from the checkout's `HEAD`. Its tools, gate, repository slices and verifier work there; its run record, approvals and trust stay with the project.
- Lanes claim jobs through the store's own lease, one transaction each, so two lanes never take the same job.
- The job id is the store's UUID, so a worktree path or branch can never hold `..`, a path separator or a leading `-`.
- A finished job's worktree is removed when it holds no uncommitted changes; the branch is always kept. A worktree with changes is kept, and the result names the files.
- A job that will run again (parked for an approval, paused for budget, still leased) keeps its worktree and resumes there.
- `--keep-failed` also keeps the worktree of a job that did not end `done`, for inspection.
- Removal never forces, so no change is lost.
- When a job's folder was deleted by hand or its worktree removed through git, the job's branch is left. The next run of that job checks the branch out again, with its commits, and never deletes or recreates it.
- A worktree that cannot be prepared does not run the job. The job's result names the cause (for example `the job's worktree could not be prepared: a folder already exists at …`), and the job is retried with backoff like any dispatch error.
- When git creates a worktree but leaves it on another commit (a `post-checkout` hook, say), the folder is removed again. The new branch is deleted only if it has no commit beyond the base; otherwise the error names the kept branch.
- Verification runs in the worktree. The default `receipt` verifier passes only a job that left the tree exactly as `forge verify` verified it in the project; jobs that edit need a bound `container` verifier (`forge harness verifier set`).
- The checkout needs at least one commit. `--parallel` runs up to N jobs once; it does not drain the queue.

Use one agent until a task class warrants more. A worker contract specifies scope, evidence, result format, escalation path and budget. Workers receive an evidence brief, have zero application tools and return their report to the integrator. Shapes include author–reviewer, parallel, map–reduce and council. Council rounds record proposals, challenges, rebuttals and evidence-backed dissent. Weighted synthesis can leave a decision unresolved.

```sh
forge harness council status parallel retry
forge harness council plan workers.json
forge harness council trial parallel frozen.json observed.json retry
forge harness council run workers.json
```

To measure a harness change before trusting it, `forge eval` runs each task of a suite several times as harness runs, each attempt in a fresh worktree of `HEAD` that is thrown away after it, and reports pass@k and pass^k. Under the default `receipt` verifier only an attempt that edits nothing can pass, and the result says so; bind a `container` verifier to evaluate tasks that edit. It keeps a lite set of tasks pinned by SHA-256 (a changed task is refused until `--refreeze`) and turns a failed run into a redacted regression task (`forge eval add-failure RUN_ID`). `forge eval ab --a PROFILE --b PROFILE --route ROUTE` compares two harness profiles on one model at an equal budget on the ladder. See [rollout evals](GUIDE.md#forge-eval--rollout-evals-of-the-harness-passk-passk-and-a-frozen-lite-set).

Create the frozen suite and observation worksheet with `forge team evaluate`, as described in the [paired pilot](V2-IMPLEMENTATION.md). Only measured, paired observations can enable a shape for routine use in that class. `trial:true` explicitly allows an experimental run before adoption. See the [council fixtures](../test/harness_council.test.js) for complete worker contracts, trial data and the dissent record. Local fixtures exercise all branches. They do not establish a team’s productivity improvement.

## Coverage of the 38-page plan

| Pages | Executable implementation and scope |
| --- | --- |
| 1–8 | Common run shape, gateway, executor, permission gate, router, verifier, memory, events, audit and queue. CLI and MCP are process entry points. Deployments can connect signed webhook traffic through their own authenticated listener. |
| 9–12 | Model–tool loop, context and compaction, per-step routing and bounded fallback. Missing usage and ambiguous execution are charged conservatively. The router currently accepts Chat Completions-compatible providers. |
| 13–18 | Five permission levels, seven stages, scoped proof, memory layers, ledger history and graph recall. Ranking combines lexical results, graph neighbors and recency with reciprocal ranks, certainty and layer-specific time decay. Deduplication uses normalized content and MinHash. Source deltas compare a revision and update a hash tree. |
| 19–24 | All 13 separately named interception points from the catalogue, bounded event history, private scoped tool execution, declarative skills/plugins, digest review, removal and quarantine. Trust for critical hooks is explicit. |
| 25–28 | Single-agent default, bounded workers, council synthesis, per-shape trial records, leased SQLite job queue, UTC cron, triggers and signed webhook intake. |
| 29–33 | Budget thresholds, checkpoints, repairs, cancellation, receipts, hashed phase trace, recovery and retention. Cost is attributed to runs, with UTC-day and project reservation ceilings. Choice of pricing, cache break-even and rollout thresholds requires workload measurements. |
| 34–37 | The reference pseudocode is implemented in the existing Node CLI with Python/SQLite helpers. Five versioned control files, private trust and a shared generated-host drift check tie the components together. |
| 38 | The acceptance coverage below identifies observed assertions and remaining deployment measurements. |

## Acceptance evidence

Run `node --test --import ./test/_setup.js test/harness*.test.js` from a ForgeKit source checkout. The [portable harness workflow](../.github/workflows/harness-acceptance.yml) runs the suite in CI.

| Acceptance condition | What the fixture actually checks |
| --- | --- |
| Denied means denied | A stage-two profile attempts shell, deploy and an outside path. Calls produce denials and no tool effect. [Loop](../test/harness_loop.test.js) |
| Approval means approval | No response before expiry abandons an exact action. A grant for different arguments or policy cannot authorize it. [Policy](../test/harness_policy.test.js) |
| Budget means stop | Repeated calls and exhausted tokens stop with named reasons. Cumulative spend caps also apply across parallel processes. [Loop](../test/harness_loop.test.js) · [Router](../test/harness_router.test.js) |
| Done means verified | A failing verifier consumes its allowed repair attempts. A stale or foreign signed receipt fails verification. In a worktree the project's receipt passes only the unedited tree: a tracked edit, an untracked file or a receipt for uncommitted project changes fails. [Loop](../test/harness_loop.test.js) · [Verifier](../test/harness_verify.test.js) |
| Memory means proven | Tests exercise evidence level, secret rejection, recorded contradiction, demotion and scope isolation. [Memory](../test/harness_memory.test.js) |
| Compaction preserves pins | A forced reduction retains exact task text, acceptance criteria and last verified result, or reports that the pins cannot fit. [Memory](../test/harness_memory.test.js) |
| Injection remains data | An embedded instruction appears as tool evidence, with an injection signal in the trace. The gate still checks final tool arguments. Pattern detection does not guarantee recognition of every attack. [Loop](../test/harness_loop.test.js) |
| Plugin can be removed | Load, exercise and unload a real declarative fixture. Existing tool handles become unusable, subscriptions disappear and repeated faults quarantine across runs. [Extensions](../test/harness_extensions.test.js) |
| Schedule uses the same rules | A background job parks on approval and resumes through the ordinary loop. An idempotent replay cannot repeat the action. [Jobs](../test/harness_jobs.test.js) |
| Parallel jobs stay apart | Two lanes take two of three queued jobs, both inside a run at the same moment, each in its own worktree on its own branch, and no job twice. A finished job's worktree is removed and its branch kept. A worktree with uncommitted files, a failed job's with `--keep-failed` and a parked job's are kept, and the resumed job reuses its worktree. A count outside 1–16 or a folder that is not a repository is refused before any job is claimed. A job whose folder was deleted, or whose worktree was removed, resumes on its branch with its commit; a worktree that cannot be made is the job's named result. [Parallel jobs](../test/harness_jobs_parallel.test.js) · [Worktrees](../test/workspace_worktrees.test.js) |
| Multi-agent adoption is measured | Observed trial records select keep or revert. A missing trial defaults to one worker and simulated measurements cannot unlock a shape. A live team rollout requires its own observed data. [Council](../test/harness_council.test.js) |
| A script is gated call by call | A denied write inside a script rejects there, and the script carries on. Step files carry `via`. The call cap, the `toolCalls` budget, the time limit, the 4-call concurrency cap, the output cap and refused writes, processes and network are each checked. [Code Mode](../test/harness_codemode.test.js) |
| Budget notes, effort and profiles | Notes fire once each at 50%, 75% and 90% of each budget the run was given (steps, time, tokens, tool calls and cost), budgets crossing together share one note, and a budget not given stays silent. Planning, checkpoint and verify steps run one level above the base. Each route is sent the field and the clamped level its model takes, or nothing. Profiles match by model id, and a bad override refuses to load. [Profiles](../test/harness_profiles.test.js) · [Router](../test/harness_router.test.js) |
| Advice is not permission | An advisor answer that claims to grant a shell and an outside write leaves every gate decision unchanged. An advisor `accept` cannot pass a failing verifier. Each trigger fires only at its moment, and `maxCalls` holds. [Advisor](../test/harness_advisor.test.js) |
| Audit covers the registry | A smoke run executes each built-in registered tool and matches tool evidence to its trace. The runtime also records denied and failed attempts. [Loop](../test/harness_loop.test.js) |
| A rerun runs nothing | A recorded run that wrote a file and ran a command is rerun. Neither executor is called, no file appears and the private state directory is unchanged. A stricter policy and a smaller budget show up as differences. [Rerun](../test/harness_rerun.test.js) |
| Drift is caught | Six selected hosts are generated. Kimi MCP, Codex TOML and Cursor hook tampering are detected. Unrelated user configuration survives the read-only comparison. [Drift](../test/harness_drift.test.js) |

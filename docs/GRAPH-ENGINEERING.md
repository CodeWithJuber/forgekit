# Graph engineering in forgekit

A reader's guide. It maps forgekit's parts onto the three graphs from one talk. forgekit adds no graph framework and no graph database. Each claim below comes from reading the code named next to it.

## The talk

Zachary Blumenfeld (Neo4j) gave "Make Your AI Agents Predictable With Graph Engineering". Source: the AI Engineer talk page, <https://ai.engineer/talks/g_NgCLTibiM-make-your-ai-agents-predictable-graph-engineering> (video <https://www.youtube.com/watch?v=g_NgCLTibiM>, 20:35), read directly on 2026-11-30. The page does not state an event or a date. The owner's notes say AI Engineer NYC, 2026-10-14. That date is not checked against a primary source.

The page names three graphs:

- **Execution graph.** Answers "what runs next?". Agents and routers are nodes in the harness that runs the workflow. Routing lives in code, not in the model.
- **Context graph.** Answers "what happened on a particular run?". A decision trace links the steps an agent took to the records involved in that decision. The page adds that a context graph keeps three kinds of memory together: conversation history, entities taken from conversations or source records, and decision traces.
- **Procedural graph.** Answers "what paths does the task allow?". A step can call a script, ask a model, escalate to a person or validate an output.

Note the difference. In the talk, the context graph is mainly a per-run decision trace that also holds entity memory. In forgekit the nearest thing to the trace is the harness run trace. The ledger and the atlas are longer-lived: they hold typed relations across runs, closer to the talk's entity memory than to one run's path. This guide maps them under "context" because that is where forgekit keeps typed relations with provenance. Read that as forgekit's own use of the idea, not the talk's definition.

## Execution graph

Nodes do work. Edges route state. Code decides the route.

- **`forge batch`** (`src/batch.js`). A plan is a list of units. Each unit has `owns` (files only that unit may change), `reads`, `dependsOn` and `checks`. `unitOrder` sorts units so each comes after the units it depends on, and throws on a cycle. `approve` refuses two units that own the same file. `run` starts a unit once its dependencies have finished, even if one of them failed, up to `maxWorkers` at a time, and after each worker it compares the changed files with `owns`. A file outside `owns` is a violation and the unit is not committed. Code owns the routing. The workers are models.
- **The supervised harness loop** (`src/harness_loop.js`, `src/harness_router.js`). The loop owns the counters, approval boundaries, terminal outcomes and durable records (its header comment says so). A run steps through plan, code, verify and checkpoint or review turns. Budgets (steps, tokens, time, tool calls, cost) end a run. The same call made too often ends it as `stuck_repeat`. A checkpoint folds old history into notes at set intervals or after repeated errors or a failed verification. Each step type is sent to a route by `steps` and `strength` in the routing file, so which model answers is a code decision. A run that needs approval stops as `approval_pending` and can be resumed. State is saved to disk before and after each effect (`src/harness_trace.js`).
- **`forge harness expect RUN_ID expected-tools.json`** (`src/trajectory.js`). It reads a recorded run's tool calls and checks them against an expected path in `exact`, `in-order` or `any-order` mode. It is pure code: no model, no clock. It judges the path, not the answer. The harness verifier judges the answer.
- **The team ladder** (`src/ladder.js`, `forge team ladder`). It is not a router. It is a grader for a team of agents: the team must beat one agent, then a compute-matched majority vote, then compute-matched pass@n, using a paired one-sided test at alpha 0.025. It answers whether a multi-agent graph earned its cost.

## Context graph

Typed relations with provenance.

- **The ledger** (`src/ledger.js`, with `src/ledger_store.js`). Memory is a set of claims. A claim has a `kind` from a fixed list (lesson, fact, artifact, edge, fingerprint, diagnosis, decision, summary, outcome), a body, a scope and a content-addressed id. Provenance and evidence are kept in append-only logs, not in the claim. Evidence carries typed refs (`git:`, `file:`, `test:`, `ci:`, `human:`) and an oracle with a fixed weight (`ORACLES`). Confidence is earned from those oracles, not from the model's own opinion. A claim that looks like a secret is refused. `forge ledger blame` traces a claim to its source. `ratify` records a human accept. `retract` writes a tombstone; the MCP tool only proposes a retraction, and a human runs the real one.
- **The atlas** (`src/atlas.js`, `forge atlas`). A code graph: nodes (symbols, files, docs, configs) and edges of kinds `calls`, `imports`, `inherits`, `references` and `contains`, each with a weight (`EDGE_WEIGHT`). `impact` walks the graph to estimate the blast radius of a change. Edges the regex scan cannot see may be proposed by a model, but each one must resolve to a real node and be confirmed by a grep, or it is dropped.

## Procedural graph

Typed steps that say which paths a task may take.

- **The spec-driven chain** (`src/sdlc.js`, `forge sdlc`). Each change has a folder under `intent/` with `intent.md`, `spec.md`, `plan.md` and `tasks.md`. `checkArtifact` holds each file to required parts, for example a spec needs Requirements, Design and Areas of concern. Placeholders such as TODO fail the check. `forge sdlc analyze` looks for gaps across the files. Each stage reads the file the stage before it wrote.
- **Skills** (`skills/*/SKILL.md`). A skill is a written procedure with a name, a description of when to use it and the commands to run. Whether to follow it is up to the host agent. forgekit gates skills before install (`src/skillgate.js`), but a skill is not a typed graph. That is a gap (see below).
- **The app harness sprint contract** (`src/sprint_harness.js`, `forge sprint`). The planner writes a spec split into sprints. The generator and the evaluator agree a contract file first: a version, the features, and criteria each typed `ui`, `api`, `db` or `code` with a stated test. Code is refused before both roles sign the same version unchanged. A grade must come from the evaluator, for the right commit and contract, and every criterion must be scored. Under the bar means the sprint goes back.

## At a glance

| Graph | forgekit piece | File | Command | What is typed | Where provenance lives |
| --- | --- | --- | --- | --- | --- |
| Execution | Batch plan | `src/batch.js` | `forge batch` | Units with `owns` and `dependsOn` | `.forge/batch/<id>/` (plan, approval hash, state, run results) |
| Execution | Supervised loop | `src/harness_loop.js`, `src/harness_router.js` | `forge harness run` | Step types, routes, terminal statuses | Run records and step files (`src/harness_trace.js`) |
| Execution | Path check | `src/trajectory.js` | `forge harness expect` | Expected tool steps, three match modes | The recorded run it reads |
| Execution | Team grade | `src/ladder.js` | `forge team ladder` | Run records with `correct` and `tokens` | The records you supply |
| Context | Ledger | `src/ledger.js`, `src/ledger_store.js` | `forge ledger` | Claim kinds, evidence ref types, oracles | Append-only provenance and evidence logs |
| Context | Atlas | `src/atlas.js` | `forge atlas`, `forge impact` | Node kinds, five edge kinds | The source files; the ledger has an `edge` claim kind for verified edges (not traced further here) |
| Procedural | Spec chain | `src/sdlc.js` | `forge sdlc` | Required parts per artifact | Files in `intent/<change>/`, times from git |
| Procedural | Skills | `skills/*/SKILL.md` | host skill loader | Name and description only | The skill file in git |
| Procedural | Sprint contract | `src/sprint_harness.js` | `forge sprint` | Criterion kind: ui, api, db, code | `.forge/app/` state and signed contract |

## Gaps

- **No single graph store.** The three graphs live in separate files and formats. You cannot ask one query across batch units, ledger claims and atlas edges.
- **The impact graph is heuristic.** Atlas edges come from pattern matching, not a compiler. Dynamic dispatch, injection and string-keyed lookups are missed unless a verified model proposal adds them. Treat impact output as hints.
- **Harness routing is code, but not every choice is.** Which route answers a step, the budgets, the approval rules and the stop conditions are code. Which tool the model calls next, and what it writes, are the model's. The optional advisor consultation is also a model.
- **No run-level context graph.** The talk's context graph links one run's steps to the records involved. forgekit records steps and events per run, but I did not find code that links a run's steps to ledger claims or atlas nodes as typed edges. Not verified beyond reading the files named above.
- **Skills are not typed procedures.** A skill is prose. forgekit does not compile successful runs into a checked procedure with links back to the runs it came from, which is the talk's main proposal. The harness can propose a reusable tool from a run (`skillProposals` in `src/harness_loop.js`), and a human approves it, but I did not verify that it keeps links back to the source runs.
- **The talk's lending example is not reproduced.** forgekit has no script-first, model-for-the-rest policy engine. This is not built here.
- **Talk details rest on the page, not the video.** The talk page was read directly on 2026-11-30; it is a written account of the talk, not a transcript, and the video was not watched. Event and date are unconfirmed. Watch the video before citing a detail the page does not state.

# @codewithjuber/jev-memory

Lets Jev, TypeSafe's typed-answer service, make the decision in each layer of a coding agent's
memory: which prior session to replay for a new task, whether a new fact is durable, a duplicate
or a contradiction of one already stored, and which memories to archive. Every answer comes with
a probability and is checked against a deterministic rubric, which decides alone whenever Jev is
off, unsure or unreachable. A command line, `jev-memory`, and a library. Node.js 22 or later, ES
modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same command
exists in forgekit as `forge memory`.

## Who it is for

People who have a TypeSafe API key and want Jev's typed decisions over their agent's memory.
Without a key nothing is sent anywhere and every layer runs only its rubric: the package then
gives you the rubric's dry runs and nothing more.

## What Jev is, and what is sent

This is what `src/jev.js` and `src/jev_memory.js` do; read them for the details.

- **An external service.** Jev is TypeSafe System One, at `https://api.typesafe.ai` unless
  `TYPESAFE_BASE_URL` names another endpoint. It is not a text model: it takes a `state` and
  typed questions (a yes/no "noul" as a probability, a choice among offered options, or a score)
  and returns typed answers with probabilities and confidence. Each layer decision is one HTTPS
  POST to `<base>/v1/systemone`.
- **Opt-in, off by default.** A layer asks Jev only when all of these hold: `TYPESAFE_API_KEY` is
  set; decisions are on (`--llm` for one run, `FORGE_LLM=1`, or a saved personal preference, see
  below); and the layer is enabled (`FORGE_JEV_MEMORY`; by default the episodic and semantic
  layers, plus the working layer this package has no command for). Otherwise nothing is sent.
- **The key stays out of argv and logs.** The request is made by a child Node.js process. The
  key reaches it only in that process's environment (`_FORGE_JEV_KEY`), the request body arrives
  on its standard input, and neither is ever written to the command line or a log.
- **Secrets are redacted before anything is sent.** Every piece of memory and task text passes
  through the secret redactor and is cut to 400 characters (1,200 for a task). If the state or a
  question still looks like a secret, the request is refused and the rubric decides.
- **Text is sent as evidence, not instructions.** Each question tells Jev the state is untrusted
  and not to follow it.
- **Fail-safe.** An error, a timeout, a non-2xx status, or an answer that is malformed or names
  an option that was never offered counts as no answer, and the rubric's decision stands. A
  command waits up to 15 seconds per request (`--timeout <ms>`, 500 to 120,000); the result says
  when a request ran out of time.
- **Guarded changes.** An answer may change stored memory only when it is confident (p at least
  0.8, or at most 0.2 for a no). Some things no answer crosses: tombstoned and evidence-dormant
  claims are always archived, nothing written or used today is touched, decisions are never
  judged, and Jev never raises a claim's validity.
- **Journaled.** Each request is recorded in `.jev-memory/jev-memory.jsonl` in the project, with
  what the rubric would have done and what was done (kept under 1 MiB).

## What it does

- **status** (the default) shows whether Jev is on, why not if it is off, the model, and per
  layer the calls, answers, overrides of the rubric and latency from the journal.
- **replay `"<task>"`** (episodic layer) ranks prior sessions, lessons and diagnoses in the
  project's ledger for the task and shows which one would be replayed: the rubric's pick (the top
  hit above a relevance floor of 0.5) and, with Jev on, Jev's.
- **verify `"<fact>"` [--name `<name>`]** (semantic layer) is a dry run of storing a fact: with
  Jev on, it is judged durable or a one-off, and against the nearest stored facts, new, a
  duplicate or a contradiction. Without Jev the verdict is `write`. Nothing is stored.
- **forget [--apply]** (forgetting layer) shows the retention plan for the ledger: what the rubric
  would archive and, with the forgetting layer on, what Jev keeps or adds. `--apply` moves exactly
  that plan to the ledger's attic, which is reversible: new evidence restores a claim.

Every form takes `--llm`, `--timeout <ms>` and `--json`.

### The store it reads

The command line works on this package's ledger, `.jev-memory/ledger/` in the project folder
(forgekit's evidence-carrying claim format). **Nothing in this package writes claims to it**:
forgekit's own memory lives in `.forge/ledger/`, which this package does not read. On a project
with no ledger, `replay` and `forget` find nothing and `verify` compares against no stored facts.
The library's decision functions take the candidates from you instead (see Library).

## Install

```sh
npm install @codewithjuber/jev-memory
```

## Usage

### Command line

```sh
jev-memory                                    # status
jev-memory replay "fix the flaky login test" --llm
jev-memory verify "we deploy on Tuesdays" --name deploy-day --llm
jev-memory forget                             # dry run
jev-memory forget --apply
```

```console
$ jev-memory
  jev: off — TYPESAFE_API_KEY is not set — every layer uses its deterministic rubric
  model: jev-latest · journal: /work/app/.jev-memory/jev-memory.jsonl

  layer       jev  calls  answered  overrides  median  p95  billed in
  working     off  0      0         0/0        —       —    0
  episodic    off  0      0         0/0        —       —    0
  …
```

`jev-memory --help` lists every flag, and `jev-memory --version` prints the version. Exit status:
`0` when the report printed or the archive change was made; `1` for a usage error or a missing
`"<task>"` or `"<fact>"`.

### Library

```js
import { admitWorking, chooseReplay, jevMemoryStatus, verifyFact } from "@codewithjuber/jev-memory";
import { noul, systemOne } from "@codewithjuber/jev-memory/jev";

jevMemoryStatus(process.cwd()); // { enabled, key, decisions, model, layers, reason }

// Which candidates does a task need? One noul per item; null when Jev is off or failed.
const r = admitWorking("fix the login test", [{ id: "m1", text: "Login uses a 30 s token" }], {
  llm: true,
});
r?.p.get("m1"); // a probability; your own rule decides what to keep

// A fact checked against stored facts you pass in (ledger claims), before you store it.
verifyFact(root, { name: "deploy-day", text: "We deploy on Tuesdays" }, { llm: true, claims });
// { verdict: "write" | "transient" | "duplicate" | "supersede", source, p, nearest, reason }

// The raw client: it sends whenever TYPESAFE_API_KEY is set (the opt-in check is jevEnabled()).
systemOne({ state: "The build failed twice today", questions: { flaky: noul("Is this flaky?") } });
// { model, answers: { flaky: { type: "noul", noul: 0.81 } }, usage }, or null on any failure
```

`chooseReplay(task, hits)` and `judgeForgetting(claims, plan, uses, nowDay)` decide the episodic
and forgetting layers over the claims you pass. Every function takes `call`, a transport you can
inject (for tests, or another HTTP client); `./jev` also exports `choice`, `score`, `jevKey`,
`jevBaseUrl` and `jevEnabled`.

### Turning decisions on

`--llm` turns them on for one run and `FORGE_LLM=1` for every run (`FORGE_LLM=0` turns them off).
Without either, a personal preference decides: this package reads the one forgekit saves with
`forge discover setup --decisions on`, in the user state folder (`$FORGE_HOME/discovery/`, else
`$XDG_STATE_HOME/forgekit/discovery/`, else `~/.local/state/forgekit/discovery/`), for one
project or for all of them, along with the Jev model to ask. This package has no command that
saves it. A project's own files can never turn decisions on.

## Files it writes

In the project folder, under `.jev-memory/`:

- `jev-memory.jsonl`, the journal, when Jev was asked;
- `ledger/.state-cache.json` and a `ledger/.gitignore` for it, when `replay` or `forget` reads
  the ledger (even on a dry run);
- with `forget --apply`: claims moved to `ledger/attic/`, and `ledger/LEDGER.md` and
  `ledger/.gitattributes` rewritten.

It reads, never writes, the preference files in the user state folder. Nothing else is written.

## Network use

Only when Jev is on for a layer: one HTTPS POST per decision to `<base>/v1/systemone`, with the
key as a bearer token. With Jev off, or without a key, none.

## Environment variables

- `TYPESAFE_API_KEY`: the Jev key. Unset, nothing is sent and every layer runs its rubric.
- `TYPESAFE_BASE_URL`: another Jev endpoint (default `https://api.typesafe.ai`).
- `FORGE_LLM`: `1` turns decisions on, any other value off, over the saved preference.
- `FORGE_JEV_MEMORY`: which layers Jev decides. Unset: working, episodic and semantic; `all`
  adds procedural and forgetting (so `forget` asks Jev only with it, or with a list that names
  `forgetting`); `0` none; or a comma list of layer names.
- `FORGE_HOME`, `XDG_STATE_HOME`, `HOME` (`USERPROFILE` on Windows): where the saved preference
  is read.
- `FORGE_DEBUG`: `1` prints why a Jev request failed, prefixed `forge jev:`.
- `FORGE_VERBOSE`: `1` prints the title line, like `--verbose`.
- `FORGE_EVIDENCE_WEB`, `FORGE_WEB_SEARCH_PROVIDER`: read by the shared preference reader; they
  change nothing this package does.
- `_FORGE_JEV_KEY`: not read from your environment. The package sets it, holding the key, in the
  environment of the child process that makes a request.
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.

The names keep forgekit's `FORGE_` prefix, so one setting covers `forge memory` and this package.
The copied files also hold code that reads `FORGE_DEJA`, `FORGE_AUTHOR`, `FORGE_LEDGER_ONLY`,
`FORGE_SKILLGATE_NOEXTERNAL` and `FORGE_NO_CATALOG_FETCH`; neither the command line nor the
exports reach it.

## Limits

- **No `admit` and no `skills`.** forgekit's working layer needs its context assembler over the
  code graph, and its procedural layer installs learned skills; neither is in this package. A
  word the command does not know is not refused: `jev-memory admit "…"` prints the status. The
  library's `admitWorking` asks the working layer's question over items you pass.
- **No fact store.** `verify` is a dry run; storing facts is forgekit's `forge remember`.
- **Its own ledger only.** See "The store it reads".
- How good Jev's decisions are for your memory is not measured here; the journal records each
  one beside the rubric's so you can compare.
- Some forgekit naming remains in what it writes or prints: the ledger's `.gitattributes` header
  says it was generated by forge, its `.gitignore` comments end in `(forge)`, and debug lines
  start `forge jev:`.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `jev-memory`, which runs this package's
command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` to check memory decisions before a fact
is stored or old memory is archived. It needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install jev-memory@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/jev-memory/blob/main/LICENSE).

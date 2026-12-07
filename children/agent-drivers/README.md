# @codewithjuber/agent-drivers

Launch a vendor's own coding-agent CLI (Claude Code, Codex, Gemini CLI) under the login the
user already has, and read its streamed output as one event shape. Node.js 22 or later, ES
modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is.

## What it does

- **A driver table** (`./table`). Each vendor CLI is one plain-data row: the binary name, the
  login modes the row allows (`subscription-cli`, `api-key`), the key variables to remove from
  the child environment, how to build the argument list, which extra flags a caller may add,
  which flags bypass the vendor's permission checks, and the documentation page each value came
  from. `validateRow` rejects a row that lacks a required field.
- **Parsers** (`./parsers`). One function per vendor turns one line of the CLI's stdout into one
  event `{v, run, seq, at, driver, kind, phase, tool, summary, usage}`, where `kind` is `init`,
  `text`, `tool`, `usage`, `error`, `result` or `raw`. A parser never throws: a line it does not
  recognise, or that is not JSON, becomes a `raw` event. Summaries are capped at 200 characters.
- **A launcher** (`./launch`). `buildSpec` checks a row and the caller's input and returns the
  file, arguments, environment and working directory to spawn. `launch` spawns that spec, feeds
  each stdout line to the row's parser and resolves with the exit code.

## Install

```sh
npm install @codewithjuber/agent-drivers
```

## Usage

```js
import { driver } from "@codewithjuber/agent-drivers/table";
import { buildSpec, launch } from "@codewithjuber/agent-drivers/launch";

const row = driver("codex");
const spec = buildSpec(row, {
  prompt: "Summarise the README in this folder",
  cwd: process.cwd(),
  projectRoot: process.cwd(),
  mode: "subscription-cli", // the user's own `codex` login; key variables are removed
  extraArgs: ["--sandbox", "read-only"],
});
// spec.env holds real environment values: never log or store the spec.

const code = await launch(spec, {
  parser: row.parser,
  run: "run-1",
  onEvent: (e) => console.log(e.kind, e.tool ?? "", e.summary),
});
console.log("exit code", code);
```

To parse output you already have, call a parser directly:

```js
import { PARSERS } from "@codewithjuber/agent-drivers/parsers";

const line = '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Done."}}';
const event = PARSERS.codex(line, { run: "r1", seq: 0, driver: "codex" });
// → { v: 1, run: "r1", seq: 0, at: "<ISO time>", driver: "codex", kind: "text",
//     phase: "end", tool: null, summary: "Done.", usage: null }
```

## Rows

| id | binary | login modes | notes |
|---|---|---|---|
| `claude-code` | `claude` | subscription-cli, api-key | `-p … --output-format stream-json --verbose` |
| `codex` | `codex` | subscription-cli, api-key | `codex exec --json …` |
| `gemini` | `gemini` | api-key only | a headless Google-account login is not confirmed |
| `kimi` | `kimi` | subscription-cli | **refuses to launch** (see limits) |
| `claude-code-stream` | `claude` | subscription-cli, api-key | prompt goes on stdin; refuses subscription mode when `CI` is set |

## Limits

- **It never reads, stores or forwards a vendor login or token.** In subscription mode it only
  removes the row's key variables (for example `ANTHROPIC_API_KEY`, `CODEX_API_KEY`,
  `OPENAI_API_KEY`) from the child environment, so an exported key cannot silently override the
  login. The vendor's own, unmodified binary does the signing in. In api-key mode the returned
  spec carries the caller's environment, keys included, so it must never be logged.
- The binary is resolved on `PATH` and refused when it lies inside the project, and the child's
  `PATH` keeps only absolute entries outside the project.
- Permission-bypass flags (such as `--dangerously-skip-permissions`, `danger-full-access`,
  `--yolo`) are refused, and a caller may add only the flags in the row's `extraFlags`
  allow-list. A prompt that starts with `-` is refused.
- The `kimi` row is not launchable: Kimi's print mode approves tool calls on its own with no
  way to turn that off. Its parser is still available.
- `claude-code-stream` reads its prompt from stdin, which `launch` does not provide (it spawns
  with stdin ignored); a caller that uses this row spawns the spec itself and writes the prompt.
- Stderr of the child is discarded. A `raw` event keeps the original line text, which may hold
  anything the CLI printed; redact it before showing it to anyone.
- Several values (for example Codex's flags and Kimi's output format) are not confirmed by a
  vendor page; those rows say so in `docs.unverified` and `docs.note`.
- Windows: a CLI installed as a `.cmd` shim cannot be spawned without a shell and is not
  handled.
- The tests use fake vendor CLIs (shell scripts on a temporary `PATH`); no real login is used.
  The tests that run those scripts are skipped on Windows.

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/drivers/` and `test/` are copied unchanged from it, and `package.json` is
generated. Please open issues and pull requests at
<https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/agent-drivers/blob/main/LICENSE).

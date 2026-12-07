# @codewithjuber/agent-security

Security checks for people who use AI coding agents: vet a skill or MCP config before you
install it, audit the agent configuration you already run with, check a build or publish folder
before release, and rank findings from scanner reports. A command line, `agent-security`, and a
library. Node.js 22 or later, ES modules only, no dependencies.

Not yet published to npm. The install line below is what it will be once it is. The same
commands exist in forgekit as `forge scan`, `forge release-check` and `forge vuln-rank`.

## What it does

`agent-security <command>`, with three commands:

- **scan `<file>`** reads a `SKILL.md`, `.mcp.json` or other file as text before you install
  it and flags prompt injection, download-and-run commands (`curl … | sh`), credential reads and
  exfiltration, hidden characters and similar signs. A critical finding blocks. When the
  external scanners described under Network use are available, their findings are added; a
  clean external result never replaces the built-in check.
- **scan --config** audits the settings the agents in this repository and in your home folder
  already run with: Claude Code permissions and hooks, every MCP server (Claude Code, Cursor,
  Gemini CLI, Codex, VS Code), literal secrets, and the instruction files (`CLAUDE.md`,
  `AGENTS.md`, agents, commands, skills) for injection, forged turn markers, hidden characters
  and risky commands. It grades the result A to F. It reads files and runs nothing but
  `git check-ignore`.
- **release-check `<dir>`** reports what a build or publish folder would hand to everyone who
  downloads it: source maps that carry the original source, `sourceMappingURL` lines,
  environment files, private keys and key stores, registry tokens, debug symbols, a `.git`
  folder and credential-shaped strings. It prints paths and counts, never a secret.
- **vuln-rank `<report>…`** imports local SARIF 2.1.0 or normalized JSON reports for one target,
  merges duplicate findings and ranks them by the EPSS score and reachability the reports
  carry. Messages and snippets are hashed, never printed.

## Install

```sh
npm install @codewithjuber/agent-security
```

## Usage

### Command line

```sh
agent-security scan ./skills/new/SKILL.md
agent-security scan .mcp.json
agent-security scan --config
agent-security scan --config --format sarif > agent-config.sarif
agent-security release-check dist
agent-security release-check build --json
agent-security vuln-rank code.sarif dependencies.json --json
```

`agent-security --help` lists the commands, `agent-security <command> --help` a command's flags,
and `agent-security --version` prints the version.

```console
$ agent-security scan SKILL.md
  [critical] pipes curl to a shell (remote code execution)

  BLOCKED — critical signature detected, do not install
$ agent-security release-check dist
  dist: 1 file checked
  ✗ source-map: app.js.map — carries the original source of 1 file(s)
  1 error, 0 warning
```

Exit status:

- `scan <file>`: `0` no critical signature (this is not a certification), `1` a critical
  signature or a usage error.
- `scan --config`: `0` pass, `1` warn (a high finding), `2` block (a critical finding).
- `release-check`: `0` nothing at error level, `1` an error-level finding or bad input.
- `vuln-rank`: `0` every report imported, `1` invalid input.

### Library

```js
import { scan } from "@codewithjuber/agent-security/skillgate";
import { auditAgentConfig, toSarif } from "@codewithjuber/agent-security/config-audit";
import { releaseCheck } from "@codewithjuber/agent-security/release-check";
import { rankScannerReports } from "@codewithjuber/agent-security/scanner-reports";
import { hasSecret, redactSecrets } from "@codewithjuber/agent-security/secrets";

redactSecrets("token=abcd1234efgh5678ijkl9012mnop3456"); // the value is masked, the key kept
hasSecret("nothing to see here"); // false

const r = releaseCheck("dist");
r.counts.error; // number of error-level findings
```

`./secrets` is the detector and redactor the other modules use: known credential formats, PEM
blocks, URL credentials and high-entropy tokens.

## Network use

- `release-check`, `vuln-rank` and `scan --config` make no network call.
- `scan <file>` can start two external scanners. Set `FORGE_SKILLGATE_NOEXTERNAL=1` to run the
  built-in check only, offline.
  - When `uvx` is on `PATH`, it runs `uvx snyk-agent-scan==0.5.12 <file>` (a pinned version).
    `uvx` downloads that package from PyPI the first time. What that scanner sends over the
    network is up to it; read its documentation before you allow it.
  - For a `.md` file, when `skillspector` is on `PATH`, it runs
    `skillspector scan --no-llm --format json -- <file>`: static analysis only, so no skill
    text goes to a model provider. An install that matches the malicious PyPI repackage (OSV
    MAL-2026-6561), or whose files cannot be located to check, is not run.

## Environment variables

The names keep forgekit's `FORGE_` prefix; a package-specific prefix is future work.

- `FORGE_SKILLGATE_NOEXTERNAL=1`: `scan <file>` runs no external scanner.
- `FORGE_DEBUG=1`: print why an external scanner failed.
- `NO_COLOR`, `FORCE_COLOR`, `TERM`, `COLORTERM`: colour in the output.

## Limits

- A scan that finds nothing is not a certification. The built-in check is pattern-based; review
  the source, the permissions, where the package comes from and what it does on the network
  before you install it.
- `scan --config` audits the files listed in its help, in this repository and your home folder;
  settings a tool keeps elsewhere are not read.
- `vuln-rank` ranks by the EPSS scores and reachability the reports carry; it looks nothing up.
- Some text still names forgekit: the default tool name of `toSarif()` when a library caller
  passes none (`forge scan --config`), a warning about SkillSpector, and the
  `properties.forgekit` key under which normalized SARIF results carry their extra fields
  (`epss`, `reach`, `package`). That key is part of the input format.

## Claude Code plugin

The package is also a Claude Code plugin with one skill, `agent-security`, which runs this
package's command line as `node "${CLAUDE_PLUGIN_ROOT}/bin.js" …` when you ask Claude to vet a
skill or MCP config, audit the agent setup, check a folder before release or rank findings. It
needs Node.js 22 or later on the machine.

```text
/plugin marketplace add CodeWithJuber/forge-plugins
/plugin install agent-security@forge-plugins
```

## Where this code lives

This repository is generated from [forgekit](https://github.com/CodeWithJuber/forgekit): the
files under `src/` and `test/` are copied unchanged from it, and `package.json`, `brand.json`,
`bin.js`, `src/commands.js` and `.claude-plugin/plugin.json` are generated. Please open issues
and pull requests at <https://github.com/CodeWithJuber/forgekit/issues> and
<https://github.com/CodeWithJuber/forgekit/pulls>; a change made only here is overwritten by the
next build.

## Licence

MIT. See [LICENSE](https://github.com/CodeWithJuber/agent-security/blob/main/LICENSE).

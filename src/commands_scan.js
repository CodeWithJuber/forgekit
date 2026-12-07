// The `scan` entry of the command registry. src/commands.js imports it into COMMANDS and lists it
// in GROUPS; it lives in its own module so the scan command has a short import closure. The usage
// line and examples are built with commandLine(), so they name the command as it is typed in the
// package that ships this file.
import { commandLine } from "./brand.js";

const CMD = commandLine("scan");

export const SCAN_COMMAND = {
  summary:
    "vet a skill/MCP for injection/RCE/exfil before install (skill-gate), or audit the agent's own config with --config: settings, hooks, MCP servers, literal secrets, and the instruction files (CLAUDE.md, AGENTS.md, agents, commands, skills) for injection, forged turn markers, hidden characters and risky commands, graded A–F",
  usage: `${CMD} <SKILL.md | .mcp.json | path> | --config [--json | --format sarif|md]`,
  strict: true,
  flags: [
    {
      flag: "[<path>]",
      desc: "a SKILL.md, .mcp.json or other file to vet as text before installing it",
    },
    {
      flag: "--config",
      desc: "audit the settings this repo and your home already run with: Claude Code permissions and hooks, every MCP server (Claude, Cursor, Gemini CLI, Codex, VS Code), literal secrets; reads only, runs nothing",
    },
    {
      flag: "--json",
      requires: "--config",
      desc: "print files, findings, counts, verdict and grade as JSON",
    },
    {
      flag: "--format <sarif|md>",
      requires: "--config",
      desc: "print the audit as SARIF 2.1.0 (for code scanning) or a Markdown report",
    },
  ],
  env: ["FORGE_SKILLGATE_NOEXTERNAL   1 skips the external scanner (path form; heuristic only)"],
  exit: [
    "0  path: no critical signature (not a certification); --config: pass",
    "1  path: a critical signature, or a usage error; --config: warn (a high finding)",
    "2  --config: block (a critical finding)",
  ],
  examples: [
    `${CMD} ./skills/new/SKILL.md`,
    `${CMD} .mcp.json`,
    `${CMD} --config`,
    `${CMD} --config --json`,
    `${CMD} --config --format sarif > agent-config.sarif`,
  ],
};

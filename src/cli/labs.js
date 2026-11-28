// forge CLI — the Labs commands that bring Anthropic's November 2026 Claude features into
// forgekit: `codemode` (Claude Code's Code Mode switch), `ship` (PR + checks), `recap`
// (a month of Claude Code sessions), `sheet` (CSV/TSV export), `data` (certified views),
// `board` (JSON Canvas / Mermaid) and `meeting` (meeting notes into the ledger). Dispatch and
// presentation live here; the logic lives in the matching src/*.js module. cli.js registers
// these into its dispatch table; nothing runs at import time.
import { BRAND, paint } from "./shared.js";

/** @type {Record<string, (argv: string[], cmd: string) => unknown>} */
const HANDLERS = {};

/** Value of `--name value` or `--name=value`, else undefined. */
export function flagValue(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1];
    if (argv[i].startsWith(`${name}=`)) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

/** Positional arguments after the command name, skipping flags and the values they take. */
export function positionals(argv, valued = []) {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (valued.includes(a)) i++;
    else if (!a.startsWith("--")) out.push(a);
  }
  return out;
}

const fail = (cmd, msg, usage) => {
  console.error(`  ${BRAND.cli} ${cmd}: ${msg}`);
  if (usage) console.error(paint(usage, "dim"));
  process.exitCode = 1;
};

const CODEMODE_USAGE = `usage: ${BRAND.cli} codemode [status] [--json]  |  ${BRAND.cli} codemode on|off`;

HANDLERS.codemode = async (argv) => {
  const { codeModeStatus, setCodeMode, CODE_MODE_ENV } = await import("../codemode.js");
  const json = argv.includes("--json");
  const [sub = "status"] = positionals(argv);
  // Test/plumbing override of the user settings file — the same seam `forge advisor` uses.
  const settingsPath = process.env.FORGE_SETTINGS_PATH || undefined;
  if (sub === "on" || sub === "off") {
    const r = setCodeMode(sub === "on", { settingsPath });
    if (r.action === "error") return fail("codemode", r.reason);
    if (json) return console.log(JSON.stringify(r, null, 2));
    console.log(
      `  Code Mode ${sub} — ${r.action === "unchanged" ? "already so in" : "written to"} ${r.path} (GLOBAL — every repo)`,
    );
    console.log(
      paint(
        "  Restart Claude Code to apply it. Code Mode is experimental; a session that ran with it resumes only with it on.",
        "dim",
      ),
    );
    return;
  }
  if (sub !== "status") return fail("codemode", `unknown subcommand: ${sub}`, CODEMODE_USAGE);
  const s = codeModeStatus({ settingsPath });
  if (json) return console.log(JSON.stringify(s, null, 2));
  console.log(
    `  Code Mode: ${s.enabled ? paint("on", "ok") : "off"} ${paint(`(${CODE_MODE_ENV}: shell ${s.shell ?? "unset"}, settings ${s.settings ?? "unset"})`, "dim")}`,
  );
  console.log(`  Claude Code: ${s.version ?? "not found"}`);
  if (s.settingsError) console.log(`  ${paint("!", "warn")} ${s.settingsError}`);
  for (const b of s.blockers) console.log(`  ${paint("!", "warn")} ${b}`);
  if (!s.blockers.length && !s.enabled)
    console.log(paint(`  \`${BRAND.cli} codemode on\` turns it on for new sessions.`, "dim"));
  console.log(
    paint(
      "  forgekit's hooks already cover it: nested tool calls hit the same guards, REPL output is secret-redacted, and the shell commands in a script are checked before it runs.",
      "dim",
    ),
  );
};

export default HANDLERS;

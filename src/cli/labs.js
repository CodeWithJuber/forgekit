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

HANDLERS.ship = async (argv) => {
  const { fileURLToPath } = await import("node:url");
  const ship = await import("../ship.js");
  const root = process.cwd();
  const json = argv.includes("--json");
  const dry = argv.includes("--dry-run");
  const watch = argv.includes("--watch");
  const base = flagValue(argv, "--base");
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const run = ship.defaultRunner;
  const out = (o) => json && console.log(JSON.stringify(o, null, 2));

  const pre = ship.preflightShip(root, {
    run,
    base,
    verify: () => run(process.execPath, [cli, "verify"], { cwd: root }),
  });
  if (!dry && run("gh", ["auth", "status"], { cwd: root }).status !== 0)
    pre.refusals.push("the GitHub CLI (gh) is missing or not signed in — run `gh auth login`");
  if (!json) {
    console.log(
      `  ${pre.branch || "(detached)"} → ${pre.base}: ${pre.ahead} commit(s) ahead, verify ${pre.verdict}`,
    );
    for (const r of pre.refusals) console.log(`  ${paint("✗", "err")} ${r}`);
  }
  if (pre.refusals.length) {
    out({ state: "refused", ...pre });
    process.exitCode = 1;
    return;
  }
  if (dry) {
    out({ state: "dry-run", ...pre });
    if (!json)
      console.log(
        `  dry run: would push ${pre.branch} to origin without force and open or reuse a pull request into ${pre.base}`,
      );
    return;
  }
  const pr = ship.pushAndOpen(root, {
    branch: pre.branch,
    base: pre.base,
    draft: argv.includes("--draft"),
    run,
  });
  if (!pr.ok) {
    out({ state: "error", reason: pr.reason, ...pre });
    return fail("ship", pr.reason);
  }
  if (!json) console.log(`  ${pr.created ? "opened" : "reusing"} ${pr.url}`);
  if (!watch) return out({ state: "opened", pr, ...pre });
  if (!json) console.log(paint("  watching checks…", "dim"));
  const w = await ship.watchChecks(root, pr.number, {
    run,
    timeoutMs: ship.parseDuration(flagValue(argv, "--timeout"), 30 * 60_000),
  });
  out({ state: w.state, pr, checks: w.checks, report: w.report ?? null, ...pre });
  if (!json) {
    const failed = w.checks.filter((c) => c.bucket === "fail").map((c) => c.name);
    if (w.state === "green") console.log(`  ${paint("green", "ok")} — every check passed`);
    else if (w.state === "failing")
      console.log(
        `  ${paint("failing", "err")}: ${failed.join(", ")} — log tails in ${w.report}; fix, verify, push, and watch again`,
      );
    else if (w.state === "timeout")
      console.log(`  ${paint("timeout", "warn")} — checks still running`);
    else console.log(`  ${paint("error", "err")} — ${w.reason}`);
  }
  process.exitCode = w.state === "green" ? 0 : w.state === "timeout" ? 2 : 1;
};

HANDLERS.recap = async (argv) => {
  const { recap, recapHtml, renderRecap, monthOf } = await import("../recap.js");
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = process.cwd();
  const month = flagValue(argv, "--month") ?? monthOf();
  let r;
  try {
    r = await recap(root, { month, allProjects: argv.includes("--all-projects") });
  } catch (err) {
    return fail("recap", String(err?.message ?? err));
  }
  if (argv.includes("--html")) {
    const dir = join(root, ".forge");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `recap-${r.month}.html`);
    writeFileSync(file, recapHtml(r));
    if (!argv.includes("--json")) console.log(`  wrote ${file}`);
  }
  if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
  console.log(renderRecap(r));
};

export default HANDLERS;

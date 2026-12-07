#!/usr/bin/env node
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// forge — zero-dependency dispatcher. Works identically whether installed via the
// npm bin, the hardened install.sh symlink, or the Claude Code plugin.
import { BRAND } from "./brand.js";
import advisorHandlers from "./cli/advisor.js";
import budgetHandlers from "./cli/budget.js";
import claimHandlers from "./cli/claim.js";
// Domain command handlers live in their own modules (review A03); the presentation helpers
// every handler shares are defined once in ./cli/shared.js.
import evidenceHandlers from "./cli/evidence.js";
import labsHandlers from "./cli/labs.js";
import memoryHandlers from "./cli/memory.js";
import orchestrationHandlers from "./cli/orchestration.js";
import routingHandlers from "./cli/routing.js";
import { bar, heading, paint, table } from "./cli/shared.js";
import verificationHandlers from "./cli/verification.js";
// The command surface lives in commands.js as data — docs_check.js reconciles the
// README/GUIDE tables against the same table this help is rendered from.
import { COMMANDS, commandHelp, commandSummary, GROUPS, START_HERE } from "./commands.js";
import { movedNotice, movedPointer } from "./commands_moved.js";
import { printCommandHelp } from "./help.js";
import { suggest } from "./math.js";
import { hasProjectConfig } from "./repo_config.js";

const printVersion = () => console.log(`${BRAND.brand} (${BRAND.pkg}) v${BRAND.version}`);

// Interactive onboarding belongs to the bare CLI, outside normal commands and hook protocols.
function maybeFirstRunHint() {
  if (!process.stderr.isTTY || process.env.FORGE_NO_HINT === "1" || hasProjectConfig(process.cwd()))
    return;
  try {
    const settings = JSON.parse(readFileSync(join(homedir(), ".claude", "settings.json"), "utf8"));
    if (settings?._forge === "forge-managed") return;
  } catch {
    // missing or unparseable → not managed → fall through and hint
  }
  console.error(
    `Tip: run \`${BRAND.cli} init\` to wire hooks/permissions, or \`${BRAND.cli} doctor --fix\`. Silence: FORGE_NO_HINT=1.`,
  );
}

/**
 * `prefix` + names joined by ", ", wrapped at `width` columns with continuation lines
 * indented under the first name.
 * @param {string} prefix @param {string[]} names @param {number} width
 */
function wrapList(prefix, names, width) {
  const indent = " ".repeat(prefix.length);
  const lines = [];
  let line = prefix;
  names.forEach((name, i) => {
    const piece = i < names.length - 1 ? `${name},` : name;
    if (line.length > indent.length && line.length + 1 + piece.length > width) {
      lines.push(line.trimEnd());
      line = indent;
    }
    line += line.endsWith(" ") ? piece : ` ${piece}`;
  });
  lines.push(line);
  return lines.join("\n");
}

/**
 * Top-level help. Bare `forge --help` shows the eight Start-here commands and one line per
 * remaining group; `--all` prints every command grouped, as the README table does.
 * @param {{all?: boolean}} [opts]
 */
function printHelp({ all = false } = {}) {
  printVersion();
  console.log(`\n${BRAND.tagline}\n`);
  console.log(`Usage: ${BRAND.cli} <command> [options]\n`);
  const advertised = Object.values(GROUPS)
    .flat()
    .filter((n) => COMMANDS[n]);
  if (all) {
    for (const [group, cmds] of Object.entries(GROUPS)) {
      console.log(`${group}:`);
      for (const name of cmds) {
        if (COMMANDS[name]) console.log(`  ${name.padEnd(12)} ${commandSummary(name)}`);
      }
      console.log();
    }
  } else {
    console.log("Start here:");
    for (const { name, why } of START_HERE) console.log(`  ${name.padEnd(12)} ${why}`);
    console.log(
      `\nTry it in a throwaway repo: \`${BRAND.cli} demo\` breaks a test and verify catches it.\n`,
    );
    const core = new Set(START_HERE.map((c) => c.name));
    console.log("More commands:");
    for (const [group, cmds] of Object.entries(GROUPS)) {
      const rest = cmds.filter((n) => COMMANDS[n] && !core.has(n));
      if (rest.length) console.log(wrapList(`  ${group.padEnd(12)} `, rest, 80));
    }
    console.log();
  }
  if (!all)
    console.log(`All ${advertised.length} commands with summaries: \`${BRAND.cli} --help --all\``);
  console.log(`Browse every tool, crew and guard: \`${BRAND.cli} catalog\``);
  console.log(`Run \`${BRAND.cli} <command> --help\` for details.`);
}

// Command dispatch table: name → async handler `(argv, cmd) => …`. Populated at module
// load by the per-command handler declarations below. run() looks a command up here.
/** @type {Record<string, (argv: string[], cmd: string) => unknown>} */
const HANDLERS = {
  relay: async (argv) => (await import("./cli/cloud.js")).cloudHandlers.relay(argv),
  cloud: async (argv) => (await import("./cli/cloud.js")).cloudHandlers.cloud(argv),
  harness: async (argv) => (await import("./cli/harness.js")).handleHarness(argv),
  memory: async (argv) =>
    (await import("./cli/jev_memory.js")).handleMemory(
      argv,
      (await import("./jev_memory_forge.js")).FORGE_MEMORY_OPTIONS,
    ),
  sprint: async (argv) => (await import("./cli/sprint.js")).handleSprint(argv),
  guides: async (argv) => (await import("./cli/guides.js")).handleGuides(argv),
  // research and crawl print their title line only with --verbose (./cli/shared.js), so the full
  // CLI lends its heading; a package without it prints no title.
  research: async (argv) => (await import("./cli/research.js")).handleResearch(argv, { heading }),
  // `decide` records a decision in forgekit; a package without it prints no "record it" hint.
  choose: async (argv) =>
    (await import("./cli/choose.js")).handleChoose(argv, { recordWith: `${BRAND.cli} decide` }),
  certify: async (argv) => (await import("./cli/certify.js")).handleCertify(argv),
  eval: async (argv) => (await import("./cli/eval.js")).handleEval(argv),
  atlas: async (argv) => (await import("./cli/atlas.js")).handleAtlas(argv),
  // forgekit's optional embedding provider and its model client reach humanize from here, so
  // neither is in the import closure of the humanize command or library.
  humanize: async (argv) => {
    const { cosine, embed, getProvider } = await import("./embed.js");
    const embedder = { name: "FORGE_EMBED", ready: () => Boolean(getProvider()), embed, cosine };
    const llm = () => import("./llm.js");
    return (await import("./cli/humanize.js")).handleHumanize(argv, { embedder, llm });
  },
  method: async (argv) => (await import("./cli/method.js")).handleMethod(argv),
  experiment: async (argv) => (await import("./cli/experiment.js")).handleExperiment(argv),
  "mail-audit": async (argv) => (await import("./cli/mail_audit.js")).handleMailAudit(argv),
  "skill-audit": async (argv) => (await import("./cli/skill_audit.js")).handleSkillAudit(argv),
  "vuln-rank": async (argv) => (await import("./cli/vuln_rank.js")).handleVulnRank(argv),
  // The title line prints only with --verbose (./cli/shared.js), so the full CLI lends its own.
  scan: async (argv) => (await import("./cli/scan.js")).handleScan(argv, { heading }),
  "release-check": async (argv) =>
    (await import("./cli/release_check.js")).handleReleaseCheck(argv),
  appstore: async (argv) => (await import("./cli/appstore.js")).handleAppstore(argv),
  // The UI checks run without the project ledger; forgekit lends it (the stored design vector,
  // --mint, interact --record, the completion gate's stamp), its --verbose title line, and the
  // command that lists taste styles.
  uicheck: async (argv) =>
    (await import("./cli/uicheck.js")).handleUicheck(argv, {
      heading,
      ledger: () => import("./ui_ledger.js"),
      tasteHint: `run \`${BRAND.cli} taste\` to list styles`,
    }),
  vault: async (argv) => (await import("./cli/vault.js")).handleVault(argv),
  // forgekit keeps peer keys in its user state folder (FORGE_HOME, else the XDG state folder),
  // where they have always been; a package without one keeps them under its own BRAND.home.
  peer: async (argv) => {
    const { userStateDir } = await import("./util.js");
    return (await import("./cli/peer.js")).handlePeer(argv, {
      stateDir: join(userStateDir(), "peer"),
      stateFix: "set FORGE_HOME to a folder outside it",
    });
  },
  skills: async (argv) => (await import("./cli/skills.js")).handleSkills(argv),
  crawl: async (argv) => (await import("./cli/crawl.js")).handleCrawl(argv, { heading }),
  squeeze: async (argv) => (await import("./cli/squeeze.js")).handleSqueeze(argv),
  recap: async (argv) => (await import("./cli/recap.js")).handleRecap(argv),
  ship: async (argv) => (await import("./cli/ship.js")).handleShip(argv),
  cache: async (argv) => (await import("./cli/cache.js")).handleCache(argv),
  traces: async (argv) => (await import("./cli/traces.js")).handleTraces(argv),
  ...evidenceHandlers,
  ...memoryHandlers,
  ...claimHandlers,
  ...verificationHandlers,
  ...routingHandlers,
  ...budgetHandlers,
  ...orchestrationHandlers,
  ...advisorHandlers,
  ...labsHandlers,
};

/**
 * @param {string[]} argv
 * @param {{ moved?: Record<string, import("./commands_moved.js").MovedEntry> }} [opts] `moved`
 *   replaces the moved-commands table; tests inject one, the entry point never does.
 */
async function run(argv, { moved } = {}) {
  const [cmd] = argv;
  // Top-level help/version — flag AND word forms (`forge help`, `forge version`).
  if (!cmd) maybeFirstRunHint();
  // `forge --help --all` / `forge help --all` / `forge -h --all`: the full grouped list.
  if ((cmd === "-h" || cmd === "--help" || cmd === "help") && argv[1] === "--all" && !argv[2])
    return printHelp({ all: true });
  if (!cmd || cmd === "-h" || cmd === "--help" || (cmd === "help" && !argv[1])) return printHelp();
  if (cmd === "-v" || cmd === "--version" || cmd === "version") return printVersion();
  // Per-command help by word form: `forge help <cmd>`.
  if (cmd === "help") {
    process.exitCode = printCommandHelp(argv[1], moved);
    return;
  }
  // Central interception: `forge <cmd> --help|-h` for ANY real command, BEFORE dispatch,
  // so every command gets uniform help without each branch parsing its own flag (the
  // gap the old banner advertised but never delivered). cortex-mcp is exempt (a server).
  // Only flags BEFORE `--` are ours: `forge squeeze -- ls -h` passes `-h` to ls.
  const ours = argv.indexOf("--") < 0 ? argv.slice(1) : argv.slice(1, argv.indexOf("--"));
  if (cmd !== "cortex-mcp" && cmd in COMMANDS && ours.some((a) => a === "--help" || a === "-h")) {
    process.exitCode = printCommandHelp(cmd, moved);
    return;
  }
  if (cmd === "cortex-mcp") {
    const { serve } = await import("./cortex_mcp.js"); // stdio MCP server for other tools
    serve();
    return;
  }
  // Dispatch table: migrated commands resolve here; run() is the thin dispatcher.
  const handler = HANDLERS[cmd];
  if (handler) {
    const notice = movedNotice(cmd, moved);
    if (notice) process.stderr.write(`${notice}\n`);
    // A command with a complete help entry (`strict`) has its flags checked against that
    // entry first, so a misspelt flag is refused instead of read as text or ignored.
    if (commandHelp(cmd)?.strict) {
      const { guardArgs } = await import("./cli/args.js");
      if (!guardArgs(cmd, argv)) return;
    }
    return handler(argv, cmd);
  }
  if (!(cmd in COMMANDS)) {
    const pointer = movedPointer(cmd, moved);
    if (pointer) {
      console.error(pointer);
      process.exitCode = 1;
      return;
    }
    const near = suggest(cmd, Object.keys(COMMANDS));
    console.error(
      `Unknown command: ${cmd}${near ? ` — did you mean \`${BRAND.cli} ${near}\`?` : ""}\n` +
        `Run \`${BRAND.cli} --help\` to see commands.`,
    );
    process.exitCode = 1;
    return;
  }
  // A command is registered in COMMANDS but has no handler wired yet. Exit non-zero
  // so scripts (and CI) treat "recognized but unimplemented" as a failure, not success.
  console.error(`${BRAND.cli} ${cmd}: not wired yet — coming in a later build phase.`);
  process.exitCode = 1;
}

// ─────────────────────────── command handlers ───────────────────────────────
// One async function per command, registered into HANDLERS above; run() dispatches
// to them. Each is independently navigable and mergeable (was one 2.4k-line run()).

HANDLERS.brand = async () => {
  const { brand, cli, pkg, version, layers } = BRAND;
  return console.log(JSON.stringify({ brand, cli, pkg, version, layers }, null, 2));
};
HANDLERS.init = async (argv) => {
  const { init } = await import("./init.js");
  const noSettings = argv.includes("--no-settings");
  // Test/plumbing override of the merge target — not user-facing surface.
  const settingsPath = process.env.FORGE_SETTINGS_PATH || undefined;
  // RA-11: the settings merge touches GLOBAL state — say so before reporting it,
  // on merged AND unchanged runs, with the opt-out and the reversal path.
  const consentLine = (path) =>
    console.log(
      `  settings: merging ${BRAND.brand} hooks into ${path} (GLOBAL — affects all repos). ` +
        `Skip with --no-settings; reverse with \`${BRAND.cli} init --remove-settings\`.`,
    );
  // --remove-settings: reverse the merge (RA-17) — strip every template-shaped hook,
  // permission, statusline, and the _forge marker; user-owned entries stay untouched.
  if (argv.includes("--remove-settings")) {
    const { removeForgeSettings } = await import("./init.js");
    const r = removeForgeSettings({ settingsPath });
    heading(`${BRAND.brand} init — remove managed settings\n`);
    if (r.action === "removed") {
      console.log(`  settings: removed ${r.removed.join(", ")} from ${r.path}`);
      console.log(`            backup: ${r.backup}`);
    } else if (r.action === "noop") {
      console.log(`  settings: nothing to remove (${r.reason})`);
    } else {
      console.error(`  settings: NOT modified — ${r.path}: ${r.reason}`);
      process.exitCode = 1;
    }
    return;
  }
  // --settings-only: wire hooks + permissions into ~/.claude/settings.json ONLY (the
  // idempotent, marker-guarded merge install.sh calls) — no repo emit, no AGENTS.md.
  if (argv.includes("--settings-only")) {
    // ME-22: heading + disclosure precede the merge — onSettingsNotice fires inside init
    // BEFORE mergeSettings touches the file, never after.
    heading(`${BRAND.brand} init — settings merge only\n`);
    const { settings } = init({
      settingsOnly: true,
      noSettings,
      settingsPath,
      onSettingsNotice: consentLine,
    });
    if ((settings?.action === "merged" || settings?.action === "created") && "added" in settings) {
      const verb = settings.action === "created" ? "created" : "merged";
      const what = settings.added.length ? settings.added.join(", ") : "defaults";
      console.log(`  settings: ${verb} ${what} into ${settings.path}`);
    } else if (settings?.action === "unchanged" && "path" in settings) {
      console.log(`  settings: already up to date (${settings.path})`);
    } else if (settings?.action === "skipped") {
      console.log("  settings: skipped (--no-settings)");
    } else if (settings?.action === "error") {
      // RA-04: a refused/failed merge must FAIL the command, not silently exit 0 —
      // install.sh keys its "install incomplete" path off this exit code.
      console.error(`  settings: FAILED — ${settings.path}: ${settings.reason}`);
      process.exitCode = 1;
    }
    if (settings && "hooksVia" in settings && settings.hooksVia === "plugin")
      console.log(
        `            hooks: wired by the ${BRAND.pkg} plugin — not duplicated in settings.json`,
      );
    return;
  }
  const profileIdx = argv.indexOf("--profile");
  const profile = profileIdx >= 0 ? argv[profileIdx + 1] : undefined;
  // --tools <list> (or --tools=<list>): the agent tools to emit config for. Omitted = the set an
  // earlier init recorded, else the detected hosts (Claude on a fresh repo).
  const toolsEq = argv.find((a) => a.startsWith("--tools="));
  const toolsIdx = argv.indexOf("--tools");
  const tools = toolsEq
    ? toolsEq.slice("--tools=".length)
    : toolsIdx >= 0
      ? (argv[toolsIdx + 1] ?? "")
      : undefined;
  // ME-22: emit the GLOBAL-settings disclosure BEFORE the merge mutates the file. init
  // forwards `onSettingsNotice` to mergeSettings, which fires it right before touching
  // ~/.claude/settings.json — so the notice always precedes the mutation it describes.
  heading(`${BRAND.brand} init — one source for every AI tool this repo uses.\n`);
  const {
    report,
    bytes,
    settings,
    detected,
    warnings,
    profile: profileResult,
    tools: toolsResult,
    warmed,
  } = /** @type {any} */ (
    init({
      targetRoot: process.cwd(),
      noSettings,
      profile,
      settingsPath,
      onSettingsNotice: consentLine,
      tools,
      warm: !argv.includes("--no-warm"),
    })
  );
  if (profileResult?.error || toolsResult?.error) {
    console.error(`  ${profileResult?.error ?? toolsResult.error}`);
    process.exitCode = 1;
    return;
  }
  const wrote = report.filter((r) => r.action === "written").map((r) => r.target);
  console.log(`  emitted:  ${wrote.length ? wrote.join(", ") : "(all up to date)"}`);
  // Item 42: the atlas cache is warmed during init, so the first `forge impact`
  // is a warm query. Say so (or why not) instead of leaving a silent 9 s first run.
  if (warmed && warmed.error === undefined)
    console.log(
      `  warmed:   atlas cache (${warmed.files} files, ${warmed.ms} ms) — first \`forge impact\` is warm`,
    );
  else if (warmed?.error)
    console.log(
      `  warmed:   atlas cache build failed (${warmed.error}) — first \`forge impact\` builds it`,
    );
  else
    console.log(`  warmed:   skipped (--no-warm) — first \`forge impact\` builds the atlas cache`);
  const toolOrigin = {
    "--tools": "from --tools",
    config: "recorded in .forge/forge.config.json",
    detected: "auto-detected, with Claude as the fallback",
  }[toolsResult.source];
  console.log(
    `  tools:    ${toolsResult.tools === null ? "all" : toolsResult.tools.join(", ")} (${toolOrigin}) — change with \`${BRAND.cli} init --tools <list|all>\``,
  );
  console.log(
    `  source:   AGENTS.md (${bytes} B) — forge owns only the block between <!-- forge:begin --> and <!-- forge:end -->; edit rules in source/, re-run \`${BRAND.cli} sync\``,
  );
  for (const w of [...(warnings ?? []), ...(toolsResult.warning ? [toolsResult.warning] : [])])
    console.warn(`  ! ${w}`);
  // ME-19: sync is non-transactional — if a target failed mid-emit, say so instead of
  // implying every tool is ready, and fail the command.
  const failedTargets = report.filter((r) => r.action === "error");
  if (failedTargets.length) {
    console.error(
      `  status:   PARTIAL — ${failedTargets.length} target(s) failed: ${failedTargets
        .map((r) => r.tool)
        .join(", ")} (re-run \`${BRAND.cli} sync\` after fixing)`,
    );
    process.exitCode = 1;
  }
  if (profileResult?.profile) {
    console.log(`  profile:  ${profileResult.profile} → .forge/forge.config.json`);
    if (profileResult.deprecated) {
      console.error(
        `  warning:  profile "${profileResult.deprecated}" is deprecated — treated as "${profileResult.profile}"`,
      );
    }
  }
  if ((settings?.action === "merged" || settings?.action === "created") && "added" in settings) {
    const verb = settings.action === "created" ? "created" : "merged";
    const what = settings.added.length ? settings.added.join(", ") : "defaults";
    console.log(`  settings: ${verb} ${what} into ${settings.path}`);
    if ("backup" in settings && settings.backup)
      console.log(`            backup: ${settings.backup}`);
  } else if (settings?.action === "unchanged" && "path" in settings) {
    console.log(`  settings: already up to date (${settings.path})`);
  } else if (settings?.action === "skipped") {
    console.log(`  settings: skipped (${settings.reason})`);
  } else if (settings?.action === "error") {
    // RA-04: repo files above were still emitted, but the settings merge FAILED —
    // surface it on stderr and fail the command instead of a quiet exit 0.
    console.error(`  settings: FAILED — ${settings.reason} (repo files were still emitted)`);
    process.exitCode = 1;
  }
  if (settings && "hooksVia" in settings && settings.hooksVia === "plugin")
    console.log(
      `            hooks: wired by the ${BRAND.pkg} plugin — not duplicated in settings.json`,
    );
  if (detected) {
    console.log(`  provider: auto-detected ${detected.name} from ${detected.source}`);
  } else {
    console.log(
      `  provider: none detected — set ANTHROPIC_API_KEY, OPENROUTER_API_KEY, or LITELLM_BASE_URL`,
    );
  }
  console.log(`  active:   tools · crew · guards  →  \`${BRAND.cli} catalog\``);
  if (process.exitCode === 1) {
    console.log(`  verify:   \`${BRAND.cli} doctor\``);
    return;
  }
  // The first five minutes: four commands that each show one job working in this repo.
  console.log("\n  Next, in this repo:");
  for (const [cmd, why] of INIT_NEXT_STEPS) console.log(`    ${cmd.padEnd(32)} ${why}`);
  return;
};

/** What `forge init` suggests once it succeeds: check, remember, inspect, verify. */
export const INIT_NEXT_STEPS = [
  [`${BRAND.cli} doctor`, "check the wiring (--fix repairs it)"],
  [`${BRAND.cli} remember <name> "<fact>"`, "a fact for every agent (then `sync`)"],
  [`${BRAND.cli} impact <symbol>`, "files an edit will probably touch"],
  [`${BRAND.cli} verify`, "run the tests on this exact tree"],
];
HANDLERS.update = async (argv) => {
  const { applyUpdate, applyUpdateTo, updateStatus } = await import("./update.js");
  const json = argv.includes("--json");
  const toIdx = argv.indexOf("--to");
  if (toIdx !== -1) {
    const r = applyUpdateTo(argv[toIdx + 1], {});
    if (json) return console.log(JSON.stringify(r, null, 2));
    heading(`${BRAND.brand} update — pin\n`);
    if (r.ok)
      console.log(
        r.changed
          ? `  pinned ${r.before} → ${r.after} (${r.tag}). ${r.note}`
          : `  already at ${r.tag}. ${r.note}`,
      );
    else if (r.instruction) console.log(`  ${r.reason}:\n    ${r.instruction}`);
    else {
      console.log(`  ${r.reason}`);
      process.exitCode = 1;
    }
    return;
  }
  if (argv.includes("--check")) {
    const s = updateStatus({});
    if (json) return console.log(JSON.stringify(s, null, 2));
    heading(`${BRAND.brand} update — check\n`);
    if (s.unknown)
      console.log(
        `  on v${s.current} (${s.mode}) — can't compare to upstream${s.network === "offline" ? " (offline)" : ""}; update with your installer.`,
      );
    else if (s.behind > 0)
      console.log(`  ${s.behind} commit(s) behind ${s.upstream} — run \`${BRAND.cli} update\`.`);
    else console.log(`  up to date (v${s.current}).`);
    return;
  }
  const r = applyUpdate({});
  if (json) return console.log(JSON.stringify(r, null, 2));
  heading(`${BRAND.brand} update\n`);
  if (r.ok)
    console.log(
      r.changed
        ? `  updated ${r.before} → ${r.after}. ${r.note}`
        : `  already up to date (v${BRAND.version}).`,
    );
  else if (r.instruction) console.log(`  ${r.reason}:\n    ${r.instruction}`);
  else {
    console.log(`  ${r.reason}`);
    process.exitCode = 1;
  }
  return;
};
HANDLERS.stack = async (argv) => {
  // Dynamic: read THIS repo's manifests and report its real stack (not a static menu).
  const { detectStack } = await import("./stack.js");
  const s = detectStack(process.cwd());
  if (argv.includes("--json")) return console.log(JSON.stringify(s, null, 2));
  heading(`${BRAND.brand} stack — detected from this repo's manifests\n`);
  const row = (label, arr) =>
    arr.length ? console.log(`  ${`${label}:`.padEnd(11)} ${arr.join(", ")}`) : undefined;
  if (!s.languages.length) {
    console.log("  no known stack detected (no package.json/go.mod/Cargo.toml/… found).");
    return;
  }
  row("languages", s.languages);
  row("frameworks", s.frameworks);
  row("pkg mgrs", s.packageManagers);
  row("test", s.testCommands);
  // Runners that are only installed (a devDependency) are inventory, never a required suite.
  row(
    "available",
    (s.testInventory ?? []).filter((c) => !s.testCommands.includes(c)),
  );
  row("tools", s.tools);
  row("notes", s.notes);
  console.log(`  ${"evidence:".padEnd(11)} ${s.evidence.join(", ")}`);
  return;
};
HANDLERS.radar = async (argv) => {
  // Dependency-currency rings from live registry evidence (mizan — every ring ships its
  // evidence; missing evidence never upgrades a dep). Injectable/cached/offline-honest.
  const { radarScan } = await import("./radar.js");
  const offline = argv.includes("--offline");
  const refresh = argv.includes("--refresh");
  const r = await radarScan(process.cwd(), { offline, refresh });
  if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
  if (!r.ok) {
    console.log(`${BRAND.brand} radar — ${r.reason}`);
    process.exitCode = 1;
    return;
  }
  heading(`${BRAND.brand} radar — dependency currency (rings from registry evidence)\n`);
  const deps = r.deps ?? {};
  const names = Object.keys(deps);
  if (!names.length) {
    console.log("  no Node dependencies to probe (no package.json deps found).");
  } else {
    const roleFor = (ring) =>
      ring === "adopt" ? "ok" : ring === "trial" ? "accent" : ring === "hold" ? "err" : "warn";
    // Order by ring severity, then by usage (stakes), then name — the risky, load-bearing first.
    const rank = { hold: 0, assess: 1, trial: 2, adopt: 3 };
    names.sort(
      (a, b) =>
        (rank[deps[a].ring] ?? 9) - (rank[deps[b].ring] ?? 9) ||
        (deps[b].usage ?? 0) - (deps[a].usage ?? 0) ||
        (a < b ? -1 : 1),
    );
    const rows = names.map((n) => {
      const d = deps[n];
      return [
        paint(d.ring, roleFor(d.ring)),
        n,
        `${d.installed ?? "?"}→${d.latest ?? "?"}`,
        bar(d.score ?? 0),
        (d.reasons ?? []).slice(0, 2).join("; ") || paint("no risk signals", "dim"),
      ];
    });
    console.log(table(rows));
  }
  if (r.stale)
    console.log(
      `\n  ${paint(`served from cache (${Math.round(r.ageH)}h old) — ${offline ? "--offline" : "registry unreachable"}`, "dim")}`,
    );
  else if (r.source === "cache")
    console.log(`\n  ${paint("served from cache (within TTL)", "dim")}`);
  for (const s of r.skipped ?? []) console.log(`  ${paint(`${s.language}: ${s.reason}`, "dim")}`);
  return;
};
HANDLERS.catalog = async () => {
  const { catalog } = await import("./init.js");
  const c = catalog();
  heading(`${BRAND.brand} catalog — Start Here\n`);
  console.log("  TOOLS (model-invoked skills)");
  for (const t of c.tools) console.log(`    ${t.name.padEnd(18)} ${t.why.slice(0, 66)}`);
  console.log(`\n  CREW (isolated sub-agents)   ${c.crew.join(" · ")}`);
  console.log(`  GUARDS (enforced hooks)      ${c.guards.join(" · ")}`);
  if (c.taste?.length)
    console.log(
      `  TASTE (design directions)    ${c.taste.join(" · ")}  →  \`${BRAND.cli} taste <style>\``,
    );
  if (c.cortex) console.log(`\n  CORTEX (self-correcting memory)  ${c.cortex}`);
  if (c.preflight) console.log(`  PREFLIGHT (before you spend tokens)  ${c.preflight}`);
  console.log(`\n  Full detail: ARCHITECTURE.md · per-tool config: \`${BRAND.cli} sync\``);
  return;
};
HANDLERS.taste = async (argv) => {
  const t = await import("./taste.js");
  const json = argv.includes("--json");
  const words = argv.slice(1).filter((a) => a !== "--json");
  if (words.length > 1) {
    console.error(`usage: ${BRAND.cli} taste [<style>] [--json]  (one style per repo)`);
    process.exitCode = 1;
    return;
  }
  const style = words[0];
  if (!style) {
    if (json) return console.log(JSON.stringify({ styles: t.list() }, null, 2));
    console.log(
      `${BRAND.brand} taste — pick ONE visual direction per repo (every tool then follows it):\n`,
    );
    for (const s of t.list()) console.log(`  ${s}`);
    console.log(`\n  apply: \`${BRAND.cli} taste <style>\`  (writes a managed DESIGN.md)`);
    return;
  }
  const res = t.apply(style, process.cwd());
  if (json) {
    console.log(
      JSON.stringify(
        res.ok ? { style: res.style, action: res.action } : { error: res.reason },
        null,
        2,
      ),
    );
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (res.ok) {
    console.log(
      `  DESIGN.md ${res.action} → taste: ${res.style}. Every AI tool now builds in this direction.`,
    );
  } else {
    console.error(`  ${res.reason}`);
    process.exitCode = 1;
  }
  return;
};
HANDLERS.sync = async () => {
  const { sync } = await import("./sync.js");
  const { report, warnings, bytes, partial, status, tools } = sync({
    targetRoot: process.cwd(),
  });
  heading(`${BRAND.brand} sync — one source → every tool\n`);
  if (tools !== null)
    console.log(
      `  tools: ${tools.length ? tools.join(", ") : "none"} + AGENTS.md (recorded by \`${BRAND.cli} init\`; change with \`${BRAND.cli} init --tools <list|all>\`)\n`,
    );
  for (const r of report) {
    console.log(
      `  ${r.action.padEnd(16)} ${String(r.target).padEnd(22)} ${r.tool}${r.note ? `  · ${r.note}` : ""}`,
    );
  }
  for (const w of warnings) console.warn(`  ! ${w}`);
  const written = report.filter((r) => r.action === "written").length;
  console.log(`\n${written} file(s) written · canonical ${bytes} B · status: ${status}`);
  // ME-19: a mid-way target failure must NOT exit 0 as if every tool were configured.
  if (partial) {
    const failed = report.filter((r) => r.action === "error");
    console.error(
      `  ! PARTIAL sync — ${failed.length} target(s) failed: ${failed.map((r) => r.tool).join(", ")}`,
    );
    process.exitCode = 1;
  }
  return;
};
HANDLERS.doctor = async (argv) => {
  if (argv.includes("--params")) {
    const { doctorParams, renderDoctorParams } = await import("./doctor.js");
    const report = doctorParams(process.cwd());
    console.log(
      argv.includes("--json") ? JSON.stringify(report, null, 2) : renderDoctorParams(report),
    );
    return;
  }
  const { doctor } = await import("./doctor.js");
  const fix = argv.includes("--fix");
  const adversarial = argv.includes("--adversarial");
  const { results, failed, warned, repairs, health } = doctor({
    targetRoot: process.cwd(),
    fix,
    adversarial,
  });
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ results, failed, warned, repairs, health }, null, 2));
    if (failed) process.exitCode = 1;
    return;
  }
  const icon = {
    ok: paint("✓", "ok"),
    warn: paint("!", "warn"),
    fail: paint("✗", "err"),
    na: paint("–", "dim"), // not built/applicable — neutral, never a failure
  };
  heading(`${BRAND.brand} doctor${adversarial ? " — adversarial" : ""}\n`);
  if (adversarial && !argv.includes("--json")) {
    console.log("  attacking our own hooks with real payloads — a blocked attack is good news.\n");
  }
  if (fix) {
    if (repairs.length) {
      console.log("  repairs:");
      for (const rep of repairs)
        console.log(
          `  ${rep.ok ? paint("✓", "ok") : paint("✗", "err")} ${rep.label}${rep.ok ? "" : ` — ${rep.error}`}`,
        );
      console.log("");
    } else {
      console.log(`  ${paint("✓", "ok")} nothing to repair\n`);
    }
  }
  for (const r of results) console.log(`  ${icon[r.status]} ${r.label.padEnd(16)} ${r.note}`);
  // Subsystem health in the standard vocabulary (P1-06) — a degraded control stays visible.
  // Adversarial mode runs the attack suite, not the subsystem checks, so there is no
  // health line to report (every key would read UNAVAILABLE and mislead).
  if (!adversarial) {
    const healthLine = Object.entries(health)
      .map(([k, v]) => `${k}=${v}`)
      .join("  ");
    console.log(`\n  health: ${healthLine}`);
  }
  const counts = [
    failed && `${failed} problem${failed === 1 ? "" : "s"}`,
    warned && `${warned} warning${warned === 1 ? "" : "s"}`,
  ].filter(Boolean);
  console.log(
    `\n${counts.length ? paint(counts.join(", "), failed ? "err" : "warn") : paint("all clear", "ok")}`,
  );
  if (failed) process.exitCode = 1;
  return;
};
HANDLERS.docs = async (argv) => {
  const json = argv.includes("--json");
  const sub = argv.slice(1).filter((a) => !a.startsWith("--"))[0] || "check";
  // `sync` sweeps THIS repo's diff for stale doc mentions (advisory by default —
  // it runs mid-repair from the completion gate's checklist; --strict for CI).
  if (sub === "sync") {
    const { docsSyncReport, renderDocsSync } = await import("./docs_sync.js");
    const baseIdx = argv.indexOf("--base");
    const r = docsSyncReport(process.cwd(), {
      base: baseIdx >= 0 ? argv[baseIdx + 1] : undefined,
    });
    if (json) console.log(JSON.stringify(r, null, 2));
    else console.log(renderDocsSync(r));
    if (r.error || (argv.includes("--strict") && r.stale.length)) process.exitCode = 1;
    return;
  }
  // `impact` — reusable documentation-impact graph: which documented surfaces
  // reference the entities THIS diff changed (advisory; --strict exits 1).
  if (sub === "impact") {
    const { docsImpact, renderDocsImpact } = await import("./docs_impact.js");
    const { newestBaseline } = await import("./docs_sync.js");
    const staged = argv.includes("--staged");
    const sinceIdx = argv.indexOf("--since");
    const base = sinceIdx >= 0 ? argv[sinceIdx + 1] : newestBaseline(process.cwd()) || undefined;
    const mcIdx = argv.indexOf("--min-confidence");
    const minConfidence = mcIdx >= 0 ? Number(argv[mcIdx + 1]) : 0;
    const r = docsImpact(process.cwd(), { base, staged, minConfidence });
    if (json) console.log(JSON.stringify(r, null, 2));
    else console.log(renderDocsImpact(r));
    if (argv.includes("--strict") && r.impacted.length) process.exitCode = 1;
    return;
  }
  // `render` — regenerate the machine-owned doc surfaces (command tables, MCP tool
  // table, count phrases, mermaid theme, repo map) from the registries, and the diagram
  // facts (labels in docs/diagrams/src bound to the code). The write-side twin of `check`:
  // check tells you docs drifted, render is the one-command repair. A rewritten diagram
  // source still needs a re-render (`node scripts/diagrams.mjs build --stale`).
  if (sub === "render") {
    const { renderDocs } = await import("./docs_render.js");
    const { renderDiagramFacts } = await import("./diagram_facts.js");
    const check = argv.includes("--check");
    const r = renderDocs(undefined, { write: !check });
    const facts = await renderDiagramFacts(undefined, { write: !check });
    if (json) {
      console.log(JSON.stringify({ ...r, diagramFacts: facts }, null, 2));
      if (check && !r.ok) process.exitCode = 1;
      return;
    }
    for (const f of r.files)
      console.log(
        `  ${check ? "stale" : "rendered"}: ${f.file}  ${paint(`(${f.why.join(", ")})`, "dim")}`,
      );
    for (const m of r.missing)
      console.error(`  ${paint(`missing markers for block ${m.name} in ${m.file}`, "err")}`);
    for (const d of facts.drift)
      console.log(
        `  ${check ? "stale" : "rendered"}: ${d.file}  ${paint(`(diagram fact: ${d.field} at ${d.at})`, "dim")}`,
      );
    for (const e of facts.errors)
      console.error(
        `  ${paint(`diagram fact ${e.field} at ${e.at} in ${e.file}: ${e.error}`, "err")}`,
      );
    if (facts.changed.length && !check)
      console.log(
        `  re-render: node scripts/diagrams.mjs build --stale  ${paint(`(${facts.changed.join(", ")})`, "dim")}`,
      );
    if (!r.files.length && !r.missing.length && !facts.drift.length && !facts.errors.length)
      console.log("  all generated doc surfaces current");
    if (check && !r.ok) process.exitCode = 1;
    return;
  }
  // `check` — self-check of the forge package's own docs against its code (commands
  // table, env reads, MCP registry, CHANGELOG).
  const { docsCheck } = await import("./docs_check.js");
  const r = docsCheck();
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exitCode = 1;
    return;
  }
  heading(`${BRAND.brand} docs check — docs↔code drift\n`);
  if (!r.issues.length) console.log(`  ✓ docs and code agree (${r.checked.join(", ")})`);
  for (const i of r.issues)
    console.log(`  ${i.severity === "error" ? "✗" : "!"} [${i.check}] ${i.detail}`);
  // Advisory: a diagram label bound to the code (src/diagram_facts.js) no longer says what
  // the code does. Never fails the check — a re-render needs Chrome, so the docs-autoupdate
  // workflow does it after the merge — but say exactly what will change.
  try {
    const { renderDiagramFacts } = await import("./diagram_facts.js");
    const facts = await renderDiagramFacts();
    for (const d of facts.drift)
      console.log(
        `  ! [diagram-facts] ${d.file}: ${d.field} at ${d.at} says ${JSON.stringify(d.current)}, the code says ${JSON.stringify(d.expected)} — \`${BRAND.cli} docs render\` then \`node scripts/diagrams.mjs build --stale\` (the docs-autoupdate workflow does both after a merge)`,
      );
    for (const e of facts.errors)
      console.log(
        `  ! [diagram-facts] ${e.file}: ${e.field} at ${e.at}: ${e.error} — update FACTS in src/diagram_facts.js`,
      );
  } catch {}
  if (!r.ok) {
    console.log(`\n${r.issues.filter((i) => i.severity === "error").length} problem(s)`);
    process.exitCode = 1;
  }
  // Advisory: if the working tree changed a documented entity, point at the impacted
  // prose. Never fails the check (fail-open); best-effort, so a git-less tree is silent.
  try {
    const { docsImpact } = await import("./docs_impact.js");
    const imp = docsImpact(process.cwd());
    if (imp.impacted.length)
      console.log(
        `\n  ! ${imp.summary.impactedFiles} doc file(s) may be stale from this diff — run \`${BRAND.cli} docs impact\` to review`,
      );
  } catch {}
  return;
};
HANDLERS.prompts = async (argv) =>
  (await import("./development_profile.js")).handleDevelopmentPrompts(argv);
HANDLERS.discover = async (argv) => (await import("./cli/discovery.js")).discover(argv);
HANDLERS.integrations = async (argv) => {
  if (["connect", "endpoints", "local", "serve-local"].includes(argv[1]))
    return (await import("./remote_integrations.js")).handleRemoteIntegration(argv);
  if ([undefined, "list", "select", "status", "register", "unregister"].includes(argv[1])) {
    const { handleChoices } = await import("./cli/integration_choices.js");
    const { handleRemoteIntegration } = await import("./remote_integrations.js");
    const { ENDPOINTS } = await import("./remote_endpoints.js");
    const presets = Object.entries(ENDPOINTS).map(([id, p]) => ({ id, description: p.purpose }));
    return handleChoices(argv, presets, handleRemoteIntegration);
  }
  const { sourceWorkspaceRoot } = await import("./workspace_root.js");
  const root = sourceWorkspaceRoot(process.cwd());
  if (["find", "install", "run", "auto"].includes(argv[1])) {
    const { handleAdoption } = await import("./cli/evidence.js");
    return handleAdoption(argv);
  }
  const { planIntegration, addIntegration, removeIntegration } = await import("./integrations.js");
  const sub = argv[1];
  if (sub === "add") {
    const name = argv[2];
    const plan = planIntegration(name, { targetRoot: root });
    if (!plan.ok) {
      console.error(plan.reason);
      process.exitCode = 1;
      return;
    }
    if (!argv.includes("--yes")) {
      heading(`${BRAND.brand} integrations — add ${name}\n`);
      console.log(`  This adds a THIRD-PARTY MCP server to the MCP config of this repo's tools:`);
      console.log(`    package: ${plan.pkg}`);
      console.log(`    network: ${plan.network}`);
      console.log(`    purpose: ${plan.why}`);
      console.log(`    writes:  ${plan.writes.join(", ")}`);
      console.log(`    records: .forge/forge.config.json (mcp.integrations — the managed set)`);
      console.log(
        `\n  Not installed. Re-run with --yes to apply:  ${BRAND.cli} integrations add ${name} --yes`,
      );
      console.log(
        `  A same-name server you configured yourself is never overwritten unless you also pass --adopt.`,
      );
      return;
    }
    const res = addIntegration(name, {
      targetRoot: root,
      adopt: argv.includes("--adopt"),
    });
    heading(`${BRAND.brand} integrations — add ${name}\n`);
    if (res.ok === false) {
      console.error(`  ${res.reason}`);
      process.exitCode = 1;
      return;
    }
    const wrote = res.rows.filter((x) => x.action === "written").map((x) => x.target);
    console.log(`  added ${name} → ${wrote.length ? wrote.join(", ") : "(all up to date)"}`);
    for (const r of res.rows.filter((x) => x.action === "skipped"))
      console.log(`  ! ${r.target}: ${r.note}`);
    return;
  }
  if (sub === "remove") {
    const name = argv[2];
    const res = removeIntegration(name, { targetRoot: root });
    heading(`${BRAND.brand} integrations — remove ${name}\n`);
    if (res.ok === false) {
      console.error(`  ${res.reason}`);
      process.exitCode = 1;
      return;
    }
    if (!res.removed) {
      console.log(`  ${name} is not installed — nothing to remove`);
      return;
    }
    const wrote = res.rows.filter((x) => x.action === "written").map((x) => x.target);
    console.log(`  removed ${name} → ${wrote.length ? wrote.join(", ") : "(nothing on disk)"}`);
    for (const r of res.rows.filter((x) => x.action === "skipped"))
      console.log(`  ! ${r.target}: ${r.note}`);
    return;
  }
  throw new Error("Unknown integrations command. Run forge integrations --help");
};
HANDLERS.recall = async (argv) => {
  const sub = argv[1] || "list";
  if (sub === "raw") return recallRaw(argv);
  const r = await import("./recall.js");
  const store = r.defaultStore();
  if (sub === "list") {
    const items = r.list(store);
    console.log(items.length ? items.map((s) => `  - ${s}`).join("\n") : "  (no memories yet)");
  } else if (sub === "add") {
    const name = argv[2];
    const body = argv.slice(3).join(" ");
    if (!name || !body) {
      console.error('usage: forge recall add "<name>" "<fact>"');
      process.exitCode = 1;
      return;
    }
    const res = r.add(store, name, body);
    if (res.ok) {
      // Shadow the fact into the PERSONAL ledger beside the global store (repo
      // promotion stays an explicit act — docs/plans/substrate-v2/02-team-memory.md §3).
      // Best-effort INCLUDING the imports: a broken bridge module must never turn an
      // already-persisted fact into a CLI failure.
      try {
        const { join } = await import("node:path");
        const { shadowFact } = await import("./ledger_bridge.js");
        shadowFact(join(store, "ledger"), name, body);
      } catch {}
      // Re-index after the shadow so a ledger-only store's MEMORY.md includes the fact
      // (its only copy now lives in the ledger, written just above).
      r.reindex(store);
    }
    console.log(res.ok ? `  saved: ${res.slug}` : `  ${res.reason}`);
    if (!res.ok) process.exitCode = 1;
  } else if (sub === "consolidate") {
    const { removed, kept } = r.consolidate(store);
    try {
      // Deleted duplicates must not survive as live claims in the shadow ledger.
      const { join } = await import("node:path");
      const { reconcileFacts } = await import("./ledger_bridge.js");
      reconcileFacts(store, join(store, "ledger"));
    } catch {}
    console.log(`  consolidated: ${removed} duplicate(s) removed, ${kept} kept`);
  } else {
    console.error(`recall: unknown subcommand "${sub}" (list | add | consolidate | raw)`);
    process.exitCode = 1;
  }
  return;
};

/**
 * `forge recall raw "<query>"`: search the raw turns of past sessions (src/raw_recall.js), from
 * Claude Code's transcripts or a log given with --from. Every printed window is already
 * redacted by the module; control characters are dropped here so transcript text cannot carry
 * terminal escapes into the output.
 * @param {string[]} argv
 */
async function recallRaw(argv) {
  // `recall` is not strict as a whole (`add` keeps a dash-leading fact verbatim), so the flags
  // of this one form are checked here, against the same help entry.
  const { checkArgs, guardArgs } = await import("./cli/args.js");
  if (!guardArgs("recall", argv, { force: true })) return;
  const { values, positionals } = /** @type {NonNullable<ReturnType<typeof checkArgs>>} */ (
    checkArgs("recall", argv, { force: true })
  );
  const query = positionals.slice(1).join(" ").trim();
  const fail = (msg) => {
    console.error(`${BRAND.cli} recall raw: ${msg}`);
    process.exitCode = 1;
  };
  if (!query) return fail('name what to look for: recall raw "<query>"');
  const from = typeof values.from === "string" ? values.from : null;
  const project = typeof values.project === "string" ? values.project : null;
  const all = values["all-projects"] === true;
  if ([from, project, all || null].filter((v) => v !== null).length > 1)
    return fail("use one of --from, --project and --all-projects");
  const rr = await import("./raw_recall.js");
  const { RRF_K } = await import("./retrieval.js");
  const root = project ? resolve(project) : process.cwd();
  const where =
    from ?? (all ? "Claude Code transcripts, every project" : `Claude Code transcripts of ${root}`);
  let read;
  try {
    if (from) {
      // A UTF-16 unit takes at most three UTF-8 bytes, so a file of more than three times the
      // cap in bytes holds more characters than parseSessionLog accepts: refuse it unread.
      if (statSync(from).size > 3 * rr.MAX_TOTAL_CHARS)
        return fail(`${from} is over the MAX_TOTAL_CHARS cap (${rr.MAX_TOTAL_CHARS} characters)`);
      const ext = extname(from).toLowerCase();
      const format = ext === ".jsonl" ? "jsonl" : ext === ".txt" ? "text" : "auto";
      read = rr.parseSessionLog(readFileSync(from, "utf8"), { format, id: basename(from) });
      for (const s of read.sessions) Object.assign(s, { source: basename(from) });
    } else read = rr.readClaudeSessions({ root, allProjects: all });
  } catch (e) {
    const err = /** @type {Error & {code?: string}} */ (e);
    return fail(err.code ? `cannot read ${where}: ${err.code}` : err.message);
  }
  if (!read.sessions.length)
    return fail(
      `no session to search in ${where}${from ? "" : " (try --all-projects or --from <file>)"}`,
    );
  let index;
  try {
    index = rr.buildIndex(rr.chunkSessions(read.sessions));
  } catch (e) {
    return fail(/** @type {Error} */ (e).message);
  }
  const embed = values.lexical === true ? null : await rr.envEmbedder();
  const k = values.k === undefined ? rr.DEFAULT_K : Number(values.k);
  const res = rr.rawRecall(index, query, { k, embed });
  const meta = { query, source: where, sessions: read.sessions.length, windows: index.N };
  if (values.json === true)
    return console.log(JSON.stringify({ ...meta, ...res, skipped: read.skipped }, null, 2));
  const plain = (s) => String(s ?? "").replace(/[^\P{Cc}\n\t]/gu, "");
  console.log(
    res.mode === "hybrid"
      ? `mode: hybrid — BM25 plus embedding, fused by RRF k=${RRF_K}`
      : "mode: lexical — BM25",
  );
  console.log(`searched ${meta.sessions} session(s), ${meta.windows} window(s): ${plain(where)}`);
  if (!res.results.length) console.log("no hits");
  for (const h of res.results) {
    const turns = h.turns ? `turns ${h.turns.first}-${h.turns.last}` : "turns ?";
    const time = h.time?.start ? `${h.time.start} → ${h.time.end ?? "?"}` : "no time";
    console.log(
      `\n${h.rank}. ${plain(h.session)}  ${turns}  ${plain(time)}  ${plain(h.speakers.join(", ")) || "unknown"}  fused ${h.scores.fused.toFixed(4)}`,
    );
    for (const line of plain(h.text).split("\n")) console.log(`   ${line}`);
  }
  for (const w of res.warnings) console.log(`\n! ${w}`);
  if (read.skipped)
    console.log(
      `\nskipped ${read.skipped} ${from ? "line(s) that did not parse or held no text" : "turn(s) past a size cap"}`,
    );
}
HANDLERS.collide = async (argv) => {
  const { collideReport } = await import("./collide.js");
  const json = argv.includes("--json");
  const files = argv.slice(1).filter((a) => !a.startsWith("--"));
  const r = collideReport(process.cwd(), { files });
  if (json) return console.log(JSON.stringify(r, null, 2));
  heading(`${BRAND.brand} collide — parallel-session conflict radar\n`);
  if (!r.mine.length) return console.log("  working tree clean — nothing to collide with");
  console.log(paint(`  checking ${r.mine.length} file(s) in play`, "dim"));
  if (!r.sessions.length)
    return console.log("  no recent foreign session touched these files or their import neighbors");
  console.log(`  collision risk ${bar(r.risk, 8)} ${r.risk.toFixed(2)}\n`);
  for (const s of r.sessions.slice(0, 8)) {
    console.log(
      `  ${paint(s.author || "(unknown)", "accent")}  day ${s.day}  ${paint(`rec ${s.rec.toFixed(2)}`, "dim")}`,
    );
    for (const f of s.direct) console.log(`    ${paint("direct ", "warn")} ${f}`);
    for (const f of s.coupled) console.log(`    ${paint("coupled", "dim")} ${f}`);
  }
  console.log(
    paint("\n  advisory — coordinate or pull their ledger before editing the shared files", "dim"),
  );
  return;
};
HANDLERS.rank = async (argv) => {
  const { rankReport } = await import("./rank.js");
  const json = argv.includes("--json");
  const ti = argv.indexOf("--top");
  const top = ti >= 0 ? Math.max(1, Number(argv[ti + 1]) || 15) : 15;
  const taskIndex = argv.indexOf("--task");
  const task = taskIndex < 0 ? undefined : argv[taskIndex + 1];
  if (taskIndex >= 0 && (!task || task.startsWith("--")))
    throw new Error("Supply search terms after --task");
  const r = rankReport(process.cwd(), { top, task });
  if (!r.built) {
    console.error(`  no index — run \`${BRAND.cli} atlas build\` first`);
    process.exitCode = 1;
    return;
  }
  if (json) return console.log(JSON.stringify(r, null, 2));
  heading(`${BRAND.brand} rank — load-bearing code\n`);
  console.log(paint(`  graph: ${r.nodes} nodes, ${r.edges} edges`, "dim"));
  console.log(paint("\n  files (hazard = centrality × 1+history):", "accent"));
  const maxHazard = r.topFiles[0]?.hazard || 1;
  for (const f of r.topFiles)
    console.log(
      `  ${bar(f.hazard / maxHazard, 8)} ${f.hazard.toFixed(3)}  ${f.file}${
        f.incidents ? paint(`  (${f.incidents} past incident(s))`, "warn") : ""
      }`,
    );
  console.log(paint("\n  symbols (centrality):", "accent"));
  for (const s of r.topSymbols)
    console.log(`  ${s.score.toFixed(6)}  ${s.name}  ${paint(s.file, "dim")}`);
  if (r.cycles.length) {
    console.log(paint(`\n  circular imports: ${r.cycles.length} cluster(s)`, "warn"));
    for (const c of r.cycles.slice(0, 5)) console.log(`    [${c.length}] ${c.join(" ⇄ ")}`);
  } else {
    console.log(paint("\n  circular imports: none", "dim"));
  }
  if (r.chokepoints.length) {
    console.log(paint("\n  chokepoints (removal splits the import graph):", "accent"));
    for (const c of r.chokepoints.slice(0, 10))
      console.log(`    ${c.file}  ${paint(`splits off ${c.splits} subtree(s)`, "dim")}`);
  }
  return;
};
HANDLERS.vet = async (argv) => {
  // dep-gate: vet packages BEFORE they are installed (mizan — every verdict ships its evidence;
  // missing evidence never blocks). The same rule set the PreToolUse guard runs.
  const { depgateDecision, parseVetArg, parseVetFlags, vetPackages, VET_PREFIXES } = await import(
    "./depgate.js"
  );
  const { json, cmdGiven, command, args, timeoutMs, error } = parseVetFlags(argv);
  if (error) {
    console.error(`${BRAND.cli} vet: ${error}`);
    process.exitCode = 1;
    return;
  }
  if (!cmdGiven && !args.length) {
    console.error(
      `usage: ${BRAND.cli} vet <ecosystem:name>… | --cmd "<install command>" [--timeout <ms>] [--json]\n` +
        `  ecosystems: ${[...new Set(Object.values(VET_PREFIXES))].join(", ")} (a bare name is npm)`,
    );
    process.exitCode = 1;
    return;
  }
  /** @type {Awaited<ReturnType<typeof vetPackages>>} */
  let results;
  /** @type {string[]} */
  let skipped = [];
  if (cmdGiven) {
    // An explicit `forge vet` always answers fresh: the guard's switch and cache do not apply.
    const env = { ...process.env, FORGE_DEPGATE: "1" };
    ({ results, skipped } = await depgateDecision({ command, env, cache: null, timeoutMs }));
  } else {
    const specs = args.map(parseVetArg);
    const bad = args.filter((_, i) => !specs[i]);
    if (bad.length) {
      console.error(
        `${BRAND.cli} vet: not a registry package: ${bad.join(", ")} (write it as ecosystem:name, e.g. npm:left-pad, pypi:requests, go:github.com/spf13/cobra)`,
      );
      process.exitCode = 1;
      return;
    }
    const wanted = /** @type {NonNullable<ReturnType<typeof parseVetArg>>[]} */ (specs);
    results = await vetPackages(wanted, { timeoutMs });
    if (results.unvetted?.length)
      skipped.push(`${results.unvetted.length} more package(s) past the cap per run`);
  }
  const denied = results.some((r) => r.judgment.level === "deny");
  if (denied) process.exitCode = 1;
  if (json) return console.log(JSON.stringify({ results, skipped }, null, 2));
  heading(`${BRAND.brand} vet — dep-gate (verdicts from registry, deps.dev and OSV evidence)\n`);
  if (!results.length) {
    console.log("  no registry packages to vet in that command.");
  } else {
    const roleFor = (level) =>
      level === "ok" ? "ok" : level === "deny" ? "err" : level === "unknown" ? "dim" : "warn";
    const rows = results.map(({ pkg, evidence, judgment }) => [
      paint(judgment.level, roleFor(judgment.level)),
      `${pkg.eco}:${pkg.name}${pkg.version ? `@${pkg.version}` : ""}`,
      bar(judgment.score),
      judgment.reasons.join("; ") ||
        (judgment.level === "unknown"
          ? paint("could not reach its registry — not verified", "dim")
          : paint(
              `on its registry${evidence.versions ? `, ${evidence.versions} versions` : ""}`,
              "dim",
            )),
    ]);
    console.log(table(rows));
  }
  for (const s of skipped) console.log(`  ${paint(`skipped — ${s}`, "dim")}`);
  if (denied) console.log(`\n  ${paint("BLOCKED — do not install the denied package(s)", "err")}`);
  return;
};
HANDLERS.hooks = async (argv) => {
  // The same guards in every agent that has a hook system. `run` is what the agents call
  // (src/hosts.js); on / off / status manage the project-level files (src/emit/hooks.js).
  const sub = argv[1] ?? "status";
  if (sub === "run") {
    // Hot path: reply and leave. Nothing else may reach stdout or stderr, and nothing here may
    // fail the tool call — an unreadable stdin is an empty payload.
    const { runHook } = await import("./hosts.js");
    let input = "";
    if (!process.stdin.isTTY) {
      try {
        for await (const chunk of process.stdin) input += chunk;
      } catch {}
    }
    const reply = await runHook({ host: argv[2] ?? "", event: argv[3] ?? "", input });
    if (reply.stdout) process.stdout.write(reply.stdout);
    if (reply.stderr) process.stderr.write(`${reply.stderr.trimEnd()}\n`);
    process.exitCode = reply.exit;
    return;
  }
  const { applyHooks, HOOK_HOSTS, hooksStatus, selectedHosts } = await import("./emit/hooks.js");
  const { HOSTS } = await import("./hosts.js");
  const { parseTools, readForgeConfig, writeForgeConfig } = await import("./repo_config.js");
  const root = process.cwd();
  const json = argv.includes("--json");
  const flag = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 ? String(argv[at + 1] ?? "") : null;
  };
  if (sub === "on" || sub === "off") {
    // `--hosts copilot,codex` narrows it; otherwise every host whose tool this repo emits for.
    const asked = flag("--hosts");
    const names = asked
      ? asked
          .split(",")
          .map((n) => n.trim().toLowerCase())
          .filter(Boolean)
      : null;
    const unknown = (names ?? []).filter((n) => !HOOK_HOSTS.includes(n));
    if (unknown.length) {
      console.error(
        `${BRAND.cli} hooks: unknown host(s): ${unknown.join(", ")} — choose from ${HOOK_HOSTS.join(", ")}`,
      );
      process.exitCode = 1;
      return;
    }
    const enable = sub === "on";
    const bootstrap = enable && argv.includes("--bootstrap");
    const before = readForgeConfig(root);
    const tools =
      typeof before.tools === "string" || Array.isArray(before.tools)
        ? parseTools(before.tools).tools
        : null;
    const saved = writeForgeConfig(root, (cfg) => {
      if (!enable) cfg.hooks = { project: false };
      else
        cfg.hooks = {
          project: true,
          ...(bootstrap ? { bootstrap: true } : {}),
          ...(names ? { hosts: names } : {}),
        };
      return cfg;
    });
    if (!saved.ok || !("config" in saved)) {
      console.error(
        `${BRAND.cli} hooks: ${"reason" in saved ? saved.reason : "could not write the config"}`,
      );
      process.exitCode = 1;
      return;
    }
    // Turning off removes forge's entries everywhere, whatever was selected when they went in.
    const hosts = enable
      ? selectedHosts(saved.config, (key) => tools === null || tools.includes(key))
      : HOOK_HOSTS;
    const rows = hosts.map((id) => applyHooks(root, id, { enable, bootstrap })).filter(Boolean);
    if (json) return console.log(JSON.stringify({ enabled: enable, bootstrap, rows }, null, 2));
    heading(`${BRAND.brand} hooks — ${enable ? "on" : "off"}\n`);
    console.log(
      table(
        rows.map((r) => [
          paint(
            r.action,
            r.action === "skipped" ? "warn" : r.action === "unchanged" ? "dim" : "ok",
          ),
          r.tool,
          r.target,
          paint(r.note, "dim"),
        ]),
      ),
    );
    if (enable) {
      console.log(
        `\n  Commit these files: they are what a teammate's agent, CI and cloud agents read.\n` +
          `  A machine without ${BRAND.cli} on its PATH skips them silently${bootstrap ? " (a session start installs it first)" : ` — add --bootstrap to install it at session start`}.\n` +
          `  ${HOSTS.devin.label} needs no file of its own: it reads ${HOSTS.claude.file}.\n` +
          `  Off again: ${BRAND.cli} hooks off · one shell: FORGE_HOOKS=0`,
      );
    }
    return;
  }
  if (sub !== "status") {
    console.error(`usage: ${BRAND.cli} hooks [status|on|off] [--hosts a,b] [--bootstrap] [--json]`);
    process.exitCode = 1;
    return;
  }
  const status = hooksStatus(root, { config: readForgeConfig(root) });
  if (json) return console.log(JSON.stringify(status, null, 2));
  heading(`${BRAND.brand} hooks — which agents run the guards by themselves in this repository\n`);
  const role = (state) =>
    state === "on" || state.startsWith("via") ? "ok" : state === "stale" ? "warn" : "dim";
  console.log(
    table(
      status.hosts.map((h) => [
        paint(h.state, role(h.state)),
        h.label,
        h.file ?? "—",
        paint(h.note, "dim"),
      ]),
    ),
  );
  console.log(
    `\n  project hooks: ${status.enabled ? "on" : "off"}${status.bootstrap ? " (bootstrap)" : ""} · ` +
      `this machine's Claude Code: ${status.userLevel ? "wired at user level (project hooks stand down)" : "not wired at user level"}`,
  );
  if (status.hosts.some((h) => h.state === "stale"))
    console.log(
      `  stale entries: run \`${BRAND.cli} sync\` (or \`${BRAND.cli} hooks on\`) to refresh them.`,
    );
  if (!status.enabled) console.log(`  turn them on: ${BRAND.cli} hooks on`);
};
HANDLERS.remember = async (argv) => {
  const b = await import("./brain.js");
  const { rememberVerified } = await import("./remember_verified.js");
  const force = argv.includes("--force");
  const args = argv.filter((a) => a !== "--force");
  const name = args[1];
  const body = args.slice(2).join(" ");
  if (!name || !body) {
    console.error('usage: forge remember "<name>" "<fact>" [--force]');
    process.exitCode = 1;
    return;
  }
  // Jev's semantic layer (opt-in) verifies the fact first: a confident one-off is refused
  // (--force stores it anyway), a duplicate is not stored twice, and a fact this one
  // contradicts is archived — unless evidence, today's use or a fact file keeps it, which
  // is then only reported. Off, this is exactly brain.remember.
  const res = rememberVerified(process.cwd(), name, body, { force });
  if (res.duplicate) {
    console.log(`  ${res.reason}`);
    return;
  }
  if (res.ok) {
    // Brain is repo-scoped and git-committable → shadow into the REPO ledger.
    try {
      const { shadowFact } = await import("./ledger_bridge.js");
      const { repoLedger } = await import("./ledger_store.js");
      shadowFact(repoLedger(process.cwd()), name, body);
    } catch {}
    // Rebuild the inlined index after the shadow so a ledger-only brain's
    // AGENTS.brain.md includes the fact (its only copy now lives in the ledger).
    b.buildIndex(b.brainStore(process.cwd()));
  }
  console.log(
    res.ok
      ? `  remembered: ${res.slug} — run \`forge sync\` to inline it into every tool`
      : res.refused
        ? `  not remembered — ${res.reason}; pass --force to store it anyway`
        : `  ${res.reason}`,
  );
  const other = res.superseded ?? res.contradicts;
  if (res.superseded)
    console.log(
      `  archived "${other.name ?? other.id.slice(0, 8)}" — Jev judged the new fact contradicts it (attic; \`forge ledger show ${other.id.slice(0, 8)}\`)`,
    );
  else if (res.contradicts)
    console.log(
      `  contradicts "${other.name ?? other.id.slice(0, 8)}" — kept, because ${res.kept}; settle it with \`forge ledger retract ${other.id}\` if it is wrong`,
    );
  if (!res.ok) process.exitCode = 1;
  return;
};
HANDLERS.brain = async () => {
  const b = await import("./brain.js");
  const store = b.brainStore(process.cwd());
  const idx = b.buildIndex(store);
  const items = b.list(store);
  heading(`${BRAND.brand} brain — portable project memory\n`);
  console.log(
    items.length
      ? items.map((s) => `  - ${s}`).join("\n")
      : '  (no facts yet — forge remember "<name>" "<fact>")',
  );
  console.log(
    `\n  ${idx.indexed} inlined into AGENTS.md${idx.overflow ? `, ${idx.overflow} in overflow` : ""} · stored in .forge/brain/`,
  );
  return;
};
HANDLERS.spec = async (argv) => {
  const s = await import("./speclock.js");
  const sub = argv[1] || "check";
  if (sub === "init") {
    const { execFileSync } = await import("node:child_process");
    try {
      // Pinned (verified 2026-07-05) — never @latest for code we execute; re-verify via dev-radar.
      execFileSync("npx", ["-y", "@fission-ai/openspec@1.5.0", "init"], {
        stdio: "inherit",
      });
    } catch {
      console.log(
        "  OpenSpec not run. Scaffold spec-driven dev:\n    npx -y @fission-ai/openspec init   # lightweight (default)\n    # or GitHub Spec Kit for heavier/governed projects",
      );
    }
    return;
  }
  if (sub === "lock") {
    const { count } = s.snapshot(process.cwd());
    console.log(`  spec-lock: snapshotted ${count} spec(s) → .forge/spec-lock.json`);
    return;
  }
  const r = s.check(process.cwd());
  heading(`${BRAND.brand} spec check\n`);
  if (r.note) console.log(`  ${r.note}`);
  else if (r.drift.length) {
    for (const d of r.drift) {
      console.log(`  ✗ ${d.spec} claims \`${d.symbol}\` — no longer defined in the code`);
    }
  } else console.log("  ✓ no drift — every claimed symbol still exists");
  console.log(`\n  ${r.ok ? "PASS" : "DRIFT — update the spec or restore the symbol"}`);
  if (!r.ok) process.exitCode = 1;
  return;
};
HANDLERS.harden = async () => {
  const { harden } = await import("./harden.js");
  const r = harden({ targetRoot: process.cwd() });
  heading(`${BRAND.brand} harden\n`);
  console.log(`  gitleaks:            ${r.gitleaks}`);
  console.log(`  pre-commit gate:     ${r.precommit}`);
  console.log(
    `  sandbox settings:    ${r.sandbox} — merge into ~/.claude/settings.json to enable (84% fewer prompts)`,
  );
  return;
};
HANDLERS.precommit = async (argv) => {
  // The commit-level rung of the gate lattice (turn ⊂ commit ⊂ PR): the harden-installed
  // pre-commit hook execs this, and it can be run by hand before committing. Exit code
  // carries the decision (1 = refuse the commit); fail-open inside commitGate.
  const { commitGate, renderCommitGate } = await import("./commit_gate.js");
  const r = commitGate(process.cwd());
  if (argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
    if (!r.allow) process.exitCode = 1;
    return;
  }
  heading(`${BRAND.brand} precommit — commit-level completeness + secret gate\n`);
  console.log(renderCommitGate(r));
  if (!r.allow) process.exitCode = 1;
  return;
};
HANDLERS.cortex = async (argv) => {
  const c = await import("./cortex.js");
  const root = process.cwd();
  const nowDay = Math.floor(Date.now() / 86400000);
  const sub = argv[1] || "status";
  if (sub === "why") {
    const key = argv[2];
    if (!key) {
      console.error("usage: forge cortex why <symbol|file>");
      process.exitCode = 1;
      return;
    }
    const { block, selected } = c.lessonsForContext(
      root,
      { symbols: [key], files: [key], keywords: [key] },
      { nowDay },
    );
    console.log(selected.length ? block : `  no lessons for ${key} yet`);
    return;
  }
  const s = c.summary(root, nowDay);
  heading(`${BRAND.brand} cortex — self-correcting project memory\n`);
  console.log(
    `  lessons: ${s.total}  (active ${s.active} · candidate ${s.candidate} · quarantined ${s.quarantined} · retired ${s.retired})`,
  );
  if (s.topActive.length) {
    console.log("\n  top active (by confidence):");
    for (const t of s.topActive)
      console.log(`    ${bar(t.confidence, 8)} ${t.confidence.toFixed(2)}  ${t.id}`);
  } else {
    console.log("\n  (no active lessons yet — Cortex learns from corrections as you work)");
  }
  console.log(paint("\n  stored in .forge/lessons/ (git-committable, auditable)", "dim"));
  return;
};
HANDLERS.deja = async (argv) => {
  const { dejaFromLedger } = await import("./deja.js");
  const { claimText, val } = await import("./ledger.js");
  const { epochDay } = await import("./util.js");
  const json = argv.includes("--json");
  const task = argv
    .slice(1)
    .filter((a) => a !== "--json")
    .join(" ");
  if (!task) {
    console.error('usage: forge deja "<task you are about to start>" [--json]');
    process.exitCode = 1;
    return;
  }
  const nowDay = epochDay();
  const hits = dejaFromLedger(process.cwd(), task, { nowDay, budget: 8 });
  if (json)
    return console.log(
      JSON.stringify(
        hits.map((h) => ({
          id: h.claim.id,
          kind: h.claim.kind,
          score: h.score,
          verified: val(h.claim, nowDay) > 0.5,
          day: h.claim.provenance?.t ?? 0,
          gist: claimText(h.claim).slice(0, 120),
        })),
        null,
        2,
      ),
    );
  heading(`${BRAND.brand} déjà vu — have you done this before?\n`);
  if (!hits.length) return console.log("  no similar prior task in memory — this looks new.");
  for (const h of hits) {
    const verified = val(h.claim, nowDay) > 0.5;
    console.log(
      `  ${bar(h.score, 8)} ${h.score.toFixed(3)}  ${paint(h.claim.kind.padEnd(9), "accent")} ${verified ? paint("verified", "ok") : paint("attempted", "warn")}  day ${h.claim.provenance?.t ?? 0}  ${claimText(h.claim).replace(/\s+/g, " ").trim().slice(0, 80)}`,
    );
  }
  return;
};
HANDLERS.preflight = async (argv) => {
  const { preflightRepo, clarifyBlock } = await import("./preflight.js");
  const json = argv.includes("--json");
  const task = argv
    .slice(1)
    .filter((a) => a !== "--json")
    .join(" ");
  if (!task) {
    console.error('usage: forge preflight "<task description>" [--json]');
    process.exitCode = 1;
    return;
  }
  const r = preflightRepo(process.cwd(), task);
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  heading(`${BRAND.brand} preflight — assumption check\n`);
  console.log(
    `  info-gap: ${r.gap.toFixed(2)}  · completeness ${r.assumption.completeness.toFixed(2)}  (referenced ${r.entities.symbols.length} symbol(s), ${r.entities.files.length} file(s))`,
  );
  const block = clarifyBlock(r);
  console.log(
    block ? `\n${block}` : "\n  ✓ everything this task names is grounded in the codebase.",
  );
  return;
};
HANDLERS.impact = async (argv) => {
  const { predictImpact } = await import("./substrate.js");
  const json = argv.includes("--json");
  const basic = argv.includes("--basic");
  // Default is the focused reverse walk. --all-relations adds the paper's sibling/forward
  // rules: recall 1.00, but on this repo the median answer goes from 15 files to 78.
  const all = argv.includes("--all-relations");
  const FLAGS = new Set(["--json", "--basic", "--all-relations", "--diff", "--staged", "--record"]);
  const rest = argv.slice(1);
  // Options that take a value: the word after each is not part of the target.
  const valued = new Set(["--since", "--command", "--jobs"]);
  const valueAt = new Set();
  rest.forEach((a, i) => {
    if (valued.has(a)) valueAt.add(i).add(i + 1);
  });
  const flagValue = (/** @type {string} */ flag) => {
    const i = rest.indexOf(flag);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const sinceAt = rest.indexOf("--since");
  const since = flagValue("--since");
  const target = rest.filter((a, i) => !FLAGS.has(a) && !valueAt.has(i)).join(" ");
  const usage =
    "usage: forge impact <symbol|file> [--json] [--basic] [--all-relations]\n" +
    "       forge impact --diff | --staged | --since <ref> [--json] [--all-relations]\n" +
    '       forge impact --record [--command "<test command with {file}>"] [--jobs <n>]';
  if (argv.includes("--record")) {
    // Run each test file under V8 coverage and keep what it executes, for later queries.
    const { recordRuntimeMap, saveRuntimeMap } = await import("./runtime_map.js");
    const jobs = flagValue("--jobs");
    if (target || (jobs !== undefined && !/^[1-9]\d*$/.test(jobs))) {
      console.error(usage);
      process.exitCode = 1;
      return;
    }
    const t0 = Date.now();
    const map = await recordRuntimeMap(process.cwd(), {
      command: flagValue("--command"),
      jobs: jobs ? Number(jobs) : undefined,
      onProgress: json
        ? undefined
        : (n, total) => process.stderr.write(`\r  recording: ${n}/${total} test files`),
    });
    saveRuntimeMap(process.cwd(), map);
    const summary = {
      tests: map.tests,
      sources: Object.keys(map.sources).length,
      failedRuns: map.failedRuns,
      command: map.command,
      seconds: Math.round((Date.now() - t0) / 1000),
    };
    if (json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    process.stderr.write("\n");
    heading(`${BRAND.brand} impact — runtime map recorded\n`);
    console.log(
      `  ${summary.tests} test file(s), ${summary.sources} source file(s) executed, ${summary.seconds} s`,
    );
    console.log(`  command: ${summary.command}`);
    if (summary.failedRuns.length)
      console.log(
        paint(
          `  ! ${summary.failedRuns.length} test file(s) did not exit 0; what they ran is still recorded`,
          "warn",
        ),
      );
    console.log(
      `  saved to .forge/runtime-map.json — \`${BRAND.cli} impact <symbol>\` now lists the tests that run it`,
    );
    return;
  }
  const diffMode = argv.includes("--diff") || argv.includes("--staged") || sinceAt >= 0;
  if ((sinceAt >= 0 && (!since || since.startsWith("--"))) || (diffMode && target)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (!target && !diffMode) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const { IMPACT_RELATIONS } = await import("./atlas.js");
  if (diffMode) {
    // The diff's blast radius: coupled invariants the import graph cannot see FIRST (an
    // allowlist a require-all validator quantifies over, a store a sibling binary writes),
    // then the graph's dependents of the changed code.
    const { diffImpact, renderHazards } = await import("./coupling.js");
    const r = diffImpact(process.cwd(), {
      base: since,
      staged: argv.includes("--staged"),
      ...(all ? { relations: IMPACT_RELATIONS } : {}),
    });
    if (json) {
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    heading(`${BRAND.brand} impact — this diff\n`);
    console.log(`  changed files: ${r.changedFiles.length} (vs ${r.base})`);
    if (r.hazards.length) {
      console.log(paint("\n  coupled files you did not name — check these first:", "warn"));
      for (const l of renderHazards(r.hazards)) console.log(`  ${l}`);
    } else {
      console.log(paint("  no coupled-invariant hazards (set quantifiers, live readers)", "dim"));
    }
    if (r.dependents.length) {
      console.log(`\n  graph dependents of the changed code: ${r.dependents.length}`);
      for (const d of r.dependents.slice(0, 20))
        console.log(`    - ${d.file} (${d.relation} ← ${d.via})`);
      if (r.dependents.length > 20) console.log(`    … ${r.dependents.length - 20} more`);
    }
    if (r.capped)
      console.log(paint("  ! graph capped: the dependents list may be incomplete", "warn"));
    return;
  }
  const r = predictImpact(process.cwd(), target, {
    basic,
    ...(all ? { relations: IMPACT_RELATIONS } : {}),
  });
  // Runtime evidence: the tests that actually executed the target, when a map was recorded.
  const { loadRuntimeMap, runtimeTests } = await import("./runtime_map.js");
  const runtimeMap = loadRuntimeMap(process.cwd());
  if (runtimeMap && r.found) {
    const home = r.definedIn ?? [];
    const isFile = home.some((f) => f === target || f.endsWith(`/${target}`));
    const name = target.split(/[.#:]/).pop() ?? target;
    const seen = runtimeTests(process.cwd(), runtimeMap, {
      files: home,
      names: isFile ? [] : [name],
    });
    const graph = new Set(r.impactedFiles);
    r.runtime = {
      recordedAt: runtimeMap.recordedAt,
      stale: seen.stale,
      tests: seen.tests,
      missedByGraph: seen.tests.filter((t) => !graph.has(t)),
    };
  }
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  heading(`${BRAND.brand} impact — blast radius${basic ? "" : " (hazard-aware)"}\n`);
  console.log(`  target: ${target}  ${r.found ? "✓ found" : "not found"}`);
  const rel = r.relations || {};
  const parts = ["reverse", "sibling", "forward", "llm-verified"]
    .filter((k) => rel[k])
    .map((k) => `${k} ${rel[k]}`);
  console.log(
    `  impacted files: ${r.impactedFiles.length}${parts.length ? `  (nodes: ${parts.join(" · ")})` : ""}`,
  );
  const { forReview } = await import("./atlas.js");
  const direct = r.directFiles ?? [];
  const home = r.definedIn ?? [];
  const downstream = forReview(
    r.impactedFiles.filter((f) => !direct.includes(f) && !home.includes(f)),
  );
  if (!direct.length || !downstream.length) {
    // One kind of answer: the plain list, code first.
    const files = forReview(r.impactedFiles);
    for (const file of files.slice(0, 20)) console.log(`    - ${file}`);
    if (files.length > 20) console.log(`    … ${files.length - 20} more`);
  } else {
    // Direct references first: they use the target and are what a review reads. Downstream
    // files only depend on one of them, which is a different, weaker question.
    if (home.length) console.log(`  defined in: ${home.join(", ")}`);
    console.log(`\n  direct references: ${direct.length} file(s) use the target itself`);
    for (const file of direct.slice(0, 20)) console.log(`    - ${file}`);
    if (direct.length > 20) console.log(`    … ${direct.length - 20} more`);
    const byHop = Object.entries(r.hops ?? {})
      .filter(([h]) => Number(h) > 1)
      .map(([h, n]) => `hop ${h}: ${n}`)
      .join(" · ");
    console.log(
      `\n  downstream: ${downstream.length} more file(s) reach it through a direct reference${byHop ? ` (${byHop})` : ""}`,
    );
    for (const file of downstream.slice(0, 5)) console.log(`    - ${file}`);
    if (downstream.length > 5)
      console.log(
        `    … ${downstream.length - 5} more — \`${BRAND.cli} impact ${target} --json\` lists all`,
      );
  }
  if (r.runtime) {
    const rt = r.runtime;
    console.log(
      `\n  run by tests: ${rt.tests.length} test file(s) executed it (recorded ${rt.recordedAt.slice(0, 10)})`,
    );
    for (const t of rt.tests.slice(0, 10))
      console.log(
        `    - ${t}${rt.missedByGraph.includes(t) ? paint("  (not in the graph)", "warn") : ""}`,
      );
    if (rt.tests.length > 10) console.log(`    … ${rt.tests.length - 10} more`);
    if (rt.missedByGraph.length)
      console.log(
        paint(
          `  ! ${rt.missedByGraph.length} of them reach it in a way the import graph cannot see`,
          "warn",
        ),
      );
    if (rt.stale.length)
      console.log(
        paint(
          `  ! changed since the recording: ${rt.stale.join(", ")} — re-run \`${BRAND.cli} impact --record\``,
          "warn",
        ),
      );
  } else if (r.found) {
    console.log(
      paint(
        `\n  tip: \`${BRAND.cli} impact --record\` adds the tests that actually execute this code`,
        "dim",
      ),
    );
  }
  // Completeness: a blast radius is only as good as the graph under it — say when it isn't.
  if (r.capped)
    console.log(
      paint(
        `  ! graph capped: ${r.skippedFiles} file(s) not indexed — this list may be incomplete`,
        "warn",
      ),
    );
  if (r.ambiguousRefs)
    console.log(
      paint(
        `  ! ${r.ambiguousRefs} reference(s) to this target's name(s) matched more than one definition and were not linked`,
        "warn",
      ),
    );
  if (r.unresolvedImports)
    console.log(
      paint(
        `  · ${r.unresolvedImports} local import(s) in the repo did not resolve to a file`,
        "dim",
      ),
    );
  return;
};
HANDLERS.substrate = async (argv) => {
  const { renderSubstrate, substrateCheck } = await import("./substrate.js");
  const json = argv.includes("--json");
  const task = argv
    .slice(1)
    .filter((a) => a !== "--json")
    .join(" ");
  if (!task) {
    console.error('usage: forge substrate "<task>" [--json]');
    process.exitCode = 1;
    return;
  }
  const r = substrateCheck(process.cwd(), task);
  console.log(json ? JSON.stringify(r, null, 2) : renderSubstrate(r));
  return;
};
HANDLERS.config = async (argv) => {
  const sub = argv[1] || "show";
  const { loadProviders, activeProvider, setProvider, addProvider, listProviders, applyRoute } =
    await import("./providers.js");
  const json = argv.includes("--json");
  if (sub === "show") {
    const prov = activeProvider(process.cwd());
    const config = loadProviders(process.cwd());
    if (json)
      return console.log(JSON.stringify({ active: config.active, provider: prov }, null, 2));
    heading(`${BRAND.brand} config\n`);
    console.log(`  provider:  ${prov.name} (${prov.label || prov.name})`);
    if (prov._autoDetected) console.log(`  detected:  auto (from ${prov._source})`);
    console.log(`  base URL:  ${prov.baseUrl}`);
    console.log(
      `  env key:   ${prov.envKey || "(none)"}${prov.envKey ? (process.env[prov.envKey] ? " ✓ set" : " ✗ not set") : ""}`,
    );
    console.log(`  models:`);
    for (const [tier, id] of Object.entries(prov.models || {}))
      console.log(`    ${tier.padEnd(8)} ${id}`);
    return;
  }
  if (sub === "providers") {
    const list = listProviders(process.cwd());
    if (json) return console.log(JSON.stringify(list, null, 2));
    heading(`${BRAND.brand} config providers\n`);
    for (const p of list)
      console.log(
        `  ${p.active ? "▸" : " "} ${p.name.padEnd(14)} ${p.label.padEnd(20)} ${p.envKey ? (p.hasKey ? "✓ key set" : "✗ key missing") : ""}`,
      );
    console.log(`\n  switch: \`${BRAND.cli} config provider <name>\``);
    return;
  }
  if (sub === "provider") {
    const name = argv[2];
    if (!name) {
      console.error(
        `usage: ${BRAND.cli} config provider <name>   |   ${BRAND.cli} config provider add <name> --base-url <url> [--key-env <VAR>]`,
      );
      process.exitCode = 1;
      return;
    }
    if (name === "add") {
      const addName = argv[3];
      const flagVal = (f) => {
        const i = argv.indexOf(f);
        return i >= 0 ? argv[i + 1] : undefined;
      };
      const baseUrl = flagVal("--base-url");
      const envKey = flagVal("--key-env");
      const label = flagVal("--label");
      const r = addProvider(process.cwd(), addName, {
        baseUrl,
        envKey,
        label,
      });
      if (!r.ok) {
        console.error(`  ${r.reason}`);
        process.exitCode = 1;
        return;
      }
      console.log(`  added provider "${addName}" → ${r.provider.baseUrl}`);
      return;
    }
    const r = setProvider(process.cwd(), name);
    if (!r.ok) {
      console.error(`  ${r.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log(`  switched to provider "${name}" (${r.provider.label || name})`);
    return;
  }
  if (sub === "model") {
    const tier = argv[2];
    if (!tier) {
      console.error(`usage: ${BRAND.cli} config model <haiku|sonnet|opus|fable>`);
      process.exitCode = 1;
      return;
    }
    const r = applyRoute(tier);
    if (!r.ok) {
      console.error(`  ${r.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log(`  model set to ${r.model} (${r.modelId})${r.prev ? ` — was: ${r.prev}` : ""}`);
    console.log(`  written to ${r.path}`);
    return;
  }
  if (sub === "gateway") {
    const { emitGatewayConfig } = await import("./route.js");
    const result = emitGatewayConfig(process.cwd());
    if (typeof result === "object" && !result.ok) {
      console.log(`  ${result.reason}`);
      return;
    }
    console.log(`  wrote ${result}`);
    console.log(`\n  setup LiteLLM gateway:`);
    console.log(`    1. pip install "litellm[proxy]"    # pin an exact verified version`);
    console.log(`    2. litellm --config litellm.config.yaml`);
    console.log(`    3. export ANTHROPIC_BASE_URL=http://localhost:4000`);
    console.log(`\n  then switch to the gateway provider:`);
    console.log(`    ${BRAND.cli} config provider litellm`);
    console.log(`\n  routing flows through: forge route → tier alias → LiteLLM → model`);
    return;
  }
  if (sub === "setup") {
    const { providerStatus, listDetectedProviders } = await import("./providers.js");
    const prov = activeProvider(process.cwd());
    const status = providerStatus(process.cwd());
    const detected = listDetectedProviders();
    heading(`${BRAND.brand} config setup\n`);
    console.log(`  active provider: ${prov.name} (${prov.label || prov.name})`);
    if (prov._autoDetected) console.log(`  source: auto-detected from ${prov._source}`);
    console.log();
    for (const c of status.checks) {
      console.log(`  ${c.ok ? "✓" : "✗"} ${c.detail}`);
    }
    console.log(`\n  environment:`);
    for (const e of status.envScan) {
      console.log(`  ${e.set ? "✓" : "·"} ${e.key}${e.set ? " (set)" : ""}`);
    }
    if (detected.length) {
      console.log(`\n  available providers (auto-detected):`);
      for (const d of detected) {
        console.log(`    ${d.name.padEnd(18)} ${d.label.padEnd(24)} via ${d.source}`);
      }
    }
    console.log(`\n  Anthropic Console API key:`);
    console.log(`    1. Go to console.anthropic.com/settings/keys`);
    console.log(`    2. Create a key, then:  export ANTHROPIC_API_KEY=sk-ant-...`);
    console.log(`\n  OpenRouter API key:`);
    console.log(`    1. Go to openrouter.ai/keys`);
    console.log(`    2. Create a key, then:  export OPENROUTER_API_KEY=sk-or-...`);
    console.log(`\n  LiteLLM hosted gateway (no admin access needed):`);
    console.log(`    export LITELLM_BASE_URL=https://your-gateway.example.com`);
    console.log(`    export LITELLM_API_KEY=sk-...    # or uses ANTHROPIC_API_KEY`);
    console.log(`\n  LiteLLM self-hosted gateway:`);
    console.log(`    ${BRAND.cli} config gateway    # emit litellm.config.yaml`);
    console.log(`    ${BRAND.cli} config provider litellm`);
    console.log(`\n  quick start:`);
    console.log(`    ${BRAND.cli} config provider anthropic     # direct Anthropic API`);
    console.log(`    ${BRAND.cli} config provider openrouter    # OpenRouter multi-model`);
    console.log(`    ${BRAND.cli} config provider litellm       # LiteLLM self-hosted`);
    console.log(`    ${BRAND.cli} config model sonnet           # set default model tier`);
    console.log(`    ${BRAND.cli} route "<task>" --apply        # route + apply model`);
    return;
  }
  console.error(
    `config: unknown subcommand "${sub}" (show | providers | provider <name> | model <tier> | gateway | setup)`,
  );
  process.exitCode = 1;
  return;
};
HANDLERS.anchor = async (argv) => {
  const { goalDrift, renderAnchor } = await import("./anchor.js");
  const { clearGoal, getGoal, setGoal } = await import("./goal.js");
  const json = argv.includes("--json");
  const args = argv.slice(1).filter((a) => a !== "--json");
  const sub = args[0];
  // Persistent goal management: `set` stores it, SessionStart re-injects it, and a
  // bare `forge anchor` checks against it — the goal survives the session that set it.
  if (sub === "set") {
    const r = setGoal(process.cwd(), args.slice(1).join(" "));
    if (!r.ok) {
      console.error(`${BRAND.cli} anchor set: ${r.reason}`);
      process.exitCode = 1;
      return;
    }
    if (json) return console.log(JSON.stringify({ goal: r.goal }, null, 2));
    console.log(
      `goal set: ${r.goal}\n(injected each session start; \`forge anchor\` checks against it)`,
    );
    return;
  }
  if (sub === "show") {
    const g = getGoal(process.cwd());
    if (json) return console.log(JSON.stringify({ goal: g ?? null }, null, 2));
    console.log(g ? `active goal: ${g}` : 'no active goal — set one: forge anchor set "<goal>"');
    return;
  }
  if (sub === "clear") {
    const r = clearGoal(process.cwd());
    if (json) {
      console.log(JSON.stringify({ cleared: r.ok }, null, 2));
      if (!r.ok) process.exitCode = 1;
      return;
    }
    if (!r.ok) {
      console.error(`${BRAND.cli} anchor clear: the stored goal could not be removed`);
      process.exitCode = 1;
      return;
    }
    console.log("goal cleared.");
    return;
  }
  const goal = args.join(" ") || getGoal(process.cwd());
  if (!goal) {
    console.error(
      `usage: ${BRAND.cli} anchor "<original goal>" [--json]\n       ${BRAND.cli} anchor set|show|clear — persist the goal across sessions`,
    );
    process.exitCode = 1;
    return;
  }
  // Session-scoped like `forge lean`: drift is judged on this session's own changes.
  const { currentSessionId, sessionChanges } = await import("./session.js");
  const { workFiles } = await import("./anchor.js");
  const s = sessionChanges(process.cwd(), currentSessionId());
  const r = goalDrift(process.cwd(), goal, s ? { changed: workFiles(s.changed) } : {});
  console.log(json ? JSON.stringify(r, null, 2) : renderAnchor(r));
  return; // advisory — never fails the process
};
HANDLERS.handoff = async (argv) => {
  const { writeState } = await import("./handoff.js");
  const json = argv.includes("--json");
  const args = argv.slice(1).filter((a) => a !== "--json");
  // Repeatable flags collect rows; positionals are "done" rows. Piped stdin (one row
  // per line) covers agents that assemble the summary programmatically.
  const fields = { done: [], next: [], gotchas: [], criteria: [] };
  const FLAG = {
    "--next": "next",
    "--gotcha": "gotchas",
    "--criteria": "criteria",
  };
  for (let i = 0; i < args.length; i += 1) {
    if (FLAG[args[i]]) fields[FLAG[args[i]]].push(args[++i] ?? "");
    else if (args[i] === "--phase") fields.phase = args[++i] ?? "";
    else fields.done.push(args[i]);
  }
  if (!fields.done.length && !process.stdin.isTTY) {
    try {
      const { readFileSync } = await import("node:fs");
      fields.done = readFileSync(0, "utf8").split("\n");
    } catch {}
  }
  const r = writeState(process.cwd(), fields);
  if (json) return console.log(JSON.stringify(r, null, 2));
  if (!r.ok) {
    console.error(
      `${BRAND.cli} handoff: ${r.reason}\nusage: ${BRAND.cli} handoff "<done>" [--next "<step>"] [--gotcha "<trap>"] [--criteria "<check>"] [--phase <p>]`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `  state written: ${r.path} (${r.lines} lines)\n  (re-injected at every session start — the next session resumes instead of re-assuming)`,
  );
  return;
};
HANDLERS.steer = async (argv) =>
  (await import("./steer.js")).steerCommand(argv.slice(1), process.cwd());
HANDLERS.decide = async (argv) => {
  if (argv[1] === "compare")
    return (await import("./decision_compare.js")).compareCommand(argv.slice(2), process.cwd());
  const { appendDecision, listDecisions } = await import("./decide.js");
  const json = argv.includes("--json");
  const text = argv
    .slice(1)
    .filter((a) => a !== "--json")
    .join(" ");
  if (!text) {
    const rows = listDecisions(process.cwd(), { limit: 10 });
    if (json) return console.log(JSON.stringify(rows, null, 2));
    console.log(
      rows.length
        ? rows.map((d) => `  ${d.id} (${d.date}): ${d.text}`).join("\n")
        : `  no decisions recorded — ${BRAND.cli} decide "<what was decided — why>"`,
    );
    return;
  }
  const r = appendDecision(process.cwd(), text);
  if (json) return console.log(JSON.stringify(r, null, 2));
  if (!r.ok) {
    console.error(`${BRAND.cli} decide: ${r.reason}`);
    process.exitCode = 1;
    return;
  }
  console.log(`  recorded ${r.id}: ${r.text}`);
  return;
};
HANDLERS.know = async (argv) => {
  // Enforced rules: a policy a program can test is compiled into a commit check.
  if (["--enforce", "--rules", "--check", "--remove"].some((f) => argv.includes(f)))
    return knowRules(argv);
  // A7 knowledge-router: total routing (T6) of a fact to its storage home — an unsure
  // fact still lands (ledger fallback), it is never dropped.
  const { HOMES, routeFact, storeFact } = await import("./knowledge_router.js");
  const json = argv.includes("--json");
  const dry = argv.includes("--dry-run");
  const force = argv.includes("--force");
  const text = argv
    .slice(1)
    .filter((a) => a !== "--json" && a !== "--dry-run" && a !== "--force")
    .join(" ");
  if (!text) {
    console.error(`usage: ${BRAND.cli} know "<fact>" [--dry-run] [--force] [--json]`);
    process.exitCode = 1;
    return;
  }
  const route = routeFact(text);
  const r = storeFact(process.cwd(), text, {
    mode: dry ? "advise" : "auto",
    route,
    force,
  });
  if (json) return console.log(JSON.stringify({ ...route, ...r, dryRun: dry }, null, 2));
  heading(`${BRAND.brand} know — knowledge routing (A7)\n`);
  const why =
    route.provenance === "fallback"
      ? "fallback — resembles no exemplar; the ledger absorbs unsure placements"
      : `confidence ${route.confidence}`;
  console.log(`  home:     ${route.home} (${why}) → ${HOMES[route.home].where}`);
  const near = route.neighbors[0];
  if (near) console.log(`  nearest:  "${near.text}" (${near.sim.toFixed(3)})`);
  if (!r.ok) {
    console.error(`  ${r.reason}`);
    process.exitCode = 1;
    return;
  }
  if (r.stored) console.log(`  stored:   ${r.ref}`);
  else if (r.duplicate) console.log(`  ${r.reason}`);
  else if (dry) console.log("  (dry-run — nothing written)");
  if (r.superseded) console.log(`  archived: ${r.superseded.slice(0, 8)} (contradicted — Jev)`);
  if (r.advice) console.log(`  advice:   ${r.advice}`);
  return;
};
/** `forge know --enforce|--rules|--check|--remove`. @param {string[]} argv */
async function knowRules(argv) {
  const { addRule, checkRules, describeRule, loadRules, removeRule } = await import(
    "./rule_compile.js"
  );
  const root = process.cwd();
  const json = argv.includes("--json");
  const usage =
    'usage: forge know --enforce "<rule>" [--warn] [--json] | forge know --rules [--json]\n' +
    "       forge know --check [--json] | forge know --remove <id> [--json]";
  if (argv.includes("--remove")) {
    const id = argv[argv.indexOf("--remove") + 1];
    if (!id || id.startsWith("--")) {
      console.error(usage);
      process.exitCode = 1;
      return;
    }
    const r = removeRule(root, id);
    if (json) console.log(JSON.stringify(r, null, 2));
    else if (r.ok) console.log(`  removed rule ${id}`);
    else console.error(`  ${r.reason}`);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  if (argv.includes("--enforce")) {
    const text = argv
      .slice(1)
      .filter((a) => !["--enforce", "--warn", "--json"].includes(a))
      .join(" ");
    if (!text) {
      console.error(usage);
      process.exitCode = 1;
      return;
    }
    const r = addRule(root, text, { severity: argv.includes("--warn") ? "warn" : "block" });
    if (json) console.log(JSON.stringify(r, null, 2));
    else if (r.ok)
      console.log(
        `  enforced at commit: ${describeRule(r.rule)} — ${r.rule.severity === "block" ? "a violating commit is refused" : "a violating commit is warned"} (id ${r.rule.id}, stored in .forge/rules.json)`,
      );
    else {
      console.error(`  not enforced: ${"reason" in r ? r.reason : ""}`);
      console.error(`  to keep it as memory instead: ${BRAND.cli} know "${text}"`);
    }
    if (!r.ok) process.exitCode = 1;
    return;
  }
  const rules = loadRules(root);
  if (argv.includes("--check")) {
    const { diffChanges } = await import("./coupling.js");
    /** @type {Map<string, string[]>} */
    const added = new Map();
    for (const [file, c] of diffChanges(root))
      added.set(
        file,
        c.added.map((/** @type {{text: string}} */ a) => a.text),
      );
    const hits = checkRules(rules, added);
    if (json) console.log(JSON.stringify({ rules: rules.length, violations: hits }, null, 2));
    else if (!hits.length) console.log(`  ✓ the working changes keep all ${rules.length} rule(s)`);
    else
      for (const h of hits)
        console.log(
          `  ${h.rule.severity === "block" ? "✗" : "!"} ${h.file}: ${describeRule(h.rule)}${h.text ? ` — ${h.text}` : ""}`,
        );
    if (hits.some((h) => h.rule.severity === "block")) process.exitCode = 1;
    return;
  }
  if (json) return console.log(JSON.stringify(rules, null, 2));
  if (!rules.length)
    return console.log(`  no enforced rules — ${BRAND.cli} know --enforce "never import moment"`);
  for (const r of rules) console.log(`  ${r.id}  ${describeRule(r)}  [${r.severity}]`);
}
HANDLERS.diagnose = async (argv) => {
  const { diagnose, THRASH_K } = await import("./diagnose.js");
  const json = argv.includes("--json");
  const flagVal = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const VALUE_FLAGS = ["--file", "--symbol", "--task"];
  const args = argv.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(argv[i - 1]));
  const errorText = args.slice(1).join(" ");
  if (!errorText) {
    console.error(
      'usage: forge diagnose "<error text>" [--file f] [--symbol s] [--task "<task>"] [--json]',
    );
    process.exitCode = 1;
    return;
  }
  const r = diagnose(process.cwd(), {
    errorText,
    file: flagVal("--file"),
    symbol: flagVal("--symbol"),
    // The task this failure came out of — the same text `forge route` was given. When a
    // routing decision for it is on record, the escalation directive names that decision's
    // tier instead of "one tier". Omitted → unchanged behaviour.
    task: flagVal("--task"),
  });
  if (json) return console.log(JSON.stringify(r, null, 2));
  heading(`${BRAND.brand} diagnose — doom-loop check\n`);
  console.log(
    `  signature: ${r.signature.slice(0, 12)} · seen ${r.count}× in the recent failure window`,
  );
  if (r.thrash) {
    if (r.claimId)
      console.log(
        `  diagnosis claim: ${r.claimId.slice(0, 12)}  (\`forge ledger show ${r.claimId.slice(0, 8)}\`)`,
      );
    console.log(`\n  ${r.escalate ?? r.reason}`);
  } else {
    console.log(`  below the thrash threshold (${THRASH_K}) — recorded; keep going.`);
  }
  if (r.advice) console.log(`  Debugging advice (${r.advice.source}): ${r.advice.reason}`);
  return; // advisory — halting the retry loop is the AGENT's move, not an exit code
};
HANDLERS.lean = async (argv) => {
  const { leanRepo, renderLean } = await import("./lean.js");
  const json = argv.includes("--json");
  const task = argv
    .slice(1)
    .filter((a) => a !== "--json")
    .join(" ");
  if (!task) {
    console.error('usage: forge lean "<task>" [--json]   (measures the working diff vs the task)');
    process.exitCode = 1;
    return;
  }
  // Inside an agent session, measure only what THAT session changed (not other agents'
  // work or pre-session dirt); outside one, the whole working diff as before.
  const { currentSessionId, sessionChanges } = await import("./session.js");
  const s = sessionChanges(process.cwd(), currentSessionId());
  const r = s
    ? leanRepo(process.cwd(), task, { base: s.base ?? "HEAD", files: s.changed })
    : leanRepo(process.cwd(), task);
  console.log(json ? JSON.stringify(r, null, 2) : renderLean(r));
  return; // advisory — never fails the process
};
HANDLERS.scope = async (argv) => {
  const { decompose } = await import("./scope.js");
  const json = argv.includes("--json");
  const files = argv.slice(1).filter((a) => a !== "--json");
  if (!files.length) {
    console.error("usage: forge scope <file> [file...] [--json]");
    process.exitCode = 1;
    return;
  }
  const d = decompose(process.cwd(), files);
  if (json) {
    console.log(JSON.stringify(d, null, 2));
    return;
  }
  heading(`${BRAND.brand} scope — task decomposition\n`);
  if (d.independentGroups > 1) {
    console.log(
      `  ${d.independentGroups} independent groups → consider a separate session per group:\n`,
    );
  }
  d.clusters.forEach((c, i) => {
    console.log(`  [${i + 1}] ${c.touched.join(", ")}`);
    if (c.coupled.length) {
      const shown = c.coupled.slice(0, 8).join(", ");
      console.log(
        `      ! also coupled (you didn't name): ${shown}${c.coupled.length > 8 ? " …" : ""}`,
      );
    }
  });
  if (d.independentGroups === 1) console.log("\n  all coupled — keep as one change.");
  return;
};
/** The last line of a `uicheck design|visual` run, per overall verdict. */
HANDLERS.report = async (argv) => {
  // Static twin of `dash`: emit ONE self-contained HTML file (no server, opens offline)
  // instead of serving a live localhost lens. `--out <path>` overrides `.forge/report.html`
  // and never overwrites a file that is not a ForgeKit report without --force.
  const { writeReport, writeReportFile } = await import("./report.js");
  const json = argv.includes("--json");
  const oi = argv.indexOf("--out");
  const root = process.cwd();
  let r;
  if (oi >= 0) {
    r = writeReportFile(root, argv[oi + 1], { force: argv.includes("--force") });
  } else {
    const { statSync } = await import("node:fs");
    const path = writeReport(root);
    r = { ok: true, path, bytes: statSync(path).size };
  }
  if (!r.ok) {
    process.exitCode = 1;
    if (json) return console.log(JSON.stringify({ error: r.reason }, null, 2));
    console.error(`${BRAND.cli} report: ${r.reason}`);
    return;
  }
  if (json) return console.log(JSON.stringify({ path: r.path, bytes: r.bytes }, null, 2));
  heading(`${BRAND.brand} report — static snapshot of .forge/\n`);
  console.log(`  wrote ${r.path}`);
  console.log("  open it in a browser — fully offline, no server needed.");
  return;
};
HANDLERS.dash = async (argv) => {
  const { LAUNCH_CODE_TTL_MS, readLaunchLink, serve } = await import("./dash.js");
  const json = argv.includes("--json");
  const i = argv.indexOf("--port");
  const port = i >= 0 ? Number(argv[i + 1]) : 4242;
  if (argv.includes("--url")) {
    // A new link to a dashboard this user already started, from its private launch file.
    let found = null;
    let reason = "";
    try {
      found = readLaunchLink(port);
    } catch (err) {
      reason = /** @type {Error} */ (err).message;
    }
    if (!reason && (!found || found.expiresAt <= Date.now()))
      reason = `no dashboard of yours is running on port ${port} — start one with \`${BRAND.cli} dash\`, or pass its --port`;
    if (reason) {
      process.exitCode = 1;
      if (json) return console.log(JSON.stringify({ error: reason }));
      return console.error(`${BRAND.cli} dash: ${reason}`);
    }
    const { link, expiresAt } = /** @type {{link: string, expiresAt: number}} */ (found);
    if (json) return console.log(JSON.stringify({ link, port, expiresAt }));
    return console.log(link);
  }
  const { sourceWorkspaceRoot } = await import("./workspace_root.js");
  const root = sourceWorkspaceRoot(process.cwd());
  const server = serve(root, { port });
  server.on("listening", () => {
    const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
    const url = `http://127.0.0.1:${addr.port}`;
    // The launch link opens a session once; the write token itself is never printed.
    const link = /** @type {any} */ (server).dashLaunchLink();
    // One line, so a script can read it and then talk to the server.
    if (json) return console.log(JSON.stringify({ url, port: addr.port, root, link }));
    heading(`${BRAND.brand} project dashboard\n`);
    console.log(`  Open ${link} in your browser.`);
    console.log(
      `  The link works once, within ${LAUNCH_CODE_TTL_MS / 60_000} minutes. For a new one: ${BRAND.cli} dash --url --port ${addr.port}`,
    );
    console.log(`  Project: ${root}\n  Press Ctrl+C to stop.`);
  });
  server.on("error", (err) => {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    const reason =
      code === "EADDRINUSE"
        ? `port ${port} is in use — choose another with --port, or --port 0 for any free port`
        : code === "EACCES"
          ? `not allowed to listen on port ${port} — choose a port above 1023`
          : err.message;
    if (json) console.log(JSON.stringify({ error: reason }));
    else console.error(`${BRAND.cli} dash: ${reason}`);
    process.exitCode = 1;
  });
  // Ctrl+C or a service manager's SIGTERM: stop accepting, let open requests finish, exit 0.
  const stop = () => {
    server.close(() => process.exit(process.exitCode ?? 0));
    server.closeAllConnections?.();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return; // the process stays alive serving — that's the command
};
HANDLERS.tools = async (argv) => {
  const { resolvePrimaryTool, applyPrimaryTool, clearRepoConfig, KNOWN_TOOLS } = await import(
    "./repo_config.js"
  );
  const { removeGitignoreBlock, readGitignoreBlock } = await import("./gitignore.js");
  const root = process.cwd();
  const json = argv.includes("--json");

  if (argv.includes("--reset")) {
    const cleared = clearRepoConfig(root);
    const gi = removeGitignoreBlock(root);
    if (json)
      return console.log(
        JSON.stringify({ reset: true, config: cleared.cleared, gitignore: gi.action }, null, 2),
      );
    heading(`${BRAND.brand} tools — reset\n`);
    console.log(
      `  primary-tool config ${cleared.cleared ? "cleared" : "was unset"} · .gitignore block ${gi.action}`,
    );
    return;
  }

  const name = argv.slice(1).find((a) => !a.startsWith("--"));
  if (name) {
    if (!KNOWN_TOOLS.includes(name)) {
      console.error(`Unknown tool: ${name}\nKnown tools: ${KNOWN_TOOLS.join(", ")}`);
      process.exitCode = 1;
      return;
    }
    // Inject the sync runner from here (the orchestration layer) so repo_config —
    // a config-leaf module — no longer reaches back into the sync compiler.
    const { sync } = await import("./sync.js");
    const { claimEmittedIntegrations } = await import("./integrations.js");
    const r = await applyPrimaryTool(root, name, {
      syncFn: (r2) => {
        const out = sync({ targetRoot: r2 });
        // The tool may have just joined the recorded set: own its integration copies too.
        claimEmittedIntegrations(r2);
        return out;
      },
    });
    if (json) return console.log(JSON.stringify(r, null, 2));
    heading(`${BRAND.brand} tools — primary set\n`);
    console.log(`  primary tool   ${paint(r.primaryTool, "ok")}`);
    if (r.addedTool)
      console.log(
        `  tool set       ${name} added to the tools \`${BRAND.cli} init\` recorded, so sync now emits its config`,
      );
    console.log(
      `  gitignored     ${r.targets.length ? r.targets.join(", ") : "none"}  (block ${r.gitignore})`,
    );
    console.log(`\n  ${BRAND.cli} tools --reset  to undo`);
    return;
  }

  const { tool, source } = resolvePrimaryTool(root);
  const ignored = readGitignoreBlock(root);
  if (json)
    return console.log(JSON.stringify({ primaryTool: tool, source, gitignored: ignored }, null, 2));
  const origin =
    source === "config"
      ? "from config"
      : source === "auto-detect"
        ? "auto-detected"
        : "unset — emitting all tools";
  heading(`${BRAND.brand} tools — agent-tool config\n`);
  console.log(`  primary tool   ${tool ? paint(tool, "ok") : "none"} (${origin})`);
  console.log(`  gitignored     ${ignored.length ? ignored.join(", ") : "none"}`);
  console.log(`\n  Set primary:   ${BRAND.cli} tools <name>   (${KNOWN_TOOLS.join(" | ")})`);
  console.log(`  Clear:         ${BRAND.cli} tools --reset`);
  return;
};

// Auto-run only as the CLI entry (npm/global bin, install.sh symlink, `node src/cli.js`).
// realpathSync resolves the bin symlink so the global `forge` still runs; importing the
// package root must NOT execute the CLI (package.json marks this file's side effect).
const entryPath = (() => {
  const invoked = process.argv[1];
  if (!invoked) return "";
  try {
    return realpathSync(invoked);
  } catch {
    return invoked;
  }
})();
if (entryPath && entryPath === realpathSync(fileURLToPath(import.meta.url))) {
  run(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

export { run };

/** Names in the dispatch table — exported for the COMMANDS↔HANDLERS sync test (item 38). */
export const HANDLER_NAMES = Object.keys(HANDLERS);

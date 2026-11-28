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

const SHEET_USAGE = `usage: ${BRAND.cli} sheet export <recap|sessions|spend|verify|ledger|decisions> [--format csv|tsv] [--out <file>] [--all-projects]`;

HANDLERS.sheet = async (argv) => {
  const { datasetRows, DATASETS } = await import("../datasets.js");
  const { toDelimited } = await import("../sheet.js");
  const [sub, dataset] = positionals(argv, ["--format", "--out"]);
  if (sub !== "export" || !dataset) return fail("sheet", "export needs a dataset", SHEET_USAGE);
  if (!DATASETS.includes(dataset))
    return fail("sheet", `unknown dataset "${dataset}" — one of ${DATASETS.join(", ")}`);
  const format = flagValue(argv, "--format") ?? "csv";
  if (format !== "csv" && format !== "tsv") return fail("sheet", "--format is csv or tsv");
  const rows = await datasetRows(process.cwd(), dataset, {
    allProjects: argv.includes("--all-projects"),
  });
  const text = toDelimited(rows, { format: /** @type {"csv"|"tsv"} */ (format) });
  const out = flagValue(argv, "--out");
  if (!out) return process.stdout.write(text);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(out, text);
  console.error(`  wrote ${rows.length} row(s) to ${out}`);
};

const DATA_USAGE = [
  `usage: ${BRAND.cli} data [list] [--json]`,
  `       ${BRAND.cli} data add <name> --dataset <d> --group <field> [--metric count|sum:<f>|avg:<f>] [--since 30d]`,
  `       ${BRAND.cli} data run <name> [--json]   |   ${BRAND.cli} data certify <name>   |   ${BRAND.cli} data remove <name>`,
].join("\n");

HANDLERS.data = async (argv) => {
  const views = await import("../data_views.js");
  const root = process.cwd();
  const json = argv.includes("--json");
  const valued = ["--dataset", "--group", "--metric", "--since"];
  const [sub = "list", name] = positionals(argv, valued);
  const show = (v) => {
    if (json) return console.log(JSON.stringify(v, null, 2));
    if (v.error) return console.log(`  ${v.name}: ${paint(v.error, "err")}`);
    const badge = v.certified ? paint(`certified by ${v.certifiedBy}`, "ok") : "not certified";
    console.log(
      `  ${v.name} — ${v.metric} of ${v.dataset} by ${v.group}${v.since ? ` (last ${v.since})` : ""} · ${badge}`,
    );
    for (const r of v.result.slice(0, 20))
      console.log(`    ${String(r.key).padEnd(28)} ${r.value ?? "—"}`);
    if (!v.result.length) console.log(paint("    (no rows)", "dim"));
  };
  try {
    if (sub === "list") {
      const all = await views.runAllViews(root);
      if (json) return console.log(JSON.stringify(all, null, 2));
      if (all.error) return fail("data", all.error);
      if (!all.views.length)
        return console.log(
          `  no views yet — \`${BRAND.cli} data add <name> --dataset spend --group model --metric sum:costUsd\``,
        );
      for (const v of all.views) show(v);
      return;
    }
    if (!name) return fail("data", `${sub} needs a view name`, DATA_USAGE);
    if (sub === "add") {
      const r = views.addView(root, name, {
        dataset: flagValue(argv, "--dataset"),
        group: flagValue(argv, "--group"),
        metric: flagValue(argv, "--metric") ?? "count",
        since: flagValue(argv, "--since") ?? "",
      });
      if (json) return console.log(JSON.stringify(r, null, 2));
      console.log(`  saved view ${name} in ${views.viewsPath(root)}`);
      if (r.droppedCertification)
        console.log(
          `  ${paint("!", "warn")} the spec changed, so its certification was dropped — certify it again`,
        );
      return;
    }
    if (sub === "run") {
      const all = views.loadViews(root);
      if (!Object.hasOwn(all.views, name)) return fail("data", `no view named "${name}"`);
      return show(await views.runView(root, name, all.views[name]));
    }
    if (sub === "certify") {
      const { gitAuthor } = await import("../util.js");
      const r = views.certifyView(root, name, { by: gitAuthor() });
      if (json) return console.log(JSON.stringify(r, null, 2));
      return console.log(
        `  certified ${name} as ${r.certified.by} — any change to its spec drops this`,
      );
    }
    if (sub === "remove") {
      if (!views.removeView(root, name)) return fail("data", `no view named "${name}"`);
      return console.log(`  removed ${name}`);
    }
    return fail("data", `unknown subcommand: ${sub}`, DATA_USAGE);
  } catch (err) {
    return fail("data", String(err?.message ?? err));
  }
};

HANDLERS.board = async (argv) => {
  const board = await import("../board.js");
  const root = process.cwd();
  const format = flagValue(argv, "--format") ?? "canvas";
  if (format !== "canvas" && format !== "mermaid")
    return fail("board", "--format is canvas or mermaid");
  const target = flagValue(argv, "--impact");
  let graph;
  let kind;
  if (target) {
    const { impact, load } = await import("../atlas.js");
    const atlas = load(root);
    if (!atlas) return fail("board", `no atlas — run \`${BRAND.cli} atlas build\` first`);
    const r = impact(atlas, target);
    if (!r.found) return fail("board", `"${target}" is not in the atlas`);
    graph = board.impactGraph(r);
    kind = "impact";
  } else if (argv.includes("--decisions")) {
    const { listDecisions } = await import("../decide.js");
    graph = board.decisionsGraph(listDecisions(root, { limit: 40 }));
    kind = "decisions";
  } else return fail("board", "pick --impact <symbol|file> or --decisions");
  const text =
    format === "mermaid"
      ? board.toMermaid(graph)
      : `${JSON.stringify(board.toCanvas(graph), null, 2)}\n`;
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const out =
    flagValue(argv, "--out") ??
    (format === "canvas" ? join(root, ".forge", `board-${kind}.canvas`) : undefined);
  if (!out) return process.stdout.write(text);
  if (!flagValue(argv, "--out")) mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(out, text);
  console.log(`  wrote ${graph.nodes.length} node(s), ${graph.edges.length} edge(s) to ${out}`);
};

const MEETING_USAGE = `usage: ${BRAND.cli} meeting import <file.vtt|.srt|.md|.txt> [--title <text>] [--date YYYY-MM-DD] [--dry-run] [--json]`;

HANDLERS.meeting = async (argv) => {
  const { existsSync } = await import("node:fs");
  const { importMeeting } = await import("../meeting.js");
  const [sub, file] = positionals(argv, ["--title", "--date"]);
  if (sub !== "import" || !file) return fail("meeting", "import needs a file", MEETING_USAGE);
  if (!existsSync(file)) return fail("meeting", `no such file: ${file}`);
  const date = flagValue(argv, "--date");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail("meeting", "--date is YYYY-MM-DD");
  const r = importMeeting(process.cwd(), file, {
    title: flagValue(argv, "--title"),
    date,
    dryRun: argv.includes("--dry-run"),
  });
  if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
  console.log(
    `  ${r.meeting} (${r.date}): ${r.found} item(s) found${r.dryRun ? " — dry run, nothing written" : ""}`,
  );
  for (const i of r.recorded)
    console.log(
      `  ${i.kind === "decision" ? "decision" : "action  "}  ${i.id ? `${i.id.slice(0, 8)}  ` : ""}${i.text} ${paint(`(line ${i.line}${i.speaker ? `, ${i.speaker}` : ""})`, "dim")}`,
    );
  if (r.refused)
    console.log(
      `  ${paint("!", "warn")} ${r.refused} item(s) looked like a secret and were left out`,
    );
  if (!r.dryRun && r.recorded.length)
    console.log(
      paint(
        `  recorded as unratified ledger claims — ratify the ones you confirm with \`${BRAND.cli} ledger ratify <id>\``,
        "dim",
      ),
    );
};

export default HANDLERS;

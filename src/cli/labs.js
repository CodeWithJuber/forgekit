// forge CLI — the Labs commands that bring Anthropic's November 2026 Claude features into
// forgekit: `codemode` (Claude Code's Code Mode switch), `sheet`
// (CSV/TSV export), `data` (certified views),
// `board` (JSON Canvas / Mermaid), `meeting` (meeting notes into the ledger), `batch`
// (parallel builds in worktrees), `loop` (a two-model plan/work/check loop), `sdlc` (the AI-native SDLC artifact chain), `aios` (checks on
// an AI operating-system guide) and `standup` (every local agent session on one board). `vault`
// (a second brain in markdown) has its own module, ./vault.js. Dispatch and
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

const SHEET_USAGE = `usage: ${BRAND.cli} sheet export <months|sessions|spend|verify|ledger|decisions> [--format csv|tsv] [--out <file>] [--all-projects]`;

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

const BATCH_USAGE = `usage: ${BRAND.cli} batch plan "<change>" (--files <paths…> | --grep <regex>) [--max-units <n>] [--check "<cmd>"] [--id <id>]
       ${BRAND.cli} batch show|approve|isolate|status|integrate|clean <id>   ${BRAND.cli} batch brief <id> <unit>
       ${BRAND.cli} batch check <id> [--unit <u>]   ${BRAND.cli} batch run <id> --host claude --budget-usd <n>`;

/** batch's flags: `--files` takes every following non-flag argument, so list it last. */
function batchArgs(argv) {
  const valued = [
    "--grep",
    "--max-units",
    "--check",
    "--id",
    "--setup",
    "--port-base",
    "--unit",
    "--host",
    "--budget-usd",
    "--max-workers",
    "--by",
  ];
  const a = { pos: [], files: [], json: false };
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    const inline = name !== x ? x.slice(eq + 1) : undefined;
    if (name === "--files") {
      if (inline !== undefined) a.files.push(...inline.split(",").filter(Boolean));
      else while (argv[i + 1] && !argv[i + 1].startsWith("--")) a.files.push(argv[++i]);
    } else if (valued.includes(name)) {
      const v = inline ?? argv[++i];
      if (v === undefined || v.startsWith("--")) return { error: `${name} needs a value` };
      a[name.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    } else if (x === "--json") a.json = true;
    else if (x.startsWith("--")) return { error: `unknown flag ${x}` };
    else a.pos.push(x);
  }
  return a;
}

HANDLERS.batch = async (argv) => {
  const b = await import("../batch.js");
  const a = batchArgs(argv);
  if ("error" in a) return fail("batch", a.error, BATCH_USAGE);
  const [sub, arg1, arg2] = a.pos;
  const root = process.cwd();
  const out = (v, text) => (a.json ? console.log(JSON.stringify(v, null, 2)) : console.log(text));
  try {
    if (sub === "plan") {
      if (!arg1) return fail("batch", 'plan needs "<change>"', BATCH_USAGE);
      const p = b.plan(root, arg1, {
        files: a.files.length ? a.files : undefined,
        grep: a.grep,
        maxUnits: a.maxUnits ? Number(a.maxUnits) : undefined,
        check: a.check,
        id: a.id,
      });
      const dup = b.overlaps(p);
      out(
        { ...p, overlaps: dup },
        `${b.renderPlan(p).trimEnd()}\n\n  ${p.units.length} unit(s); plan saved to ${b.batchDir(root, p.id)}/plan.md\n  Review the scope and ownership, then: ${BRAND.cli} batch approve ${p.id}`,
      );
      return;
    }
    if (!arg1) return fail("batch", `${sub ?? "a subcommand"} needs a batch id`, BATCH_USAGE);
    if (sub === "show") {
      const p = b.loadPlan(root, arg1);
      return out(
        { ...p, approved: b.isApproved(root, arg1) },
        `${b.renderPlan(p).trimEnd()}\n\n  approved: ${b.isApproved(root, arg1) ? "yes" : "no"}`,
      );
    }
    if (sub === "approve") {
      const r = b.approve(root, arg1, { by: a.by });
      return out(
        r,
        `  approved by ${r.by}; any change to the plan drops this approval. Next: ${BRAND.cli} batch isolate ${arg1}`,
      );
    }
    if (sub === "isolate") {
      const st = b.isolate(root, arg1, {
        setup: a.setup,
        portBase: a.portBase ? Number(a.portBase) : undefined,
      });
      const rows = Object.entries(st.units).map(
        ([u, s]) =>
          `  ${u.padEnd(24)} ${s.branch}  port ${s.port}${s.setup ? `  setup exit ${s.setup.exit}` : ""}\n    ${s.path}`,
      );
      return out(
        st,
        `${rows.join("\n")}\n  Hand each unit its brief: ${BRAND.cli} batch brief ${arg1} <unit>`,
      );
    }
    if (sub === "brief") {
      if (!arg2) return fail("batch", "brief needs <id> <unit>", BATCH_USAGE);
      return console.log(b.brief(root, arg1, arg2));
    }
    if (sub === "run") {
      const r = await b.run(root, arg1, {
        host: a.host,
        budgetUsd: a.budgetUsd === undefined ? undefined : Number(a.budgetUsd),
        maxWorkers: a.maxWorkers ? Number(a.maxWorkers) : undefined,
      });
      const bad = Object.values(r).some((x) => x.error || x.violations.length);
      if (bad) process.exitCode = 1;
      return out(
        r,
        Object.entries(r)
          .map(
            ([u, x]) =>
              `  ${u.padEnd(24)} ${x.error ? `error: ${x.error}` : x.violations.length ? `touched files it does not own: ${x.violations.join(", ")}` : x.committed ? `committed ${x.changed.length} file(s)` : "no change"}`,
          )
          .join("\n"),
      );
    }
    if (sub === "check") {
      const r = b.checkUnits(root, arg1, { unit: a.unit });
      if (Object.values(r).some((x) => !x.pass)) process.exitCode = 1;
      return out(
        r,
        Object.entries(r)
          .map(
            ([u, x]) =>
              `  ${x.pass ? paint("✓", "ok") : paint("✗", "err")} ${u.padEnd(24)} ${x.pass ? `${x.changed.length} file(s) changed, checks pass` : x.blocker}`,
          )
          .join("\n"),
      );
    }
    if (sub === "status") {
      const s = b.status(root, arg1);
      const rows = s.units.map(
        (u) =>
          `  ${u.unit.padEnd(24)} ${String(u.files).padStart(3)} file(s)  ${String(u.commits ?? "-").padStart(3)} commit(s)  check ${u.check}${u.blocker ? `  — ${u.blocker}` : ""}`,
      );
      const integ = s.integration
        ? `\n  integration: ${s.integration.pass ? "pass" : s.integration.conflict ? `conflict in ${s.integration.conflict.unit}` : "checks failed"}`
        : "";
      return out(
        s,
        `  batch ${s.id} — ${s.change}\n  approved: ${s.approved ? "yes" : "no"}\n${rows.join("\n")}${integ}`,
      );
    }
    if (sub === "integrate") {
      const r = b.integrate(root, arg1, { check: a.check });
      if (!r.pass) process.exitCode = 1;
      const text = r.conflict
        ? `  merged ${r.merged.length} unit(s); conflict merging ${r.conflict.unit}: ${r.conflict.files.join(", ")}\n  Resolve it in that unit (or re-plan the shared file), then integrate again.`
        : `  merged ${r.merged.join(", ")} into ${r.path}\n  combined check: ${r.combined ? `${r.combined.cmd} → exit ${r.combined.exit}` : "none"}\n  ${r.pass ? "Inspect the diffs, then merge with approval; forgekit never merges into your branch." : "The combined result fails; fix before merging."}`;
      return out(r, text);
    }
    if (sub === "clean") {
      const r = b.clean(root, arg1);
      return out(
        r,
        `  removed: ${r.removed.join(", ") || "none"}${r.kept.length ? `\n  kept: ${r.kept.map((k) => `${k.unit} (${k.reason})`).join(", ")}` : ""}\n  Branches are kept.`,
      );
    }
    return fail("batch", `unknown subcommand ${sub}`, BATCH_USAGE);
  } catch (err) {
    return fail("batch", String(err?.message ?? err));
  }
};

const LOOP_USAGE = `usage: ${BRAND.cli} loop "<task>" [--backend gemini|http] [--planner <model>] [--worker <model>] [--max-steps <n>] [--max-fixes <n>] [--json]`;

HANDLERS.loop = async (argv) => {
  const L = await import("../loop.js");
  const valued = [
    "--backend",
    "--planner",
    "--worker",
    "--planner-thinking",
    "--worker-thinking",
    "--max-steps",
    "--max-fixes",
  ];
  const opt = {};
  const pos = [];
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (valued.includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v.startsWith("--"))
        return fail("loop", `${name} needs a value`, LOOP_USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json") opt.json = true;
    else if (x.startsWith("--")) return fail("loop", `unknown flag ${x}`, LOOP_USAGE);
    else pos.push(x);
  }
  const task = pos.join(" ").trim();
  if (!task) return fail("loop", 'needs a "<task>"', LOOP_USAGE);
  /** @type {[string, number, number][]} */
  const ranges = [
    ["max-steps", 1, 50],
    ["max-fixes", 0, 10],
  ];
  for (const [k, min, max] of ranges)
    if (opt[k] !== undefined && !(/^\d+$/.test(opt[k]) && +opt[k] >= min && +opt[k] <= max))
      return fail("loop", `--${k} is a whole number from ${min} to ${max}`);
  for (const k of ["planner-thinking", "worker-thinking"])
    if (opt[k] && !L.THINKING_LEVELS.includes(opt[k]))
      return fail("loop", `--${k} is one of ${L.THINKING_LEVELS.join(", ")}`);
  const backendName = opt.backend ?? (process.env.GOOGLE_CLOUD_PROJECT ? "gemini" : "http");
  let backend;
  try {
    if (backendName === "gemini") {
      if (!process.env.GOOGLE_CLOUD_PROJECT)
        return fail(
          "loop",
          "the gemini backend needs GOOGLE_CLOUD_PROJECT (a project on the Gemini Enterprise Agent Platform)",
        );
      backend = L.geminiBackend({
        project: process.env.GOOGLE_CLOUD_PROJECT,
        location: process.env.GOOGLE_CLOUD_LOCATION,
        getToken: L.gcloudToken,
        planner: opt.planner,
        worker: opt.worker,
        plannerThinking: opt["planner-thinking"],
        workerThinking: opt["worker-thinking"],
      });
    } else if (backendName === "http") {
      const { buildHttpRunner, httpModelFor, resolveHttpProvider } = await import("../llm.js");
      const { resolveTierModel } = await import("../model_tiers.js");
      const provider = resolveHttpProvider();
      if (!provider)
        return fail(
          "loop",
          "no model provider: set a provider key (see `forge doctor`), or use --backend gemini",
        );
      // A named model is used as given; otherwise the opus tier plans and the haiku tier works
      // (on OpenAI or the Gemini API the provider's default model does both).
      const pick = (named, tier) => {
        const model = named ?? resolveTierModel(tier, { root: process.cwd() })?.id;
        return {
          model,
          pin: Boolean(named),
          id: httpModelFor(provider, { model, pin: Boolean(named) }),
        };
      };
      const p = pick(opt.planner, "opus");
      const w = pick(opt.worker, "haiku");
      backend = L.httpBackend({
        planner: buildHttpRunner({
          model: p.model,
          pin: p.pin,
          timeoutMs: 180000,
          maxTokens: 4096,
        }),
        worker: buildHttpRunner({ model: w.model, pin: w.pin, timeoutMs: 180000, maxTokens: 4096 }),
        models: { planner: p.id ?? "default", worker: w.id ?? "default" },
      });
      if (!opt.json && p.id === w.id)
        console.log(
          paint(
            `  note: ${p.id} both plans and works on this provider; name two models with --planner and --worker`,
            "dim",
          ),
        );
    } else return fail("loop", "--backend is gemini or http", LOOP_USAGE);
  } catch (err) {
    return fail("loop", String(err?.message ?? err));
  }
  const maxSteps = opt["max-steps"] !== undefined ? Number(opt["max-steps"]) : undefined;
  const maxFixes = opt["max-fixes"] !== undefined ? Number(opt["max-fixes"]) : undefined;
  if (!opt.json)
    console.log(
      paint(
        `  ${backend.name}: ${backend.models.planner} plans and checks, ${backend.models.worker} works; at most ${L.callLimit({ maxSteps: maxSteps ?? L.DEFAULTS.maxSteps, maxFixes: maxFixes ?? L.DEFAULTS.maxFixes })} model calls`,
        "dim",
      ),
    );
  let r;
  try {
    r = await L.runLoop(task, { backend, maxSteps, maxFixes, root: process.cwd() });
  } catch (err) {
    return fail("loop", String(err?.message ?? err));
  }
  if (r.blocked) process.exitCode = 1;
  if (opt.json) return console.log(JSON.stringify(r, null, 2));
  console.log(
    `  ${BRAND.cli} loop — ${r.done}/${r.steps.length} step(s) approved in ${r.calls} call(s), ${Math.round(r.elapsedMs / 1000)}s`,
  );
  for (const s of r.steps) {
    console.log(
      `  ${s.status === "done" ? paint("✓", "ok") : paint("✗", "err")} ${s.n}. ${s.text}${s.attempts.length > 1 ? paint(` (${s.attempts.length - 1} fix(es))`, "dim") : ""}`,
    );
    if (s.status === "done")
      console.log(
        paint(
          s.result
            .split("\n")
            .map((l) => `      ${l}`)
            .join("\n"),
          "dim",
        ),
      );
    else console.log(`      blocked: ${s.blocker}`);
  }
  if (r.usage)
    console.log(
      paint(
        `  tokens: ${r.usage.input} in (${r.usage.cached} cached), ${r.usage.output} out`,
        "dim",
      ),
    );
  if (r.file) console.log(paint(`  transcript: ${r.file}`, "dim"));
  console.log(
    paint(
      "  These are proposals: the loop ran no tool, command or edit. Review before you use them.",
      "dim",
    ),
  );
};

const SDLC_USAGE = `usage: ${BRAND.cli} sdlc intent "<title>" [--source idea|ticket|incident]  |  ${BRAND.cli} sdlc check <file>...  |  ${BRAND.cli} sdlc status  |  ${BRAND.cli} sdlc band --config <bands.json> --data <readings> [--write-intent]  |  ${BRAND.cli} sdlc fence --config <fences.json> --agent <name>|--account <login> [--base <ref>]  |  ${BRAND.cli} sdlc living --config <fences.json> [--base <ref>]  |  ${BRAND.cli} sdlc usage add|report  |  ${BRAND.cli} sdlc constitution | spec|plan|clarify|tasks|analyze <change> | converge <change> [--base <ref>] [--dry-run] | bug "<symptom>" | bug check <bug.md> [--run "<cmd>"] | issues <change> [--create]  [--json]`;

const SPEC_STEPS = [
  "constitution",
  "spec",
  "plan",
  "clarify",
  "tasks",
  "analyze",
  "converge",
  "bug",
  "issues",
];

/** The spec-driven steps of forge sdlc (src/sdlc_spec.js). */
async function sdlcSpec(argv) {
  const P = await import("../sdlc_spec.js");
  const sub = argv[1];
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (name === "--base" || name === "--run") {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("sdlc", `${name} needs a value`, SDLC_USAGE);
      opt[name.slice(2)] = v;
    } else if (["--json", "--create", "--dry-run"].includes(x)) opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail("sdlc", `unknown flag ${x}`, SDLC_USAGE);
    else pos.push(x);
  }
  const root = process.cwd();
  const json = (o) => console.log(JSON.stringify(o, null, 2));
  const wrote = (file, next) => console.log(`  wrote ${file}${next ? `\n  ${next}` : ""}`);
  try {
    switch (sub) {
      case "constitution": {
        const file = P.newConstitution(root);
        return opt.json
          ? json({ file })
          : wrote(file, "Write your MUST and SHOULD rules; every plan answers them.");
      }
      case "spec":
      case "plan": {
        const file = (sub === "spec" ? P.newSpec : P.newPlan)(root, pos[0]);
        return opt.json
          ? json({ file })
          : wrote(
              file,
              `Fill it in, then: ${BRAND.cli} sdlc check ${file}${sub === "spec" ? `  and  ${BRAND.cli} sdlc clarify ${pos[0]}` : `  and  ${BRAND.cli} sdlc tasks ${pos[0]}`}`,
            );
      }
      case "clarify": {
        const r = P.clarify(root, pos[0]);
        if (opt.json) return json(r);
        if (!r.items.length)
          return console.log(`  ${paint("✓", "ok")} ${r.change}: nothing left to clarify`);
        console.log(
          `  ${r.change}: ${r.items.length} item(s) to clarify (ask at most five questions, then record the answers under "## Clarifications")`,
        );
        for (const it of r.items)
          console.log(`  ${paint("?", "warn")} ${it.file}:${it.line} ${it.kind}: ${it.text}`);
        return;
      }
      case "tasks": {
        const r = P.tasks(root, pos[0]);
        return opt.json
          ? json(r)
          : wrote(r.file, `${r.tasks} task(s). Then: ${BRAND.cli} sdlc analyze ${pos[0]}`);
      }
      case "analyze": {
        const r = P.analyze(root, pos[0]);
        if (!r.ok) process.exitCode = 1;
        if (opt.json) return json(r);
        console.log(
          `  ${r.ok ? paint("✓", "ok") : paint("✗", "err")} ${r.change}: ${r.requirements} requirement(s), ${r.tasks} task(s), ${r.coverage}% of requirements have a task, ${r.rules} constitution rule(s)`,
        );
        for (const f of r.findings)
          console.log(`  ${f.severity.padEnd(8)} ${f.kind.padEnd(19)} ${f.where}: ${f.message}`);
        return;
      }
      case "converge": {
        const r = P.converge(root, pos[0], { base: opt.base, write: !opt["dry-run"] });
        if (opt.json) return json(r);
        console.log(`  ${r.change}: ${r.changed} file(s) changed since ${r.base}`);
        if (r.notStarted.length)
          console.log(`  open tasks whose files are untouched: ${r.notStarted.join(", ")}`);
        if (r.untracked.length) console.log(`  changed but in no task: ${r.untracked.join(", ")}`);
        if (r.uncovered.length)
          console.log(`  requirements no task serves: ${r.uncovered.join(", ")}`);
        if (r.unchecked.length)
          console.log(`  unchecked spec items no task mentions: ${r.unchecked.length}`);
        for (const c of r.contradicted)
          console.log(`  ${c.id} names ${c.file}, which this change deletes`);
        if (r.added) console.log(`  added ${r.added} task(s) to tasks.md`);
        const gaps =
          r.untracked.length + r.uncovered.length + r.unchecked.length + r.contradicted.length;
        if (!r.notStarted.length && !gaps)
          console.log(`  ${paint("✓", "ok")} the spec, the tasks and the diff agree`);
        return;
      }
      case "bug": {
        if (pos[0] === "check") {
          if (!pos[1]) return fail("sdlc", "bug check needs the bug.md file", SDLC_USAGE);
          const r = P.bugVerdict(pos[1], { run: opt.run, cwd: root });
          if (r.verdict !== "verified") process.exitCode = 1;
          if (opt.json) return json(r);
          console.log(
            `  ${r.verdict === "verified" ? paint("verified", "ok") : paint(r.verdict, r.verdict === "failed" ? "err" : "warn")} ${r.file}${r.now ? ` (the test ${r.now === "pass" ? "passes" : "fails"} now)` : ""}`,
          );
          if (r.missing.length) console.log(`      missing: ${r.missing.join(", ")}`);
          return;
        }
        const file = P.newBug(root, pos.join(" "));
        return opt.json
          ? json({ file })
          : wrote(
              file,
              `Reproduce it, record the failing test, fix the cause, then: ${BRAND.cli} sdlc bug check ${file} --run "<test command>"`,
            );
      }
      case "issues": {
        const r = P.issues(root, pos[0], { create: Boolean(opt.create) });
        if (opt.json) return json(r);
        if (!r.planned.length) return console.log(`  ${r.change}: no open task without an issue`);
        for (const p of r.planned) {
          const made = r.created.find((c) => c.id === p.id);
          console.log(
            `  ${made ? paint(`#${made.issue}`, "ok") : paint("would file", "dim")} ${p.title}`,
          );
        }
        if (!opt.create)
          console.log(paint(`  nothing filed; add --create to file these with gh`, "dim"));
        return;
      }
    }
  } catch (err) {
    return fail("sdlc", String(err?.message ?? err));
  }
}

HANDLERS.sdlc = async (argv) => {
  if (SPEC_STEPS.includes(argv[1])) return sdlcSpec(argv);
  const S = await import("../sdlc.js");
  const sub = argv[1];
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (
      [
        "--source",
        "--config",
        "--data",
        "--agent",
        "--account",
        "--base",
        "--issue",
        "--phase",
        "--tokens",
        "--cost",
      ].includes(name)
    ) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("sdlc", `${name} needs a value`, SDLC_USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json" || x === "--write-intent") opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail("sdlc", `unknown flag ${x}`, SDLC_USAGE);
    else pos.push(x);
  }
  const root = process.cwd();
  const out = (obj, text) => console.log(opt.json ? JSON.stringify(obj, null, 2) : text);
  try {
    if (sub === "intent") {
      const r = S.newIntent(pos.join(" "), { root, source: opt.source });
      return out(
        r,
        `  wrote ${r.file}\n  Fill in each section, then: ${BRAND.cli} sdlc check ${r.file}`,
      );
    }
    if (sub === "check") {
      if (!pos.length) return fail("sdlc", "check needs a file", SDLC_USAGE);
      const results = pos.map((f) => S.checkArtifact(f));
      if (results.some((r) => !r.ok)) process.exitCode = 1;
      if (opt.json) return console.log(JSON.stringify(results, null, 2));
      for (const r of results) {
        console.log(`  ${r.ok ? paint("✓", "ok") : paint("✗", "err")} ${r.file} (${r.kind})`);
        if (r.missing.length) console.log(`      missing: ${r.missing.join(", ")}`);
        if (r.empty.length) console.log(`      empty: ${r.empty.join(", ")}`);
        for (const p of r.placeholders)
          console.log(`      placeholder at line ${p.line}: ${p.text}`);
      }
      return;
    }
    if (sub === "status") {
      const r = S.status(root);
      if (opt.json) return console.log(JSON.stringify(r, null, 2));
      if (!r.changes.length)
        return console.log(
          `  no changes under ${S.INTENT_DIR}/ yet: ${BRAND.cli} sdlc intent "<title>"`,
        );
      const h = (n) => (n === null ? "-" : `${n}h`);
      for (const c of r.changes)
        console.log(
          `  ${c.change}  ${paint(c.stage, "ok")}  intent→spec ${h(c.intentToSpecHours)}  spec→plan ${h(c.specToPlanHours)}  intent edits after spec ${c.intentEditsAfterSpec}${c.uncommitted.length ? paint(`  not committed: ${c.uncommitted.join(", ")}`, "warn") : ""}`,
        );
      if (!r.gitRepo) console.log(paint("  not a git repository: stage times need commits", "dim"));
      return;
    }
    if (sub === "fence" || sub === "living") {
      if (!opt.config) return fail("sdlc", `${sub} needs --config <fences.json>`, SDLC_USAGE);
      const fences = S.parseFences(S.readInput(opt.config));
      const files = S.changedSince(root, opt.base ?? "HEAD~1");
      if (sub === "fence") {
        if (!opt.agent && !opt.account)
          return fail("sdlc", "fence needs --agent <name> or --account <login>", SDLC_USAGE);
        const r = S.fenceCheck(
          files,
          fences,
          S.agentFor(fences, { agent: opt.agent, account: opt.account }),
        );
        if (!r.ok) process.exitCode = 1;
        return out(
          r,
          r.ok
            ? `  ✓ ${r.agent} changed ${r.files} file(s), all inside its own folders`
            : `  ✗ ${r.agent} changed ${r.outside.length} file(s) outside its folders:\n${r.outside.map((f) => `      ${f}`).join("\n")}`,
        );
      }
      const r = S.livingCheck(files, fences);
      if (!r.ok) process.exitCode = 1;
      return out(
        r,
        r.ok
          ? `  ✓ living context: ${r.code.length} code file(s), ${r.context.length} spec, design or code-map file(s) changed`
          : `  ✗ ${r.code.length} code file(s) changed and no spec, design or code-map file changed in the same diff`,
      );
    }
    if (sub === "usage") {
      const action = pos[0];
      if (action === "add") {
        const r = S.usageAdd(root, {
          issue: opt.issue,
          phase: opt.phase,
          agent: opt.agent,
          tokens: opt.tokens,
          cost: opt.cost,
        });
        return out(r, `  logged: ${r.row}`);
      }
      if (action === "report") {
        const r = S.usageReport(root, { issue: opt.issue });
        if (opt.json) return console.log(JSON.stringify(r, null, 2));
        if (!r.rows)
          return console.log(
            `  no usage logged yet: ${BRAND.cli} sdlc usage add --issue <n> --phase <p> --agent <a> --tokens <n> --cost <usd>`,
          );
        for (const i of r.issues) {
          console.log(
            `  issue ${i.issue}: ${i.tokens.toLocaleString("en")} tokens · $${i.costUsd}`,
          );
          for (const p of i.phases)
            console.log(
              paint(
                `      ${p.phase.padEnd(12)} ${p.tokens.toLocaleString("en")} tokens · $${p.costUsd}`,
                "dim",
              ),
            );
        }
        return;
      }
      return fail("sdlc", "usage is add or report", SDLC_USAGE);
    }
    if (sub === "band") {
      if (!opt.config || !opt.data)
        return fail("sdlc", "band needs --config and --data", SDLC_USAGE);
      const cfg = S.parseBandConfig(S.readInput(opt.config));
      const r = S.judge(S.parseReadings(S.readInput(opt.data), opt.data), cfg);
      const written = r.breach && opt["write-intent"] ? S.breachIntent(r, cfg, { root }) : null;
      if (r.breach) process.exitCode = 2;
      const f = (n) => Math.round(n * 1000) / 1000;
      return out(
        { ...r, intent: written },
        [
          `  ${r.metric}: mean ${f(r.mean)}, σ ${f(r.sd)} over ${r.windowDays} days (${r.baselineCount} readings)`,
          ...r.rules.map(
            (x) =>
              `  rule ${x.rule}: ${x.detail} (${new Date(x.at.t).toISOString()}, value ${f(x.at.v)})`,
          ),
          r.tier
            ? `  tier ${r.tier.name}: ${r.tier.action}${r.tier.tools ? `; tools ${r.tier.tools}` : ""}${Array.isArray(r.tier.routes) ? `; routes ${r.tier.routes.join(", ")}` : ""}`
            : "  within the band",
          written
            ? written.written
              ? `  wrote ${written.file}`
              : `  ${written.file} exists; left as it is`
            : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
  } catch (err) {
    return fail("sdlc", String(err?.message ?? err));
  }
  return fail(
    "sdlc",
    sub ? `unknown subcommand ${sub}` : "needs intent, check, status, band, fence, living or usage",
    SDLC_USAGE,
  );
};

const AIOS_USAGE = `usage: ${BRAND.cli} aios check <guide.md> [--json]`;

HANDLERS.aios = async (argv) => {
  const A = await import("../aios.js");
  const json = argv.includes("--json");
  const rest = argv.slice(2).filter((x) => x !== "--json");
  const bad = rest.find((x) => x.startsWith("--"));
  if (bad) return fail("aios", `unknown flag ${bad}`, AIOS_USAGE);
  if (argv[1] !== "check")
    return fail("aios", argv[1] ? `unknown subcommand ${argv[1]}` : "needs check", AIOS_USAGE);
  if (rest.length !== 1) return fail("aios", "check takes one guide file", AIOS_USAGE);
  let r;
  try {
    r = A.checkGuide(rest[0]);
  } catch (err) {
    return fail("aios", String(err?.message ?? err));
  }
  if (!r.ok) process.exitCode = 1;
  if (json) return console.log(JSON.stringify(r, null, 2));
  console.log(
    `  ${r.ok ? paint("✓", "ok") : paint("✗", "err")} ${r.file}: ${r.sections.length}/9 sections, ${r.agents.length} agent(s)`,
  );
  for (const p of r.problems) console.log(`      ${p}`);
  for (const p of r.placeholders.slice(0, 10))
    console.log(paint(`      line ${p.line}: ${p.text}`, "dim"));
};

const STANDUP_USAGE = `usage: ${BRAND.cli} standup [--since 24h] [--agent claude|codex|vibe] [--json]  |  ${BRAND.cli} standup history [--days 7] [--json]  |  ${BRAND.cli} standup watch [--every 5]`;

/** One session as terminal lines: status, agent, project, title, age, reason, sub-agents. */
function standupLines(s, now) {
  const age = (t) => {
    const m = Math.round((now - t) / 60000);
    return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  };
  const tone = { blocked: "err", waiting: "warn", stalled: "warn", working: "ok" };
  const label = {
    waiting: "needs you",
    blocked: "blocked",
    stalled: "stalled",
    working: "working",
    idle: "idle",
    done: "done",
  };
  const tag = (st) => paint(label[st].padEnd(9), tone[st] ?? "dim");
  const where = s.project ? s.project.split(/[\\/]/).filter(Boolean).pop() : "";
  const out = [
    `  ${tag(s.status)} ${s.agent.padEnd(6)} ${where ? `${where}: ` : ""}${s.title}  ${paint(`${age(s.at)} ago · ${s.reason}`, "dim")}`,
  ];
  for (const a of s.subagents ?? [])
    out.push(
      `      ${tag(a.status)} ${a.type}${a.title ? `: ${a.title}` : ""}  ${paint(`${age(a.at)} ago`, "dim")}`,
    );
  return out;
}

HANDLERS.standup = async (argv) => {
  const S = await import("../standup.js");
  const sub = argv[1] === "history" || argv[1] === "watch" ? argv[1] : null;
  const opt = { agent: [] };
  for (let i = sub ? 2 : 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (["--since", "--agent", "--days", "--every"].includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "")
        return fail("standup", `${name} needs a value`, STANDUP_USAGE);
      if (name === "--agent") opt.agent.push(v);
      else opt[name.slice(2)] = v;
    } else if (x === "--json") opt.json = true;
    else
      return fail(
        "standup",
        x.startsWith("--") ? `unknown flag ${x}` : `unknown subcommand ${x}`,
        STANDUP_USAGE,
      );
  }
  const bad = opt.agent.find((a) => !S.AGENTS.includes(a));
  if (bad) return fail("standup", `--agent is one of ${S.AGENTS.join(", ")}`);
  for (const k of ["days", "every"])
    if (opt[k] !== undefined && !(/^\d+$/.test(opt[k]) && +opt[k] >= 1 && +opt[k] <= 365))
      return fail("standup", `--${k} is a whole number from 1 to 365`);
  let sinceMs;
  try {
    sinceMs = opt.since ? S.parseSince(opt.since) : undefined;
  } catch (err) {
    return fail("standup", String(err?.message ?? err));
  }
  const agents = opt.agent.length ? opt.agent : undefined;
  if (sub === "history") {
    const h = S.history({ days: opt.days ? Number(opt.days) : 7, agents });
    if (opt.json) return console.log(JSON.stringify(h, null, 2));
    if (!h.length) return console.log("  no sessions in that window");
    for (const s of h)
      console.log(
        `  ${new Date(s.started).toISOString().slice(0, 16).replace("T", " ")}  ${String(s.durationMin).padStart(4)}m  ${s.agent.padEnd(6)} ${s.title}${s.subagents?.length ? paint(`  ${s.subagents.length} sub-agent(s)`, "dim") : ""}`,
      );
    return;
  }
  const show = () => {
    const b = S.board({ sinceMs, agents });
    if (opt.json) return console.log(JSON.stringify(b, null, 2));
    const found = Object.entries(b.sources)
      .filter(([, v]) => v)
      .map(([k]) => k);
    console.log(
      `  ${BRAND.cli} standup — ${b.summary.needsYou} need(s) you, ${b.summary.working} working, ${b.summary.stalled} stalled, ${b.summary.idle} idle  ${paint(`(${found.join(", ") || "no agent session folders found"}; statuses inferred from local files)`, "dim")}`,
    );
    for (const s of b.sessions) for (const l of standupLines(s, b.now)) console.log(l);
  };
  if (sub !== "watch") return show();
  const every = (opt.every ? Number(opt.every) : 5) * 1000;
  const tick = () => {
    process.stdout.write("\x1b[2J\x1b[H");
    show();
  };
  tick();
  await new Promise(() => setInterval(tick, every));
};

const BRIEF_USAGE = `usage: ${BRAND.cli} brief new "<task>" [--files a.md,b.md] [--reference ref.md] [--out brief.md]  |  ${BRAND.cli} brief check <brief.md> [--json]`;

HANDLERS.brief = async (argv) => {
  const B = await import("../brief.js");
  const sub = argv[1];
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (["--files", "--reference", "--out"].includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("brief", `${name} needs a value`, BRIEF_USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json") opt.json = true;
    else if (x.startsWith("--")) return fail("brief", `unknown flag ${x}`, BRIEF_USAGE);
    else pos.push(x);
  }
  try {
    if (sub === "new") {
      const r = B.newBrief(pos.join(" "), {
        files: opt.files ? opt.files.split(",").map((s) => s.trim()) : [],
        reference: opt.reference,
        out: opt.out ?? "brief.md",
      });
      return console.log(
        `  wrote ${r.file}: fill every <fill: …>, then ${BRAND.cli} brief check ${r.file}`,
      );
    }
    if (sub === "check") {
      if (pos.length !== 1) return fail("brief", "check takes one brief file", BRIEF_USAGE);
      const r = B.checkBrief(pos[0]);
      if (!r.ok) process.exitCode = 1;
      if (opt.json) return console.log(JSON.stringify(r, null, 2));
      console.log(`  ${r.ok ? paint("✓", "ok") : paint("✗", "err")} ${r.file}`);
      for (const p of r.problems) console.log(`      ${p}`);
      for (const p of r.placeholders.slice(0, 10))
        console.log(paint(`      line ${p.line}: ${p.text}`, "dim"));
      return;
    }
  } catch (err) {
    return fail("brief", String(err?.message ?? err));
  }
  return fail("brief", sub ? `unknown subcommand ${sub}` : "needs new or check", BRIEF_USAGE);
};

const GANTT_USAGE = `usage: ${BRAND.cli} gantt <plan.json> [--out gantt.html] [--json] [--today YYYY-MM-DD]  |  ${BRAND.cli} gantt --from batch <id>|sdlc [--out gantt.html] [--json]`;

HANDLERS.gantt = async (argv) => {
  const G = await import("../gantt.js");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const opt = {};
  const pos = [];
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (["--out", "--from", "--today"].includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("gantt", `${name} needs a value`, GANTT_USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json") opt.json = true;
    else if (x.startsWith("--")) return fail("gantt", `unknown flag ${x}`, GANTT_USAGE);
    else pos.push(x);
  }
  const now = new Date();
  const today =
    opt.today ??
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  let plan;
  try {
    if (opt.from === "batch") {
      if (pos.length !== 1) return fail("gantt", "--from batch takes one batch id", GANTT_USAGE);
      plan = await G.fromBatch(process.cwd(), pos[0], today);
    } else if (opt.from === "sdlc") {
      if (pos.length) return fail("gantt", "--from sdlc takes no file", GANTT_USAGE);
      plan = await G.fromSdlc(process.cwd(), today);
    } else if (opt.from)
      return fail("gantt", `--from is batch or sdlc, not ${opt.from}`, GANTT_USAGE);
    else {
      if (pos.length !== 1) return fail("gantt", "needs one plan file", GANTT_USAGE);
      try {
        plan = JSON.parse(readFileSync(pos[0], "utf8"));
      } catch (err) {
        return fail(
          "gantt",
          `${pos[0]}: ${err?.code === "ENOENT" ? "no such file" : `not JSON (${err?.message})`}`,
        );
      }
    }
    const s = G.computeSchedule(plan, { today });
    if (opt.json) console.log(JSON.stringify(s, null, 2));
    if (opt.json && !opt.out) return;
    const out = opt.out ?? "gantt.html";
    if (!G.mayWrite(out))
      return fail(
        "gantt",
        `${out} exists and was not written by ${BRAND.cli} gantt; choose another --out`,
      );
    writeFileSync(out, G.toHtml(plan, { today }));
    if (opt.json) return;
    console.log(
      `  wrote ${out}: ${s.tasks.length} task${s.tasks.length === 1 ? "" : "s"}, ${s.start} → ${s.end}, ${s.workingDays} working days`,
    );
    console.log(`  critical path: ${s.criticalPath.join(" → ") || "none"}`);
    for (const w of s.warnings) console.log(paint(`  ! ${w}`, "warn"));
  } catch (err) {
    return fail("gantt", String(err?.message ?? err));
  }
};

const DA_USAGE = `usage: ${BRAND.cli} discover-audit <site-folder|url> [--remote] [--pages N] [--crux [--form-factor PHONE|DESKTOP|TABLET]] [--json]  |  ${BRAND.cli} discover-audit metrics <export.csv> [--previous <export.csv>] [--json]  |  ${BRAND.cli} discover-audit track add --surface <name> --query "<q>" --found yes|no [--where <text>] [--note <text>] [--date YYYY-MM-DD]  |  ${BRAND.cli} discover-audit track report [--weeks N] [--json]`;

HANDLERS["discover-audit"] = async (argv) => {
  const D = await import("../discover_audit.js");
  const VALUE = [
    "--pages",
    "--surface",
    "--query",
    "--found",
    "--where",
    "--note",
    "--date",
    "--weeks",
    "--previous",
    "--form-factor",
  ];
  const opt = {};
  const pos = [];
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (VALUE.includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "")
        return fail("discover-audit", `${name} needs a value`, DA_USAGE);
      opt[name.slice(2)] = v;
    } else if (["--json", "--remote", "--crux"].includes(x)) opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail("discover-audit", `unknown flag ${x}`, DA_USAGE);
    else pos.push(x);
  }
  const count = (v, label) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 500)
      throw new Error(`${label} is a whole number from 1 to 500`);
    return n;
  };
  try {
    if (pos[0] === "metrics")
      return await (await import("../discover_run.js")).printMetrics(pos.slice(1), opt);
    if (pos[0] === "track") {
      const root = process.cwd();
      if (pos[1] === "add") {
        const r = D.trackAdd(root, opt);
        console.log(
          `  recorded: ${r.row.date} ${r.row.surface} "${r.row.query}" — ${r.row.found ? "found" : "not found"}${r.row.where ? ` (${r.row.where})` : ""}`,
        );
        if (!r.known)
          console.log(
            paint(
              `  note: "${r.row.surface}" is not one of ${D.SURFACES.join(", ")}; it is kept as given`,
              "dim",
            ),
          );
        return;
      }
      if (pos[1] === "report") {
        const r = D.trackReport(root, { weeks: count(opt.weeks, "--weeks") });
        if (opt.json) return console.log(JSON.stringify(r, null, 2));
        if (!r.surfaces.length)
          return console.log(
            `  nothing recorded since ${r.from}: ${BRAND.cli} discover-audit track add --surface <name> --query "<q>" --found yes|no`,
          );
        console.log(
          `  visibility ${r.from} → ${r.to} (${r.rows} checks${r.skipped ? `, ${r.skipped} unreadable lines skipped` : ""})`,
        );
        const arrow = { up: "↑", down: "↓", flat: "→", new: "·", stale: "no checks this week" };
        for (const s of r.surfaces) {
          const weeks = s.weeks.map((w) => `${w.found}/${w.checks}`).join("  ");
          console.log(
            `  ${s.surface.padEnd(14)} ${String(s.share).padStart(3)}%  ${arrow[s.trend]}  ${paint(weeks, "dim")}`,
          );
          if (s.neverFound.length)
            console.log(paint(`      never found: ${s.neverFound.slice(0, 5).join("; ")}`, "dim"));
        }
        return;
      }
      return fail("discover-audit", "track takes add or report", DA_USAGE);
    }
    if (pos.length !== 1) return fail("discover-audit", "needs one site folder or URL", DA_USAGE);
    const { existsSync, statSync } = await import("node:fs");
    const target = pos[0];
    let site;
    if (/^https?:\/\//i.test(target)) {
      const { resolveTarget } = await import("../uivisual.js");
      const t = resolveTarget(target, { remote: Boolean(opt.remote) });
      if (!t.ok) return fail("discover-audit", "reason" in t ? t.reason : "refused");
      // A redirect stays on loopback by default. With --remote, a public site may not redirect
      // the audit into a private or link-local address (a cloud metadata endpoint, the LAN).
      const startPrivate = opt.remote ? await D.isPrivateHost(new URL(t.url).hostname) : true;
      const allowHost = async (host) =>
        resolveTarget(`http://${host}/`, { remote: Boolean(opt.remote) }).ok &&
        (!opt.remote || startPrivate || !(await D.isPrivateHost(host)));
      site = await D.readUrl(t.url, { pages: count(opt.pages, "--pages") ?? 20, allowHost });
    } else if (existsSync(target) && statSync(target).isDirectory())
      site = D.readFolder(target, { pages: count(opt.pages, "--pages") ?? 50 });
    else return fail("discover-audit", `${target} is not a folder or an http(s) URL`, DA_USAGE);
    const { discoverExtras } = await import("../discover_run.js");
    const extra = await discoverExtras({ target, crux: opt.crux, formFactor: opt["form-factor"] });
    const r = D.audit(site, { extra });
    if (r.counts.error) process.exitCode = 1;
    if (opt.json) return console.log(JSON.stringify(r, null, 2));
    console.log(
      `  ${target}: ${r.pages} page${r.pages === 1 ? "" : "s"} read${r.totalPages > r.pages ? ` of ${r.totalPages}` : ""}, ${r.sitemapUrls} in the sitemap (rules checked ${r.checked})`,
    );
    console.log("\n  crawlers (robots.txt, for /):");
    for (const c of r.crawlers) {
      const mark =
        c.status === "blocked"
          ? paint("blocked", c.kind === "search" ? "err" : "warn")
          : paint(c.status, "ok");
      console.log(
        `    ${c.token.padEnd(18)} ${c.kind.padEnd(9)} ${mark}${paint(`  ${c.what}`, "dim")}`,
      );
    }
    for (const line of D.pillarReport(r, paint)) console.log(line);
    console.log(
      `\n  ${r.counts.error} error, ${r.counts.warn} warning, ${r.counts.info} note. A clean audit means the site can be found and read; it does not mean it will rank or be cited.`,
    );
  } catch (err) {
    return fail("discover-audit", String(err?.message ?? err));
  }
};

HANDLERS.skill = async (argv) => {
  const usage = `usage: ${BRAND.cli} skill mint "<name>" [--topic "<words>"] [--from guides,lessons,git] [--write] [--json]`;
  if (argv[1] !== "mint")
    return fail("skill", argv[1] ? `unknown subcommand ${argv[1]}` : "needs mint", usage);
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (name === "--topic" || name === "--from") {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("skill", `${name} needs a value`, usage);
      opt[name.slice(2)] = v;
    } else if (x === "--write" || x === "--json") opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail("skill", `unknown flag ${x}`, usage);
    else pos.push(x);
  }
  if (!pos.length) return fail("skill", "mint needs a name", usage);
  try {
    const M = await import("../skill_mint.js");
    const m = M.mintSkill(process.cwd(), pos.join(" "), {
      topic: opt.topic,
      from: opt.from
        ? opt.from
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    });
    const file = opt.write ? M.writeSkill(process.cwd(), m) : null;
    if (opt.json) return console.log(JSON.stringify({ ...m, file }, null, 2));
    console.log(m.text);
    console.log(paint(`  scan: ${m.scan.verdict}`, m.scan.critical ? "err" : "dim"));
    for (const f of m.scan.findings) console.log(paint(`    ${f.sev}: ${f.msg}`, "warn"));
    console.log(
      file
        ? `  wrote ${file}`
        : paint(
            `  nothing written; review it, then add --write to save .claude/skills/${m.slug}/SKILL.md`,
            "dim",
          ),
    );
  } catch (err) {
    return fail("skill", String(err?.message ?? err));
  }
};

const GEMINI_USAGE = `usage: ${BRAND.cli} gemini image|tts|music|video|research "<prompt>" [--out <file>] [--model <id>] [--voice <name>] [--size 1K|2K|4K] [--aspect 16:9] [--resolution 360p|720p] [--yes] [--max-usd <n>] [--dry-run] [--force] [--json]
       ${BRAND.cli} gemini analyze -i <file> [-i <file>…] "<question>" [--out <file>]
       ${BRAND.cli} gemini transcribe <file> [--format md|srt|json|text] [--out <file>]
       ${BRAND.cli} gemini result <id> [--wait] [--timeout <minutes>] | cancel <id> | jobs | models  [--json]`;

const GEMINI_SEND = ["image", "tts", "music", "video", "analyze", "transcribe", "research"];

HANDLERS.gemini = async (argv) => {
  const sub = argv[1];
  const VALUE = [
    "--out",
    "--model",
    "--voice",
    "--format",
    "--max-usd",
    "--size",
    "--aspect",
    "--resolution",
    "--timeout",
  ];
  const BOOL = ["--yes", "--dry-run", "--force", "--wait", "--json"];
  /** @type {Record<string, any>} */
  const opt = { input: [] };
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (name === "-i" || name === "--input") {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (!v) return fail("gemini", `${name} needs a file`, GEMINI_USAGE);
      opt.input.push(v);
    } else if (VALUE.includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail("gemini", `${name} needs a value`, GEMINI_USAGE);
      opt[name.slice(2)] = v;
    } else if (BOOL.includes(x)) opt[x.slice(2)] = true;
    else if (x.startsWith("-")) return fail("gemini", `unknown flag ${x}`, GEMINI_USAGE);
    else pos.push(x);
  }
  const G = await import("../gemini.js");
  const St = await import("../gemini_store.js");
  const root = process.cwd();
  const out = (o) => console.log(JSON.stringify(o, null, 2));
  try {
    if (sub === "models") {
      const rows = Object.entries(G.KINDS).map(([kind, k]) => ({
        kind,
        model: k.model ?? k.agent,
        background: k.background,
        // A sample per command: a short prompt, a one-page PDF, a minute of audio.
        price: G.estimate(/** @type {any} */ (kind), {
          prompt: "a short example prompt of about ten words for the estimate",
          inputs:
            kind === "analyze"
              ? [{ mime: "application/pdf", bytes: 1, pages: 1 }]
              : kind === "transcribe"
                ? [{ mime: "audio/mpeg", bytes: 120000 }]
                : [],
        }).basis,
      }));
      if (opt.json)
        return out({ checked: G.PRICES_CHECKED, source: G.PRICES_SOURCE, models: rows });
      for (const r of rows)
        console.log(`  ${r.kind.padEnd(10)} ${r.model.padEnd(32)} ${paint(r.price, "dim")}`);
      console.log(paint(`  prices checked ${G.PRICES_CHECKED} against ${G.PRICES_SOURCE}`, "dim"));
      return;
    }
    if (sub === "jobs") {
      const jobs = St.readJobs(root);
      if (opt.json) return out(jobs);
      if (!jobs.length) return console.log("  no jobs yet");
      for (const j of jobs)
        console.log(
          `  ${j.id}  ${String(j.kind ?? "").padEnd(10)} ${String(j.status ?? "").padEnd(12)} ${j.created ?? ""}${j.files?.length ? `  ${j.files.join(", ")}` : ""}`,
        );
      return;
    }
    if (sub === "cancel" || sub === "result") {
      const id = pos[0];
      if (!id || !/^[\w.:-]{1,200}$/.test(id))
        return fail("gemini", `${sub} needs a job id`, GEMINI_USAGE);
      const key = G.apiKey();
      if (sub === "cancel") {
        const j = await G.call({
          method: "POST",
          path: `/interactions/${encodeURIComponent(id)}/cancel`,
          key,
        });
        St.logJob(root, { id, status: j.status ?? "cancelled" });
        return opt.json
          ? out({ id, status: j.status ?? "cancelled" })
          : console.log(`  ${id}: ${j.status ?? "cancelled"}`);
      }
      const timeout = opt.timeout === undefined ? 15 : Number(opt.timeout);
      if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 120)
        return fail("gemini", "--timeout is minutes, 1-120", GEMINI_USAGE);
      // --out on result replaces the name given at the start (say it was taken meanwhile).
      if (opt.out) St.checkOutput(root, opt.out, { force: opt.force });
      const found = St.readJobs(root).find((j) => j.id === id) ?? { id };
      const job = opt.out ? { ...found, out: opt.out } : found;
      const j = opt.wait
        ? await G.waitFor(id, {
            key,
            timeoutMs: timeout * 60000,
            onTick: (x) => {
              if (!opt.json)
                process.stderr.write(paint(`  ${id}: ${G.clean(String(x.status), 40)}\n`, "dim"));
            },
          })
        : await G.call({ method: "GET", path: `/interactions/${encodeURIComponent(id)}`, key });
      return geminiFinish(G, St, root, j, job, opt);
    }
    if (!GEMINI_SEND.includes(sub))
      return fail("gemini", sub ? `unknown subcommand ${sub}` : "needs a subcommand", GEMINI_USAGE);
    const kind = /** @type {keyof typeof G.KINDS} */ (sub);
    const files = kind === "transcribe" ? pos.splice(0, 1) : opt.input;
    if (kind === "analyze" && !files.length)
      return fail("gemini", "analyze needs at least one -i <file>", GEMINI_USAGE);
    if (kind === "transcribe" && !files.length)
      return fail("gemini", "transcribe needs the recording", GEMINI_USAGE);
    if (kind !== "analyze" && kind !== "transcribe" && opt.input.length)
      return fail("gemini", `${kind} takes no -i files`, GEMINI_USAGE);
    const format = opt.format ?? "md";
    if (!["md", "srt", "json", "text"].includes(format))
      return fail("gemini", "--format is md, srt, json or text", GEMINI_USAGE);
    const prompt = pos.join(" ").trim();
    if (!prompt && kind !== "transcribe")
      return fail("gemini", `${kind} needs a prompt`, GEMINI_USAGE);
    const maxUsd = opt["max-usd"] === undefined ? null : Number(opt["max-usd"]);
    if (maxUsd !== null && !(Number.isFinite(maxUsd) && maxUsd > 0))
      return fail("gemini", "--max-usd is a positive number of dollars", GEMINI_USAGE);
    const flagProblem = G.badFlag({
      size: opt.size,
      resolution: opt.resolution,
      format: opt.format,
      aspect: opt.aspect,
    });
    if (flagProblem) return fail("gemini", flagProblem, GEMINI_USAGE);
    // Where the output goes is checked before anything is spent, not after.
    if (opt.out) St.checkOutput(root, opt.out, { force: opt.force });
    const inputs = files.map((f) => G.inputBlock(f));
    const params = {
      prompt,
      model: opt.model,
      voice: opt.voice,
      size: opt.size,
      aspect: opt.aspect,
      resolution: opt.resolution,
      inputs,
    };
    const body = G.buildRequest(kind, params);
    const est = G.estimate(kind, params);
    const model = body.model ?? body.agent;
    const shown =
      est.usd != null
        ? `${G.usd(est.usd)}${est.high != null && est.high !== est.usd ? ` (up to ${G.usd(est.high)})` : ""}`
        : est.high != null
          ? `up to about ${G.usd(est.high)}`
          : "unknown";
    if (opt["dry-run"]) {
      if (opt.json) return out({ model, estimate: est, body: G.redactBody(body) });
      console.log(`  ${model}: estimated ${shown}. ${paint(est.basis, "dim")}`);
      console.log(JSON.stringify(G.redactBody(body), null, 2));
      return console.log(paint("  dry run: nothing sent", "dim"));
    }
    const { readBudget, readSpend } = await import("../budget.js");
    const budget = readBudget(root);
    const spent =
      budget.daily != null ? (readSpend({ root }).amount ?? 0) + St.spentToday(root) : null;
    const ok = G.consent({ estimate: est, yes: opt.yes, maxUsd, daily: budget.daily, spent });
    if (!ok.ok) {
      if (opt.json) return out({ sent: false, model, estimate: est, reason: ok.reason });
      console.log(`  ${model}: estimated ${shown}. ${paint(est.basis, "dim")}`);
      if (ok.needsYes) return console.log(paint(`  ${ok.reason}`, "warn"));
      return fail("gemini", ok.reason);
    }
    if (!opt.json) console.log(paint(`  ${model}: sending (estimated ${shown})`, "dim"));
    const j = await G.call({ method: "POST", path: "/interactions", body, key: G.apiKey() });
    if (typeof j.id !== "string" || !G.JOB_ID.test(j.id))
      throw new Error("the Gemini API returned no usable interaction id");
    const job = {
      id: j.id,
      kind,
      model,
      status: G.clean(String(j.status ?? ""), 40),
      estimateUsd: est.high ?? est.usd ?? null,
      basis: est.basis,
      out: opt.out,
      format,
    };
    St.logJob(root, job);
    if (G.KINDS[kind].background && !G.TERMINAL.has(j.status)) {
      if (opt.json) return out({ id: j.id, status: job.status });
      console.log(`  started ${j.id} (${job.status}); it runs in the background`);
      return console.log(`  fetch it with: ${BRAND.cli} gemini result ${j.id} --wait`);
    }
    return geminiFinish(G, St, root, j, job, opt);
  } catch (err) {
    return fail("gemini", String(err?.message ?? err));
  }
};

/** Save or print what a finished interaction produced, and record it with its job. */
function geminiFinish(G, St, root, j, job, opt) {
  const status = G.clean(String(j.status ?? ""), 40);
  if (typeof j.id !== "string" || !G.JOB_ID.test(j.id))
    return fail("gemini", "the Gemini API returned no usable interaction id");
  // A job already saved is not written again (a second `result` would collide with its own
  // files); --force writes it again.
  if (status === "completed" && job.status === "completed" && job.files?.length && !opt.force) {
    if (opt.json)
      return console.log(JSON.stringify({ id: j.id, status, files: job.files }, null, 2));
    for (const f of job.files) console.log(`  already saved: ${f}`);
    return;
  }
  if (status !== "completed") {
    if (opt.json) return console.log(JSON.stringify({ id: j.id, status }, null, 2));
    if (G.TERMINAL.has(status)) {
      St.logJob(root, { id: j.id, status });
      return fail("gemini", `${j.id} ended as ${status}`);
    }
    if (G.NEEDS_PERSON.has(status))
      return console.log(
        `  ${j.id} is ${status}: it waits on you; open it in AI Studio to continue`,
      );
    return console.log(`  ${j.id} is ${status}; add --wait to poll until it finishes`);
  }
  const o = G.outputs(j);
  const kind = job.kind ?? (o.media[0]?.type || "text");
  const meta = {
    tool: `${BRAND.cli} gemini`,
    kind,
    model: j.model ?? job.model,
    id: j.id,
    estimateUsd: job.estimateUsd,
    basis: job.basis,
    usage: j.usage ?? null,
    saved: new Date().toISOString(),
  };
  const files = [];
  o.media.forEach((m, i) => {
    const data = m.type === "audio" ? G.toWav(m.data, m.mime) : m.data;
    const ext = m.type === "audio" && data !== m.data ? "wav" : G.extFor(m.mime, m.type);
    const name = job.out && i === 0 ? job.out : St.defaultName(root, kind, ext);
    files.push(St.writeOutput(root, name, data, { ...meta, mime: m.mime }, { force: opt.force }));
  });
  let text = o.text;
  let format = job.format ?? "md";
  if (kind === "transcribe" && text)
    try {
      text = G.renderTranscript(G.parseSegments(text), format);
    } catch (err) {
      // The reply is paid for: keep it as plain text rather than lose it.
      process.exitCode = 1;
      console.error(
        paint(`  the transcript was not timed segments (${err.message}); saved as text`, "warn"),
      );
      format = "text";
      if (job.out) job = { ...job, out: `${job.out}.txt` };
    }
  const saveText = text && (job.out || kind === "research" || kind === "transcribe");
  if (saveText && !o.media.length) {
    const ext =
      kind === "transcribe" ? { md: "md", srt: "srt", json: "json", text: "txt" }[format] : "md";
    files.push(
      St.writeOutput(root, job.out ?? St.defaultName(root, kind, ext), text, meta, {
        force: opt.force,
      }),
    );
  }
  St.logJob(root, { id: j.id, status, files });
  if (opt.json)
    return console.log(
      JSON.stringify(
        { id: j.id, status, files, text: saveText ? undefined : text, uris: o.uris },
        null,
        2,
      ),
    );
  if (text && !saveText) console.log(text);
  for (const f of files) console.log(`  wrote ${f} (and ${f}.json)`);
  for (const u of o.uris) console.log(`  the output is at ${G.clean(u, 300)} (not downloaded)`);
  if (!files.length && !text && !o.uris.length)
    console.log("  the interaction finished with no output");
}

const QUOTA_USAGE = `usage: ${BRAND.cli} quota [status] [--json]  |  ${BRAND.cli} quota plan [--approved] [--json]  |  ${BRAND.cli} quota next [--json]
       ${BRAND.cli} quota queue add "<task>" [--value 1-5] [--size S|M|L] [--hard] [--approve] [--agent <a>] [--notes "<text>"]
       ${BRAND.cli} quota queue list | approve <id> | done <id> | import <sdlc-change>
       ${BRAND.cli} quota claim <id> [--by <name>]  |  ${BRAND.cli} quota release <id> [--by <name>] [--done]
       ${BRAND.cli} quota note <agent> <window> <percent> [--resets <ISO time | +90m>]  |  ${BRAND.cli} quota record < statusline.json
       ${BRAND.cli} quota autopilot [--go] [--max-minutes N]`;

const pctText = (v) => (v === null || v === undefined ? "?" : `${Math.round(v * 10) / 10}%`);
const hhmm = (t) => (t ? `${new Date(t).toISOString().slice(11, 16)} UTC` : "?");

HANDLERS.quota = async (argv) => {
  const sub = argv[1] && !argv[1].startsWith("--") ? argv[1] : "status";
  const rest = argv[1] && !argv[1].startsWith("--") ? argv.slice(2) : argv.slice(1);
  const VALUE = ["--value", "--size", "--agent", "--notes", "--by", "--resets", "--max-minutes"];
  const BOOL = ["--json", "--approved", "--hard", "--approve", "--done", "--go"];
  /** @type {Record<string, any>} */
  const opt = {};
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (VALUE.includes(name)) {
      const v = name !== x ? x.slice(eq + 1) : rest[++i];
      if (v === undefined || v === "") return fail("quota", `${name} needs a value`, QUOTA_USAGE);
      opt[name.slice(2)] = v;
    } else if (BOOL.includes(x)) opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail("quota", `unknown flag ${x}`, QUOTA_USAGE);
    else pos.push(x);
  }
  const Q = await import("../quota.js");
  const P = await import("../quota_plan.js");
  const root = process.cwd();
  const isApproved = P.approvals(root);
  const out = (o) => console.log(JSON.stringify(o, null, 2));
  // Who holds a claim: --by names the session; by default the user on this machine. Several
  // sessions on one machine pass --by with their own name.
  const { hostname, userInfo } = await import("node:os");
  const me = opt.by ?? `${userInfo().username}@${hostname()}`;
  try {
    if (sub === "status") {
      const st = Q.quotaStatus();
      if (opt.json) return out(st);
      if (!st.windows.length) console.log("  no usage windows on record yet");
      for (const w of st.windows) {
        const left =
          w.verdict === "runs out before reset" && w.hitsAt
            ? `runs out ~${hhmm(w.hitsAt)}`
            : w.atReset !== null && w.atReset !== undefined
              ? `~${Math.round(w.atReset)}% at reset`
              : "";
        const color = w.used >= 85 ? "err" : w.used >= 70 ? "warn" : "ok";
        console.log(
          `  ${w.agent.padEnd(7)} ${w.window.padEnd(10)} ${paint(pctText(w.used).padStart(6), color)}  resets ${hhmm(w.resetsAt).padEnd(10)} ${paint(`${w.source}${w.exact ? "" : ", estimate"}`, "dim")}${left ? `  ${left}` : ""}${w.share !== undefined ? paint(`  Fable ${w.share}% of this week's Claude use; cap ${w.cap}% of the weekly limit on Max/Ultra`, "dim") : ""}`,
        );
      }
      for (const n of st.notes) console.log(paint(`  ${n}`, "dim"));
      return;
    }
    if (sub === "plan" || sub === "next") {
      const st = Q.quotaStatus();
      const plan = P.planQuota({
        windows: st.windows,
        tasks: P.readQueue(root),
        claims: P.liveClaims(root),
        me,
        approvedOnly: sub === "next" || opt.approved,
        approved: isApproved,
        cost: P.learnedCosts(root),
      });
      if (sub === "next") {
        if (opt.json) return out({ next: plan.next, advice: plan.advice });
        if (!plan.next)
          return console.log("  nothing approved fits the limits now; `forge quota plan` says why");
        const n = plan.next;
        console.log(`  ${n.task.id} ${n.task.title}`);
        console.log(paint(`  on ${n.agent}/${n.model} (${n.why}; cost from ${n.estimate})`, "dim"));
        return;
      }
      if (opt.json) return out(plan);
      for (const a of plan.advice) console.log(paint(`  ${a}`, "warn"));
      if (!plan.assigned.length && !plan.skipped.length)
        console.log("  the queue is empty: add tasks with `forge quota queue add`");
      for (const a of plan.assigned)
        console.log(
          `  ${a.task.id} ${isApproved(a.task) ? " " : paint("?", "warn")} ${a.agent}/${a.model} ${a.when.padEnd(14)} ${a.task.title.slice(0, 70)}${paint(`  (${a.why}; ${a.estimate})`, "dim")}`,
        );
      for (const s of plan.skipped)
        console.log(paint(`  ${s.task.id}   waits: ${s.why}  ${s.task.title.slice(0, 60)}`, "dim"));
      if (plan.assigned.some((a) => !isApproved(a.task)))
        console.log(
          paint(
            "  ? = not approved yet: the autopilot runs approved tasks only (`forge quota queue approve <id>`)",
            "dim",
          ),
        );
      return;
    }
    if (sub === "queue") {
      const verb = pos[0] ?? "list";
      if (verb === "add") {
        const t = P.addTask(root, pos.slice(1).join(" "), {
          value: opt.value === undefined ? undefined : Number(opt.value),
          size: opt.size,
          hard: opt.hard,
          approved: opt.approve,
          agent: opt.agent,
          notes: opt.notes,
        });
        return opt.json
          ? out(t)
          : console.log(`  added ${t.id}${opt.approve ? " (approved)" : ""}: ${t.title}`);
      }
      if (verb === "approve" || verb === "done") {
        if (!pos[1]) return fail("quota", `queue ${verb} needs a task id`, QUOTA_USAGE);
        const t =
          verb === "approve"
            ? P.readQueue(root).find((x) => x.id === pos[1])
            : P.updateTask(root, pos[1], { done: true });
        if (!t) return fail("quota", `no task ${pos[1]} in the queue`);
        // The approval is kept in your own state folder, tied to this title and these notes.
        if (verb === "approve") P.approve(root, t);
        return opt.json
          ? out(t)
          : console.log(`  ${t.id}: ${verb === "approve" ? "approved" : "done"}`);
      }
      if (verb === "import") {
        if (!pos[1]) return fail("quota", "queue import needs an sdlc change", QUOTA_USAGE);
        const S = await import("../sdlc_spec.js");
        const { readFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        const md = readFileSync(join(S.changeDir(root, pos[1]), "tasks.md"), "utf8");
        const added = P.importTasks(root, S.readTasks(md));
        return opt.json
          ? out(added)
          : console.log(
              `  imported ${added.length} open task(s); approve the ones the autopilot may run`,
            );
      }
      if (verb === "list") {
        const tasks = P.readQueue(root);
        if (opt.json) return out(tasks);
        if (!tasks.length) return console.log("  the queue is empty");
        for (const t of tasks)
          console.log(
            `  ${t.id} ${t.done ? paint("done", "dim") : isApproved(t) ? paint("ok  ", "ok") : paint("?   ", "warn")} v${t.value} ${t.size}${t.hard ? " hard" : "     "} ${t.title.slice(0, 80)}${t.status ? paint(`  [${t.status}${t.branch ? ` ${t.branch}` : ""}]`, "dim") : ""}`,
          );
        return;
      }
      return fail("quota", `unknown queue action ${verb}`, QUOTA_USAGE);
    }
    if (sub === "claim" || sub === "release") {
      if (!pos[0]) return fail("quota", `${sub} needs a task id`, QUOTA_USAGE);
      if (!P.readQueue(root).some((t) => t.id === pos[0]))
        return fail("quota", `no task ${pos[0]} in the queue`);
      const held = P.liveClaims(root).get(pos[0]);
      if (sub === "claim" && held && held.by !== me)
        return fail(
          "quota",
          `${pos[0]} is claimed by ${held.by} until ${hhmm(Date.parse(held.until))}`,
        );
      P.claim(root, pos[0], me, sub === "claim" ? "claimed" : opt.done ? "done" : "released");
      return console.log(
        `  ${pos[0]}: ${sub === "claim" ? `claimed by ${me} for 3 hours` : opt.done ? "done" : "released"}`,
      );
    }
    if (sub === "note") {
      const [agent, window, pct] = pos;
      if (!agent || !window || pct === undefined)
        return fail("quota", "note needs an agent, a window and a percent", QUOTA_USAGE);
      if (!opt.resets)
        return fail(
          "quota",
          "note needs --resets: when the window resets (an ISO time, or +90m)",
          QUOTA_USAGE,
        );
      let resetsAt = null;
      if (opt.resets) {
        const rel = String(opt.resets).match(/^\+(\d+)(m|h)$/);
        resetsAt = rel
          ? Date.now() + Number(rel[1]) * (rel[2] === "h" ? 3600000 : 60000)
          : Date.parse(opt.resets);
        if (!Number.isFinite(resetsAt))
          return fail("quota", "--resets is an ISO time or +90m / +2h", QUOTA_USAGE);
      }
      Q.noteSnapshot(agent, window, Number(String(pct).replace(/%$/, "")), { resetsAt });
      return console.log(`  noted ${agent} ${window} at ${pct}`);
    }
    if (sub === "record") {
      let raw = "";
      process.stdin.setEncoding("utf8");
      for await (const chunk of process.stdin) raw += chunk;
      let input;
      try {
        input = JSON.parse(raw);
      } catch {
        return fail("quota", "record reads the status line's JSON on stdin");
      }
      const saved = Q.saveClaudeSnapshot(input);
      return opt.json ? out({ saved }) : undefined;
    }
    if (sub === "autopilot") {
      const A = await import("../quota_autopilot.js");
      const maxMinutes = opt["max-minutes"] === undefined ? 90 : Number(opt["max-minutes"]);
      if (!(Number.isFinite(maxMinutes) && maxMinutes >= 5 && maxMinutes <= 600))
        return fail("quota", "--max-minutes is 5 to 600", QUOTA_USAGE);
      const run = A.nextRun(root, { me: "autopilot" });
      if (!run.task || !run.command) {
        if (opt.json) return out({ ran: false, why: run.none });
        return console.log(`  ${run.none}`);
      }
      if (!opt.go) {
        if (opt.json)
          return out({
            dryRun: true,
            task: run.task,
            agent: run.agent,
            model: run.model,
            dir: run.dir,
            branch: run.branch,
            command: run.command,
          });
        console.log(`  would run ${run.task.id} on ${run.agent}/${run.model}: ${run.task.title}`);
        console.log(paint(`  in ${run.dir} (branch ${run.branch}); ${run.why}`, "dim"));
        console.log(
          paint(
            `  command: ${run.command[0]} ${run.command
              .slice(1)
              .map((a) => (a.length > 40 ? `"${a.slice(0, 37)}…"` : a))
              .join(" ")}`,
            "dim",
          ),
        );
        return console.log(
          paint(
            "  dry run: nothing started. Add --go to run it; it never pushes or merges.",
            "dim",
          ),
        );
      }
      console.log(
        `  running ${run.task.id} on ${run.agent}/${run.model} (up to ${maxMinutes} min)…`,
      );
      const r = await A.runTask(root, run, { maxMinutes, log: (s) => console.log(s) });
      if (opt.json) return out(r);
      console.log(
        `  ${r.finished ? "finished" : "stopped"}: ${r.commits} commit(s) on ${r.branch} (exit ${r.code})${r.limitNote ? `; ${r.limitNote}` : ""}`,
      );
      console.log(paint(`  review it in ${r.dir}; log: ${r.logFile}`, "dim"));
      if (!r.finished) process.exitCode = 1;
      return;
    }
    return fail("quota", `unknown subcommand ${sub}`, QUOTA_USAGE);
  } catch (err) {
    return fail("quota", String(err?.message ?? err));
  }
};

const MD_USAGE = `usage: ${BRAND.cli} md [check] [--json]`;

HANDLERS.md = async (argv) => {
  const sub = argv[1] && !argv[1].startsWith("--") ? argv[1] : "check";
  if (sub !== "check") return fail("md", `unknown subcommand ${sub}`, MD_USAGE);
  const bad = argv.slice(1).filter((a) => a.startsWith("--") && a !== "--json");
  if (bad.length) return fail("md", `unknown flag ${bad[0]}`, MD_USAGE);
  try {
    const M = await import("../md_chain.js");
    const S = await import("../sdlc_spec.js");
    const r = M.mdChain(process.cwd(), { analyze: S.analyze });
    if (!r.ok) process.exitCode = 1;
    if (argv.includes("--json")) return console.log(JSON.stringify(r, null, 2));
    for (const row of r.rows) {
      const mark = row.present
        ? paint("✓", "ok")
        : row.needed === "yes"
          ? paint("✗", "err")
          : paint("·", "dim");
      const need =
        row.needed === "yes"
          ? ""
          : paint(row.needed === "optional" ? "  optional" : "  not needed here", "dim");
      console.log(`  ${mark} ${row.file.padEnd(10)} ${row.role}${need}`);
      for (const f of row.findings)
        console.log(
          `      ${paint(f.level === "error" ? "error" : f.level === "warn" ? "warn " : "note ", f.level === "error" ? "err" : f.level === "warn" ? "warn" : "dim")} ${f.message}`,
        );
    }
    console.log(
      r.ok
        ? `  ${paint("✓", "ok")} the chain holds`
        : `  ${r.errors} error(s)${r.missing.length ? `; missing: ${r.missing.join(", ")}` : ""}`,
    );
  } catch (err) {
    return fail("md", String(err?.message ?? err));
  }
};

export default HANDLERS;

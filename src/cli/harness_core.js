// The harness subcommands that need only the core: init, trust, status, routes, verifier, run,
// resume, show, steps, replay, audit, recover, expect, stats, prune and approvals. src/cli/harness.js
// handles forge's own subcommands (host wiring, supervision, jobs, council, memory, extensions,
// skills, controls, ux, plan) and passes everything else here with its extensions.
// Imported directly, not through ./shared.js: this module is also meant to be the whole command
// line of a package that ships only the harness core, and shared.js reads a variable only the
// full CLI has. Messages name the command with commandLine(), as it is typed in that package.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { commandLine } from "../brand.js";
import { harnessAdvisorConfig } from "../harness_advisor.js";
import { initHarness, loadHarnessConfig, localVerifier, trustHarness } from "../harness_config.js";
import { readHarnessConfigData } from "../harness_config_data.js";
import { normalizeHarnessRequest } from "../harness_gateway.js";
import { approvalStore } from "../harness_policy.js";
import { harnessModelProfiles, harnessPolicyEffort } from "../harness_profiles.js";
import { describeHarnessRoutes, harnessSpend } from "../harness_router.js";
import {
  auditHarnessRun,
  harnessRunRecords,
  harnessRunStats,
  listHarnessSteps,
  pruneHarnessRuns,
  readHarnessRun,
  readHarnessStep,
  replayHarnessRun,
} from "../harness_trace.js";
import { sourceWorkspaceRoot } from "../workspace_root.js";

const CMD = commandLine("harness");

/** The core's run: no memory, repository slices, receipt check, extensions or skills. */
async function runCore(root, request, options) {
  const { runHarnessCore } = await import("../harness_runtime_core.js");
  return runHarnessCore(root, request, options);
}

/** The core's rerun (`replay --rerun`): the built-in tools only, no approved skills. */
async function rerunCore(root, id) {
  const { rerunProjectHarness } = await import("../harness_rerun.js");
  return rerunProjectHarness(root, id);
}

/**
 * One core subcommand; returns the value printed as JSON. `ext` lets the full CLI add to it:
 * `schemas` (parseArgs options per subcommand, replacing the core's), `ops` (subcommands it
 * handles once the flags are parsed: `(positionals, values) => result`), `run` (the runtime,
 * `(root, request, options)`, instead of the core's), `rerun` (`replay --rerun`, `(root, id)`,
 * instead of the core's) and `tripwires` (`(records) => report`, added to `stats`).
 * @param {string} root @param {string} op @param {string[]} args
 * @param {{schemas?: Record<string, any>, ops?: Record<string, Function>, run?: Function,
 *   rerun?: Function, tripwires?: Function}} [ext]
 */
export async function harnessCoreCommand(root, op, args, ext = {}) {
  if (op === "verifier") {
    const [action = "show", file, ...rest] = args;
    if (action === "show" && !file) return localVerifier(root);
    if (action === "clear" && !file) return localVerifier(root, null);
    if (action === "set" && file && !rest.length)
      return localVerifier(root, readHarnessConfigData(resolve(file)));
    throw new Error("Use verifier show, set <container.json> or clear");
  }
  if (op === "approvals") {
    const [action = "list", id, ...extra] = args,
      store = approvalStore(root);
    if (action === "list" && !id) return store.list();
    const by = extra[0] === "--by" && extra.length === 2 ? extra[1] : extra.length ? null : "";
    if (id && by !== null && action === "get" && !extra.length) return store.get(id);
    if (id && by !== null && (action === "grant" || action === "deny"))
      return store[action](id, by);
    throw new Error(
      "Use approvals list, get <approval-id>, or grant|deny <approval-id> [--by <name>]",
    );
  }
  const schemas = {
    run: {
      id: { type: "string" },
      host: { type: "string" },
      profile: { type: "string" },
      priority: { type: "string" },
      accept: { type: "string", multiple: true },
      verifier: { type: "string" },
    },
    resume: { verifier: { type: "string" } },
    replay: { rerun: { type: "boolean" } },
    ...ext.schemas,
  };
  const { positionals: p, values } = parseArgs({
    args,
    allowPositionals: true,
    options: schemas[op] ?? {},
  });
  const v = /** @type {Record<string, any>} */ (values);
  if (ext.ops && Object.hasOwn(ext.ops, op)) return ext.ops[op](p, v);
  if (op === "init") {
    if (p.length) throw new Error(`Use ${CMD} init`);
    return initHarness(root);
  }
  if (op === "run" || op === "resume") {
    if (!p.length || (op === "resume" && p.length !== 1))
      throw new Error("Supply a task or resume ID");
    const run = ext.run ?? runCore;
    const request =
      op === "resume"
        ? { id: p[0] }
        : normalizeHarnessRequest(
            { task: p.join(" "), acceptance: v.accept ?? [] },
            { id: v.id, profile: v.profile, priority: v.priority },
          );
    const verifier = v.verifier ? readHarnessConfigData(resolve(v.verifier)) : undefined;
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const r = await run(root, request, {
        verifier,
        host: v.host,
        resume: op === "resume" ? p[0] : undefined,
        signal: controller.signal,
      });
      if (r.status !== "done") process.exitCode = 1;
      const { events, ...summary } = r;
      return summary;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
  if (!p.length) {
    switch (op) {
      case "trust":
        return trustHarness(root);
      case "routes":
        return describeHarnessRoutes(loadHarnessConfig(root, { trusted: false }).routing);
      case "stats": {
        // Observability: a trip wire fires when a run metric drifts from its own baseline.
        const tripwires = ext.tripwires;
        return {
          runs: harnessRunStats(root),
          spend: harnessSpend(root),
          ...(tripwires ? { tripwires: await tripwires(harnessRunRecords(root)) } : {}),
        };
      }
      case "prune":
        return pruneHarnessRuns(root);
      case "status": {
        const c = loadHarnessConfig(root);
        return {
          root,
          mode: c.policy.nativeMode,
          codeMode: c.policy.codeMode === true,
          // Advisor-executor: null when off, else {model, route, maxCalls, maxTokens, triggers}.
          advisor: harnessAdvisorConfig(c.policy, c.routing),
          hosts: c.policy.hosts,
          digest: c.digest,
          profiles: Object.keys(c.policy.profiles),
          // The base effort level (null: none sent) and the model profiles in match order.
          effort: harnessPolicyEffort(c.policy),
          modelProfiles: harnessModelProfiles(c.policy).map((p) => ({
            name: p.name,
            match: p.match,
          })),
        };
      }
    }
  }
  if (p.length === 1) {
    if (op === "recover")
      return (await import("../harness_trace.js")).recoverHarnessRun(root, p[0]);
    if (op === "show") return readHarnessRun(root, p[0]);
    if (op === "steps") return listHarnessSteps(root, p[0]);
    if (op === "replay" && v.rerun) {
      // Re-run the recorded run against the harness as it stands now, every tool output
      // served from the trace; exit 1 when the outcome differs from the recording.
      const r = await (ext.rerun ?? rerunCore)(root, p[0]);
      if (!r.same) process.exitCode = 1;
      return r;
    }
    if (op === "replay") return replayHarnessRun(root, p[0]);
    if (op === "audit") {
      const r = auditHarnessRun(root, p[0]);
      if (!r.ok) process.exitCode = 1;
      return r;
    }
  }
  if (p.length === 2 && op === "expect") {
    // Did the run call the tools it was expected to? Exit 1 when the trajectory does not pass.
    const T = await import("../trajectory.js");
    const file = resolve(p[1]);
    let expected;
    try {
      expected = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      throw new Error(
        `cannot read the expected trajectory ${p[1]}: ${/** @type {Error} */ (err).message}`,
      );
    }
    const check = T.validateExpected(expected);
    if (!check.ok) throw new Error(`${p[1]}: ${check.errors.join("; ")}`);
    const r = T.checkTrajectory(expected, T.toolCallsFromRun(root, p[0]));
    if (!r.pass) process.exitCode = 1;
    return { run: p[0], expected: p[1], ...r };
  }
  if (p.length === 2 && op === "steps") {
    const n = Number(p[1]);
    const step = Number.isSafeInteger(n) ? readHarnessStep(root, p[0], n) : null;
    if (!step) throw new Error(`No stored step ${p[1]} for run ${p[0]}`);
    return step;
  }
  throw new Error(`Run ${CMD} --help for supported commands`);
}

/**
 * `harness <subcommand> …` with only the core: prints the result as JSON. Like every handler,
 * it takes argv with the command at index 0. `root` is the workspace: by default the git
 * checkout that holds the current directory (as forge's own handler uses), else the current
 * directory itself. forge's dispatcher calls harnessCoreCommand, not this: this is the whole
 * command line of a package that ships only the core, so a refusal or a failure is one line on
 * stderr that starts with the command as it is typed, and exit status 1.
 * @param {string[]} argv
 * @param {string} [root]
 */
export async function handleHarnessCore(argv, root = sourceWorkspaceRoot(process.cwd())) {
  const op = argv[1] ?? "status";
  try {
    if (op.startsWith("-"))
      throw new Error(`unknown flag ${op}: a subcommand comes first (run \`${CMD} --help\`)`);
    const out = await harnessCoreCommand(root, op, argv.slice(2));
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    console.error(`${CMD}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

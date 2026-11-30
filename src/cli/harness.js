import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { harnessAdvisorConfig } from "../harness_advisor.js";
import {
  connectHarnessHosts,
  harnessModelProfiles,
  harnessPolicyEffort,
  initHarness,
  loadHarnessConfig,
  localVerifier,
  setHarnessNativeMode,
  trustHarness,
} from "../harness_config.js";
import { readHarnessConfigData } from "../harness_config_data.js";
import { checkHarnessDrift } from "../harness_drift.js";
import { normalizeHarnessRequest } from "../harness_gateway.js";
import {
  detectHarnessHosts,
  GENERIC_HOST,
  genericHarnessServer,
  parseHarnessHosts,
} from "../harness_hosts.js";
import { approvalStore } from "../harness_policy.js";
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
import { sourceWorkspaceRoot } from "../sources.js";

async function setupHosts(root, chosen, additive = false) {
  const selected = chosen.filter((id) => id !== GENERIC_HOST);
  if (!selected.length) return [];
  const { init } = await import("../init.js");
  const { HOOK_HOSTS, applyHooks } = await import("../emit/hooks.js");
  const { HOSTS } = await import("../hosts.js");
  const { KNOWN_TOOLS, parseTools, readForgeConfig, writeForgeConfig } = await import(
    "../repo_config.js"
  );
  const prior = readForgeConfig(root);
  if (prior.corrupt) throw new Error("Invalid project host configuration");
  const previous = additive && prior.tools ? (parseTools(prior.tools).tools ?? KNOWN_TOOLS) : [];
  const tools = [...new Set([...selected, ...previous])];
  const result = init({ targetRoot: root, tools, noSettings: true, warm: false });
  if (result.aborted) throw new Error("Host setup failed");
  const ids = HOOK_HOSTS.filter((id) => selected.includes(HOSTS[id].tool));
  const installed = additive && Array.isArray(prior.hooks?.hosts) ? prior.hooks.hosts : [];
  const saved = writeForgeConfig(root, (cfg) => ({
    ...cfg,
    hooks: { ...cfg.hooks, project: true, hosts: [...new Set([...installed, ...ids])] },
  }));
  if (!saved.ok) throw new Error("Could not record project hooks");
  // Re-emit the way `forge sync` does: a repository that recorded a bootstrap keeps it, so a
  // session start on a fresh machine still installs the CLI instead of exiting quietly.
  const bootstrap = saved.config.hooks?.bootstrap === true;
  return ids.map((id) => applyHooks(root, id, { enable: true, bootstrap })).filter(Boolean);
}

async function command(root, op, args) {
  if (op === "controls" || op === "pause" || op === "resume" || op === "sample") {
    const C = await import("../harness_controls.js");
    const flag = (name) => {
      const i = args.indexOf(name);
      return i >= 0 ? args[i + 1] : undefined;
    };
    if (op === "pause")
      return C.pauseHarness(root, { reason: flag("--reason") ?? "", by: flag("--by") ?? "" });
    if (op === "resume") return C.resumeHarness(root, { rehearsal: args.includes("--rehearsal") });
    if (op === "sample") {
      const rate = flag("--rate") === undefined ? 5 : Number(flag("--rate"));
      const days = flag("--days") === undefined ? 7 : Number(flag("--days"));
      return C.sampleRuns(C.recordedRuns(root), { rate, days, seed: flag("--seed") });
    }
    let policy = null;
    try {
      policy = loadHarnessConfig(root, { trusted: false })?.policy ?? null;
    } catch {
      policy = null;
    }
    const r = C.controlsReport(root, { policy });
    if (r.summary.gaps) process.exitCode = 1;
    return r;
  }
  if (op === "map") {
    if (args.length) throw new Error("Use forge harness map");
    return (await import("../harness_map.js")).harnessMap(root);
  }
  if (op === "verifier") {
    const [action = "show", file, ...rest] = args;
    if (action === "show" && !file) return localVerifier(root);
    if (action === "clear" && !file) return localVerifier(root, null);
    if (action === "set" && file && !rest.length)
      return localVerifier(root, readHarnessConfigData(resolve(file)));
    throw new Error("Use verifier show, set <container.json> or clear");
  }
  if (op === "supervise") {
    // The operator's switch for native supervision: on sends host tools through the
    // harness, off returns them to the coding client. One step, and only from controls
    // that are already trusted (see setHarnessNativeMode).
    const [state, ...rest] = args;
    if (rest.length || !["on", "off"].includes(state ?? ""))
      throw new Error("Use forge harness supervise on|off");
    const r = setHarnessNativeMode(root, state === "on" ? "supervised" : "parallel");
    return {
      ...r,
      next:
        state === "on"
          ? "Host tools now go through forge_harness_run. Check a route first: forge harness routes"
          : "Host tools are back with the coding client; forge harness run still works from the CLI",
    };
  }
  if (op === "jobs" || op === "council") {
    const { handleHarnessJobs } = await import("../harness_jobs_cli.js");
    const { runProjectHarness } = await import("../harness_runtime.js");
    return handleHarnessJobs(root, op, args, {
      config: loadHarnessConfig(root),
      run: (r, opts) => runProjectHarness(root, r, opts),
    });
  }
  if (op === "memory") {
    const { harnessMemoryCommand } = await import("../harness_memory_cli.js");
    return harnessMemoryCommand(root, args);
  }
  if (op === "extensions") {
    const ext = await import("../harness_extensions.js");
    const [action = "list", name, ...rest] = args;
    if (action === "list" && !name) return ext.listHarnessExtensions(root);
    if (action === "inspect" && name && !rest.length)
      return ext.inspectHarnessExtension(root, name);
    if (action === "pin" && name && rest.length === 2 && rest[0] === "--digest")
      return ext.pinHarnessExtension(root, name, rest[1]);
    if (action === "remove" && name && !rest.length) return ext.removeHarnessExtension(root, name);
    throw new Error(
      "Use extensions list, inspect <dir>, pin <dir> --digest <sha256>, or remove <name>",
    );
  }
  if (op === "skills") {
    const sk = await import("../harness_skills.js");
    const [action = "list", name, ...rest] = args;
    if (action === "list" && !name) return sk.listHarnessSkills(root);
    if (action === "show" && name && !rest.length) return sk.showHarnessSkill(root, name);
    if (action === "approve" && name && rest.length === 2 && rest[0] === "--digest")
      return sk.approveHarnessSkill(root, name, rest[1]);
    if (action === "reject" && name && !rest.length)
      return sk.removeHarnessSkill(root, name, "candidate");
    if (action === "remove" && name && !rest.length)
      return sk.removeHarnessSkill(root, name, "active");
    throw new Error(
      "Use skills list, show <name>, approve <name> --digest <sha256>, reject <name>, or remove <name>",
    );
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
    connect: { hosts: { type: "string" } },
    init: { hosts: { type: "string" }, supervised: { type: "boolean" } },
    drift: { hosts: { type: "string" } },
    run: {
      id: { type: "string" },
      host: { type: "string" },
      profile: { type: "string" },
      priority: { type: "string" },
      accept: { type: "string", multiple: true },
      verifier: { type: "string" },
    },
    resume: { verifier: { type: "string" } },
  };
  const { positionals: p, values } = parseArgs({
    args,
    allowPositionals: true,
    options: schemas[op] ?? {},
  });
  const v = /** @type {Record<string, any>} */ (values);
  if (op === "init" || op === "drift" || op === "connect") {
    if (p.length) throw new Error("Choose hosts with --hosts");
    let hosts = v.hosts === undefined ? undefined : parseHarnessHosts(v.hosts);
    if (!hosts && op === "init" && v.supervised) hosts = detectHarnessHosts(root);
    if (op === "drift") {
      const cfg = loadHarnessConfig(root, { trusted: false });
      const result = checkHarnessDrift(
        root,
        hosts ?? (cfg.policy.hosts.length ? cfg.policy.hosts : undefined),
      );
      if (!result.ok) process.exitCode = 1;
      return result;
    }
    if (op === "connect" && !hosts?.length)
      throw new Error("Choose hosts with forge harness connect --hosts <names>");
    const result =
      op === "connect"
        ? await connectHarnessHosts(root, hosts, (chosen) => setupHosts(root, chosen, true))
        : initHarness(root, { hosts, supervised: v.supervised });
    const wired = "hosts" in result ? result.hosts : result.activated ? hosts : [];
    const hooks =
      "hooks" in result ? result.hooks : wired?.length ? await setupHosts(root, wired) : [];
    return {
      ...result,
      hooks,
      ...(wired?.includes(GENERIC_HOST)
        ? { mcpServers: { "forge-cortex": genericHarnessServer(root) } }
        : {}),
    };
  }
  if (op === "run" || op === "resume") {
    if (!p.length || (op === "resume" && p.length !== 1))
      throw new Error("Supply a task or resume ID");
    const { runProjectHarness } = await import("../harness_runtime.js");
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
      const r = await runProjectHarness(root, request, {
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
        const { tripWires } = await import("../tripwires.js");
        return {
          runs: harnessRunStats(root),
          spend: harnessSpend(root),
          tripwires: tripWires(harnessRunRecords(root)),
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
  throw new Error("Run forge harness --help for supported commands");
}
export async function handleHarness(argv) {
  const root = sourceWorkspaceRoot(process.cwd());
  const out = await command(root, argv[1] ?? "status", argv.slice(2));
  console.log(JSON.stringify(out, null, 2));
}

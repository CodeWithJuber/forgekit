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
import { BRAND, paint } from "./shared.js";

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
  if (op === "revert") {
    // A person undid a run's work: recorded once per run, counted by `harness ux`.
    const { positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: { reason: { type: "string" }, by: { type: "string" } },
    });
    if (positionals.length !== 1)
      throw new Error(`Use ${BRAND.cli} harness revert <runId> --reason "<why>" [--by <name>]`);
    const { recordRevert } = await import("../harness_ux.js");
    return recordRevert(root, { runId: positionals[0], reason: values.reason, by: values.by });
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
    replay: { rerun: { type: "boolean" } },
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
    if (op === "replay" && v.rerun) {
      // Re-run the recorded run against the harness as it stands now, every tool output
      // served from the trace; exit 1 when the outcome differs from the recording.
      const { rerunProjectHarness } = await import("../harness_rerun.js");
      const r = await rerunProjectHarness(root, p[0]);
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
  throw new Error("Run forge harness --help for supported commands");
}
const UX_ROWS = [
  ["acceptanceRate", "acceptance rate"],
  ["denialRate", "denial rate"],
  ["expiryRate", "expiry rate"],
  ["approvalsPerRun", "approvals per run"],
  ["needsInputRate", "needs-input rate"],
  ["interruptionRate", "interruption rate"],
  ["reversionRate", "reversion rate"],
];
const percent = (v) => (v === null ? "—" : `${(v * 100).toFixed(1)}%`);
const duration = (ms) =>
  ms === null
    ? "—"
    : ms < 1000
      ? `${ms} ms`
      : ms < 60000
        ? `${(ms / 1000).toFixed(1)} s`
        : ms < 3600000
          ? `${(ms / 60000).toFixed(1)} min`
          : `${(ms / 3600000).toFixed(1)} h`;

/** `harness ux [--json]`: exit 2 when a declared limit is exceeded, 1 when one is invalid. */
async function harnessUxCommand(root, args) {
  if (args.some((a) => a !== "--json")) throw new Error(`Use ${BRAND.cli} harness ux [--json]`);
  const { harnessUx, planLines, USER_STATES } = await import("../harness_ux.js");
  const r = harnessUx(root);
  process.exitCode = r.tripwire.invalid ? 1 : r.tripwire.tripped ? 2 : 0;
  if (args.includes("--json")) return console.log(JSON.stringify(r, null, 2));
  const out = [
    `\n${BRAND.brand} harness ux — supervised runs as the person delegating meets them\n`,
    `  ${r.runs.total} recorded run(s), ${r.runs.running} still running; ${r.approvals.total} approval(s), ${r.approvals.pending} pending`,
    "\n  end states (each run's last status):",
  ];
  for (const state of USER_STATES) {
    const from = r.statuses
      .filter((s) => s.state === state)
      .map((s) => `${s.status} ${s.runs}`)
      .join(", ");
    out.push(
      `    ${state.padEnd(12)} ${String(r.endStates[state]).padStart(5)}  ${paint(from, "dim")}`,
    );
  }
  if (r.unknownStatuses.length)
    out.push(
      `  ${paint("unknown statuses, counted as failed:", "warn")} ${r.unknownStatuses.map((u) => `${u.status} ${u.runs}`).join(", ")}`,
    );
  out.push(
    `\n  ${"metric".padEnd(19)} ${"value".padEnd(9)} ${"num/den".padEnd(10)} what it counts`,
  );
  for (const [key, label] of UX_ROWS) {
    const m = r.rates[key];
    const value =
      key === "approvalsPerRun" ? (m.value === null ? "—" : m.value.toFixed(2)) : percent(m.value);
    out.push(
      `  ${label.padEnd(19)} ${value.padEnd(9)} ${`${m.num}/${m.den}`.padEnd(10)} ${m.counts}`,
    );
  }
  for (const [label, v, counts] of [
    ["dwell median", r.dwell.medianMs, r.dwell.counts],
    ["dwell p90", r.dwell.p90Ms, "nine in ten of those decisions came this fast or faster"],
  ])
    out.push(
      `  ${label.padEnd(19)} ${duration(v).padEnd(9)} ${`n=${r.dwell.n}`.padEnd(10)} ${counts}`,
    );
  out.push("\n  plans (plan review gate):", ...planLines(r.plans));
  if (r.reverts.ofOtherRuns)
    out.push(
      paint(
        `  ${r.reverts.ofOtherRuns} reverted run(s) had not ended done; not in the rate`,
        "dim",
      ),
    );
  const t = r.tripwire;
  if (t.declared) {
    out.push(
      `\n  tripwire (.forge/controls.json ux; a limit needs ${t.minSamples} samples before it can trip):`,
    );
    for (const l of t.limits) {
      const state =
        l.state === "exceeded" || l.state === "invalid"
          ? paint(l.state, "err")
          : l.state === "ok"
            ? paint(l.state, "ok")
            : paint(l.state, "warn");
      const seen =
        l.state === "invalid"
          ? `ux.${l.key} = ${JSON.stringify(l.limit)}`
          : `ux.${l.key} ${l.limit}: ${l.metric} ${percent(l.value)} (${l.num}/${l.den})`;
      out.push(`    ${state}  ${seen}`);
      if (l.fix) out.push(`      fix: ${l.fix}`);
    }
  } else {
    out.push(
      `\n  no ux limits in .forge/controls.json, so nothing can trip. ${r.proposals.label}:`,
    );
    for (const p of r.proposals.items)
      out.push(`    · ${p.metric}: ${p.proposal}. Here: ${p.here}`);
    out.push(paint(`    source: ${r.proposals.source}`, "dim"));
  }
  out.push(`\n  ${paint("not verified by this report", "dim")}:`);
  for (const l of r.notVerified) out.push(paint(`    · ${l}`, "dim"));
  console.log(out.join("\n"));
}

export async function handleHarness(argv) {
  const root = sourceWorkspaceRoot(process.cwd());
  if (argv[1] === "ux") return harnessUxCommand(root, argv.slice(2));
  if (argv[1] === "plan")
    return (await import("./harness_plan.js")).handleHarnessPlan(root, argv.slice(2));
  const out = await command(root, argv[1] ?? "status", argv.slice(2));
  console.log(JSON.stringify(out, null, 2));
}

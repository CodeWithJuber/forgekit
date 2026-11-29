// forge harness controls, pause/resume and sample — the eight human-in-the-loop controls for
// agents, matched to risk tiers. Approval gates and audit replay already live in the harness
// (approvals, replay, audit); this adds dual control (in the approval store), a kill switch
// that supervised runs obey, a reproducible sample for review, and one report of all eight
// against the tiers in .forge/controls.json, naming each gap.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { approvalStore } from "./harness_policy.js";
import { privateWorkspaceFile } from "./workspace_preference.js";

const DAY = 86400000;
export const CONTROLS = [
  "approval gate",
  "confidence routing",
  "sampled review",
  "exception queue",
  "escalation path",
  "dual control",
  "audit replay",
  "kill switch",
];

// ── Kill switch ─────────────────────────────────────────────────────────────

const pauseFile = (root) => privateWorkspaceFile(root, "harness-pause");

/** The pause record, or null when supervised runs may proceed. */
export function harnessPaused(root) {
  // Fail closed: a pause file that cannot be read or parsed, or a state folder that cannot be
  // resolved, counts as paused. A kill switch that fails open is not a kill switch.
  let f;
  try {
    f = pauseFile(root);
  } catch (err) {
    return {
      paused: true,
      reason: `pause state unreadable (${String(err?.message ?? err).slice(0, 120)})`,
      at: "",
    };
  }
  if (!existsSync(f)) return null;
  try {
    const rec = JSON.parse(readFileSync(f, "utf8"));
    return rec && typeof rec === "object"
      ? rec
      : { paused: true, reason: "pause file unreadable", at: "" };
  } catch {
    return { paused: true, reason: "pause file unreadable", at: "" };
  }
}

/** Pause every supervised run in this workspace; they stop at their next step, resumable. */
export function pauseHarness(root, { by = "", reason = "", now = Date.now() } = {}) {
  const f = pauseFile(root);
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  const rec = {
    paused: true,
    by: String(by).slice(0, 80),
    reason: String(reason).slice(0, 300),
    at: new Date(now).toISOString(),
  };
  // Write then rename, so a reader never sees half a file.
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
  renameSync(tmp, f);
  return rec;
}

/** Lift the pause. `rehearsal` records the switch as tested (a pause and resume on purpose). */
export function resumeHarness(root, { rehearsal = false, now = Date.now() } = {}) {
  const was = harnessPaused(root);
  rmSync(pauseFile(root), { force: true });
  if (rehearsal && was) {
    const f = privateWorkspaceFile(root, "harness-rehearsal");
    mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
    writeFileSync(f, JSON.stringify({ at: new Date(now).toISOString() }), { mode: 0o600 });
  }
  return { resumed: Boolean(was), was };
}

function lastRehearsal(root, cfg) {
  try {
    const f = privateWorkspaceFile(root, "harness-rehearsal");
    if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8")).at;
  } catch {
    // fall through to the config's date
  }
  return cfg?.killSwitch?.lastRehearsal ?? null;
}

// ── Recorded runs and sampling ──────────────────────────────────────────────

/** Recorded supervised runs: id, status, updatedAt. */
export function recordedRuns(root) {
  let dir;
  try {
    dir = privateWorkspaceFile(root, "harness-runs").replace(/\.json$/, "");
  } catch {
    return [];
  }
  if (!existsSync(dir)) return [];
  const out = [];
  for (const d of readdirSync(dir)) {
    try {
      const r = JSON.parse(readFileSync(join(dir, d, "record.json"), "utf8"));
      out.push({
        id: String(r.id ?? d),
        status: String(r.status ?? "unknown"),
        updatedAt: String(r.updatedAt ?? ""),
      });
    } catch {
      // a run still being written is skipped
    }
  }
  return out;
}

/** A small seeded generator, so the same seed draws the same sample. */
function rng(seed) {
  let a = createHash("sha256").update(String(seed)).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A reproducible random sample of recent runs for human review: `rate` percent (at least one
 * when there is any run), drawn with `seed` (default: the date, so one day's draw is stable).
 * @param {{id: string, status: string, updatedAt: string}[]} runs
 * @param {{rate?: number, days?: number, seed?: string, now?: number}} [o]
 */
export function sampleRuns(runs, { rate = 5, days = 7, seed, now = Date.now() } = {}) {
  if (!(rate > 0 && rate <= 100)) throw new Error("--rate is a percentage above 0 and up to 100");
  const recent = runs
    .filter((r) => now - Date.parse(r.updatedAt) <= days * DAY)
    .sort((a, b) => a.id.localeCompare(b.id));
  const n = recent.length ? Math.max(1, Math.round((recent.length * rate) / 100)) : 0;
  const draw = rng(seed ?? new Date(now).toISOString().slice(0, 10));
  const pool = [...recent];
  const picked = [];
  while (picked.length < n && pool.length)
    picked.push(pool.splice(Math.floor(draw() * pool.length), 1)[0]);
  return {
    from: recent.length,
    rate,
    seed: seed ?? new Date(now).toISOString().slice(0, 10),
    runs: picked,
  };
}

// ── The report ──────────────────────────────────────────────────────────────

const ageDays = (iso, now) =>
  iso && !Number.isNaN(Date.parse(iso)) ? (now - Date.parse(iso)) / DAY : Infinity;

/**
 * All eight controls for this workspace against the tiers in .forge/controls.json.
 * @param {string} root
 * @param {{now?: number, policy?: any, config?: any}} [o]
 */
export function controlsReport(root, o = {}) {
  const now = o.now ?? Date.now();
  let cfg = o.config;
  const cfgFile = join(root, ".forge", "controls.json");
  if (cfg === undefined) {
    try {
      cfg = existsSync(cfgFile) ? JSON.parse(readFileSync(cfgFile, "utf8")) : null;
    } catch {
      throw new Error(".forge/controls.json is not valid JSON");
    }
  }
  const policy = o.policy ?? null;
  const profiles = Object.values(policy?.profiles ?? {});
  const runs = recordedRuns(root);
  let pending = [];
  try {
    pending = approvalStore(root, { now: () => now })
      .list()
      .filter((a) => a.status === "pending");
  } catch {
    pending = [];
  }
  const rows = [];
  const row = (control, state, evidence, fix = "") =>
    rows.push({ control, state, evidence, ...(state === "gap" ? { fix } : {}) });

  const approvalRules = profiles.some((p) => Object.values(p?.tools ?? {}).includes("approval"));
  row(
    "approval gate",
    policy ? (approvalRules ? "ok" : "gap") : "gap",
    policy
      ? approvalRules
        ? "harness policy asks a person before exact risky calls"
        : "no profile requires approval"
      : "no harness policy (harness/)",
    'forge harness init --supervised; mark risky tools "approval" in a profile',
  );

  const conf = cfg?.confidence;
  if (!conf?.threshold)
    row(
      "confidence routing",
      "gap",
      "no confidence threshold",
      "set confidence.threshold and route low scores to review",
    );
  else if (ageDays(conf.calibrated, now) > 90)
    row(
      "confidence routing",
      "gap",
      `threshold ${conf.threshold}, not calibrated against real outcomes in 90 days`,
      "compare scores with outcomes and record confidence.calibrated",
    );
  else
    row("confidence routing", "ok", `threshold ${conf.threshold}, calibrated ${conf.calibrated}`);

  const s = cfg?.sampling;
  if (!s?.rate)
    row(
      "sampled review",
      "gap",
      "no sampling rate",
      "set sampling.rate (percent) and review forge harness sample weekly",
    );
  else if (s.rate < 1)
    row(
      "sampled review",
      "gap",
      `rate ${s.rate}% is too small to catch rare, costly errors`,
      "raise the rate, or sample high-value runs separately",
    );
  else if (ageDays(s.lastReview, now) > 14)
    row(
      "sampled review",
      "gap",
      `rate ${s.rate}%, last review ${s.lastReview ?? "never"}`,
      "review this week's sample and record sampling.lastReview",
    );
  else row("sampled review", "ok", `rate ${s.rate}%, last review ${s.lastReview}`);

  const sla = Number(cfg?.exceptions?.slaHours ?? 24);
  const late = pending.filter((a) => now - Number(a.at) > sla * 3600000);
  row(
    "exception queue",
    late.length ? "gap" : "ok",
    `${pending.length} pending approval(s), ${late.length} older than the ${sla} h SLA`,
    "clear or escalate the waiting approvals: forge harness approvals list",
  );

  const ladder = Array.isArray(cfg?.escalation) ? cfg.escalation.filter((t) => t?.owner) : [];
  row(
    "escalation path",
    ladder.length >= 2 ? "ok" : "gap",
    ladder.length
      ? `${ladder.length} tier(s): ${ladder.map((t) => t.owner).join(" → ")}`
      : "no escalation tiers",
    "list escalation tiers with an owner each, and the triggers that hand a case up",
  );

  // Dual control counts only where it can bite: a listed tool must have the "approval" rule
  // in that profile, or its calls never reach an approver. A string instead of a list is
  // treated as a one-item list by the loop, and named here so it can be fixed.
  const dualLists = profiles.map((p) => ({
    p,
    list: typeof p?.dual === "string" ? [p.dual] : p?.dual,
  }));
  const unreachable = dualLists.flatMap(({ p, list }) =>
    Array.isArray(list) ? list.filter((t) => p?.tools?.[t] !== "approval") : [],
  );
  const dual =
    dualLists.some(({ list }) => Array.isArray(list) && list.length) && !unreachable.length;
  const highTier = Object.entries(cfg?.tiers ?? {})
    .filter(([, t]) => (t?.controls ?? []).includes("dual"))
    .map(([k]) => k);
  const highActions = (cfg?.actions ?? []).filter((a) => highTier.includes(a?.tier));
  row(
    "dual control",
    unreachable.length ? "gap" : dual ? "ok" : highActions.length ? "gap" : "info",
    unreachable.length
      ? `dual is set for ${unreachable.join(", ")}, but its rule is not "approval", so no approver ever sees it`
      : dual
        ? "a harness profile names tools that need two approvers (names given with --by are not authenticated)"
        : highActions.length
          ? `${highActions.length} action(s) in a dual-control tier, but no profile requires two approvers`
          : "not used; keep it for the top risk tier only",
    "add dual: [<tool>] to the profile in harness/policy.yaml",
  );

  row(
    "audit replay",
    runs.length ? "ok" : "gap",
    runs.length
      ? `${runs.length} recorded run(s): forge harness replay <id>`
      : "no recorded supervised runs",
    "run agents through forge harness run so every step is recorded",
  );

  const paused = harnessPaused(root);
  const rehearsed = lastRehearsal(root, cfg);
  const limits = cfg?.killSwitch?.limits;
  if (paused)
    row(
      "kill switch",
      "info",
      `paused since ${paused.at}${paused.reason ? `: ${paused.reason}` : ""}`,
    );
  else if (ageDays(rehearsed, now) > 90)
    row(
      "kill switch",
      "gap",
      rehearsed ? `last rehearsed ${rehearsed}` : "never rehearsed: a switch nobody has tested",
      "forge harness pause --reason rehearsal, then forge harness resume --rehearsal",
    );
  else
    row(
      "kill switch",
      limits ? "ok" : "gap",
      `rehearsed ${rehearsed}${limits ? `; limits ${Object.keys(limits).join(", ")} (enforced only by the monitor that runs forge harness pause)` : "; no cost, error or drift limits set"}`,
      "set killSwitch.limits and trip the pause from your monitor (forge sdlc band)",
    );

  // Match the control to the risk tier: every action's tier must have its controls in place.
  const mismatches = [];
  for (const a of cfg?.actions ?? []) {
    const need = cfg?.tiers?.[a?.tier]?.controls ?? [];
    for (const c of need) {
      const name = {
        approval: "approval gate",
        dual: "dual control",
        sampled: "sampled review",
        escalation: "escalation path",
        confidence: "confidence routing",
        exception: "exception queue",
        replay: "audit replay",
        kill: "kill switch",
      }[c];
      const r = rows.find((x) => x.control === name);
      if (r && r.state === "gap") mismatches.push(`${a.name} (${a.tier}) needs ${name}`);
    }
  }
  const gaps = rows.filter((r) => r.state === "gap").length;
  return {
    root,
    config: existsSync(cfgFile) ? ".forge/controls.json" : null,
    controls: rows,
    mismatches,
    summary: { ok: rows.filter((r) => r.state === "ok").length, gaps },
    paused,
  };
}

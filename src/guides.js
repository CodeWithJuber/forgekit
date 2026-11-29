// forge guides — earned guides: every failure can become a rule the next run starts with, and
// the rule set only ratchets forward through a gate (the six-layer harness playbook's
// "feedback: every new failure becomes a guide", made safe by GUARD's Soft-HURT gate —
// src/guard_gate.js). The loop:
//   1. propose  — a failure proposes an edit to the playbook: add a rule (scoped to the tasks
//                 where it applies, `iff <trigger>`), narrow a rule's trigger, or retire one.
//                 Each proposal is a whole candidate playbook. Pinned rules cannot be edited or
//                 retired: rules the buffer shows mastered only ratchet forward.
//   2. judge    — the host runs the gated buffer of tasks under the incumbent and under each
//                 candidate (M ≥ 2) and records each task's pre-execution self-checks (0/1). The
//                 judge ranks candidates by group-relative fitness, and the Soft-HURT gate admits
//                 the winner only when its gain on the buffer outweighs its regressions.
//   3. pin      — after an admitted round, a rule whose checks the buffer obeys everywhere,
//                 with no regression, is pinned.
//   4. render   — the admitted rules become an "Earned guides" section of AGENTS.md (`forge
//                 sync`), each with its trigger, so a scoped fix does not over-trigger.
// Rejected candidates go to a ledger and are never judged again.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { directionalRegret, groupFitness, softHurtGate } from "./guard_gate.js";
import { hasSecret } from "./secrets.js";

const dir = (root) => join(root, ".forge", "guides");
const playbookFile = (root) => join(dir(root), "playbook.json");
const candidatesFile = (root) => join(dir(root), "candidates.json");
const ledgerFile = (root) => join(dir(root), "rejected.jsonl");
const RULE_ID = /^g\d{1,5}$/;

function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}
// The content of a playbook, not its provenance: the same rules under another origin note or
// admission date are the same candidate (and stay on the ledger if they were rejected).
const hashOf = (rules) =>
  createHash("sha256")
    .update(canon(rules.map(({ origin: _o, admittedAt: _a, pinnedAt: _p, ...r }) => r)))
    .digest("hex")
    .slice(0, 16);
function write(file, value) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}
const read = (file, fallback) =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;

/** The incumbent playbook: admitted rules, the round counter and the last round's runs. */
export function readPlaybook(root) {
  return read(playbookFile(root), {
    version: 1,
    round: 0,
    rules: [],
    hash: hashOf([]),
    lastRuns: null,
  });
}
export const readCandidates = (root) => read(candidatesFile(root), []);
function rejected(root) {
  if (!existsSync(ledgerFile(root))) return new Set();
  return new Set(
    readFileSync(ledgerFile(root), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l).hash),
  );
}

function cleanText(text, what, max) {
  if (typeof text !== "string" || !text.trim() || text.length > max)
    throw new Error(`${what} must be 1-${max} characters`);
  if (hasSecret(text)) throw new Error(`${what} looks like it holds a secret`);
  return text.trim().replace(/\s+/g, " ");
}

/**
 * Propose one edit to the incumbent playbook; the result is a whole candidate playbook.
 * @param {string} root
 * @param {{add?: {text: string, trigger?: string, checks?: string[]}, scope?: {id: string,
 *   trigger: string}, retire?: string, origin: string}} edit
 */
export function proposeGuide(root, edit) {
  const pb = readPlaybook(root);
  const origin = cleanText(edit?.origin ?? "", "origin (the failure this answers)", 300);
  const rules = structuredClone(pb.rules);
  const byId = (id) => {
    if (!RULE_ID.test(String(id))) throw new Error(`Invalid rule id ${id}`);
    const r = rules.find((x) => x.id === id);
    if (!r) throw new Error(`No rule ${id}`);
    if (r.pinned)
      throw new Error(
        `Rule ${id} is pinned: the buffer shows it mastered, so it only ratchets forward`,
      );
    return r;
  };
  let kind;
  if (edit.add) {
    const text = cleanText(edit.add.text, "rule text", 400);
    if (rules.some((r) => r.text.toLowerCase() === text.toLowerCase()))
      throw new Error("That rule is already in the playbook");
    const next = Math.max(0, ...rules.map((r) => Number(r.id.slice(1)))) + 1;
    rules.push({
      id: `g${next}`,
      text,
      trigger: edit.add.trigger ? cleanText(edit.add.trigger, "trigger", 160) : null,
      checks: Array.isArray(edit.add.checks)
        ? edit.add.checks.map((c) => cleanText(c, "check id", 80))
        : [],
      pinned: false,
      origin,
    });
    kind = "add";
  } else if (edit.scope) {
    byId(edit.scope.id).trigger = cleanText(edit.scope.trigger, "trigger", 160);
    kind = "scope";
  } else if (edit.retire) {
    byId(edit.retire);
    rules.splice(
      rules.findIndex((r) => r.id === edit.retire),
      1,
    );
    kind = "retire";
  } else throw new Error("Propose add, scope or retire");
  const hash = hashOf(rules);
  if (rejected(root).has(hash))
    throw new Error("This exact playbook was already judged and rejected");
  const candidates = readCandidates(root).filter((c) => c.base === pb.hash);
  if (candidates.some((c) => c.hash === hash)) throw new Error("This candidate is already pending");
  const candidate = {
    id: `c${pb.round + 1}.${candidates.length + 1}`,
    base: pb.hash,
    hash,
    kind,
    origin,
    rules,
  };
  write(candidatesFile(root), [...candidates, candidate]);
  return candidate;
}

/**
 * One GUARD round: rank the pending candidates on the gated buffer and admit the winner only
 * through the Soft-HURT gate. `measurements` holds, per task of the buffer, the self-check
 * results of each rollout under the incumbent and under every candidate:
 *   { incumbent: {task: [{checks: {id: 0|1}, blocking?}]}, candidates: {id: {task: [...]}} }
 * @param {string} root
 * @param {any} measurements
 * @param {Record<string, number>} [opts] GUARD_DEFAULTS overrides
 * @returns {any}
 */
export function judgeGuides(root, measurements, opts = {}) {
  const pb = readPlaybook(root);
  const pending = readCandidates(root).filter((c) => c.base === pb.hash);
  const ids = Object.keys(measurements?.candidates ?? {});
  if (pending.length < 2)
    throw new Error("A round compares at least two pending candidates (propose more)");
  for (const id of ids)
    if (!pending.some((c) => c.id === id)) throw new Error(`Candidate ${id} is not pending`);
  if (ids.length !== pending.length)
    throw new Error("Measure every pending candidate on the same buffer");
  const incumbent = measurements?.incumbent;
  if (!incumbent || !Object.keys(incumbent).length)
    throw new Error("Measure the incumbent on the gated buffer");
  const ranked = groupFitness(measurements.candidates, incumbent, opts);
  const winner = pending.find((c) => c.id === ranked.winner);
  const gate = softHurtGate(measurements.candidates[winner.id], incumbent, opts);
  // Directional regret is measured against the previous round's incumbent runs.
  const regret = directionalRegret(pb.lastRuns, incumbent);
  const round = {
    round: pb.round + 1,
    winner: winner.id,
    kind: winner.kind,
    origin: winner.origin,
    gate,
    ranked: ranked.rows.map(({ id, R, A }) => ({
      id,
      R: Math.round(R * 100) / 100,
      A: Math.round(A * 1000) / 1000,
    })),
  };
  if (!gate.admit) {
    appendFileSync(
      ledgerFile(root),
      `${JSON.stringify({ hash: winner.hash, round: round.round, reasons: gate.reasons, at: new Date().toISOString() })}\n`,
    );
    write(playbookFile(root), { ...pb, round: round.round, lastRound: round });
    write(candidatesFile(root), []);
    return { admitted: false, ...round };
  }
  // Pin: a rule whose checks the admitted playbook obeys everywhere, with no regression.
  const after = directionalRegret(incumbent, measurements.candidates[winner.id]);
  const mastered = new Set(after.mastered.map((r) => r.check));
  // A rule new to the playbook is stamped with this round's time, and so is a new pin, so
  // `forge recap` can count them by month. Rules admitted before the stamp stay undated.
  const at = new Date().toISOString();
  const had = new Set(pb.rules.map((r) => r.id));
  const rules = winner.rules.map((r) => {
    const pinned = r.pinned || (r.checks.length > 0 && r.checks.every((c) => mastered.has(c)));
    return {
      ...r,
      pinned,
      ...(had.has(r.id) ? {} : { admittedAt: at }),
      ...(pinned && !r.pinned ? { pinnedAt: at } : {}),
    };
  });
  const next = {
    version: 1,
    round: round.round,
    rules,
    hash: hashOf(winner.rules),
    lastRuns: measurements.candidates[winner.id],
    lastRound: round,
  };
  write(playbookFile(root), next);
  write(candidatesFile(root), []);
  return {
    admitted: true,
    pinned: rules.filter((r) => r.pinned).map((r) => r.id),
    regret: {
      regressed: regret.regressed.length,
      unsolved: regret.unsolved.length,
      mastered: regret.mastered.length,
    },
    ...round,
  };
}

/** The AGENTS.md section of earned guides (null when none are admitted). */
export function guidesSection(root) {
  const pb = readPlaybook(root);
  if (!pb.rules.length) return null;
  return {
    id: "guides",
    title: "Earned guides",
    rules: pb.rules.map(
      (r) =>
        `${r.trigger ? `When ${r.trigger}: ` : ""}${r.text}${r.pinned ? " (pinned)" : ""} \`[${r.id}]\``,
    ),
  };
}

/** The playbook, its pending candidates and the last round. */
export function guidesStatus(root) {
  const pb = readPlaybook(root);
  return {
    round: pb.round,
    rules: pb.rules.map(({ id, text, trigger, pinned, origin }) => ({
      id,
      text,
      trigger,
      pinned,
      origin,
    })),
    pending: readCandidates(root)
      .filter((c) => c.base === pb.hash)
      .map(({ id, kind, origin }) => ({ id, kind, origin })),
    rejected: rejected(root).size,
    lastRound: pb.lastRound ?? null,
  };
}

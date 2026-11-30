// forge harness plan — the plan review gate from a terminal (spec FR-009, FR-010).
// `check` reviews a Markdown plan file, `status` lists pending reviews and recent decisions,
// `approve` and `reject` record the person's decision. The review and the records live in
// src/plan_review.js and src/plan_gate.js; this file is argument handling and printing.
import { readFileSync, statSync } from "node:fs";
import {
  agentSessionDetected,
  approvalMinutes,
  PLAN_GATE_LIMITS,
  pendingReviews,
  readPlanRecords,
  recordDecision,
} from "../plan_gate.js";
import { PLAN_MAX_BYTES, renderCard, reviewPlan, SHORT_HASH_CHARS } from "../plan_review.js";
import { BRAND, paint } from "./shared.js";

const USAGE = [
  `usage: ${BRAND.cli} harness plan check <file> [--json] [--max-lines N]`,
  `       ${BRAND.cli} harness plan status [--json]`,
  `       ${BRAND.cli} harness plan approve <hash> [--notes "..."] [--session <id>]`,
  `       ${BRAND.cli} harness plan reject <hash> [--notes "..."] [--session <id>]`,
].join("\n");

/** How many recent decisions `status` lists. */
const RECENT_MAX = 10;

/** Print a usage error and set exit 1. */
function fail(msg) {
  console.error(`  ${BRAND.cli} harness plan: ${msg}`);
  console.error(paint(USAGE, "dim"));
  process.exitCode = 1;
}

/** Print a runtime refusal (not a usage mistake) and set exit 1. */
function refuse(msg) {
  console.error(`  ${BRAND.cli} harness plan: ${msg}`);
  process.exitCode = 1;
}

/**
 * Split argv into positionals and the flags this command knows. `valued` flags take the next
 * argument. Returns an error string for an unknown flag or a flag without its value.
 * @param {string[]} args @param {string[]} valued @param {string[]} boolean
 */
function parseArgs(args, valued, boolean) {
  /** @type {string[]} */ const positional = [];
  /** @type {Record<string, string|true>} */ const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valued.includes(a)) {
      if (i + 1 >= args.length) return { error: `${a} needs a value` };
      flags[a] = args[++i];
    } else if (boolean.includes(a)) flags[a] = true;
    else if (a.startsWith("--")) return { error: `unknown option ${a}` };
    else positional.push(a);
  }
  return { positional, flags };
}

const short = (hash) => String(hash).slice(0, SHORT_HASH_CHARS);
const sessionShort = (id) => String(id).slice(0, 8);

/** "5 s", "12 min", "3.5 h", "2 d". */
function age(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = ms / 1000;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${(s / 3600).toFixed(1)} h`;
  return `${Math.round(s / 86400)} d`;
}

function check(args) {
  const parsed = parseArgs(args, ["--max-lines"], ["--json"]);
  if (parsed.error) return fail(parsed.error);
  const { positional, flags } = parsed;
  if (positional.length !== 1) return fail("name one plan file to check");
  let maxLines;
  if (flags["--max-lines"] !== undefined) {
    maxLines = Number(flags["--max-lines"]);
    if (!Number.isInteger(maxLines) || maxLines < 1) return fail("--max-lines is a whole number");
  }
  const file = positional[0];
  let text;
  try {
    const st = statSync(file);
    if (st.isDirectory()) return refuse(`${file} is a directory, not a plan file`);
    if (!st.isFile()) return refuse(`${file} is not a regular file`);
    if (st.size > PLAN_MAX_BYTES)
      return refuse(
        `${file} is too large (${st.size} bytes; the limit is ${PLAN_MAX_BYTES / 1024} KB)`,
      );
    text = readFileSync(file, "utf8");
  } catch (err) {
    return refuse(`cannot read ${file}: ${/** @type {Error} */ (err).message}`);
  }
  const review = reviewPlan(text);
  process.exitCode = review.needsApproval ? 2 : 0;
  if (flags["--json"]) return console.log(JSON.stringify(review, null, 2));
  console.log(renderCard(review, maxLines ? { maxLines } : {}));
  return undefined;
}

function status(root, args) {
  const parsed = parseArgs(args, [], ["--json"]);
  if (parsed.error || parsed.positional.length) return fail(parsed.error ?? "status takes no name");
  const now = Date.now();
  const records = readPlanRecords(root);
  const pending = pendingReviews(records, now, approvalMinutes(process.env)).map((r) => ({
    hash: r.hash,
    short: short(r.hash),
    session: r.session,
    at: r.at,
    ageMs: r.ageMs,
    risky: r.risky,
    steps: r.steps,
  }));
  const recent = records
    .filter((r) => r.kind === "approval" || r.kind === "rejection")
    .slice(-RECENT_MAX)
    .reverse()
    .map((r) => ({
      decision: r.kind === "approval" ? "approve" : "reject",
      hash: r.hash,
      short: short(r.hash),
      session: r.session,
      by: r.by,
      at: r.at,
      ageMs: now - Date.parse(r.at),
    }));
  const limits = [...PLAN_GATE_LIMITS];
  if (parsed.flags["--json"])
    return console.log(JSON.stringify({ pending, recent, limits }, null, 2));
  if (!pending.length && !recent.length) console.log("  no plan reviews");
  if (pending.length) {
    console.log(`\n  pending (${pending.length}):`);
    for (const p of pending)
      console.log(
        `    ${p.short}  waiting ${age(p.ageMs)}  ${p.risky} risky of ${p.steps} steps  session ${sessionShort(p.session)}`,
      );
  }
  if (recent.length) {
    console.log("\n  recent decisions:");
    for (const d of recent)
      console.log(
        `    ${d.short}  ${d.decision.padEnd(7)} by ${d.by}  ${age(d.ageMs)} ago  session ${sessionShort(d.session)}`,
      );
  }
  console.log(`\n  ${paint("not checked by this gate:", "dim")}`);
  for (const l of limits) console.log(paint(`    · ${l}`, "dim"));
  return undefined;
}

function decide(root, verb, args) {
  const parsed = parseArgs(args, ["--notes", "--session"], []);
  if (parsed.error) return fail(parsed.error);
  const { positional, flags } = parsed;
  if (positional.length !== 1) return fail(`${verb} needs the plan's short hash from \`status\``);
  if (agentSessionDetected(process.env))
    return refuse(
      `${verb} is refused inside an agent session: the agent never approves its own plan. Fix: reply \`approve\` in the chat instead.`,
    );
  const hash = positional[0];
  const session = flags["--session"] === undefined ? undefined : String(flags["--session"]);
  try {
    const rec = recordDecision(root, {
      session,
      hash,
      decision: verb,
      notes: flags["--notes"] === undefined ? "" : String(flags["--notes"]),
      by: "cli",
    });
    console.log(
      `  ${verb === "approve" ? "approved" : "rejected"} ${short(rec.hash)} (session ${sessionShort(rec.session)})`,
    );
  } catch (err) {
    const msg = /** @type {Error} */ (err).message;
    refuse(msg);
    if (/plans match/.test(msg)) {
      const want = hash.trim().toLowerCase();
      for (const p of pendingReviews(
        readPlanRecords(root),
        Date.now(),
        approvalMinutes(process.env),
      ))
        if (p.hash.startsWith(want) && (session === undefined || p.session === session))
          console.error(`    ${short(p.hash)}  session ${p.session}`);
      console.error("  name one with --session <id>");
    }
  }
  return undefined;
}

/**
 * @param {string} root the workspace root
 * @param {string[]} argv what follows `harness plan`
 */
export async function handleHarnessPlan(root, argv) {
  const [sub = "", ...rest] = argv;
  if (sub === "check") return check(rest);
  if (sub === "status") return status(root, rest);
  if (sub === "approve" || sub === "reject") return decide(root, sub, rest);
  return fail(sub ? `unknown command "${sub}"` : "name a command");
}

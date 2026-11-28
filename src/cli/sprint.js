// forge CLI — `forge sprint`: the three-agent app harness gate (src/sprint_harness.js). The
// agents (app-planner, app-generator, app-evaluator) run in the host; this prints what to do
// next and refuses any hand-off that breaks the contract, the thresholds or the budget.
import { readFileSync } from "node:fs";
import { BRAND, heading, paint } from "./shared.js";

const out = (x) => console.log(JSON.stringify(x, null, 2));

/** Estimated spend since the run started, from this project's Claude Code logs (or null). */
async function spendSince(root, startedAt) {
  try {
    const { estimateSpendFromLogs } = await import("../cost_report.js");
    const r = estimateSpendFromLogs({ root, since: Date.parse(startedAt), project: root });
    return r ? r.totalCost : null;
  } catch {
    return null;
  }
}

const num = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} needs a number`);
  return n;
};
const list = (problems) => problems.map((p) => `  - ${p}`).join("\n");

export async function handleSprint(argv) {
  const { checkArgs } = await import("./args.js");
  const h = await import("../sprint_harness.js");
  const root = process.cwd();
  const parsed = checkArgs("sprint", argv);
  const values = parsed?.values ?? {};
  const sub = parsed?.sub ?? "next";
  const pos = parsed?.positionals ?? [];
  const args = pos.slice(pos[0] === sub ? 1 : 0);
  const json = values.json === true;
  const fail = () => {
    process.exitCode = 1;
  };
  const show = (r, text) => (json ? out(r) : console.log(text));

  if (sub === "init") {
    const state = h.initSprintHarness(root, {
      app: args.join(" "),
      stack: String(values.stack ?? ""),
      bar: num(values.bar, "bar") ?? 7,
      budgetUsd: num(values["budget-usd"], "budget-usd"),
      budgetHours: num(values["budget-hours"], "budget-hours"),
      maxAttempts: num(values["max-attempts"], "max-attempts") ?? 5,
    });
    return show(
      state,
      `${paint("✓", "ok")} app harness started in .forge/app — next: app-planner writes spec.md, then \`${BRAND.cli} sprint spec\``,
    );
  }
  if (sub === "spec") {
    const r = h.acceptSpec(root);
    if (!r.ok) fail();
    return show(
      r,
      r.ok
        ? `${paint("✓", "ok")} spec accepted: ${r.features} features in ${r.sprints} sprints`
        : `${paint("✗", "err")} spec refused:\n${list(r.problems)}`,
    );
  }
  if (sub === "contract" || sub === "built") {
    const n = args[0];
    if (!n) throw new Error(`Name the sprint: ${BRAND.cli} sprint ${sub} <n>`);
    if (sub === "built") {
      const r = h.handOff(root, n);
      return show(
        r,
        `${paint("✓", "ok")} sprint ${n} handed to QA at ${r.commit.slice(0, 12)} — next: app-evaluator grades it`,
      );
    }
    const r = h.checkContract(root, n);
    if (!r.ok) fail();
    const text = !r.ok
      ? `${paint("✗", "err")} contract refused:\n${list(r.problems)}`
      : r.agreed
        ? `${paint("✓", "ok")} sprint ${n} contract v${r.version} agreed and locked (${r.criteria} criteria, ${r.hash.slice(0, 16)})`
        : `contract v${r.version} waiting for: ${r.waiting.join(", ")}`;
    return show(r, text);
  }
  if (sub === "grade") {
    const [n, file] = args;
    if (!n || !file) throw new Error(`Usage: ${BRAND.cli} sprint grade <n> <report.json>`);
    const r = h.gradeSprint(root, n, JSON.parse(readFileSync(file, "utf8")));
    if (!r.recorded || !r.pass) fail();
    const text = !r.recorded
      ? `${paint("✗", "err")} grade refused:\n${list(r.problems)}`
      : `${r.pass ? paint("PASS", "ok") : paint("FAIL", "err")} sprint ${n}, attempt ${r.attempt}: ${Object.entries(
          r.scores,
        )
          .map(([k, v]) => `${k} ${v}`)
          .join(", ")}${r.pass ? "" : ` — feedback: ${r.feedback}`}`;
    return show(r, text);
  }
  const state = h.readSprintState(root);
  const spendUsd = state ? await spendSince(root, state.startedAt) : null;
  if (sub === "status") {
    const r = h.sprintStatus(root, { spendUsd });
    if (json) return out(r);
    heading(`${BRAND.brand} sprint — ${r.app}\n`);
    const u = r.usage;
    console.log(
      `  bar ${r.bar}/10 · ${u.hours} h${u.budget.hours ? ` of ${u.budget.hours} h` : ""} · spend ${u.spendUsd == null ? "unknown" : `~$${u.spendUsd}`}${u.budget.usd ? ` of $${u.budget.usd}` : ""}`,
    );
    for (const s of r.sprints)
      console.log(
        `  sprint ${s.sprint}: ${s.status}${s.attempts ? ` (${s.attempts} grade${s.attempts > 1 ? "s" : ""})` : ""} — ${s.features.join(", ")}`,
      );
    console.log(
      `\n  next: ${r.next.action}${r.next.sprint ? ` ${r.next.sprint}` : ""} — ${r.next.detail}`,
    );
    return;
  }
  const r = h.nextStep(root, { spendUsd });
  return show(r, `${r.action}${r.sprint ? ` ${r.sprint}` : ""} — ${r.detail}`);
}

// forge CLI — `forge guides`: earned guides with GUARD's gate (src/guides.js,
// src/guard_gate.js). A failure proposes a scoped rule; a round admits the best candidate only
// when its gain on the gated buffer outweighs its regressions; mastered rules are pinned; the
// admitted rules reach AGENTS.md on the next `forge sync`.
import { readFileSync } from "node:fs";
import { BRAND, heading, paint } from "./shared.js";

const out = (x) => console.log(JSON.stringify(x, null, 2));

export async function handleGuides(argv) {
  const { checkArgs } = await import("./args.js");
  const g = await import("../guides.js");
  const root = process.cwd();
  const parsed = checkArgs("guides", argv);
  const v = parsed?.values ?? {};
  const sub = parsed?.sub ?? "status";
  const pos = parsed?.positionals ?? [];
  const args = pos.slice(pos[0] === sub ? 1 : 0);
  const json = v.json === true;

  if (sub === "propose") {
    const origin = String(v.origin ?? "");
    /** @type {any} */
    const edit = v.add
      ? {
          add: {
            text: String(v.add),
            trigger: v.trigger,
            checks: v.checks
              ? String(v.checks)
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          },
          origin,
        }
      : v.scope
        ? { scope: { id: String(v.scope), trigger: String(v.trigger ?? "") }, origin }
        : v.retire
          ? { retire: String(v.retire), origin }
          : null;
    if (!edit)
      throw new Error(
        `Use ${BRAND.cli} guides propose --add "<rule>" | --scope <id> --trigger "<when>" | --retire <id>, with --origin "<the failure>"`,
      );
    const c = g.proposeGuide(root, edit);
    return json
      ? out(c)
      : console.log(
          `${paint("✓", "ok")} candidate ${c.id} (${c.kind}) pending — measure it with the incumbent, then \`${BRAND.cli} guides judge <measurements.json>\``,
        );
  }
  if (sub === "judge") {
    if (!args[0]) throw new Error(`Usage: ${BRAND.cli} guides judge <measurements.json>`);
    const r = g.judgeGuides(root, JSON.parse(readFileSync(args[0], "utf8")));
    if (!r.admitted) process.exitCode = 1;
    if (json) return out(r);
    console.log(
      r.admitted
        ? `${paint("ADMITTED", "ok")} ${r.winner} (${r.kind}): gain ${r.gate.gain} > hurt ${r.gate.hurt}${r.pinned.length ? ` · pinned ${r.pinned.join(", ")}` : ""} — run \`${BRAND.cli} sync\``
        : `${paint("REJECTED", "err")} ${r.winner}: ${r.gate.reasons.join("; ")} (ledgered; never judged again)`,
    );
    return;
  }
  const s = g.guidesStatus(root);
  if (json) return out(s);
  heading(`${BRAND.brand} guides — round ${s.round}\n`);
  for (const r of s.rules)
    console.log(
      `  ${r.id}${r.pinned ? " (pinned)" : ""}: ${r.trigger ? `when ${r.trigger}: ` : ""}${r.text}`,
    );
  if (!s.rules.length) console.log("  no earned guides yet");
  if (s.pending.length)
    console.log(`\n  pending: ${s.pending.map((c) => `${c.id} (${c.kind})`).join(", ")}`);
  console.log(`  rejected candidates on the ledger: ${s.rejected}`);
}

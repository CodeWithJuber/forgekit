// forge CLI — `forge skills`: skill packs (src/skill_packs.js). `add` and `update` fetch a
// pinned commit with git and install what the skill-gate passes; `list` and `remove` read
// the lockfile and never touch the network.
import { checkArgs, UsageError } from "./args.js";
import { BRAND, heading, paint, table } from "./shared.js";

const out = (x) => console.log(JSON.stringify(x, null, 2));
const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]).map(String);
const where = (f) => `${f.file}${f.line ? `:${f.line}` : ""}`;

/** What each result status prints as, and its colour. */
const STATUS = {
  installed: ["installed", "accent"],
  unchanged: ["up to date", "dim"],
  blocked: ["BLOCKED", "warn"],
  "needs-acceptance": ["not installed", "warn"],
  invalid: ["invalid", "warn"],
  conflict: ["refused", "warn"],
  skipped: ["skipped", "dim"],
};

/** @param {import("../skill_packs.js").SkillResult} r */
function scanCell(r) {
  const critical = r.findings.filter((f) => f.sev === "critical");
  if (critical.length) return paint(`critical: ${critical.length}`, "warn");
  const high = r.findings.filter((f) => f.sev === "high");
  return high.length ? paint(`high: ${high.length}`, "warn") : paint("no signature", "dim");
}

/** One line per finding and one per refusal, under the table. */
function details(results) {
  for (const r of results) {
    for (const f of r.findings)
      console.log(`  ${r.name}  [${f.sev}] ${f.msg}  ${paint(where(f), "dim")}`);
    if (r.status === "needs-acceptance")
      console.log(
        paint(
          `  ${r.name}: a remote script piped into a shell — read it, then pass --accept-risk ${r.name} to install it`,
          "warn",
        ),
      );
    if (r.status === "blocked")
      console.log(paint(`  ${r.name}: a critical finding blocks the install`, "warn"));
    if (r.reason && r.status !== "installed")
      console.log(`  ${r.name}: ${paint(r.reason, r.status === "skipped" ? "dim" : "warn")}`);
    if (r.diff) {
      const { added, removed, changed } = r.diff;
      const parts = [
        ...changed.map((p) => `~ ${p}`),
        ...added.map((p) => `+ ${p}`),
        ...removed.map((p) => `- ${p}`),
      ];
      if (parts.length) console.log(`  ${r.name} files: ${parts.join("  ")}`);
    }
  }
}

function resultTable(results) {
  const rows = [["skill", "scan", "result", "files"].map((h) => paint(h, "dim"))];
  for (const r of results) {
    const [label, tone] = STATUS[r.status] ?? [r.status, "dim"];
    rows.push([r.name, scanCell(r), paint(label, tone), r.files ? String(r.files) : ""]);
  }
  console.log(table(rows));
}

function printAdd(r) {
  heading(`${BRAND.brand} skills add\n`);
  console.log(`  source ${r.url} (${r.license})`);
  console.log(
    `  pin    ${r.commit}${r.ref === r.commit ? "" : paint(`  (resolved from ${r.ref})`, "dim")}`,
  );
  for (const d of r.dirs)
    console.log(`  into   ${d.dir}  ${paint(`← ${d.hosts.join(", ")}`, "dim")}`);
  console.log(paint(`  hosts from ${r.from}\n`, "dim"));
  resultTable(r.skills);
  console.log();
  details(r.skills);
  const n = r.skills.filter((s) => s.status === "installed").length;
  console.log(`\n  ${n} of ${r.skills.length} installed · lock ${r.lock}`);
  console.log(
    paint(
      "  A scan with no signature is not a safety certification: read what a skill tells the agent to do.",
      "dim",
    ),
  );
}

function printList(r) {
  heading(`${BRAND.brand} skills — installed from packs\n`);
  if (!r.skills.length) {
    console.log(
      `  no skill packs installed (${r.lock} is absent or empty) — \`${BRAND.cli} skills add gemini\` installs Google's Gemini skills`,
    );
    return;
  }
  const rows = [["skill", "source", "commit", "license", "status"].map((h) => paint(h, "dim"))];
  for (const s of r.skills)
    rows.push([
      s.name,
      s.source.repo,
      s.source.commit.slice(0, 12),
      s.license,
      s.status === "ok" ? paint("ok", "accent") : paint(s.status, "warn"),
    ]);
  console.log(table(rows));
  for (const s of r.skills)
    for (const c of s.copies) {
      if (c.status === "ok") continue;
      const what = [
        ...c.modified.map((p) => `modified ${p}`),
        ...c.removed.map((p) => `removed ${p}`),
        ...c.added.map((p) => `added ${p}`),
      ];
      console.log(
        paint(`  ${c.dir}: ${c.status === "missing" ? "missing" : what.join(", ")}`, "warn"),
      );
    }
}

function printUpdate(r) {
  heading(`${BRAND.brand} skills update${r.dryRun ? " (dry run)" : ""}\n`);
  if (!r.packs.length) console.log("  nothing installed to update");
  for (const p of r.packs) {
    console.log(
      `  ${p.source}${p.commit ? `@${p.commit.slice(0, 12)}` : ""}${p.license ? ` (${p.license})` : ""}`,
    );
    resultTable(p.skills);
    details(p.skills);
    if (p.newUpstream?.length)
      console.log(
        paint(
          `  new in the pack, not installed: ${p.newUpstream.join(", ")} (add with --skill)`,
          "dim",
        ),
      );
    console.log();
  }
}

// Statuses that mean "you asked for this and it did not happen" — exit 1. `skipped` (pinned
// with nowhere to move, a dry run, gone upstream) is reported but is not a failure.
const REFUSED = new Set(["blocked", "needs-acceptance", "invalid", "conflict"]);
const failed = (results) => results.some((s) => REFUSED.has(s.status));

/** @param {string[]} argv as the dispatcher passes it (argv[0] is the command) */
export async function handleSkills(argv) {
  let parsed;
  try {
    parsed = checkArgs("skills", argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${BRAND.cli} skills: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  const { values: v = {}, positionals = [], sub = "list" } = parsed ?? {};
  const mod = await import("../skill_packs.js");
  const root = process.cwd();
  const json = v.json === true;
  const args = positionals.slice(positionals[0] === sub ? 1 : 0);
  try {
    if (sub === "help" || (sub === "list" && args.length)) {
      const { printCommandHelp } = await import("../help.js");
      process.exitCode = printCommandHelp("skills");
      if (sub !== "help") process.exitCode = 1;
      return;
    }
    if (sub === "list") {
      const r = mod.listSkills(root);
      json ? out(r) : printList(r);
      if (r.drift) process.exitCode = 1;
      return;
    }
    if (sub === "add") {
      if (args.length !== 1)
        throw new mod.SkillPackError("add takes one source: owner/repo@<commit>, or gemini");
      const r = mod.addSkills(root, args[0], {
        skills: list(v.skill),
        hosts: list(v.host),
        acceptRisk: list(v["accept-risk"]),
        allowHosts: list(v["allow-host"]),
      });
      json ? out(r) : printAdd(r);
      if (failed(r.skills)) process.exitCode = 1;
      return;
    }
    if (sub === "update") {
      if (args.length > 1) throw new mod.SkillPackError("update takes at most one skill or pack");
      const r = mod.updateSkills(root, args[0], {
        to: v.to === undefined ? undefined : String(v.to),
        dryRun: v["dry-run"] === true,
        acceptRisk: list(v["accept-risk"]),
        allowHosts: list(v["allow-host"]),
      });
      json ? out(r) : printUpdate(r);
      if (r.packs.some((p) => failed(p.skills))) process.exitCode = 1;
      return;
    }
    if (sub === "remove") {
      if (args.length !== 1) throw new mod.SkillPackError("remove takes one skill name");
      const r = mod.removeSkill(root, args[0], { force: v.force === true });
      if (json) out(r);
      else
        console.log(
          `removed ${r.name}: ${r.removed.join(", ") || "(no folder left on disk)"} · lock ${r.lock}`,
        );
    }
  } catch (e) {
    if (!(e instanceof mod.SkillPackError)) throw e;
    if (json) out({ error: e.message });
    else console.error(`${BRAND.cli} skills ${sub}: ${e.message}`);
    process.exitCode = 1;
  }
}

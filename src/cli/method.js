// forge CLI — `forge method`: the product-development pipeline's deterministic gates.
// `check value <change>` reads intent/<change>/value.json (the uniqueness/value/pain-point gate)
// and prints FAIL/WEAK/PASS with the RICE score; `check ux <change>` reads
// intent/<change>/agent-ux.json (the agentic-UX gate) and prints FAIL/WEAK/PASS with each
// action's declared vs minimum oversight. Both print what they cannot verify. The gates are pure
// (src/method_value.js, src/method_ux.js); this file supplies the repo-backed resolvers. It never
// calls a model and shares sdlc's intent/<change>/ folder.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { checkUx, OVERSIGHT_ORDER, YOCCO_PROPOSALS } from "../method_ux.js";
import { checkValue } from "../method_value.js";
import { changeDir } from "../sdlc_spec.js";
import { git } from "../util.js";
import { BRAND, paint, table } from "./shared.js";

// The `check value` form stays on its own line, as before; `check ux` is the second form.
const USAGE = [
  `usage: ${BRAND.cli} method check value <change> [--json]`,
  `       ${BRAND.cli} method check ux <change> [--json]`,
].join("\n");

/** Each gate's artifact under intent/<change>/ and the hint printed when it is missing. */
const GATES = {
  value: {
    file: "value.json",
    hint: "add the pain, alternatives, insight, evidence and metric",
  },
  ux: {
    file: "agent-ux.json",
    hint: "add the goal contract, actions, stop, states, handoff and disclosure",
  },
};

/** Print a usage error and set exit 1. */
const fail = (msg) => {
  console.error(`  ${BRAND.cli} method: ${msg}`);
  console.error(paint(USAGE, "dim"));
  process.exitCode = 1;
};

/** An unreadable or missing artifact: exit 1, as JSON when asked. */
const refuse = (msg, json) => {
  process.exitCode = 1;
  if (json) console.log(JSON.stringify({ error: msg }));
  else console.error(`  ${BRAND.cli} method: ${msg}`);
};

/** Resolvers backed by the repo at `root`. A `file:` ref resolves only to a real file inside the
 *  repo — never a directory, an absolute path outside it or a `../` escape. */
function repoResolvers(root) {
  return {
    file: (p) => {
      try {
        const abs = isAbsolute(p) ? p : join(root, p);
        const rel = relative(root, abs);
        return !rel.startsWith("..") && !isAbsolute(rel) && statSync(abs).isFile();
      } catch {
        return false; // a missing path is simply unresolved evidence
      }
    },
    // The shared helper returns "" on any failure, so an unknown object (or no git) is
    // unresolved evidence. `--` keeps an id from being read as a flag.
    git: (oid) => git(root, ["cat-file", "-t", "--", oid]) !== "",
  };
}

/** Resolve the change folder and parse `<file>` in it. Reports the error itself and returns
 *  null when the change, the file or its JSON is missing. */
function loadArtifact(root, change, gate, json) {
  let dir;
  try {
    dir = changeDir(root, change);
  } catch (e) {
    fail(/** @type {Error} */ (e).message);
    return null;
  }
  const file = join(dir, gate.file);
  if (!existsSync(file)) {
    const where = relative(root, dir) || ".";
    refuse(`no ${gate.file} in ${where} — ${gate.hint}`, json);
    return null;
  }
  try {
    return { value: JSON.parse(readFileSync(file, "utf8")) };
  } catch (e) {
    const why = e instanceof SyntaxError ? "is not valid JSON" : "could not be read";
    refuse(`${relative(root, file)} ${why}`, json);
    return null;
  }
}

/** Set the exit code from the verdict (pass 0, weak 2, fail 1); return the painted verdict. */
function verdictOf(r) {
  process.exitCode = r.verdict === "pass" ? 0 : r.verdict === "weak" ? 2 : 1;
  return r.verdict === "pass"
    ? paint("PASS", "ok")
    : r.verdict === "weak"
      ? paint("WEAK", "warn")
      : paint("FAIL", "err");
}

/** The fail/weak lines, or "no deterministic objection". */
function printIssues(r) {
  for (const f of r.fails) console.log(`  ${paint("fail", "err")}  ${f.field}: ${f.message}`);
  for (const w of r.weaknesses) console.log(`  ${paint("weak", "warn")}  ${w.field}: ${w.message}`);
  if (!r.fails.length && !r.weaknesses.length) console.log("  no deterministic objection.");
}

function reportValue(change, r, json) {
  const verdict = verdictOf(r);
  if (json) return console.log(JSON.stringify(r, null, 2));
  console.log(`\n${BRAND.brand} method — value gate for ${change}: ${verdict}\n`);
  printIssues(r);
  const { resolved, inference } = r.evidence;
  console.log(`\n  evidence: ${resolved} checkable, ${inference} unverifiable (inference)`);
  console.log(
    `  RICE: ${r.score.rice ?? "—"}   confidence: ${r.score.confidence} (declared is capped by the evidence, never raised)`,
  );
  const dim = paint("not verified by this gate", "dim");
  console.log(`\n  ${dim} — a PASS is only "no objection", not "good idea":`);
  for (const l of r.notVerified) console.log(paint(`    · ${l}`, "dim"));
  return undefined;
}

/** @param {string} change @param {ReturnType<typeof checkUx>} r @param {boolean} json */
function reportUx(change, r, json) {
  const verdict = verdictOf(r);
  if (json) return console.log(JSON.stringify(r, null, 2));
  console.log(`\n${BRAND.brand} method — agentic-UX gate for ${change}: ${verdict}\n`);
  printIssues(r);
  if (r.actions.length) {
    console.log("\n  oversight per action (declared vs the autonomy-matrix minimum):");
    const rank = (o) => OVERSIGHT_ORDER.indexOf(o);
    const rows = r.actions.map((a) => {
      const below =
        a.declared && a.minimum && rank(a.declared) < rank(a.minimum) ? paint("below", "err") : "";
      return [a.name, a.declared ?? "—", a.minimum ?? "—", below];
    });
    const lines = table([["action", "declared", "minimum", ""], ...rows], { indent: "    " });
    for (const line of lines.split("\n")) console.log(line.trimEnd());
  }
  console.log(
    `\n  ${paint("proposed (Yocco 2026), not validated", "dim")} — set your own thresholds:`,
  );
  for (const p of YOCCO_PROPOSALS) console.log(paint(`    · ${p.metric}: ${p.rule}`, "dim"));
  const dim = paint("not verified by this gate", "dim");
  console.log(`\n  ${dim} — a PASS is only "no objection", not "safe to ship":`);
  for (const l of r.notVerified) console.log(paint(`    · ${l}`, "dim"));
  return undefined;
}

/** @param {string[]} argv */
export async function handleMethod(argv) {
  const kind = argv[2] ?? "";
  if (argv[1] !== "check" || !Object.hasOwn(GATES, kind))
    return fail(`unknown command "${argv.slice(1).join(" ")}"`);
  const change = argv[3];
  const json = argv.includes("--json");
  if (!change || change.startsWith("--")) return fail("name the change (its folder under intent/)");
  const root = process.cwd();
  const loaded = loadArtifact(root, change, GATES[kind], json);
  if (!loaded) return undefined;
  if (kind === "ux") return reportUx(change, checkUx(loaded.value), json);
  return reportValue(change, checkValue(loaded.value, repoResolvers(root)), json);
}

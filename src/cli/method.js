// forge CLI — `forge method`: the product-development pipeline (phase 1: the uniqueness/value/
// pain-point gate). `check value <change>` reads intent/<change>/value.json and prints
// FAIL/WEAK/PASS with the RICE score and what it cannot verify. The gate itself is pure
// (src/method_value.js); this file supplies the repo-backed resolvers. It never calls a model and
// shares sdlc's intent/<change>/ folder.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { checkValue } from "../method_value.js";
import { changeDir } from "../sdlc_spec.js";
import { git } from "../util.js";
import { BRAND, paint } from "./shared.js";

const USAGE = `usage: ${BRAND.cli} method check value <change> [--json]`;

/** Print a usage error and set exit 1. */
const fail = (msg) => {
  console.error(`  ${BRAND.cli} method: ${msg}`);
  console.error(paint(USAGE, "dim"));
  process.exitCode = 1;
};

/** An unreadable or missing value.json: exit 1, as JSON when asked. */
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

/** @param {string[]} argv */
export async function handleMethod(argv) {
  if (argv[1] !== "check" || argv[2] !== "value")
    return fail(`unknown command "${argv.slice(1).join(" ")}"`);
  const change = argv[3];
  const json = argv.includes("--json");
  if (!change || change.startsWith("--")) return fail("name the change (its folder under intent/)");
  const root = process.cwd();
  let dir;
  try {
    dir = changeDir(root, change);
  } catch (e) {
    return fail(/** @type {Error} */ (e).message);
  }
  const file = join(dir, "value.json");
  if (!existsSync(file)) {
    const where = relative(root, dir) || ".";
    return refuse(
      `no value.json in ${where} — add the pain, alternatives, insight, evidence and metric`,
      json,
    );
  }
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const why = e instanceof SyntaxError ? "is not valid JSON" : "could not be read";
    return refuse(`${relative(root, file)} ${why}`, json);
  }
  const r = checkValue(value, repoResolvers(root));
  process.exitCode = r.verdict === "pass" ? 0 : r.verdict === "weak" ? 2 : 1;
  if (json) return console.log(JSON.stringify(r, null, 2));
  const verdict =
    r.verdict === "pass"
      ? paint("PASS", "ok")
      : r.verdict === "weak"
        ? paint("WEAK", "warn")
        : paint("FAIL", "err");
  console.log(`\n${BRAND.brand} method — value gate for ${change}: ${verdict}\n`);
  for (const f of r.fails) console.log(`  ${paint("fail", "err")}  ${f.field}: ${f.message}`);
  for (const w of r.weaknesses) console.log(`  ${paint("weak", "warn")}  ${w.field}: ${w.message}`);
  if (!r.fails.length && !r.weaknesses.length) console.log("  no deterministic objection.");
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

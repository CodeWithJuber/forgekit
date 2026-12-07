// The `atlas` command: build the code graph of the current folder, look names up in it, and print
// the blast radius of a file or symbol from it. The graph is ../atlas.js; this module only reads
// arguments and prints. Imported directly, not through ./shared.js: this module is also published
// on its own as the whole command line of a standalone package, and shared.js reads a variable
// only the full CLI has.
import { BRAND, commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const SUBCOMMANDS = "build | query | has | impact";

/** Graph text (paths and names read from source files) is shown as data, never as terminal
 *  control: control and format characters become `?`. */
const safe = (s) => String(s).replace(/[\p{Cc}\p{Cf}]/gu, "?");

/**
 * The blast-radius report of `impact()` as text: where the target is defined, the files that
 * use it directly, then the ones that reach it through them.
 * @param {any} r an impact() result
 * @param {string} target
 */
function printImpact(r, target, forReview) {
  console.log(`  target: ${safe(target)}  ${r.found ? "✓ found" : "not found"}`);
  if (!r.found) return;
  console.log(`  impacted files: ${r.impactedFiles.length}`);
  const direct = r.directFiles ?? [];
  const home = r.definedIn ?? [];
  const downstream = forReview(
    r.impactedFiles.filter((f) => !direct.includes(f) && !home.includes(f)),
  );
  if (!direct.length || !downstream.length) {
    // One kind of answer: the plain list, code first.
    const files = forReview(r.impactedFiles);
    for (const file of files.slice(0, 20)) console.log(`    - ${safe(file)}`);
    if (files.length > 20) console.log(`    … ${files.length - 20} more`);
  } else {
    // Direct references first: they use the target and are what a review reads. Downstream
    // files only depend on one of them, which is a weaker claim.
    if (home.length) console.log(`  defined in: ${home.map(safe).join(", ")}`);
    console.log(`\n  direct references: ${direct.length} file(s) use the target itself`);
    for (const file of direct.slice(0, 20)) console.log(`    - ${safe(file)}`);
    if (direct.length > 20) console.log(`    … ${direct.length - 20} more`);
    const byHop = Object.entries(r.hops ?? {})
      .filter(([h]) => Number(h) > 1)
      .map(([h, n]) => `hop ${h}: ${n}`)
      .join(" · ");
    console.log(
      `\n  downstream: ${downstream.length} more file(s) reach it through a direct reference${byHop ? ` (${byHop})` : ""}`,
    );
    for (const file of downstream.slice(0, 5)) console.log(`    - ${safe(file)}`);
    if (downstream.length > 5)
      console.log(
        `    … ${downstream.length - 5} more — \`${commandLine("atlas")} impact ${safe(target)} --json\` lists all`,
      );
  }
  // A blast radius is only as good as the graph under it: say when it is not complete.
  if (r.capped)
    console.log(
      paint(
        `  ! graph capped: ${r.skippedFiles} file(s) not indexed — this list may be incomplete`,
        "warn",
      ),
    );
  if (r.ambiguousRefs)
    console.log(
      paint(
        `  ! ${r.ambiguousRefs} reference(s) to this target's name(s) matched more than one definition and were not linked`,
        "warn",
      ),
    );
  if (r.unresolvedImports)
    console.log(
      paint(
        `  · ${r.unresolvedImports} local import(s) in the repo did not resolve to a file`,
        "dim",
      ),
    );
}

/**
 * `atlas [build] | query <term> | has <symbol> | impact <file|symbol> [--json]`, on the current
 * folder. Every subcommand but build reads the index the last build wrote.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export async function handleAtlas(argv) {
  const a = await import("../atlas.js");
  const sub = argv[1] || "build";
  const need = () => {
    const at = a.load();
    if (at) return at;
    console.error(`  no index — run \`${commandLine("atlas")} build\` first`);
    process.exitCode = 1;
    return null;
  };
  if (sub === "build") {
    const at = a.build({ root: process.cwd() });
    console.log(
      `  indexed ${at.symbols.length} symbols in ${at.files} files → ${BRAND.dir}/atlas.json${at.capped ? " (capped)" : ""}`,
    );
  } else if (sub === "query") {
    const at = need();
    if (!at) return;
    // Ranked: exact definitions first, path-only (qname) matches last.
    const hits = a.query(at, argv.slice(2).join(" "));
    console.log(
      hits.length
        ? hits
            .slice(0, 30)
            .map((s) => `  ${s.file}:${s.line}  ${s.kind} ${s.name}`)
            .join("\n") + (hits.length > 30 ? `\n  … ${hits.length - 30} more` : "")
        : "  no match",
    );
  } else if (sub === "has") {
    const at = need();
    if (!at) return;
    const name = argv[2];
    const yes = a.has(at, name);
    console.log(`  ${yes ? "✓ defined" : "✗ not found (possible hallucinated symbol)"}: ${name}`);
    if (!yes) process.exitCode = 1;
  } else if (sub === "impact") {
    const args = argv.slice(2);
    const usage = `usage: ${commandLine("atlas")} impact <file|symbol> [--json]`;
    const unknown = args.find((x) => x.startsWith("--") && x !== "--json");
    const target = args.filter((x) => !x.startsWith("--")).join(" ");
    if (unknown || !target) {
      console.error(
        `${commandLine("atlas")} impact: ${unknown ? `unknown flag ${unknown}` : "needs a file or symbol"}\n${usage}`,
      );
      process.exitCode = 1;
      return;
    }
    const at = need();
    if (!at) return;
    const r = a.impact(at, target);
    if (!r.found) process.exitCode = 1;
    if (args.includes("--json")) return console.log(JSON.stringify(r, null, 2));
    printImpact(r, target, a.forReview);
  } else {
    console.error(`${commandLine("atlas")}: unknown subcommand "${sub}" (${SUBCOMMANDS})`);
    process.exitCode = 1;
  }
}

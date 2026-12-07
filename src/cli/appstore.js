// The `appstore` command: pre-submission checks for the App Store and Google Play, from
// ../appstore.js (rules and their official sources in ../appstore_rules.js). This module reads the
// arguments and prints. Imported directly, not through ./shared.js: this module is also published
// on its own as the whole command line of a standalone package, and shared.js reads a variable
// only the full CLI has.
import { commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const CMD = commandLine("appstore");

const fail = (msg, usage) => {
  console.error(`  ${CMD}: ${msg}`);
  if (usage) console.error(paint(usage, "dim"));
  process.exitCode = 1;
};

const USAGE = `usage: ${CMD} scan [<dir>] [--platform ios|android|all] [--with "<command>"] [--json]  |  ${CMD} rules [--platform ios|android] [--json]`;

/**
 * `appstore scan [<dir>] [--platform ios|android|all] [--with "<command>"] [--json]` and
 * `appstore rules [--platform ios|android] [--json]`. Exit status 1 when a scan finds an error.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export async function handleAppstore(argv) {
  const A = await import("../appstore.js");
  const sub = argv[1];
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (name === "--platform" || name === "--with") {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail(`${name} needs a value`, USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json") opt.json = true;
    else if (x.startsWith("--")) return fail(`unknown flag ${x}`, USAGE);
    else pos.push(x);
  }
  if (opt.platform && !["ios", "android", "all"].includes(opt.platform))
    return fail("--platform is ios, android or all");
  if (sub === "rules") {
    const rules = A.RULES.filter(
      (r) => !opt.platform || opt.platform === "all" || r.platform === opt.platform,
    );
    if (opt.json) return console.log(JSON.stringify(rules, null, 2));
    for (const r of rules)
      console.log(
        `  ${paint(r.level.padEnd(5), r.level === "error" ? "err" : r.level === "warn" ? "warn" : "dim")} ${r.id}  ${r.title}\n        ${paint(`${r.source} (checked ${r.checked})`, "dim")}`,
      );
    return;
  }
  if (sub !== "scan") return fail(sub ? `unknown subcommand ${sub}` : "needs scan or rules", USAGE);
  if (pos.length > 1) return fail("scan takes one folder", USAGE);
  let r;
  try {
    r = A.scan(pos[0] ?? process.cwd(), { platform: opt.platform, with: opt.with });
  } catch (err) {
    return fail(String(err?.message ?? err));
  }
  if (!r.ok) process.exitCode = 1;
  if (opt.json) return console.log(JSON.stringify(r, null, 2));
  const plats = [r.platforms.ios && "iOS", r.platforms.android && "Android"].filter(Boolean);
  console.log(
    `  ${CMD} — ${r.kinds.join(", ") || "no app project found"}; ${plats.join(" + ") || "no store platform"}; ${r.files} file(s)${r.truncated ? " (stopped at the file limit)" : ""}`,
  );
  for (const f of r.findings) {
    const tag =
      f.level === "error"
        ? paint("error", "err")
        : f.level === "warn"
          ? paint("warn ", "warn")
          : paint("info ", "dim");
    console.log(
      `  ${tag} ${f.rule}  ${f.message}${f.file ? paint(`  ${f.file}${f.line ? `:${f.line}` : ""}`, "dim") : ""}`,
    );
    console.log(paint(`        fix: ${f.fix}\n        ${f.source}`, "dim"));
  }
  if (r.external) {
    const ok = r.external.exit === 0;
    console.log(
      `  ${ok ? paint("✓", "ok") : paint("✗", "err")} --with: exit ${r.external.exit ?? r.external.error}`,
    );
    if (r.external.output)
      console.log(
        paint(
          r.external.output
            .split("\n")
            .slice(-40)
            .map((l) => `      ${l}`)
            .join("\n"),
          "dim",
        ),
      );
  }
  console.log(
    `  ${r.summary.error} error(s), ${r.summary.warn} warning(s), ${r.summary.info} note(s). A clean scan is not an approval: review the cited guidelines before you submit.`,
  );
}

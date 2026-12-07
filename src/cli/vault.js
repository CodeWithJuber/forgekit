// The `vault` command: set up, check, search, resurface, digest and diff a folder of markdown notes
// with ../vault.js. This module reads the arguments and prints; the notes never leave the machine.
// Imported directly, not through ./shared.js: this module is also published on its own as the
// whole command line of a standalone package, and shared.js reads a variable only the full CLI has.
import { commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const CMD = commandLine("vault");

const fail = (msg, usage) => {
  console.error(`  ${CMD}: ${msg}`);
  if (usage) console.error(paint(usage, "dim"));
  process.exitCode = 1;
};

const USAGE = `usage: ${CMD} init|check|resurface [<dir>]  |  ${CMD} ask "<question>" [<dir>]  |  ${CMD} digest daily|weekly [<dir>] [--date YYYY-MM-DD] [--write]  |  ${CMD} diff [<dir>] [--snapshot | --since <rev>]  [--json]`;

/**
 * `vault init|check|ask|resurface|digest|diff …`.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export async function handleVault(argv) {
  const V = await import("../vault.js");
  const sub = argv[1];
  /** @type {Record<string, any>} */
  const opt = {};
  const pos = [];
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    if (name === "--topic" || name === "--date" || name === "--since") {
      const v = name !== x ? x.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return fail(`${name} needs a value`, USAGE);
      opt[name.slice(2)] = v;
    } else if (x === "--json" || x === "--write" || x === "--snapshot") opt[x.slice(2)] = true;
    else if (x.startsWith("--")) return fail(`unknown flag ${x}`, USAGE);
    else pos.push(x);
  }
  if (opt.date && !/^\d{4}-\d{2}-\d{2}$/.test(opt.date)) return fail("--date is YYYY-MM-DD");
  const json = (o) => console.log(JSON.stringify(o, null, 2));
  try {
    if (sub === "init") {
      const r = V.init(pos[0] ?? process.cwd());
      if (opt.json) return json(r);
      return console.log(
        r.made.length
          ? `  created ${r.made.join(", ")} in ${r.root}`
          : `  ${r.root} is already set up; nothing changed`,
      );
    }
    if (sub === "check") {
      const r = V.check(pos[0] ?? process.cwd());
      if (!r.ok) process.exitCode = 1;
      if (opt.json) return json(r);
      console.log(
        `  ${CMD} — ${r.notes} note(s): ${r.summary.error} error(s), ${r.summary.warn} warning(s), ${r.summary.info} note(s)`,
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
      }
      return;
    }
    if (sub === "ask") {
      if (!pos[0]) return fail('ask needs a "<question>"', USAGE);
      const r = V.ask(pos[0], pos[1] ?? process.cwd());
      if (opt.json) return json(r);
      if (!r.length)
        return console.log(
          "  Your notes do not cover this. Save what you learn about it, then ask again.",
        );
      for (const hit of r) {
        console.log(`  ${hit.title}  ${paint(hit.file, "dim")}`);
        for (const q of hit.quotes) console.log(paint(`      ${q.line}: ${q.text}`, "dim"));
      }
      return console.log(paint("  Answer only from these lines, and cite the file.", "dim"));
    }
    if (sub === "resurface") {
      const r = V.resurface(pos[0] ?? process.cwd(), { topic: opt.topic });
      if (opt.json) return json(r);
      return console.log(
        r
          ? `  ${r.title} (${r.date})  ${paint(r.file, "dim")}\n  shares: ${r.shared.join(", ")}`
          : "  no older note connects to what you are working on now",
      );
    }
    if (sub === "digest") {
      if (pos[0] !== "daily" && pos[0] !== "weekly")
        return fail("digest is daily or weekly", USAGE);
      const r = V.digest(pos[0], pos[1] ?? process.cwd(), { date: opt.date, write: opt.write });
      if (opt.json) return json(r);
      console.log(
        `  filed: ${r.filed.length ? r.filed.map((f) => f.title).join("; ") : "nothing new"}`,
      );
      console.log(
        `  open promises: ${r.promises.length ? r.promises.map((p) => p.text).join("; ") : "none"}`,
      );
      console.log(
        `  a connection: ${r.connection ? `${r.connection.a} and ${r.connection.b} (${r.connection.shared.join(", ")})` : "none found"}`,
      );
      if (r.recurring)
        console.log(`  kept coming back: ${r.recurring.join(", ") || "nothing yet"}`);
      if (r.file)
        console.log(r.written ? `  wrote ${r.file}` : `  ${r.file} exists; left as it is`);
      return;
    }
    if (sub === "diff") {
      const dir = pos[0] ?? process.cwd();
      if (opt.snapshot) {
        if (opt.since) return fail("--snapshot and --since do not go together", USAGE);
        const r = V.snapshot(dir);
        if (opt.json) return json(r);
        return console.log(
          `  saved ${r.notes} note(s) as they are now; ${CMD} diff shows what changes next`,
        );
      }
      const r = V.diff(dir, { since: opt.since });
      if (opt.json) return json(r);
      console.log(
        `  ${r.changed.length} note(s) changed since ${r.mode === "git" ? r.since : `the snapshot of ${r.since}`}`,
      );
      for (const c of r.changed) {
        console.log(`  ${paint(c.status, c.status === "removed" ? "err" : "ok")} ${c.file}`);
        const body =
          c.words ?? (c.hunks ?? []).map((h) => `@ line ${h.line}\n${h.words}`).join("\n");
        for (const line of String(body).split("\n").slice(0, 40)) console.log(`    ${line}`);
      }
      return;
    }
  } catch (err) {
    return fail(String(err?.message ?? err));
  }
  return fail(
    sub ? `unknown subcommand ${sub}` : "needs init, check, ask, resurface, digest or diff",
    USAGE,
  );
}

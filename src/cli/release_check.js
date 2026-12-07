// The `release-check` command: what a build or publish folder would hand to everyone who
// downloads it, from ../release_check.js. Read-only and offline; findings name paths and counts,
// never a secret. Imported directly, not through ./shared.js: this module is also published on
// its own in a standalone package, and shared.js reads a variable only the full CLI has.
import { commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const CMD = commandLine("release-check");
const USAGE = `usage: ${CMD} <dir> [--json]`;

const fail = (msg) => {
  console.error(`  ${CMD}: ${msg}`);
  console.error(paint(USAGE, "dim"));
  process.exitCode = 1;
};

/**
 * `release-check <dir> [--json]`. Exit status 1 on an error-level finding or bad input.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export async function handleReleaseCheck(argv) {
  const args = argv.slice(1);
  const json = args.includes("--json");
  const unknown = args.find((a) => a.startsWith("--") && a !== "--json");
  if (unknown) return fail(`unknown flag ${unknown}`);
  const pos = args.filter((a) => !a.startsWith("--"));
  if (pos.length !== 1) return fail("needs one folder");
  const { existsSync, statSync } = await import("node:fs");
  if (!existsSync(pos[0]) || !statSync(pos[0]).isDirectory())
    return fail(`${pos[0]} is not a folder`);
  const { releaseCheck } = await import("../release_check.js");
  const r = releaseCheck(pos[0]);
  if (r.counts.error) process.exitCode = 1;
  if (json) return console.log(JSON.stringify(r, null, 2));
  console.log(
    `  ${pos[0]}: ${r.files} file${r.files === 1 ? "" : "s"} checked${r.truncated ? " (stopped at the file limit)" : ""}`,
  );
  for (const f of r.findings)
    console.log(
      `  ${f.level === "error" ? paint("✗", "err") : paint("!", "warn")} ${f.kind}: ${f.path} — ${f.detail}`,
    );
  console.log(
    `  ${r.counts.error} error, ${r.counts.warn} warning${r.findings.length ? "" : ": nothing found"}`,
  );
}

// The `vuln-rank` command: import local SARIF or normalized JSON scanner reports and rank the
// unique findings (../scanner_reports.js). Reads only the files named, calls no network.
// Imported directly, not through ./shared.js: this module is also published on its own in a
// standalone package, and shared.js reads a variable only the full CLI has.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { commandLine } from "../brand.js";
import { readBounded } from "../private_paths.js";
import { rankScannerReports } from "../scanner_reports.js";
import { checkArgs } from "./args.js";

function* readReports(paths) {
  let remaining = 16 * 1024 * 1024;
  for (const [index, path] of paths.entries()) {
    let bytes;
    try {
      const absolute = resolve(path);
      // Canonicalize the parent (e.g. macOS /tmp), keeping the final component no-follow.
      bytes = readBounded(
        join(realpathSync.native(dirname(absolute)), basename(absolute)),
        remaining,
      ).bytes;
    } catch {
      throw new Error(
        `report ${index + 1}: expected a readable regular file, without links, within the combined 16 MiB limit`,
      );
    }
    remaining -= bytes.length;
    let report;
    try {
      report = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      // Some JSON.parse errors quote the input, which may include secrets or control characters.
      throw new Error(`report ${index + 1}: invalid UTF-8 or JSON`);
    }
    yield report;
  }
}

/**
 * `vuln-rank <report> [<report>...] [--json]`. A refused report or a usage error is printed on
 * stderr with exit status 1, as the full CLI prints any error a handler throws, so the command
 * reads the same where nothing catches for it.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 */
export function handleVulnRank(argv) {
  let result;
  let values;
  try {
    const parsed = checkArgs("vuln-rank", argv);
    values = parsed.values;
    if (!parsed.positionals.length)
      throw new Error(`usage: ${commandLine("vuln-rank")} <report> [<report>...] [--json]`);
    result = rankScannerReports(readReports(parsed.positionals));
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exitCode = 1;
    return;
  }
  if (values.json) return console.log(JSON.stringify(result, null, 2));
  const { imported, unique, unscored } = result.counts;
  console.log(`${imported} observations, ${unique} unique findings, ${unscored} without EPSS`);
  for (const finding of result.findings) {
    const source = finding.sources[0];
    const score = finding.epssAvailable
      ? `priority ${finding.priority} (EPSS ${finding.epss})`
      : "unscored (EPSS unavailable)";
    const site = source.uri ?? source.logicalName;
    const line = source.line === null ? "" : `:${source.line}`;
    const location = site ? `  ${site}${line}` : "";
    console.log(
      `${score}  ${finding.verdict}  ${source.tool}  ${source.ruleId}${location}  ${finding.id}`,
    );
  }
}

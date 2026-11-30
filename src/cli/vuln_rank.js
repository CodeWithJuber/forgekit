import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readBounded } from "../private_paths.js";
import { rankScannerReports } from "../scanner_reports.js";
import { checkArgs } from "./args.js";
import { BRAND } from "./shared.js";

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

export function handleVulnRank(argv) {
  const { positionals, values } = checkArgs("vuln-rank", argv);
  if (!positionals.length)
    throw new Error(`usage: ${BRAND.cli} vuln-rank <report> [<report>...] [--json]`);
  const result = rankScannerReports(readReports(positionals));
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

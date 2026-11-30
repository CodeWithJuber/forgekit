// forge discover-audit: what runs around audit(). The extra checks it always adds (internal
// links, page checks, near-duplicate pages), the Chrome UX Report field data it adds on
// request, and the `metrics` subcommand. Kept out of src/cli/labs.js, which sits at its
// file-size ratchet.
import { dupeFindings } from "./discover_dupes.js";
import { linkFindings } from "./discover_links.js";
import { pageFindings } from "./discover_page.js";

/** The environment variable that holds the Chrome UX Report API key. */
export const CRUX_KEY_ENV = "CRUX_API_KEY";

/**
 * The extra checks for audit(site, { extra }). Field data is queried once, before audit()
 * runs, because audit()'s extra checks must return synchronously.
 * @param {{target: string, crux?: boolean, formFactor?: string|null, key?: string, fetch?: Function}} o
 */
export async function discoverExtras({
  target,
  crux = false,
  formFactor = null,
  key = process.env.CRUX_API_KEY,
  fetch,
}) {
  const extra = [
    { name: "links", run: linkFindings },
    { name: "page", run: pageFindings },
    { name: "dupes", run: dupeFindings },
  ];
  if (formFactor && !crux) throw new Error("--form-factor needs --crux");
  if (!crux) return extra;
  // Field data belongs to a public origin, so a folder has none to ask about.
  if (!/^https?:\/\//i.test(target))
    throw new Error("--crux needs a site URL: field data is reported per public origin");
  if (!key)
    throw new Error(
      `--crux needs a Chrome UX Report API key in ${CRUX_KEY_ENV} (a Google Cloud API key with the Chrome UX Report API enabled)`,
    );
  const { cruxFindings } = await import("./discover_crux.js");
  const result = await cruxFindings({
    target: new URL(target).origin,
    formFactor,
    key,
    ...(fetch ? { fetch } : {}),
  });
  extra.push({ name: "crux", run: () => result });
  return extra;
}

/**
 * `discover-audit metrics <export.csv> [--previous <export.csv>] [--json]`: print the
 * comparison. Errors are thrown for the caller to report.
 * @param {string[]} files the positional arguments after `metrics`
 * @param {{previous?: string, json?: boolean}} opt
 * @param {(line: string) => void} [print]
 */
export async function printMetrics(files, opt, print = (line) => console.log(line)) {
  if (files.length !== 1)
    throw new Error("metrics needs one CSV export (and --previous <csv> to compare)");
  const M = await import("./discover_metrics.js");
  const current = M.readExportFile(files[0]);
  const previous = opt.previous ? M.readExportFile(opt.previous) : undefined;
  const report = M.compareExports(current, previous);
  if (opt.json) return print(JSON.stringify(report, null, 2));
  for (const line of M.renderMetrics(report)) print(line);
}

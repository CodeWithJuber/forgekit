// forge data — saved, named views over forgekit's datasets, the local stand-in for Claude Data's
// certified queries. A view is {dataset, group, metric, since}: count the rows, or sum or
// average one field, per value of another, over a recent window. `certify` records who
// approved the view and a hash of its spec; any later change to the spec drops the badge, so a
// certified number always means the query someone approved. Views live in
// .forge/data-views.json, so a team that commits .forge/ shares them. No SQL engine.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATASETS, datasetRows } from "./datasets.js";

export const viewsPath = (root) => join(root, ".forge", "data-views.json");
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const METRIC = /^(count|sum:[\w.-]+|avg:[\w.-]+)$/;
const SINCE = /^(\d+)([dwm])$/;

/** @returns {{views: Record<string, any>}} */
export function loadViews(root) {
  const p = viewsPath(root);
  if (!existsSync(p)) return { views: {} };
  try {
    const data = JSON.parse(readFileSync(p, "utf8"));
    return data && typeof data.views === "object" ? data : { views: {} };
  } catch {
    throw new Error(`${p} is not valid JSON — fix or remove it`);
  }
}

function saveViews(root, data) {
  const p = viewsPath(root);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`);
}

const specOf = (v) => ({
  dataset: v.dataset,
  group: v.group,
  metric: v.metric ?? "count",
  since: v.since ?? "",
});
export const specHash = (v) => {
  const s = specOf(v);
  return createHash("sha256")
    .update(JSON.stringify([s.dataset, s.group, s.metric, s.since]))
    .digest("hex");
};

/** Is the certification still for the spec as it stands? */
export function isCertified(view) {
  return Boolean(view?.certified && view.certified.sha256 === specHash(view));
}

/** Add or replace a view. A changed spec loses its certification. */
export function addView(root, name, { dataset, group, metric = "count", since = "" }) {
  if (!NAME.test(String(name))) throw new Error("a view name is lowercase letters, digits and -");
  if (!DATASETS.includes(dataset))
    throw new Error(`unknown dataset "${dataset}" — one of ${DATASETS.join(", ")}`);
  if (!group) throw new Error("--group <field> is required");
  if (!METRIC.test(metric)) throw new Error('--metric is "count", "sum:<field>" or "avg:<field>"');
  if (since && !SINCE.test(since)) throw new Error('--since is like "30d", "12w" or "6m"');
  const data = loadViews(root);
  const prior = Object.hasOwn(data.views, name) ? data.views[name] : undefined;
  const view = { dataset, group, metric, since };
  if (prior?.certified && specHash(prior) === specHash(view)) view.certified = prior.certified;
  data.views[name] = view;
  saveViews(root, data);
  return {
    name,
    ...view,
    certified: isCertified(view),
    droppedCertification: Boolean(prior?.certified && !view.certified),
  };
}

export function certifyView(root, name, { by, now = new Date() }) {
  const data = loadViews(root);
  const view = Object.hasOwn(data.views, name) ? data.views[name] : undefined;
  if (!view) throw new Error(`no view named "${name}"`);
  view.certified = { by: String(by || "unknown"), at: now.toISOString(), sha256: specHash(view) };
  saveViews(root, data);
  return { name, ...view };
}

export function removeView(root, name) {
  const data = loadViews(root);
  if (!Object.hasOwn(data.views, name)) return false;
  delete data.views[name];
  saveViews(root, data);
  return true;
}

/** The first day inside a "30d"/"12w"/"6m" window, as YYYY-MM-DD; "" for no window. */
export function windowStart(since, now = new Date()) {
  const m = SINCE.exec(String(since ?? ""));
  if (!m) return "";
  const days = Number(m[1]) * (m[2] === "d" ? 1 : m[2] === "w" ? 7 : 30);
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

/** Group rows and apply the metric. Pure, so a view's numbers can be checked by hand. */
export function aggregate(rows, { group, metric = "count" }) {
  const [kind, field] = metric.split(":");
  const buckets = new Map();
  for (const r of rows) {
    const key = r[group] === undefined || r[group] === null ? "(none)" : String(r[group]);
    const b = buckets.get(key) ?? { n: 0, sum: 0, valued: 0 };
    b.n++;
    const v = Number(r[field]);
    if (field && Number.isFinite(v)) {
      b.sum += v;
      b.valued++;
    }
    buckets.set(key, b);
  }
  const value = (b) =>
    kind === "count" ? b.n : kind === "sum" ? b.sum : b.valued ? b.sum / b.valued : null;
  return [...buckets.entries()]
    .map(([key, b]) => {
      const v = value(b);
      return { key, value: typeof v === "number" ? Math.round(v * 100) / 100 : v };
    })
    .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || (a.key < b.key ? -1 : 1));
}

/** Compute one view live. */
export async function runView(root, name, view, { now = new Date(), allProjects = false } = {}) {
  const from = windowStart(view.since, now);
  const rows = (await datasetRows(root, view.dataset, { allProjects })).filter(
    (r) => !from || String(r.day ?? "") >= from,
  );
  return {
    name,
    ...specOf(view),
    certified: isCertified(view),
    certifiedBy: isCertified(view) ? view.certified.by : null,
    rows: rows.length,
    result: aggregate(rows, specOf(view)),
  };
}

/** Every saved view, computed. A broken views file is reported, never thrown at a caller. */
export async function runAllViews(root, opts = {}) {
  let data;
  try {
    data = loadViews(root);
  } catch (err) {
    return { error: String(err.message ?? err), views: [] };
  }
  const views = [];
  for (const [name, view] of Object.entries(data.views)) {
    try {
      views.push(await runView(root, name, view, opts));
    } catch (err) {
      views.push({ name, ...specOf(view), error: String(err?.message ?? err), result: [] });
    }
  }
  return { views };
}

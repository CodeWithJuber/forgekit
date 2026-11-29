// The local side of forge gemini: where its outputs go and what it remembers. Outputs are written
// only inside the repository, never over an existing file unless asked, each with a sidecar that
// says which model made it, from which job and at what estimated cost. Jobs are appended to
// .forge/gemini/jobs.jsonl, so a background job can be fetched after a restart and the day's
// estimated spend can be counted against `forge budget`.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export const JOBS_REL = join(".forge", "gemini", "jobs.jsonl");

/** True when `p` is `root` or inside it, compared on real paths so a symlink cannot lead out. */
function inside(root, p) {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Whether an output can be written at `file`, checked before anything is spent: inside the
 * repository on real paths (the deepest folder that exists already, so a symlinked folder cannot
 * lead out and nothing is created outside first), and neither the file nor its sidecar in the way
 * unless `force`, and never a link or other non-plain file. Throws with the reason.
 * @param {string} root
 * @param {string} file
 * @param {{force?: boolean}} [o]
 */
export function checkOutput(root, file, { force = false } = {}) {
  const realRoot = realpathSync(root);
  const target = resolve(realRoot, file);
  if (!inside(realRoot, target)) throw new Error(`${file} is outside the repository`);
  let dir = dirname(target);
  while (!lstatSync(dir, { throwIfNoEntry: false }) && dirname(dir) !== dir) dir = dirname(dir);
  let realDir;
  try {
    realDir = realpathSync(dir);
  } catch {
    throw new Error(`${file}: ${relative(realRoot, dir)} is a link that leads nowhere`);
  }
  if (!inside(realRoot, realDir)) throw new Error(`${file} is outside the repository`);
  for (const p of [target, `${target}.json`]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) continue;
    if (!force)
      throw new Error(
        `${relative(realRoot, p)} exists; pass --force to replace it, or --out another name`,
      );
    if (!st.isFile())
      throw new Error(`${relative(realRoot, p)} is not a plain file; it is not replaced`);
  }
  return { realRoot, target };
}

/**
 * Write one output file inside the repository. The parent folder is created; the file is written
 * with the wx flag (never over an existing file) unless `force`. A JSON sidecar `<file>.json`
 * records where it came from.
 * @param {string} root
 * @param {string} file path relative to root (or absolute inside it)
 * @param {Buffer|string} data
 * @param {Record<string, unknown>} meta
 * @param {{force?: boolean}} [o]
 */
export function writeOutput(root, file, data, meta, { force = false } = {}) {
  const { realRoot, target } = checkOutput(root, file, { force });
  mkdirSync(dirname(target), { recursive: true });
  // The folder now exists: check its real path too, so a symlinked folder cannot point out.
  const realDir = realpathSync(dirname(target));
  if (!inside(realRoot, realDir)) throw new Error(`${file} is outside the repository`);
  const real = join(realDir, basename(target));
  const side = `${real}.json`;
  for (const p of [real, side]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) continue;
    if (!force)
      throw new Error(
        `${relative(realRoot, p)} exists; pass --force to replace it, or --out another name`,
      );
    // Replacing is allowed, following a link is not: a link could point anywhere.
    if (!st.isFile())
      throw new Error(`${relative(realRoot, p)} is not a plain file; it is not replaced`);
  }
  const flag = force ? "w" : "wx";
  writeFileSync(real, data, { flag });
  writeFileSync(side, `${JSON.stringify(meta, null, 2)}\n`, { flag });
  return relative(realRoot, real);
}

/** A free file name like `gemini-image-20261129-143005.png`, numbered if it is taken. */
export function defaultName(root, kind, ext, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const base = `gemini-${kind}-${stamp}`;
  for (let i = 0; ; i++) {
    const name = `${base}${i ? `-${i}` : ""}.${ext}`;
    if (!existsSync(join(root, name))) return name;
  }
}

/** Append one event for a job (created, finished, cancelled, saved). */
export function logJob(root, event) {
  const file = join(root, JOBS_REL);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

/**
 * Every job, newest last, with its events folded into one record: the latest status, where its
 * output was saved, and its estimate. A corrupt line is skipped.
 * @param {string} root
 */
export function readJobs(root) {
  /** @type {Map<string, Record<string, any>>} */
  const jobs = new Map();
  let text = "";
  try {
    text = readFileSync(join(root, JOBS_REL), "utf8");
  } catch {
    return [];
  }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || typeof e.id !== "string") continue;
    const prev = jobs.get(e.id) ?? { id: e.id, created: e.at, files: [] };
    const files = e.files ? [...prev.files, ...e.files] : prev.files;
    jobs.set(e.id, { ...prev, ...e, created: prev.created, updated: e.at, files });
  }
  return [...jobs.values()];
}

/** The estimated USD forge gemini has committed today (UTC), from the jobs it started. */
export function spentToday(root, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  let sum = 0;
  for (const j of readJobs(root))
    if (String(j.created ?? "").startsWith(day) && Number.isFinite(j.estimateUsd))
      sum += j.estimateUsd;
  return Math.round(sum * 10000) / 10000;
}

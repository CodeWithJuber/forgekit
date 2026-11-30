// forge bench — atlas stale check. On a copy of this repository it times a cold build (no
// cache), an unchanged rebuild (cache present, nothing edited) and isStale() on the fresh
// atlas, and prints the median of several runs of each. Run: `node bench/atlas_stale.mjs`.
//
// The copy is made like bench/bench.mjs makes it (node_modules, bench/ and dot-entries left
// out), with one difference: timestamps are preserved. A fresh copy would give every file a
// modification time of "now", and the atlas re-hashes a file modified within 2 s of the
// cache write, so a plain copy would measure that safety window instead of the stat cache.
// Nothing is written into the repository; the copy is deleted afterwards.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { build, isStale, load } from "../src/atlas.js";
import { fmtMs, formatTable, median } from "./bench.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SKIP_COPY = new Set(["node_modules", "bench"]);
const RUNS = 7;
const WARMUP = 1;

function copyRepo() {
  const dst = mkdtempSync(join(tmpdir(), "forge-bench-atlas-"));
  cpSync(REPO_ROOT, dst, {
    recursive: true,
    preserveTimestamps: true,
    filter: (src) => {
      const name = basename(src);
      return !(SKIP_COPY.has(name) || (name.startsWith(".") && src !== REPO_ROOT));
    },
  });
  return dst;
}

/**
 * Median and max of `RUNS` timed calls of `fn`, after `WARMUP` untimed ones. `setup` runs
 * before every call, outside the timing.
 * @param {() => void} setup @param {() => void} fn
 */
function sample(setup, fn) {
  const samples = [];
  for (let i = 0; i < RUNS + WARMUP; i++) {
    setup();
    const t0 = performance.now();
    fn();
    if (i >= WARMUP) samples.push(performance.now() - t0);
  }
  return { median: median(samples), max: Math.max(...samples) };
}

function main() {
  const root = copyRepo();
  try {
    const noop = () => {};
    let atlas = null;
    const cold = sample(
      () => rmSync(join(root, ".forge"), { recursive: true, force: true }),
      () => {
        atlas = build({ root });
      },
    );
    const rebuild = sample(noop, () => {
      atlas = build({ root });
    });
    const fresh = load(root);
    // A row is only labelled "unchanged" when the check agrees nothing changed.
    if (isStale(root, fresh))
      throw new Error("bench invalid: isStale() is true right after a build");
    let stale = true;
    const check = sample(noop, () => {
      stale = isStale(root, fresh);
    });
    const files = `${atlas?.files ?? 0} files`;
    const rows = [
      ["cold build (no cache)", fmtMs(cold.median), fmtMs(cold.max), files],
      ["unchanged rebuild", fmtMs(rebuild.median), fmtMs(rebuild.max), files],
      ["isStale() on a fresh atlas", fmtMs(check.median), fmtMs(check.max), `stale=${stale}`],
    ];
    const load1 = loadavg()[0].toFixed(2);
    process.stdout.write(
      `atlas stale check — median of ${RUNS} runs after ${WARMUP} warmup (node ${process.version}, load average ${load1})\n\n`,
    );
    process.stdout.write(`${formatTable(["benchmark", "median", "max", "notes"], rows)}\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main();

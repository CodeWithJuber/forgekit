// Layering: a module may import its own layer or a lower one (core < engine < feature <
// host < cli), never a higher one. Upward imports that exist today are frozen in
// test/ratchets/layering-allowlist.json as "from -> to". The list can only shrink: a new
// upward import fails, and a listed pair that no longer exists fails too.
//
// The import graph comes from src/scope.js and is regex-based, so it may miss some dynamic
// imports; a miss means the test under-reports, never that it blocks a valid import.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { directedImportGraph } from "../src/scope.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

const layers = readJson("test/ratchets/layers.json");
const allowlist = readJson("test/ratchets/layering-allowlist.json");

/** "**" crosses folders, "*" stays inside one path segment. */
const globToRegExp = (g) =>
  new RegExp(
    `^${g
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\0")
      .replace(/\*/g, "[^/]*")
      .replace(/\0/g, ".*")}$`,
  );
const matchers = layers.match.map((m) => ({ layer: m.layer, res: m.globs.map(globToRegExp) }));

const layerOf = (file) => {
  for (const m of matchers) if (m.res.some((re) => re.test(file))) return m.layer;
  return layers.default;
};
const rank = (layer) => layers.order.indexOf(layer);

const upwardImports = () => {
  const { edges } = directedImportGraph(ROOT);
  const found = [];
  for (const [from, targets] of edges) {
    if (!from.startsWith("src/")) continue;
    for (const to of targets) {
      if (!to.startsWith("src/")) continue;
      if (rank(layerOf(to)) > rank(layerOf(from))) found.push(`${from} -> ${to}`);
    }
  }
  return found.sort();
};

test("layers.json names every layer in the documented order", () => {
  assert.deepEqual(layers.order, ["core", "engine", "feature", "host", "cli"]);
  for (const m of layers.match) assert.ok(rank(m.layer) >= 0, `unknown layer ${m.layer}`);
  assert.equal(layerOf("src/util.js"), "core");
  assert.equal(layerOf("src/ledger_store.js"), "engine");
  assert.equal(layerOf("src/cli/args.js"), "cli");
  assert.equal(layerOf("src/emit/claude.js"), "host");
  assert.equal(layerOf("src/test_select.js"), "feature");
});

test("no module imports a higher layer except the frozen allow-list", () => {
  const found = upwardImports();
  const listed = new Set(allowlist);
  const added = found.filter((p) => !listed.has(p));
  const stale = allowlist.filter((p) => !found.includes(p));
  assert.deepEqual(
    added,
    [],
    `new upward imports (fix the import, do not grow the list): ${added.join("; ")}`,
  );
  assert.deepEqual(
    stale,
    [],
    `listed pairs that no longer exist (remove them from the list): ${stale.join("; ")}`,
  );
});

test("src/certify/** sits in the core layer", () => {
  // Moved here from test/certify_core.test.js so the certify child package carries no test
  // that reads forgekit's layer file.
  assert.ok(layers.match.find((m) => m.layer === "core").globs.includes("src/certify/**"));
});

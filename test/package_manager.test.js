// One package-manager resolver (wave 8, finding D): the inventory, the test runner, the
// workspace analysis and the ship gate read the same `packageManager` declaration and the same
// lockfiles. Characterisation first — npm, pnpm and yarn projects select what master 9dc5603
// selected — then the Bun cases the separate detectors got wrong.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectChecks } from "../src/ship.js";
import {
  analyzeRecursiveTestRun,
  detectStack,
  LOCKFILE_MANAGERS,
  resolvePackageManager,
} from "../src/stack.js";

/** A throwaway project from `{name: text | object}` (objects are written as JSON). */
function project(files) {
  const root = mkdtempSync(join(tmpdir(), "forge-pm-"));
  for (const [rel, body] of Object.entries(files))
    writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  return root;
}
const pkg = (extra = {}) => ({
  name: "app",
  scripts: { test: "node --test", lint: "biome lint ." },
  ...extra,
});
const LOCK = {
  "package-lock.json": '{"lockfileVersion":3}\n',
  "npm-shrinkwrap.json": '{"lockfileVersion":3}\n',
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  "yarn.lock": "# yarn lockfile v1\n",
  "bun.lock": '{"lockfileVersion":1}\n',
  "bun.lockb": "",
};
const locks = (...names) => Object.fromEntries(names.map((n) => [n, LOCK[n]]));

/** What each consumer selects: inventory, the test runner, and the ship gate's commands. */
function selection(root) {
  const s = detectStack(root);
  return {
    packageManagers: s.packageManagers,
    runners: s.testRunners,
    checks: detectChecks(root).map((c) => c.command),
  };
}
/** The selection a project running `pm` with `args` must produce. */
const expected = (inventory, pm, args) => ({
  packageManagers: inventory,
  runners: [{ bin: pm, args, label: [pm, ...args].join(" ") }],
  checks: [`${pm} run lint`, [pm, ...args].join(" ")],
});

// ---------------------------------------------------------------------------
// FR-011: characterisation — green on master 9dc5603 and after the change.
// ---------------------------------------------------------------------------

const CHARACTERISATION = [
  ["npm (package-lock.json)", locks("package-lock.json"), ["npm"], "npm", ["test"]],
  ["pnpm", locks("pnpm-lock.yaml"), ["pnpm"], "pnpm", ["test"]],
  ["yarn", locks("yarn.lock"), ["yarn"], "yarn", ["test"]],
  [
    "pnpm beside a stray package-lock.json",
    locks("pnpm-lock.yaml", "package-lock.json"),
    ["pnpm"],
    "pnpm",
    ["test"],
  ],
  [
    "yarn beside a stray package-lock.json",
    locks("yarn.lock", "package-lock.json"),
    ["yarn"],
    "yarn",
    ["test"],
  ],
  ["no lockfile at all", {}, [], "npm", ["test"]],
  ["bun.lockb (binary lockfile)", locks("bun.lockb"), ["bun"], "bun", ["run", "test"]],
];

test("FR-011: npm, pnpm and yarn projects select what they selected before", () => {
  for (const [name, files, inventory, pm, args] of CHARACTERISATION) {
    const root = project({ "package.json": pkg(), ...files });
    assert.deepEqual(selection(root), expected(inventory, pm, args), name);
  }
});

// ---------------------------------------------------------------------------
// FR-003, FR-006, FR-007, FR-009: the Bun projects of the review.
// ---------------------------------------------------------------------------

test("FR-006 FR-007 FR-009: a root bun.lock is a Bun project that runs `bun run test`", () => {
  // Both Elysia projects of the review had only a text bun.lock (Bun >= 1.2).
  const root = project({ "package.json": pkg(), ...locks("bun.lock") });
  assert.deepEqual(selection(root), expected(["bun"], "bun", ["run", "test"]));
});

test("FR-002 FR-007: packageManager bun@1.x with no lockfile selects bun", () => {
  const root = project({ "package.json": pkg({ packageManager: "bun@1.1.38" }) });
  assert.deepEqual(selection(root), expected(["bun"], "bun", ["run", "test"]));
  assert.deepEqual(resolvePackageManager(root), {
    name: "bun",
    source: "packageManager",
    lockfiles: [],
    kinds: [],
    ambiguous: false,
  });
});

test("FR-002: the declaration wins over a lockfile of another manager", () => {
  const root = project({
    "package.json": pkg({ packageManager: "pnpm@9.12.0+sha512.abc" }),
    ...locks("package-lock.json"),
  });
  assert.deepEqual(selection(root), expected(["pnpm"], "pnpm", ["test"]));
  const r = resolvePackageManager(root);
  assert.equal(r.source, "packageManager");
  assert.deepEqual(r.kinds, ["npm"], "the lockfile is still reported");
});

test("FR-002: a declaration of another tool, or not a string, is ignored", () => {
  for (const packageManager of [
    "deno@2.0.0",
    "bun",
    " bun@1.1.0",
    "BUN@1.1.0",
    42,
    null,
    ["bun@1"],
  ]) {
    const root = project({ "package.json": pkg({ packageManager }), ...locks("yarn.lock") });
    const r = resolvePackageManager(root);
    assert.equal(r.name, "yarn", JSON.stringify(packageManager));
    assert.equal(r.source, "lockfile", JSON.stringify(packageManager));
  }
});

test("FR-003: npm-shrinkwrap.json is an npm lockfile; bun.lock and bun.lockb are one kind", () => {
  const shrink = project({ "package.json": pkg(), ...locks("npm-shrinkwrap.json") });
  assert.deepEqual(selection(shrink), expected(["npm"], "npm", ["test"]));
  const both = project({ "package.json": pkg(), ...locks("bun.lock", "bun.lockb") });
  assert.deepEqual(resolvePackageManager(both), {
    name: "bun",
    source: "lockfile",
    lockfiles: ["bun.lock", "bun.lockb"],
    kinds: ["bun"],
    ambiguous: false,
  });
});

// ---------------------------------------------------------------------------
// FR-001, FR-004, FR-005: the resolver's own contract.
// ---------------------------------------------------------------------------

test("FR-001: the lockfile table lists every kind, in tie-break order", () => {
  assert.deepEqual(
    LOCKFILE_MANAGERS.map(([file, pm]) => `${file}:${pm}`),
    [
      "pnpm-lock.yaml:pnpm",
      "yarn.lock:yarn",
      "bun.lock:bun",
      "bun.lockb:bun",
      "package-lock.json:npm",
      "npm-shrinkwrap.json:npm",
    ],
  );
  assert.ok(Object.isFrozen(LOCKFILE_MANAGERS));
});

test("FR-004: several kinds and no declaration — tie-break, flagged, and noted", () => {
  const root = project({
    "package.json": pkg(),
    ...locks("package-lock.json", "bun.lock", "pnpm-lock.yaml"),
  });
  assert.deepEqual(resolvePackageManager(root), {
    name: "pnpm",
    source: "lockfile",
    lockfiles: ["pnpm-lock.yaml", "bun.lock", "package-lock.json"],
    kinds: ["pnpm", "bun", "npm"],
    ambiguous: true,
  });
  assert.deepEqual(selection(root), expected(["pnpm"], "pnpm", ["test"]));
  const notes = detectStack(root).notes.join("\n");
  assert.match(notes, /lockfiles of several package managers \(pnpm, bun, npm\)/);
  assert.match(notes, /pnpm is used/);
  // bun beats npm in the tie-break, as the old detectors had it
  const bunNpm = project({ "package.json": pkg(), ...locks("bun.lock", "package-lock.json") });
  assert.deepEqual(selection(bunNpm), expected(["bun"], "bun", ["run", "test"]));
  // one kind (or a declaration) adds no note
  const plain = project({ "package.json": pkg(), ...locks("pnpm-lock.yaml") });
  assert.equal(
    detectStack(plain).notes.some((n) => /several package managers/.test(n)),
    false,
  );
});

test("FR-005: no declaration and no lockfile — nothing named, npm runs the script", () => {
  const root = project({ "package.json": pkg() });
  assert.deepEqual(resolvePackageManager(root), {
    name: null,
    source: null,
    lockfiles: [],
    kinds: [],
    ambiguous: false,
  });
  assert.equal(
    resolvePackageManager(join(root, "missing")).name,
    null,
    "a missing dir is no error",
  );
});

test("FR-002: hostile package.json — prototype keys, broken JSON, a huge field", () => {
  const proto = project({
    "package.json": '{"name":"x","__proto__":{"packageManager":"bun@1.1.0"}}',
    ...locks("package-lock.json"),
  });
  assert.equal(resolvePackageManager(proto).name, "npm", "an own __proto__ key declares nothing");
  assert.equal(/** @type {any} */ ({}).packageManager, undefined, "no prototype was polluted");
  const broken = project({ "package.json": "{ not json", ...locks("yarn.lock") });
  assert.equal(resolvePackageManager(broken).name, "yarn");
  const huge = project({ "package.json": pkg({ packageManager: `bun@${"9".repeat(1_000_000)}` }) });
  const started = performance.now();
  assert.equal(resolvePackageManager(huge).name, "bun");
  assert.ok(performance.now() - started < 2000, "a huge declaration is read in bounded time");
});

// ---------------------------------------------------------------------------
// FR-008: the workspace analysis follows the same resolver.
// ---------------------------------------------------------------------------

test("FR-008: turbo follows the resolved manager's workspace list", () => {
  const lists = (extra, files) =>
    analyzeRecursiveTestRun(
      project({
        "package.json": {
          name: "mono",
          workspaces: ["apps/*"],
          scripts: { test: "turbo run test" },
          ...extra,
        },
        "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
        "turbo.json": { tasks: { test: { cache: false } } },
        ...files,
      }),
      { env: {} },
    )?.lists;
  assert.deepEqual(lists({}, locks("bun.lock")), [["apps/*"]], "bun reads package.json");
  assert.deepEqual(lists({ packageManager: "bun@1.1.38" }, {}), [["apps/*"]]);
  assert.deepEqual(lists({}, locks("pnpm-lock.yaml")), [["packages/*"]], "pnpm reads its yaml");
  assert.deepEqual(
    lists({ packageManager: "pnpm@9.12.0" }, locks("package-lock.json")),
    [["packages/*"]],
    "the declaration wins",
  );
  assert.deepEqual(
    lists({}, locks("pnpm-lock.yaml", "package-lock.json")),
    [["apps/*"], ["packages/*"]],
    "an ambiguous manager is unknown: both lists must agree",
  );
});

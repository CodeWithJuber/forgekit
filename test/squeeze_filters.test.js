// squeeze: the per-command filters (src/squeeze_filters.js, src/squeeze_filters_ops.js)
// and the guarantees squeezeCommand gives every caller. Every family is checked on realistic
// output (test/_squeeze_fixtures.js): the facts an agent needs survive, the noise is gone, and
// the cut is real. Then the guarantees: never worse, never blocks, earns its keep, exit status
// passes through — and a mutation check that the never-worse guard is what holds the line.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { commandLine } from "../src/brand.js";
import { squeeze } from "../src/squeeze.js";
import {
  acceptable,
  commandKey,
  condenseDiff,
  detectCommand,
  FILTER_RULES,
  hasFilter,
  squeezeCommand,
  stripHtmlComments,
} from "../src/squeeze_filters.js";
import { COMPACT, FIXTURES } from "./_squeeze_fixtures.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const bytes = (s) => Buffer.byteLength(s, "utf8");
const has = (text, k) => (k instanceof RegExp ? k.test(text) : text.includes(k));
const run = (f, opts = {}) =>
  squeezeCommand(f.raw, { argv: f.argv, exit: f.exit ?? 0, cwd: "/home/dev/compiler", ...opts });

// ── detection ───────────────────────────────────────────────────────────────────────────

test("detectCommand looks through wrappers and global options to the subcommand", () => {
  const key = (argv) => detectCommand(argv)?.key;
  assert.equal(key(["npx", "--yes", "eslint", "."]), "eslint");
  assert.equal(key(["python3", "-m", "pytest", "-q"]), "pytest");
  assert.equal(key(["uv", "run", "mypy", "src"]), "mypy");
  assert.equal(key(["bundle", "exec", "rspec"]), "rspec");
  assert.equal(key(["git", "-C", "repo", "--no-pager", "log", "-5"]), "git log");
  assert.equal(key(["git", "stash", "list"]), "git stash list");
  assert.equal(key(["/usr/bin/git.exe", "status"]), "git status");
  assert.equal(
    key(["docker", "--context", "prod", "compose", "logs", "web"]),
    "docker compose logs",
  );
  assert.equal(key(["kubectl", "-n", "prod", "get", "pods"]), "kubectl get");
  assert.equal(key(["gh", "-R", "o/r", "pr", "checks"]), "gh pr checks");
  assert.equal(key(["pnpm", "i"]), "pnpm install");
  assert.equal(key(["uv", "pip", "install", "x"]), "uv pip install");
  assert.equal(key(["cargo", "+nightly", "clippy"]), "cargo clippy");
  assert.equal(key(["terraform", "-chdir=infra", "plan"]), "terraform plan");
});

test("the ledger key never carries an argument, only the program and a known subcommand", () => {
  assert.equal(commandKey(["cat", "secrets/prod.env"]), "cat");
  assert.equal(commandKey(["git", "commit", "-m", "fix the token leak"]), "git commit");
  assert.equal(commandKey(["node", "-e", "console.log(process.env.TOKEN)"]), "node");
  assert.equal(commandKey(["./scripts/deploy.sh", "--prod"]), "deploy.sh");
  assert.equal(commandKey(null), "stdin");
  assert.equal(hasFilter(["npm", "test"]), false);
  assert.equal(hasFilter(["git", "status"]), true);
});

// ── every family, on realistic output ───────────────────────────────────────────────────

for (const f of FIXTURES) {
  test(`${f.family} · ${f.name}: keeps the facts, drops the noise, cuts ≥ 20%`, () => {
    const r = run(f);
    for (const k of f.keep) assert.ok(has(r.text, k), `${f.name} lost ${k}\n---\n${r.text}`);
    if (f.cut === false) {
      assert.equal(r.text, f.raw, "an output the filter cannot cut comes back unchanged");
      return;
    }
    assert.equal(r.via, detectCommand(f.argv).key, `${f.name} went ${r.via} (${r.fallback})`);
    for (const k of f.drop ?? []) assert.ok(!has(r.text, k), `${f.name} still has ${k}`);
    assert.ok(
      bytes(r.text) <= bytes(f.raw) * (1 - FILTER_RULES.minCut),
      `${f.name}: ${bytes(f.raw)} → ${bytes(r.text)} bytes`,
    );
  });
}

test("every family the filter table names has a fixture", () => {
  const families = new Set(FIXTURES.map((f) => f.family));
  for (const fam of ["git", "gh", "build", "test", "lint", "install", "ops", "files", "net"])
    assert.ok(families.has(fam), fam);
  // And each fixture's command really reaches a dedicated filter.
  for (const f of FIXTURES) assert.ok(hasFilter(f.argv), f.name);
});

test("condenseDiff keeps one line of context, the +/- counts and a no-newline marker", () => {
  const diff = [
    "diff --git a/x.txt b/x.txt",
    "index 1..2 100644",
    "--- a/x.txt",
    "+++ b/x.txt",
    "@@ -1,7 +1,7 @@",
    " a",
    " b",
    " c",
    "-d",
    "+D",
    " e",
    " f",
    " g",
    "\\ No newline at end of file",
  ];
  assert.deepEqual(condenseDiff(diff), [
    "x.txt (+1 -1)",
    "@@ -1,7 +1,7 @@",
    " c",
    "-d",
    "+D",
    " e",
    "\\ No newline at end of file",
  ]);
});

// ── guarantees ──────────────────────────────────────────────────────────────────────────

test("never worse: on every fixture, output plus the reserve fits in the raw bytes", () => {
  for (const reserve of [0, FILTER_RULES.printReserve, 5000])
    for (const f of [...FIXTURES, { ...COMPACT, name: "compact" }]) {
      const r = run(f, { reserve });
      if (r.cut) assert.ok(bytes(r.text) + reserve <= bytes(f.raw), `${f.name} @${reserve}`);
      else assert.equal(r.text, f.raw, `${f.name} @${reserve}: an uncut result is the raw text`);
    }
});

test("never worse: a filter whose result is longer than the input yields the raw output", () => {
  const raw = gitStatusLike(30);
  const grow = () => `${raw}\n${"padding ".repeat(500)}`;
  const r = squeezeCommand(raw, { argv: ["git", "status"], filter: grow });
  assert.equal(r.text, raw);
  assert.equal(r.cut, false);
  // Even under a budget the raw text exceeds: the oversized result is fitted, never grown.
  const b = squeezeCommand(raw, { argv: ["git", "status"], filter: grow, budget: 20 });
  assert.ok(bytes(b.text) <= bytes(raw));
});

test("never blocks: a filter that throws falls back to the generic path, then to raw", () => {
  const log = [
    ...Array.from({ length: 200 }, (_, i) => `GET /api/items/${i} 200 ${i % 9}ms`),
    "Error: upstream timed out after 30000ms",
  ].join("\n");
  const boom = () => {
    throw new Error("filter bug");
  };
  const viaGeneric = squeezeCommand(log, { argv: ["git", "status"], filter: boom });
  assert.equal(viaGeneric.via, "generic");
  assert.match(viaGeneric.fallback, /filter failed: filter bug/);
  assert.match(viaGeneric.text, /Error: upstream timed out/);
  assert.ok(bytes(viaGeneric.text) < bytes(log) / 2);

  const both = squeezeCommand(log, {
    argv: ["git", "status"],
    filter: boom,
    generic: () => {
      throw new Error("generic bug");
    },
  });
  assert.equal(both.via, "raw");
  assert.equal(both.text, log);
  assert.match(both.fallback, /filter failed: filter bug; generic failed: generic bug/);

  // A filter returning something that is not text is a failure too, not a crash.
  const odd = squeezeCommand(log, {
    argv: ["git", "status"],
    filter: () => /** @type {any} */ (42),
  });
  assert.equal(odd.via, "generic");
});

test("earns its keep: a result that cuts less than 20% returns the raw output byte for byte", () => {
  const r = squeezeCommand(COMPACT.raw, { argv: COMPACT.argv });
  assert.equal(r.text, COMPACT.raw);
  assert.equal(r.via, "raw");
  const raw = `${"x".repeat(1000)}\n`;
  const tenPct = squeezeCommand(raw, { argv: ["ls"], filter: () => "x".repeat(900) });
  assert.equal(tenPct.text, raw, "a 10% cut is not kept");
  const thirty = squeezeCommand(raw, { argv: ["ls"], filter: () => "x".repeat(700) });
  assert.equal(thirty.text, "x".repeat(700), "a 30% cut is");
  // Colour codes are most of a short coloured line: stripping them is a cut worth keeping.
  const colour = "\u001b[32m✓\u001b[0m all good\n";
  assert.equal(squeezeCommand(colour, { argv: ["npm", "test"] }).text, "✓ all good");
  const plain = "all 12 checks passed\n";
  assert.equal(squeezeCommand(plain, { argv: ["npm", "test"] }).text, plain);
});

test("cat / head / tail pass a file through unchanged while it fits the line budget", () => {
  const file = '{\n  "name": "x",\n    "trailing": "spaces kept"   \n}\n';
  assert.equal(squeezeCommand(file, { argv: ["cat", "package.json"] }).text, file);
  // A long file keeps its head and its tail, never the generic folding of its lines.
  const f = FIXTURES.find((x) => x.name === "cat (long)");
  const r = run(f);
  assert.equal(r.via, "cat");
  assert.ok(!r.text.includes("similar)"), "file content is not template-folded");
});

test("a --budget fits a filter's result too", () => {
  const f = FIXTURES.find((x) => x.name === "docker logs");
  const r = run(f, { budget: 30 });
  assert.ok(Math.ceil(bytes(r.text) / 4) <= 40, r.text);
  assert.match(r.text, /ECONNREFUSED|omitted/);
});

test("the generic pipeline still serves a command with no filter", () => {
  const raw = Array.from({ length: 300 }, (_, i) => `compiling module ${i} of 300`).join("\n");
  const r = squeezeCommand(raw, { argv: ["./build.sh"] });
  assert.equal(r.via, "generic");
  assert.deepEqual(r.text, squeeze(raw).text);
});

// ── the wrapper: exit status and byte-identical passthrough ────────────────────────────

const RUNNER = `import { handleSqueeze } from ${JSON.stringify(new URL("../src/cli/squeeze.js", import.meta.url).href)};
await handleSqueeze(process.argv.slice(1));`;
function cli(args, cwd) {
  return spawnSync(process.execPath, ["--input-type=module", "-e", RUNNER, "squeeze", ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("squeeze passes the exit status through, squeezed or not", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "squeeze-sqf-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const big = cli(
    [
      "--",
      process.execPath,
      "-e",
      "for (let i = 0; i < 400; i++) console.log('row ' + i + ' ok'); process.exitCode = 7",
    ],
    dir,
  );
  assert.equal(big.status, 7, big.stderr);
  assert.match(
    big.stdout,
    new RegExp(`\\[full output: ${commandLine("squeeze")} recall [0-9a-f]{12}\\]`),
  );
  assert.match(big.stdout, /squeeze\] exit 7 · /);
  const small = cli(
    ["--", process.execPath, "-e", "process.stdout.write('one line\\n'); process.exitCode = 4"],
    dir,
  );
  assert.equal(small.status, 4);
  assert.equal(
    small.stdout,
    "one line\n",
    "an uncut output is printed exactly, with nothing added",
  );
});

test("what squeeze prints is never longer than what the command printed", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "squeeze-sqf-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of FIXTURES.filter((x) =>
    ["git log", "tsc", "npm install", "kubectl get pods", "pip install (failed)"].includes(x.name),
  )) {
    const file = join(dir, "out.txt");
    writeFileSync(file, f.raw);
    const r = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", RUNNER, "squeeze", "--stdin"],
      { cwd: dir, encoding: "utf8", input: readFileSync(file, "utf8") },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.ok(bytes(r.stdout) <= bytes(f.raw), `${f.name}: ${bytes(r.stdout)} > ${bytes(f.raw)}`);
  }
});

// ── mutation check ──────────────────────────────────────────────────────────────────────

const GUARD = "  if (o + reserve > r) return false;\n";

test("mutation: without the never-worse line, the guarantee test catches the regression", async (t) => {
  // A Windows checkout may have CRLF line endings (core.autocrlf); the guard is matched on LF.
  const src = readFileSync(join(ROOT, "src", "squeeze_filters.js"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(src.includes(GUARD), "the guard line the mutation removes is in the source");
  const dir = mkdtempSync(join(tmpdir(), "squeeze-mutant-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const abs = (rel) => pathToFileURL(join(ROOT, "src", rel)).href;
  const mutant = src
    .replace(GUARD, "")
    .replace('from "./squeeze.js"', `from ${JSON.stringify(abs("squeeze.js"))}`)
    .replace(
      'from "./squeeze_filters_ops.js"',
      `from ${JSON.stringify(abs("squeeze_filters_ops.js"))}`,
    );
  const path = join(dir, "squeeze_filters_mutant.mjs");
  writeFileSync(path, mutant);
  const m = await import(pathToFileURL(path).href);

  // The scenario: a 30% cut, but the caller reserves 400 bytes for its own lines.
  const raw = `${"y".repeat(1000)}\n`;
  const filter = () => "y".repeat(700);
  const holds = (fn) => {
    const r = fn(raw, { argv: ["ls"], filter, reserve: 400 });
    return !r.cut || bytes(r.text) + 400 <= bytes(raw);
  };
  assert.equal(holds(squeezeCommand), true, "the real module keeps the guarantee");
  assert.equal(holds(m.squeezeCommand), false, "the mutant breaks it, and the check sees it");
  assert.equal(acceptable("y".repeat(700), raw, 400, false), false);
  assert.equal(m.acceptable("y".repeat(700), raw, 400, false), true);
});

/** A `git status` with `n` modified files. */
function gitStatusLike(n) {
  return [
    "On branch main",
    "Changes not staged for commit:",
    '  (use "git add <file>..." to update what will be committed)',
    ...Array.from({ length: n }, (_, i) => `\tmodified:   src/file${i}.js`),
  ].join("\n");
}

test("stripHtmlComments leaves no comment opener, even one a single pass would splice together", () => {
  assert.equal(stripHtmlComments("a<!-- x -->b"), "ab");
  // One pass removes the inner comment and leaves `<!--` behind: the loop removes it too.
  for (const tricky of [
    "<!<!-- x -->-- y -->",
    "<!-<!-- -->- z",
    "<<!-- -->!-- w -->",
    "tail <!-- open",
  ])
    assert.ok(!stripHtmlComments(tricky).includes("<!--"), tricky);
  assert.equal(stripHtmlComments("no comments <b>here</b>"), "no comments <b>here</b>");
});

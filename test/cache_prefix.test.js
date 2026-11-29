// forge cache prefix — the stable-prefix check of the instruction files sync writes, and the
// ordering it relies on: rules first, learned text last, a header hash over the rules only,
// lessons listed by id.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brainStore, remember } from "../src/brain.js";
import { BRAND } from "../src/brand.js";
import { PREFIX_STATE, plannedFiles, prefixCheck, renderPrefixCheck } from "../src/cache_prefix.js";
import { handleCache } from "../src/cli/cache.js";
import { cortexBlock, startupBlock } from "../src/cortex.js";
import { hashContent } from "../src/emit/_shared.js";
import { newLesson } from "../src/lessons.js";
import { save } from "../src/lessons_store.js";
import { canonicalParts, sync } from "../src/sync.js";

// Lessons here live in the legacy file store, whose status is what the file says.
process.env.FORGE_LEDGER_ONLY = "0";

const DAY = 20000;

/** A configured repo: `.forge/forge.config.json` holds `config`. */
function repo(config = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "forge-prefix-")));
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(join(root, ".forge", "forge.config.json"), JSON.stringify(config));
  return root;
}
const read = (root, f) => readFileSync(join(root, f), "utf8");

/** An active lesson with `evidence` confirmations. */
function lesson(root, id, evidence) {
  const l = newLesson({ id, correctedBehavior: `do the ${id} thing`, halfLifeDays: 45 }, DAY);
  assert.equal(save(root, { ...l, status: "active", evidenceCount: evidence }).ok, true);
}

/** An admitted earned guide, as a GUARD round leaves the playbook. */
function guide(root) {
  mkdirSync(join(root, ".forge", "guides"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "guides", "playbook.json"),
    JSON.stringify({
      version: 1,
      round: 1,
      rules: [{ id: "g1", text: "Re-read the schema first", trigger: "migrations" }],
      hash: "x",
    }),
  );
}

const LOCAL = { rules: [{ title: "Local", rules: ["Run `make check` before pushing."] }] };

test("canonicalParts: rules first, learned text last, the header hash over the rules only", () => {
  const root = repo(LOCAL);
  guide(root);
  remember(brainStore(root), "api-base", "The API lives under /v2.");
  lesson(root, "lsn-a", 2);
  const parts = canonicalParts(root, { nowDay: DAY });
  assert.deepEqual(
    parts.learned.map((p) => p.id),
    ["guides", "brain", "lessons"],
  );
  const at = (s) => parts.body.indexOf(s);
  assert.ok(at("## Local") > 0, "config rules are in the body");
  assert.ok(at("## Local") < at("## Earned guides"), "earned guides come after config rules");
  assert.ok(at("## Earned guides") < at("## Project memory"));
  assert.ok(at("## Project memory") < at("## Lessons learned"));
  assert.ok(parts.body.startsWith(parts.stable));
  assert.equal(parts.hash, hashContent(parts.stable));
  assert.deepEqual(canonicalParts(root, { nowDay: DAY }), parts, "the same inputs, the same bytes");
});

test("learning rewrites the tail of AGENTS.md, never its first lines", () => {
  const root = repo(LOCAL);
  remember(brainStore(root), "api-base", "The API lives under /v2.");
  sync({ targetRoot: root });
  const before = read(root, "AGENTS.md");
  const claude = read(root, "CLAUDE.md");
  remember(brainStore(root), "db-host", "Postgres runs on port 5433 here.");
  const r = sync({ targetRoot: root });
  const after = read(root, "AGENTS.md");
  assert.notEqual(after, before, "the new fact reached AGENTS.md");
  let i = 0;
  while (before[i] === after[i]) i++;
  const tail = before.indexOf("\n## Project memory");
  assert.ok(tail > 0 && i > tail, `first change at ${i}, the learned tail starts at ${tail}`);
  assert.equal(after.split("\n")[1], before.split("\n")[1], "the header line kept its hash");
  assert.match(after, new RegExp(`forge:sync:${r.hash}`));
  assert.equal(read(root, "CLAUDE.md"), claude, "CLAUDE.md does not change when a fact is learned");
});

test("AGENTS.md lists lessons by id, so a confirmation that only reorders them changes nothing", () => {
  const root = repo();
  lesson(root, "lsn-a", 1);
  lesson(root, "lsn-b", 4);
  const order = (text) => [...text.matchAll(/\*\*(lsn-[ab])\*\*/g)].map((m) => m[1]);
  assert.deepEqual(
    order(startupBlock(root, DAY)),
    ["lsn-b", "lsn-a"],
    "session start: by confidence",
  );
  const block = cortexBlock(root, DAY);
  assert.deepEqual(order(block), ["lsn-a", "lsn-b"], "AGENTS.md: by id");
  lesson(root, "lsn-a", 9); // now the more confident one
  assert.deepEqual(order(startupBlock(root, DAY)), ["lsn-a", "lsn-b"]);
  assert.equal(cortexBlock(root, DAY), block, "byte-identical");
});

test("prefix check: the planned files are what sync writes; nothing is nondeterministic", () => {
  const root = repo(LOCAL);
  writeFileSync(join(root, "AGENTS.md"), "# Team\n\nHand-written notes.\n");
  remember(brainStore(root), "api-base", "The API lives under /v2.");
  lesson(root, "lsn-a", 2);
  const planned = plannedFiles(root, canonicalParts(root));
  sync({ targetRoot: root });
  for (const f of planned)
    assert.equal(f.segments.map((s) => s.text).join(""), read(root, f.path), f.path);
  const cont = plannedFiles(root, canonicalParts(root)).find((f) => f.path.startsWith(".continue"));
  assert.ok(cont, "Continue's managed copy is checked once it exists");
  assert.equal(cont.segments.map((s) => s.text).join(""), read(root, cont.path));

  const r = prefixCheck({ root, save: false });
  const agents = r.files.find((f) => f.path === "AGENTS.md");
  const all = r.files.flatMap((f) => f.segments);
  assert.ok(!all.some((s) => s.reasons.some((x) => x.startsWith("nondeterministic"))));
  assert.ok(all.filter((s) => s.source === "rules").every((s) => !s.volatile));
  const learned = all.filter((s) => s.source === "learned");
  assert.equal(learned.length, 4, "brain and lessons, in AGENTS.md and Continue's copy");
  assert.ok(learned.every((s) => s.volatile && s.reasons.some((x) => x.startsWith("learned:"))));
  assert.equal(agents.firstVolatile.label, "## Project memory (Forge brain)");
  const text = read(root, "AGENTS.md");
  const stable = text.slice(0, text.indexOf("\n## Project memory"));
  assert.equal(agents.stable.bytes, Buffer.byteLength(stable));
  assert.equal(agents.stable.hash, hashContent(stable));
  assert.equal(agents.state, "in sync");
});

test("prefix check: a planted volatile section is detected and ends the stable prefix", () => {
  const root = repo({
    rules: [
      { title: "Conventions", rules: ["Use tabs."] },
      { title: "Status", rules: ["Last updated 2026-11-29T10:00Z, 3 pending tasks."] },
    ],
  });
  writeFileSync(join(root, "AGENTS.md"), "# Team\n\n## Recent commits\n- fix the parser\n");
  const r = prefixCheck({ root, save: false });
  const agents = r.files.find((f) => f.path === "AGENTS.md");
  const seg = (label) => agents.segments.find((s) => s.label === label);
  assert.equal(seg("# Team").volatile, false);
  assert.deepEqual(seg("## Recent commits").reasons, ["looks volatile: recent history"]);
  assert.deepEqual(seg("## Status").reasons, [
    "looks volatile: timestamp",
    "looks volatile: generated stamp",
    "looks volatile: running count",
  ]);
  assert.equal(seg("## Conventions").volatile, false);
  assert.equal(agents.firstVolatile.label, "## Recent commits");
  assert.equal(agents.stable.bytes, Buffer.byteLength("# Team\n\n"));
  assert.ok(r.advice.some((a) => a.includes("## Recent commits") && a.includes("move it below")));
  assert.ok(r.advice.some((a) => a.includes("## Status") && a.includes("keep run-to-run values")));
});

test("prefix check: rendering again proves what is nondeterministic and what follows the date", () => {
  const root = repo();
  let n = 0;
  const render = (day) => {
    const stable = `# AGENTS.md — t\n\n## Fixed\n- same\n\n## Shuffled\n- ${n++ % 2 ? "b, a" : "a, b"}\n`;
    const lessons = `## Lessons learned on this repo (Forge Cortex)\n\n- seen on day ${day}\n`;
    return {
      body: `${stable}\n${lessons}`,
      stable,
      hash: hashContent(stable),
      learned: [{ id: /** @type {const} */ ("lessons"), text: lessons }],
    };
  };
  const r = prefixCheck({ root, save: false, nowDay: 100, render });
  const agents = r.files.find((f) => f.path === "AGENTS.md");
  const seg = (label) => agents.segments.find((s) => s.label === label);
  assert.equal(seg("## Fixed").volatile, false);
  assert.deepEqual(seg("## Shuffled").reasons, [
    "nondeterministic: two renders on the same day differ",
  ]);
  assert.ok(
    seg(`${BRAND.brand} block header`).reasons[0].startsWith("nondeterministic"),
    "its hash too",
  );
  const lessons = seg("## Lessons learned on this repo (Forge Cortex)");
  assert.ok(lessons.reasons.includes("changes with the date alone"));
  assert.equal(agents.stable.bytes, 0, "nothing before the unstable header");
  assert.ok(r.advice.some((a) => a.includes("## Shuffled") && a.includes("a bug in")));
});

test("prefix check: the hash is kept, and the next run says what changed", () => {
  const root = repo(LOCAL);
  remember(brainStore(root), "api-base", "The API lives under /v2.");
  const first = prefixCheck({ root, nowDay: DAY, now: Date.parse("2026-11-29T10:00:00Z") });
  assert.equal(first.changed, null, "first run");
  assert.equal(first.saved, true);
  const state = JSON.parse(read(root, PREFIX_STATE));
  assert.equal(state.hash, first.prefix.hash);
  assert.equal(state.at, "2026-11-29T10:00:00.000Z");

  const second = prefixCheck({ root, nowDay: DAY });
  assert.equal(second.changed, false);
  assert.deepEqual(second.changedSegments, []);
  assert.equal(second.previous.hash, first.prefix.hash);
  assert.match(renderPrefixCheck(second), /unchanged since 2026-11-29 10:00 UTC/);

  // Learning changes the files, not the stable prefix.
  remember(brainStore(root), "db-host", "Postgres runs on port 5433 here.");
  const learned = prefixCheck({ root, nowDay: DAY });
  assert.equal(learned.changed, false, "the learned tail is outside the stable prefix");
  assert.ok(
    learned.changedSegments.some(
      (c) => c.path === "AGENTS.md" && c.label === "## Project memory (Forge brain)",
    ),
  );

  // A new rule changes the prefix.
  writeFileSync(
    join(root, ".forge", "forge.config.json"),
    JSON.stringify({ rules: [...LOCAL.rules, { title: "Extra", rules: ["Squash merges."] }] }),
  );
  const ruled = prefixCheck({ root, nowDay: DAY });
  assert.equal(ruled.changed, true);
  assert.ok(ruled.changedFiles.includes("AGENTS.md"));
  assert.ok(ruled.changedSegments.some((c) => c.path === "AGENTS.md" && c.label === "## Extra"));
  assert.match(renderPrefixCheck(ruled), /CHANGED since/);
});

test("prefix check: CLAUDE.md is planned only where sync writes it", () => {
  const codexOnly = repo({ tools: "codex" });
  assert.deepEqual(
    prefixCheck({ root: codexOnly, save: false }).files.map((f) => f.path),
    ["AGENTS.md"],
  );
  writeFileSync(join(codexOnly, "CLAUDE.md"), "# Mine\n");
  const kept = prefixCheck({ root: codexOnly, save: false }).files.find(
    (f) => f.path === "CLAUDE.md",
  );
  assert.equal(kept.state, "on disk", "a CLAUDE.md sync leaves alone is read as it is");
  assert.equal(kept.bytes, Buffer.byteLength("# Mine\n"));
});

test("forge cache prefix: text and --json", async () => {
  const root = repo(LOCAL);
  const cwd = process.cwd();
  const log = console.log;
  let out = "";
  console.log = (s) => {
    out += `${s}\n`;
  };
  process.chdir(root);
  try {
    await handleCache(["cache", "prefix", "--json"]);
    const r = JSON.parse(out);
    assert.deepEqual(
      r.files.map((f) => f.path),
      ["AGENTS.md", "CLAUDE.md"],
    );
    assert.match(r.prefix.hash, /^[0-9a-f]{12}$/);
    assert.equal(r.changed, null);
    out = "";
    await handleCache(["cache", "prefix"]);
    assert.match(out, /Stable prefix/);
    assert.match(out, /unchanged since/);
  } finally {
    console.log = log;
    process.chdir(cwd);
  }
  assert.ok(existsSync(join(root, PREFIX_STATE)));
});

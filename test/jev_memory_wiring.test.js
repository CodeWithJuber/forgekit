// Jev memory wired into the rest of forge: the context assembler (working layer), the
// knowledge router and `remember` (semantic layer), and the options forge's `memory` command
// and MCP server pass to the library. These need modules a standalone memory package does not
// ship, so they live apart from test/jev_memory.test.js. No network: every Jev answer comes from
// an injected transport, and the API key is set in-file (per the hermetic convention).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

process.env.TYPESAFE_API_KEY = "tsk-test-only";
// Every layer on, including the two the default leaves off.
process.env.FORGE_JEV_MEMORY = "all";

import { load as loadAtlas } from "../src/atlas.js";
import { brainStore } from "../src/brain.js";
import { BRAND } from "../src/brand.js";
import { COMMANDS } from "../src/commands.js";
import { MEMORY_COMMAND, MEMORY_COMMON_FLAGS } from "../src/commands_memory.js";
import { assemble } from "../src/context.js";
import { factFilePath, JEV_BATCH, readJournal } from "../src/jev_memory.js";
import { assembleWorking, FORGE_MEMORY_OPTIONS } from "../src/jev_memory_forge.js";
import { memoryDryRun } from "../src/jev_memory_tools.js";
import { storeFact } from "../src/knowledge_router.js";
import { archiveRecord, loadClaims, readUses, repoLedger } from "../src/ledger_store.js";
import { rememberVerified } from "../src/remember_verified.js";
import { epochDay } from "../src/util.js";
import { choiceOf, fakeJev, fixture, noulOf, put } from "./_jev_fakes.js";

// ── forge's options for the library ───────────────────────────────────────────────────

test("the fact-file floor's path is the file the brain store writes", () => {
  const root = fixture();
  assert.equal(factFilePath(root, "deploy-day"), join(brainStore(root), "facts", "deploy-day.md"));
  assert.equal(brainStore(root), join(root, BRAND.dir, "brain"));
});

test("forge's memory options: the context assembler, learned skills and the setup command", async () => {
  assert.equal(FORGE_MEMORY_OPTIONS.assembleWorking, assembleWorking);
  assert.equal(FORGE_MEMORY_OPTIONS.skills, true);
  assert.equal(
    FORGE_MEMORY_OPTIONS.enableHint,
    `\`${BRAND.cli} discover setup --decisions on\`, FORGE_LLM=1, or --llm`,
  );
  const root = fixture();
  put(root, "fact", { name: "login-flow", text: "the login flow posts to /api/session" });
  const task = "improve the login flow";
  const r = await memoryDryRun(root, "working", { task, llm: false }, { assembleWorking });
  const direct = assemble(root, task, {
    atlas: loadAtlas(root),
    nowDay: epochDay(),
    llm: false,
    measure: true,
  });
  assert.equal(r.layer, "working");
  assert.equal(r.memory.memoryClaims, direct.memory.memoryClaims);
  assert.deepEqual(
    r.selection.map((s) => s.id),
    direct.selection.map((s) => s.id),
  );
});

test("forge's memory entry is the standalone one plus admit (--budget) and skills", () => {
  const forge = /** @type {any} */ (COMMANDS.memory);
  assert.deepEqual(forge.subcommands, ["status", "admit", "replay", "verify", "skills", "forget"]);
  for (const sub of MEMORY_COMMAND.subcommands) assert.ok(forge.subcommands.includes(sub), sub);
  assert.deepEqual(forge.flags.slice(-MEMORY_COMMON_FLAGS.length), MEMORY_COMMON_FLAGS);
  assert.deepEqual(forge.env, MEMORY_COMMAND.env);
  assert.deepEqual(
    [forge.strict, forge.defaultSub],
    [MEMORY_COMMAND.strict, MEMORY_COMMAND.defaultSub],
  );
  const flags = forge.flags.map((f) => f.flag);
  assert.ok(flags.includes("--budget <tokens>") && flags.includes("--remove <slug>"));
  assert.ok(!MEMORY_COMMAND.flags.some((f) => f.flag === "--budget <tokens>"));
  assert.ok(!MEMORY_COMMAND.subcommands.includes("admit"));
  assert.ok(!MEMORY_COMMAND.subcommands.includes("skills"));
});

// ── the layers through forge's context assembler, knowledge router and `remember` ────

test("assemble: Jev off → exactly the rubric's result (no memory block, no extra items)", () => {
  const root = fixture();
  put(root, "fact", { name: "login-flow", text: "the login flow posts to /api/session" });
  put(root, "summary", { text: "fixed the login redirect loop", files: ["src/login.js"] });
  const task = "improve the login flow redirect";
  const base = assemble(root, task, { nowDay: 120 });
  const call = fakeJev(() => noulOf(0.99));
  const off = assemble(root, task, { nowDay: 120, llm: false, jevCall: call });
  assert.deepEqual(off, base);
  assert.equal(call.calls.length, 0);
  assert.equal("memory" in base, false);
});

test("assemble: Jev on → admits what it judged needed, drops the rest, measures full vs admitted", () => {
  const root = fixture();
  const fact = put(root, "fact", {
    name: "login-flow",
    text: "the login flow posts to /api/session",
  });
  const summary = put(root, "summary", {
    text: "fixed the login redirect loop",
    files: ["src/login.js"],
  });
  const decision = put(root, "decision", { text: "chose argon2 for password hashing" });
  const task = "improve the login flow redirect";
  const call = fakeJev((k, _q, payload) => {
    const text = payload.state.memory[k];
    return noulOf(text.includes("redirect loop") ? 0.93 : 0.05);
  });
  const r = assemble(root, task, { nowDay: 120, llm: true, jevCall: call });
  const ids = r.selection.map((s) => s.id);
  assert.ok(ids.includes(`summary:${summary.id.slice(0, 8)}`), "a widened kind Jev admitted");
  assert.ok(!ids.includes(`fact:${fact.id.slice(0, 8)}`), "a rubric fact Jev dropped");
  assert.ok(!ids.includes(`decision:${decision.id.slice(0, 8)}`));
  assert.equal(r.memory.jev.asked, 3);
  assert.equal(r.memory.jev.admitted, 1);
  assert.equal(r.memory.jev.dropped, 2);
  assert.equal(r.memory.memoryClaims, 3);
  assert.ok(r.memory.fullTokens > r.memory.admittedTokens);
  assert.ok(r.memory.reduction > 0 && r.memory.reduction <= 1);
});

test("assemble: memory past Jev's batch stays out — a short off-topic fact cannot win on density", () => {
  const root = fixture();
  // Short, off-topic facts the rubric would pack first (equal score, fewest tokens) …
  for (let i = 0; i < JEV_BATCH + 10; i++)
    put(root, "fact", { name: `n${i}`, text: `budget alert ${i}` });
  // … and one long, on-topic one.
  const onTopic = put(root, "fact", {
    name: "login-redirect",
    text: "the login redirect loop came from the session cookie path; keep it at / for the login flow",
  });
  // Jev rejects every off-topic fact it is shown; the 10 it is never shown (past the
  // relevance-ranked batch) are the ones the old rule packed on value density alone.
  const call = fakeJev((k, _q, payload) =>
    noulOf(payload.state.memory[k].includes("redirect loop") ? 0.95 : 0.1),
  );
  const r = assemble(root, "fix the login redirect loop", {
    nowDay: 120,
    llm: true,
    jevCall: call,
  });
  assert.equal(Object.keys(call.calls[0].questions).length, JEV_BATCH);
  assert.equal(r.memory.jev.dropped, JEV_BATCH - 1);
  assert.deepEqual(
    r.selection.filter((s) => s.source === "fact").map((s) => s.id),
    [`fact:${onTopic.id.slice(0, 8)}`],
    "only memory Jev judged (and admitted) is packed",
  );
});

test("assemble: Jev on but the call fails → the rubric's selection, unchanged", () => {
  const root = fixture();
  put(root, "fact", { name: "login-flow", text: "the login flow posts to /api/session" });
  put(root, "summary", { text: "fixed the login redirect loop", files: ["src/login.js"] });
  const task = "improve the login flow redirect";
  const base = assemble(root, task, { nowDay: 120 });
  const failed = assemble(root, task, { nowDay: 120, llm: true, jevCall: () => null });
  assert.deepEqual(failed, base);
});

test("assemble: measure adds the memory block with Jev off, and touches nothing else", () => {
  const root = fixture();
  put(root, "fact", { name: "a", text: "alpha beta gamma" });
  const base = assemble(root, "alpha", { nowDay: 120 });
  const measured = assemble(root, "alpha", { nowDay: 120, measure: true });
  const { memory, ...rest } = measured;
  assert.deepEqual(rest, base);
  assert.equal(memory.jev, null);
  assert.equal(memory.memoryClaims, 1);
});

test("rememberVerified: transient refused (force stores), duplicate skipped, supersede archives", () => {
  const root = fixture();
  const transient = fakeJev((k) => (k === "durable" ? noulOf(0.05) : choiceOf("new", 0.9)));
  const refused = rememberVerified(root, "wip", "I am halfway through the refactor", {
    llm: true,
    call: transient,
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.refused, true, "the one refusal a caller may override");
  assert.match(refused.reason, /one-off/);
  assert.equal(loadClaims(repoLedger(root)).length, 0, "nothing stored");
  const forced = rememberVerified(root, "wip", "I am halfway through the refactor", {
    force: true,
    llm: true,
    call: transient,
  });
  assert.equal(forced.ok, true);
  assert.equal(transient.calls.length, 1, "force skips the check");

  const old = put(root, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  const same = fakeJev((k) => (k === "durable" ? noulOf(0.9) : choiceOf("same_as_f0", 0.95)));
  const dup = rememberVerified(root, "deploys", "deploys happen on Tuesdays", {
    llm: true,
    call: same,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(loadClaims(repoLedger(root)).filter((c) => c.body?.name === "deploys").length, 0);
  assert.ok(readUses(repoLedger(root)).has(old.id), "the existing fact's use is recorded");

  // (A fresh repo: the duplicate step above used `old` today, and today's memory is a floor.)
  const root2 = fixture();
  const stale = put(root2, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  const conflict = fakeJev((k) => (k === "durable" ? noulOf(0.9) : choiceOf("conflicts_f0", 0.9)));
  const r = rememberVerified(root2, "release-day", "we deploy on Thursdays", {
    llm: true,
    call: conflict,
  });
  assert.equal(r.ok, true);
  assert.equal(r.superseded?.id, stale.id);
  const live = loadClaims(repoLedger(root2)).map((c) => c.id);
  assert.ok(!live.includes(stale.id), "the contradicted fact left the live ledger");
  assert.ok(existsSync(join(repoLedger(root2), "attic", `${stale.id}.json`)), "…for the attic");
  assert.equal(archiveRecord(repoLedger(root2), stale.id)?.cause, "superseded");
  assert.ok(readJournal(root2).some((j) => j.kind === "action" && j.action === "superseded"));
});

test("storeFact: the semantic layer gates ledger facts; decisions are never checked", () => {
  const root = fixture();
  const transient = fakeJev(() => noulOf(0.05));
  const r = storeFact(root, "the build is currently red on my branch", {
    route: { home: "ledger-fact", confidence: 1, provenance: "test", neighbors: [], write: "auto" },
    llm: true,
    call: transient,
  });
  assert.equal(r.ok, false);
  assert.equal(r.refused, true);
  const forced = storeFact(root, "the build is currently red on my branch", {
    route: { home: "ledger-fact", confidence: 1, provenance: "test", neighbors: [], write: "auto" },
    force: true,
    llm: true,
    call: transient,
  });
  assert.equal(forced.stored, true);
  const decision = storeFact(root, "we picked Postgres over Mongo", {
    route: { home: "decision", confidence: 1, provenance: "test", neighbors: [], write: "auto" },
    llm: true,
    call: transient,
  });
  assert.equal(decision.stored, true);
  assert.equal(transient.calls.length, 1);
});

test("working: an asked item whose answer is garbled keeps its rubric standing", () => {
  const root = fixture();
  const a = put(root, "fact", { name: "login-a", text: "login uses the session cookie" });
  const b = put(root, "fact", { name: "login-b", text: "login retries twice on 503" });
  const base = assemble(root, "fix the login flow", { nowDay: 120 });
  // One answer validates, the other is garbled (wrong type) — systemOne drops only that one.
  const firstOnly = fakeJev((k) => (k === "m0" ? noulOf(0.9) : { type: "choice", choice: "x" }));
  const r = assemble(root, "fix the login flow", { nowDay: 120, llm: true, jevCall: firstOnly });
  const ids = (x) =>
    x.selection
      .filter((s) => s.source === "fact")
      .map((s) => s.id)
      .sort();
  assert.deepEqual(ids(r), ids(base), "a garbled verdict is no verdict: the rubric's facts stay");
  assert.ok([a, b].every((c) => ids(r).includes(`fact:${c.id.slice(0, 8)}`)));
  assert.equal(firstOnly.calls.length, 1);
});

test("semantic: supersede keeps a fact that evidence confirmed, that is today's, or file-backed", () => {
  const conflict = () =>
    fakeJev((k) => (k === "durable" ? noulOf(0.9) : choiceOf("conflicts_f0", 0.95)));
  // confirmed by a test.run outcome → val > 0.5
  const r1 = fixture();
  const confirmed = put(
    r1,
    "fact",
    { name: "deploy-day", text: "we deploy on Tuesdays" },
    { confirm: 3 },
  );
  // judged near the evidence (confirmations decay back to the 0.5 prior over weeks)
  const a = rememberVerified(r1, "release-day", "we deploy on Thursdays", {
    llm: true,
    call: conflict(),
    nowDay: 105,
  });
  assert.equal(a.superseded, undefined);
  assert.equal(a.contradicts?.id, confirmed.id);
  assert.match(a.kept, /evidence/);
  assert.ok(loadClaims(repoLedger(r1)).some((c) => c.id === confirmed.id));
  // minted today
  const r2 = fixture();
  const today = put(r2, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" }, { t: 500 });
  const b = rememberVerified(r2, "release-day", "we deploy on Thursdays", {
    llm: true,
    call: conflict(),
    nowDay: 500,
  });
  assert.match(b.kept ?? "", /today/);
  assert.ok(loadClaims(repoLedger(r2)).some((c) => c.id === today.id));
  // backed by a fact file (portable brain / FORGE_LEDGER_ONLY=0)
  const r3 = fixture();
  put(r3, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  mkdirSync(join(brainStore(r3), "facts"), { recursive: true });
  writeFileSync(join(brainStore(r3), "facts", "deploy-day.md"), "we deploy on Tuesdays\n");
  const c = rememberVerified(r3, "release-day", "we deploy on Thursdays", {
    llm: true,
    call: conflict(),
  });
  assert.match(c.kept ?? "", /fact file/);
});

test("semantic: storeFact never checks a personal recall note against this repo's ledger", () => {
  const call = fakeJev(() => noulOf(0.01));
  const r = storeFact(fixture(), "I prefer tabs over spaces everywhere", {
    route: { home: "recall", confidence: 1, provenance: "test", neighbors: [], write: "auto" },
    llm: true,
    call,
  });
  assert.equal(r.stored, true);
  assert.equal(call.calls.length, 0);
});

test("semantic: storeFact with archive:false (the autonomous path) never archives a fact", () => {
  const root = fixture();
  const old = put(root, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  const conflict = fakeJev((k) => (k === "durable" ? noulOf(0.9) : choiceOf("conflicts_f0", 0.95)));
  const r = storeFact(root, "we deploy on Thursdays", {
    route: { home: "ledger-fact", confidence: 1, provenance: "test", neighbors: [], write: "auto" },
    llm: true,
    call: conflict,
    archive: false,
  });
  assert.equal(r.stored, true);
  assert.equal(r.superseded, undefined);
  assert.ok(loadClaims(repoLedger(root)).some((c) => c.id === old.id));
});

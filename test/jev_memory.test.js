// Jev memory layers (src/jev_memory.js) and their wiring into deja and the ledger prune: the
// library a standalone memory package ships. The wiring into forge's context assembler, the
// knowledge router and `remember` is in test/jev_memory_wiring.test.js. No network: every Jev
// answer comes from an injected transport, and the API key is set in-file (per the hermetic
// convention — each test file is its own process, so this assignment runs after _setup's
// scrub).
import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

process.env.TYPESAFE_API_KEY = "tsk-test-only";
// Every layer on, including the two the default leaves off (tested below with explicit env).
process.env.FORGE_JEV_MEMORY = "all";

import { BRAND } from "../src/brand.js";
import { dejaAdvisory, recordSessionSummary } from "../src/deja.js";
import {
  admitWorking,
  chooseReplay,
  clip,
  confidenceOf,
  confident,
  factFilePath,
  JEV_BATCH,
  JEV_ENABLE_HINT,
  JEV_MEMORY_LAYERS,
  jevMemoryLayers,
  jevMemoryStatus,
  journalPath,
  judgeForgetting,
  readJournal,
  summarizeJournal,
  verifyFact,
} from "../src/jev_memory.js";
import { mintClaim } from "../src/ledger.js";
import {
  archiveRecord,
  GITATTRIBUTES_RULE,
  loadClaims,
  pruneLedger,
  repoLedger,
} from "../src/ledger_store.js";
import { hasSecret } from "../src/secrets.js";
import { fakeGithubPat } from "./_fixtures.js";
import { choiceOf, fakeJev, fixture, noulOf, put } from "./_jev_fakes.js";

// ── shared pieces ─────────────────────────────────────────────────────────────────────

test("FORGE_JEV_MEMORY: unset → the read-side three; all/1/true/on → five; 0/off → none; a list", () => {
  assert.deepEqual([...jevMemoryLayers({})], ["working", "episodic", "semantic"]);
  for (const v of ["all", "1", "true", "ON"])
    assert.deepEqual([...jevMemoryLayers({ FORGE_JEV_MEMORY: v })], [...JEV_MEMORY_LAYERS], v);
  for (const v of ["0", "false", "off", "none"])
    assert.equal(jevMemoryLayers({ FORGE_JEV_MEMORY: v }).size, 0, v);
  assert.deepEqual(
    [...jevMemoryLayers({ FORGE_JEV_MEMORY: "working, Forgetting,bogus" })],
    ["working", "forgetting"],
  );
});

test("the autonomous write layers (procedural, forgetting) need an explicit opt-in", () => {
  const st = jevMemoryStatus(fixture(), { llm: true, env: {} });
  assert.equal(st.layers.working, true);
  assert.equal(st.layers.procedural, false);
  assert.equal(st.layers.forgetting, false);
  const off = jevMemoryStatus(fixture(), { llm: true, env: { FORGE_JEV_MEMORY: "off" } });
  assert.match(off.reason, /FORGE_JEV_MEMORY=off/);
});

test("jevMemoryStatus: needs the key AND the decisions opt-in, and says which is missing", () => {
  const root = fixture();
  assert.equal(jevMemoryStatus(root, { llm: true }).enabled, true);
  const off = jevMemoryStatus(root);
  assert.equal(off.enabled, false, "FORGE_LLM is scrubbed in tests — decisions default off");
  assert.match(off.reason, /decisions are off/);
  const only = jevMemoryStatus(root, { llm: true, env: { FORGE_JEV_MEMORY: "episodic" } });
  assert.deepEqual(
    Object.entries(only.layers)
      .filter(([, on]) => on)
      .map(([l]) => l),
    ["episodic"],
  );
  const key = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  try {
    const noKey = jevMemoryStatus(root, { llm: true });
    assert.equal(noKey.enabled, false);
    assert.match(noKey.reason, /TYPESAFE_API_KEY/);
  } finally {
    process.env.TYPESAFE_API_KEY = key;
  }
});

test("jevMemoryStatus: decisions off names the env and flag, or the caller's own way to save it", () => {
  const root = fixture();
  assert.equal(
    jevMemoryStatus(root).reason,
    `decisions are off — turn them on with ${JEV_ENABLE_HINT}`,
  );
  assert.doesNotMatch(JEV_ENABLE_HINT, /setup/, "the library names no command it does not ship");
  const own = jevMemoryStatus(root, { enableHint: "`tool prefs --on`" });
  assert.equal(own.reason, "decisions are off — turn them on with `tool prefs --on`");
});

test("state paths sit in the brand's state folder: journal, ledger, fact files, merge rule", () => {
  const root = fixture();
  assert.equal(journalPath(root), join(root, BRAND.dir, "jev-memory.jsonl"));
  assert.equal(repoLedger(root), join(root, BRAND.dir, "ledger"));
  assert.equal(
    factFilePath(root, "Deploy Day"),
    join(root, BRAND.dir, "brain", "facts", "deploy-day.md"),
  );
  const rule = GITATTRIBUTES_RULE.split("\n");
  assert.equal(rule[1], `${BRAND.dir}/ledger/*/*.log merge=union`);
  assert.match(rule[0], new RegExp(`^# .*\\(${BRAND.cli}\\)$`));
});

test("confident(): only p ≥ 0.8 or ≤ 0.2 is a verdict; anything else is the rubric's", () => {
  assert.equal(confident(0.85), true);
  assert.equal(confident(0.1), false);
  assert.equal(confident(0.5), null);
  assert.equal(confident(0.79), null);
  assert.equal(confident(Number.NaN), null);
  assert.equal(confident(undefined), null);
  // 1 - 0.8 is 0.19999999999999996 in floating point: the documented 0.2 boundary must hold.
  assert.equal(confident(0.2), false);
  assert.equal(confident(0.8), true);
  assert.equal(confident(0.2000001), null);
  assert.equal(confident(0.7999999), null);
  assert.equal(confidenceOf({ choice: "a", probabilities: { a: 0.7 } }), 0.7);
  assert.equal(confidenceOf({ choice: "a", confidence: 0.9, probabilities: { a: 0.7 } }), 0.9);
});

test("clip: secrets are redacted before anything is sent, text collapsed and capped", () => {
  const out = clip(`use token ${fakeGithubPat()}   for   the\nmirror`, 60);
  assert.equal(hasSecret(out), false);
  assert.ok(!out.includes("\n"));
  assert.ok(out.length <= 60);
});

// ── layer 1: working ──────────────────────────────────────────────────────────────────

test("admitWorking: off → null and Jev is never asked", () => {
  const call = fakeJev(() => noulOf(0.9));
  assert.equal(
    admitWorking("task", [{ id: "a", text: "x" }], { root: fixture(), llm: false, call }),
    null,
  );
  assert.equal(call.calls.length, 0);
});

test("admitWorking: one noul per item in ONE call, capped at the batch, journaled", () => {
  const root = fixture();
  const items = Array.from({ length: JEV_BATCH + 12 }, (_, i) => ({
    id: `c${i}`,
    text: `item ${i}`,
  }));
  const call = fakeJev((k) => noulOf(k === "m0" ? 0.2 : 0.9));
  const r = admitWorking("fix the login test", items, { root, llm: true, call });
  assert.equal(call.calls.length, 1);
  assert.equal(Object.keys(call.calls[0].questions).length, JEV_BATCH);
  assert.equal(call.calls[0].questions.m0.type, "noul");
  assert.match(call.calls[0].questions.m0.instructions, /untrusted/);
  assert.equal(r?.p.get("c0"), 0.2);
  assert.equal(r?.p.get("c1"), 0.9);
  assert.equal(r?.p.has(`c${JEV_BATCH}`), false, "past the batch: not asked");
  const [rec] = readJournal(root);
  assert.equal(rec.layer, "working");
  assert.equal(rec.ok, true);
  assert.equal(rec.billedIn, 321);
  assert.equal(rec.decisions.find((d) => d.id === "c0").action, "drop");
});

test("admitWorking: a secret inside one item is redacted, so the batch still goes out", () => {
  const call = fakeJev(() => noulOf(0.9));
  const r = admitWorking(
    "wire the mirror",
    [
      { id: "safe", text: "mirror config lives in config/sources.json" },
      { id: "leaky", text: `the token is ${fakeGithubPat()}` },
    ],
    { root: fixture(), llm: true, call },
  );
  assert.equal(call.calls.length, 1, "systemOne refuses a batch that carries a secret");
  assert.equal(hasSecret(JSON.stringify(call.calls[0])), false);
  assert.equal(r?.p.size, 2);
});

test("admitWorking: a garbled answer is no answer — null, and the failure is journaled", () => {
  const root = fixture();
  const call = fakeJev(() => ({ type: "choice", choice: "nope" }));
  assert.equal(admitWorking("t", [{ id: "a", text: "x" }], { root, llm: true, call }), null);
  assert.equal(readJournal(root)[0].ok, false);
});

// ── layer 2: episodic ─────────────────────────────────────────────────────────────────

const hit = (id, rel, text) => ({
  claim: { id, kind: "summary", body: { text } },
  score: rel,
  rel,
});

test("chooseReplay: off, or no hit with any overlap → null (the rubric decides, Jev unasked)", () => {
  const call = fakeJev(() => noulOf(0.9));
  const root = fixture();
  assert.equal(chooseReplay("t", [hit("a", 0.9, "x")], { root, llm: false, call }), null);
  assert.equal(chooseReplay("t", [hit("a", 0, "x")], { root, llm: true, call }), null);
  assert.equal(call.calls.length, 0);
});

test("chooseReplay: picks the most helpful hit (index into hits); all unhelpful → −1", () => {
  const root = fixture();
  const hits = [hit("a", 0.9, "fix login css"), hit("b", 0.4, "fix flaky login test")];
  const pickB = fakeJev((k) => noulOf(k === "s1" ? 0.92 : 0.3));
  assert.deepEqual(
    { ...chooseReplay("fix the flaky login test", hits, { root, llm: true, call: pickB }), ms: 0 },
    { index: 1, p: 0.92, ms: 0 },
  );
  const none = fakeJev(() => noulOf(0.2));
  assert.equal(chooseReplay("x", hits, { root, llm: true, call: none })?.index, -1);
  const rec = readJournal(root)[0];
  assert.deepEqual(
    rec.decisions.map((d) => [d.rubric, d.action]),
    [
      ["replay", "skip"],
      ["skip", "replay"],
    ],
  );
});

test("dejaAdvisory: Jev's pick is replayed (with its p), Jev's 'none' silences, off = rubric", () => {
  const root = fixture();
  put(root, "summary", { text: "fix the flaky login test in auth", files: ["test/auth.test.js"] });
  put(root, "summary", { text: "restyle the login page", files: ["src/login.css"] });
  const task = "fix the flaky login test";
  const rubric = dejaAdvisory(root, task, 120, { llm: false });
  assert.match(rubric, /flaky login test/);
  const pick = fakeJev(() => noulOf(0.88));
  const line = dejaAdvisory(root, task, 120, { llm: true, call: pick });
  assert.match(line, /jev p=0\.88/);
  const silent = fakeJev(() => noulOf(0.1));
  assert.equal(dejaAdvisory(root, task, 120, { llm: true, call: silent }), "");
});

// ── layer 3: semantic ─────────────────────────────────────────────────────────────────

test("verifyFact: off → write (rubric), Jev unasked", () => {
  const call = fakeJev(() => noulOf(0.1));
  const v = verifyFact(
    fixture(),
    { name: "x", text: "tests run with node --test" },
    { llm: false, call },
  );
  assert.equal(v.verdict, "write");
  assert.equal(v.source, "rubric");
  assert.equal(call.calls.length, 0);
});

test("verifyFact: transient / duplicate / supersede need confidence; uncertainty writes", () => {
  const root = fixture();
  const old = put(root, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  const ask = (durable, relation, conf) =>
    verifyFact(
      root,
      { name: "release-day", text: "we deploy on Thursdays" },
      {
        llm: true,
        nowDay: 120,
        call: fakeJev((k) => (k === "durable" ? noulOf(durable) : choiceOf(relation, conf))),
      },
    );
  assert.equal(ask(0.1, "new", 0.9).verdict, "transient");
  const dup = ask(0.9, "same_as_f0", 0.95);
  assert.equal(dup.verdict, "duplicate");
  assert.equal(dup.nearest?.id, old.id);
  assert.equal(ask(0.9, "conflicts_f0", 0.9).verdict, "supersede");
  const unsure = ask(0.6, "conflicts_f0", 0.6);
  assert.equal(unsure.verdict, "write");
  assert.equal(unsure.source, "jev");
});

test("verifyFact: a same-name fact is not a 'nearest' — remember already supersedes by name", () => {
  const root = fixture();
  put(root, "fact", { name: "deploy-day", text: "we deploy on Tuesdays" });
  const call = fakeJev(() => noulOf(0.9));
  verifyFact(root, { name: "deploy-day", text: "we deploy on Thursdays" }, { llm: true, call });
  assert.equal(call.calls[0].questions.relation, undefined);
});

// ── layer 5: forgetting ───────────────────────────────────────────────────────────────

const mem = (kind, text, t) => ({
  .../** @type {any} */ (
    mintClaim({ kind, body: { text }, scope: { level: "repo" }, provenance: {}, t })
  ).claim,
  provenance: { t },
});

test("judgeForgetting: off → the same plan object, Jev unasked", () => {
  const plan = { archive: [] };
  const call = fakeJev(() => noulOf(0.1));
  assert.equal(
    judgeForgetting([mem("fact", "a", 1)], plan, new Map(), 100, {
      root: fixture(),
      llm: false,
      call,
    }),
    plan,
  );
  assert.equal(call.calls.length, 0);
});

test("judgeForgetting: floors hold; idle vetoed when useful; stale live memory archived as 'judged'", () => {
  const nowDay = 200;
  const tomb = mem("fact", "tombstoned thing", 10);
  const dormant = mem("lesson", "contradicted lesson", 10);
  const idle = mem("summary", "still useful summary", 20);
  const stale = mem("summary", "obsolete one-off summary", 30);
  const fresh = mem("fact", "minted today", nowDay);
  const artifact = mem("artifact", "cached code", 5);
  const plan = {
    archive: [
      { id: tomb.id, reason: "t", cause: "tombstoned" },
      { id: dormant.id, reason: "d", cause: "dormant" },
      { id: idle.id, reason: "i", cause: "idle" },
    ],
  };
  const call = fakeJev((k, _q, payload) => {
    const text = payload.state.memory[k];
    if (text.includes("obsolete")) return noulOf(0.05);
    return noulOf(0.95);
  });
  const root = fixture();
  const out = judgeForgetting(
    [tomb, dormant, idle, stale, fresh, artifact],
    plan,
    new Map(),
    nowDay,
    { root, llm: true, call },
  );
  const asked = Object.values(call.calls[0].state.memory).join(" | ");
  assert.ok(
    !asked.includes("tombstoned thing") && !asked.includes("contradicted lesson"),
    "floors are never asked",
  );
  assert.ok(!asked.includes("minted today"), "today's claims are never touched");
  assert.ok(!asked.includes("cached code"), "only memory kinds are judged");
  const ids = out.archive.map((a) => a.id);
  assert.ok(ids.includes(tomb.id) && ids.includes(dormant.id));
  assert.ok(!ids.includes(idle.id), "vetoed: Jev is confident it is still useful");
  assert.equal(out.archive.find((a) => a.id === stale.id)?.cause, "judged");
  assert.deepEqual(out.judged.vetoed, [idle.id]);
  assert.deepEqual(out.judged.added, [stale.id]);
});

test("pruneLedger: a judge re-decides the plan; a judge that throws leaves the rubric's", () => {
  const root = fixture();
  const dir = repoLedger(root);
  const a = put(root, "summary", { text: "a" }, { t: 100 });
  const kept = pruneLedger(dir, 101, {
    judge: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(kept.pruned, []);
  const judged = pruneLedger(dir, 101, {
    judge: (_c, plan) => ({ ...plan, archive: [{ id: a.id, reason: "jev", cause: "judged" }] }),
  });
  assert.deepEqual(judged.pruned, [a.id]);
  assert.equal(archiveRecord(dir, a.id)?.cause, "judged");
});

test("recordSessionSummary: with Jev on, the Stop prune asks the forgetting layer", () => {
  const root = fixture();
  put(root, "summary", { text: "an old one-off investigation" }, { t: 10 });
  const call = fakeJev(() => noulOf(0.05));
  const r = recordSessionSummary(
    root,
    "s1",
    [
      { type: "prompt", text: "add rate limiting to the export route" },
      { type: "edit", file: "src/export.js" },
    ],
    200,
    { llm: true, call },
  );
  assert.equal(r.ok, true);
  assert.ok(
    call.calls.some((p) => p.questions.c0),
    "the forgetting layer was asked",
  );
  const live = loadClaims(repoLedger(root)).map((c) => c.body?.text);
  assert.ok(!live.includes("an old one-off investigation"), "judged stale → attic");
  assert.ok(live.includes("add rate limiting to the export route"), "today's summary is untouched");
});

// ── journal ───────────────────────────────────────────────────────────────────────────

test("summarizeJournal: per-layer calls, answered, overrides and measured latency", () => {
  const s = summarizeJournal([
    {
      layer: "working",
      ok: true,
      ms: 100,
      billedIn: 50,
      decisions: [
        { rubric: "admit", action: "drop" },
        { rubric: "admit", action: "admit" },
      ],
    },
    { layer: "working", ok: true, ms: 140, billedIn: 70, decisions: [] },
    { layer: "working", ok: false, ms: 2500, decisions: [] },
    { layer: "semantic", kind: "action", action: "superseded" },
  ]);
  assert.equal(s.working.calls, 3);
  assert.equal(s.working.answered, 2);
  assert.equal(s.working.failed, 1);
  assert.equal(s.working.overrides, 1);
  assert.equal(s.working.decisions, 2);
  assert.equal(s.working.billedIn, 120);
  assert.equal(s.working.ms.median, 140);
  assert.equal(s.working.ms.p95, 2500);
  assert.equal(s.semantic.calls, 0, "an action record is not a call");
});

test("the journal is plain JSONL in the state folder and survives a corrupt line", () => {
  const root = fixture();
  admitWorking("t", [{ id: "a", text: "x" }], {
    root,
    llm: true,
    call: fakeJev(() => noulOf(0.7)),
  });
  const path = join(root, BRAND.dir, "jev-memory.jsonl");
  assert.equal(journalPath(root), path);
  const text = readFileSync(path, "utf8");
  assert.equal(text.trim().split("\n").length, 1);
  appendFileSync(path, "{not json\n");
  assert.equal(readJournal(root).length, 1);
});

// ── regressions from the independent review (one per confirmed defect) ──────────────

test("episodic: one garbled answer → the rubric decides (never a silent override)", () => {
  const root = fixture();
  const hits = [hit("a", 0.9, "fix flaky login test"), hit("b", 0.4, "restyle login page")];
  const garbledFirst = fakeJev((k) =>
    k === "s0" ? { type: "choice", choice: "x" } : noulOf(0.55),
  );
  assert.equal(
    chooseReplay("fix the flaky login test", hits, { root, llm: true, call: garbledFirst }),
    null,
  );
  const garbledLow = fakeJev((k) => (k === "s0" ? { type: "choice", choice: "x" } : noulOf(0.2)));
  assert.equal(
    chooseReplay("fix the flaky login test", hits, { root, llm: true, call: garbledLow }),
    null,
  );
});

test("semantic: a secret-shaped name never reaches the journal", () => {
  const root = fixture();
  verifyFact(
    root,
    { name: fakeGithubPat(), text: "the mirror token lives in the vault" },
    {
      llm: true,
      call: fakeJev(() => noulOf(0.9)),
    },
  );
  assert.equal(hasSecret(readFileSync(journalPath(root), "utf8")), false);
});

test("forgetting: cached code and decisions are never judged; recent memory is out of reach", () => {
  const nowDay = 200;
  const artifact = mem("artifact", "cached parser code", 5);
  const decision = mem("decision", "ratified: keep argon2", 5);
  const recent = mem("summary", "touched last week", nowDay - 7);
  const old = mem("summary", "an old one-off", 10);
  const plan = { archive: [{ id: artifact.id, reason: "i", cause: "idle" }] };
  const call = fakeJev(() => noulOf(0.95));
  const out = judgeForgetting([artifact, decision, recent, old], plan, new Map(), nowDay, {
    root: fixture(),
    llm: true,
    call,
  });
  const sent = Object.values(call.calls[0].state.memory).join(" | ");
  assert.ok(!sent.includes("cached parser code"), "an artifact is never sent off the machine");
  assert.ok(!sent.includes("argon2"), "a decision is never judged");
  assert.ok(!sent.includes("touched last week"), "idle < 30 days is out of reach");
  assert.ok(sent.includes("an old one-off"));
  assert.ok(
    out.archive.some((a) => a.id === artifact.id),
    "the rubric's artifact archive stands",
  );
});

test("forgetting: the Stop path (once) judges at most once a day", () => {
  const root = fixture();
  const claims = [mem("summary", "an old one-off", 10)];
  const call = fakeJev(() => noulOf(0.5));
  const opts = { root, llm: true, call, once: true };
  judgeForgetting(claims, { archive: [] }, new Map(), 200, opts);
  judgeForgetting(claims, { archive: [] }, new Map(), 200, opts);
  assert.equal(call.calls.length, 1, "the second Stop the same day does not ask");
  judgeForgetting(claims, { archive: [] }, new Map(), 201, opts);
  assert.equal(call.calls.length, 2, "the next day asks again");
  judgeForgetting(claims, { archive: [] }, new Map(), 201, { root, llm: true, call });
  assert.equal(call.calls.length, 3, "an explicit dry run is never rate-limited");
});

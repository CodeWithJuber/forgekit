// CI attention: a port of the kit's src/ci.py (exact guarantees kit 1.1.0, MIT, (c) 2026 Juber
// Shaikh), replayed against the kit's own published data in test/fixtures/exact_guarantees/.
// Every number asserted here is a preregistered kit number: a mismatch is a FINDING, never a
// reason to change the expected value. All tests below are EXECUTED.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ALPHABET,
  ATTENTION_KIND,
  attentionCertificateCodec,
  checkAttentionCertificate,
  decideAttention,
  jobOracle,
  jobsToWord,
  loadAttentionData,
  MEANINGS,
  reference,
  runTable,
  verdict,
} from "../src/certify/ci_attention.js";
import { checkRelation, equivalent, learn, mutations, run } from "../src/certify/fsm.js";
import * as receiptsModule from "../src/certify/receipts.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "test", "fixtures", "exact_guarantees");
/** Reads a repo file as text with Windows CRLF normalised. */
const text = (...parts) => readFileSync(join(...parts), "utf8").replace(/\r\n/g, "\n");
const fixture = (name) => JSON.parse(text(FIXTURES, name));

const CERT = fixture("results_ci_certificate.json");
const EVIDENCE = fixture("results_evidence.json");
const PRIMARY = fixture("forgekit_ci.json");
const FAILED = fixture("forgekit_failed.json");
const LIVE = fixture("results_live_replay.json");
const RECEIPTS = fixture("live_receipts.json");
const READS = fixture("live_github_reads.json");

const sym = Object.fromEntries(ALPHABET.map((name, i) => [name, i]));
const word = (...names) => names.map((n) => sym[n]);

/** Every word of length 0..depth over `k` symbols. */
function allWords(k, depth) {
  const out = [[]];
  let layer = [[]];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    for (const w of layer) for (let a = 0; a < k; a++) next.push([...w, a]);
    out.push(...next);
    layer = next;
  }
  return out;
}

/** Sorted-key compact JSON, for content hashes of the copied fixtures. */
const canon = (v) =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canon).join(",")}]`
      : `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
          .join(",")}}`;
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

const tally = (items) => {
  const out = {};
  for (const x of items) out[x] = (out[x] ?? 0) + 1;
  return out;
};

// ------------------------------------------------------------------------- fixtures

test("ci-attention: the fixtures hold the kit's data, content for content", () => {
  // [ESTABLISHED] Content hashes of the kit 1.1.0 files (sorted-key compact JSON). Biome
  // reformatted whitespace in four of them; the parsed content is unchanged.
  const expected = {
    "forgekit_ci.json": "f1a352c19071d02abb23edcbe9f92abe77cc6dc5d77cd160571fc14c92d0e963",
    "forgekit_failed.json": "410957fa8174f7cd66567e69a623c11b6ae64a39078ad09b29319b294a36bc98",
    "live_receipts.json": "1898d5fd6c6c69bf755391faf20f7e1c46f4002b7a35beb69eda7eef322a8a3e",
    "live_github_reads.json": "1839efed684a4beb06d302edc842624623f34c1503dc349243df69dea3f910f2",
    "results_ci_certificate.json":
      "94ef9da35b1f7e1d537fab2217c4f144220caf05b08def90d321548806f25fc7",
    "results_evidence.json": "004fc256892626c8930c22d43a04fb70fb7536ead14aa5f9c00cb8b1b7f89980",
    "results_live_replay.json": "1acbcada2128b37877ab16bcfed826f1711642c8da9a201425f3ac7110fdfd0b",
  };
  for (const [name, hash] of Object.entries(expected))
    assert.equal(sha256(canon(fixture(name))), hash, name);
  const readme = text(FIXTURES, "README.md");
  for (const name of Object.keys(expected))
    assert.match(readme, new RegExp(name.replace(".", "\\.")));
  assert.match(readme, /MIT/);
  assert.match(readme, /Juber Shaikh/);
});

// ------------------------------------------------------------------------- alphabet and meanings

test("ci-attention: ALPHABET is the kit's 8 events in ci.py's order", () => {
  assert.deepEqual(
    [...ALPHABET],
    [
      "success",
      "failure",
      "timed_out",
      "action_required",
      "cancelled",
      "skipped",
      "invalid",
      "seal",
    ],
  );
  assert.deepEqual([...ALPHABET], CERT.alphabet);
  assert.ok(Object.isFrozen(ALPHABET));
  assert.equal(ATTENTION_KIND, "ci-attention");
});

test("ci-attention: MEANINGS are the 4 nested interpretations", () => {
  assert.deepEqual(
    MEANINGS.map((m) => [...m].sort()),
    [
      ["failure"],
      ["action_required", "failure", "timed_out"],
      ["action_required", "cancelled", "failure", "timed_out"],
      ["action_required", "cancelled", "failure", "skipped", "timed_out"],
    ],
  );
  for (let i = 1; i < MEANINGS.length; i++)
    for (const item of MEANINGS[i - 1]) assert.ok(MEANINGS[i].includes(item), `${item} nested`);
  assert.ok(Object.isFrozen(MEANINGS) && MEANINGS.every(Object.isFrozen));
});

// ------------------------------------------------------------------------- batch semantics

test("ci-attention: verdict gives WAIT, DEFER, YES, NO or ASK as ci.py does", () => {
  const cases = [
    [[], "WAIT"],
    [["success"], "WAIT"],
    [["failure", "skipped"], "WAIT"],
    [["seal"], "DEFER"],
    [["invalid"], "DEFER"],
    [["success", "invalid", "seal"], "DEFER"],
    [["success", "seal", "success"], "DEFER"],
    [["success", "seal", "seal"], "DEFER"],
    [["success", "seal"], "NO"],
    [["success", "success", "seal"], "NO"],
    [["failure", "seal"], "YES"],
    [["skipped", "failure", "seal"], "YES"],
    [["skipped", "seal"], "ASK"],
    [["timed_out", "seal"], "ASK"],
    [["action_required", "success", "seal"], "ASK"],
    [["cancelled", "seal"], "ASK"],
  ];
  for (const [names, want] of cases) assert.equal(verdict(word(...names)), want, names.join(" "));
  assert.throws(() => verdict([8]), RangeError);
  assert.throws(() => verdict([-1]), RangeError);
  assert.throws(() => verdict("seal"), TypeError);
});

test("ci-attention: reference() compiles exactly 68 reachable states, the kit's table", () => {
  const ref = reference();
  assert.equal(ref.outputs.length, 68, "[ESTABLISHED] 68 states, preregistered");
  assert.equal(ref.start, 0);
  // Reachability from the start state, by breadth-first search over the table.
  const seen = new Set([ref.start]);
  const queue = [ref.start];
  while (queue.length) {
    const s = queue.shift();
    for (const t of ref.transitions[s])
      if (!seen.has(t)) {
        seen.add(t);
        queue.push(t);
      }
  }
  assert.equal(seen.size, 68);
  assert.equal(EVIDENCE.ci.reference_states, 68);
  assert.deepEqual(tally(ref.outputs), { WAIT: 64, DEFER: 1, NO: 1, YES: 1, ASK: 1 });
  assert.deepEqual(
    { outputs: [...ref.outputs], transitions: ref.transitions.map((r) => [...r]), start: 0 },
    {
      outputs: CERT.reference.outputs,
      transitions: CERT.reference.transitions,
      start: CERT.reference.start,
    },
  );
});

test("ci-attention: runTable reads a word through a table and refuses bad input", () => {
  const ref = reference();
  assert.equal(runTable(ref, []), "WAIT");
  assert.equal(runTable(ref, word("skipped", "seal")), "ASK");
  assert.throws(() => runTable(ref, [8]), RangeError);
  assert.throws(() => runTable(ref, [0.5]), RangeError);
  assert.throws(() => runTable({ outputs: [], transitions: [], start: 0 }, []), TypeError);
  assert.throws(() => runTable({ outputs: ["A"], transitions: [[1]], start: 0 }, [0]), RangeError);
  assert.throws(() => runTable({ outputs: ["A"], transitions: [[0]], start: 1 }, []), RangeError);
});

test("ci-attention: 4,681 words through length 4 — reference = verdict = learned machine", () => {
  const ref = reference();
  const { learned } = loadAttentionData();
  const words = allWords(ALPHABET.length, 4);
  assert.equal(words.length, 4681, "[ESTABLISHED] preregistered word count");
  assert.equal(EVIDENCE.ci.direct_words, 4681);
  const differences = [];
  for (const w of words) {
    const a = runTable(ref, w);
    const b = verdict(w);
    const c = runTable(learned, w);
    if (a !== b || b !== c) differences.push({ w, a, b, c });
  }
  assert.deepEqual(differences, []);
});

// ------------------------------------------------------------------------- shipped data

test("ci-attention: data/ci_attention.json ships the kit tables with provenance", () => {
  const raw = JSON.parse(text(ROOT, "data", "ci_attention.json"));
  assert.equal(raw.kind, "ci-attention");
  assert.deepEqual(raw.alphabet, CERT.alphabet);
  assert.deepEqual(raw.reference, CERT.reference);
  assert.deepEqual(raw.learned, CERT.candidate);
  assert.deepEqual(raw.relation, CERT.relation);
  assert.equal(raw.learned.outputs.length, 8, "[ESTABLISHED] learned states, preregistered");
  assert.equal(raw.relation.length, 68, "[ESTABLISHED] relation pairs, preregistered");
  assert.equal(EVIDENCE.ci.learned_states, 8);
  assert.equal(EVIDENCE.ci.relation_pairs, 68);
  const p = raw.provenance;
  assert.equal(p.version, "1.1.0");
  assert.equal(p.license, "MIT");
  assert.match(p.copyright, /Juber Shaikh/);
  assert.match(p.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(p.source_file, "results/ci_certificate.json");
  assert.match(p.source_sha256, /^[0-9a-f]{64}$/);
  // The table format is the shared {outputs, transitions, start}.
  for (const table of [raw.reference, raw.learned])
    assert.deepEqual(Object.keys(table).sort(), ["outputs", "start", "transitions"]);
  // The loader checks the alphabet and the reference before handing out the learned machine.
  const data = loadAttentionData();
  assert.deepEqual(data.learned, CERT.candidate);
  assert.equal(loadAttentionData(), data, "cached");
});

// ------------------------------------------------------------------------- snapshot words

test("ci-attention: jobsToWord ports snapshot_word", () => {
  const run = (jobs, extra = {}) => ({ complete: true, total_count: jobs.length, jobs, ...extra });
  const job = (id, conclusion) => ({ id, name: `job ${id}`, conclusion });
  assert.deepEqual(
    jobsToWord(run([job(1, "success"), job(2, "neutral"), job(3, "skipped")])),
    word("success", "success", "skipped", "seal"),
    "neutral counts as success; seal appended",
  );
  assert.deepEqual(
    jobsToWord(run([job(1, "failure"), job(2, "mystery")])),
    word("failure", "invalid", "seal"),
    "an unknown conclusion is invalid",
  );
  assert.deepEqual(jobsToWord(run([job(1, null)])), word("invalid", "seal"));
  const invalid = word("invalid");
  assert.deepEqual(jobsToWord(run([])), invalid, "empty");
  assert.deepEqual(jobsToWord(run([job(1, "success")], { complete: false })), invalid);
  assert.deepEqual(jobsToWord(run([job(1, "success")], { complete: "yes" })), invalid);
  assert.deepEqual(jobsToWord(run([job(1, "success")], { total_count: 2 })), invalid, "count");
  assert.deepEqual(jobsToWord(run([job(1, "success"), job(1, "success")])), invalid, "dup ids");
  assert.deepEqual(jobsToWord(run([{ name: "x", conclusion: "success" }])), invalid, "no id");
  assert.deepEqual(jobsToWord({ complete: true, total_count: 0 }), invalid, "no jobs key");
  assert.deepEqual(jobsToWord(null), invalid);
});

test("ci-attention: jobOracle ports job_oracle", () => {
  const run = (conclusions, extra = {}) => ({
    complete: true,
    total_count: conclusions.length,
    jobs: conclusions.map((conclusion, id) => ({ id, name: `j${id}`, conclusion })),
    ...extra,
  });
  assert.equal(jobOracle(run(["success", "neutral"])), "NO");
  assert.equal(jobOracle(run(["success", "failure", "skipped"])), "YES");
  assert.equal(jobOracle(run(["success", "skipped"])), "ASK");
  assert.equal(jobOracle(run(["timed_out"])), "ASK");
  assert.equal(jobOracle(run(["success", "mystery"])), "DEFER");
  assert.equal(jobOracle(run([])), "DEFER");
  assert.equal(jobOracle(run(["success"], { complete: false })), "DEFER");
  assert.equal(jobOracle(run(["success"], { total_count: 3 })), "DEFER");
  assert.equal(
    jobOracle({
      complete: true,
      total_count: 2,
      jobs: [
        { id: 7, conclusion: "success" },
        { id: 7, conclusion: "success" },
      ],
    }),
    "DEFER",
  );
});

// ------------------------------------------------------------------------- archived replay

test("ci-attention: forgekit_ci.json is the newest-32 cohort, forgekit_failed.json the 12 failures", () => {
  assert.equal(PRIMARY.runs.length, 32);
  assert.match(PRIMARY.sample, /^Newest 32 completed CI runs/);
  assert.equal(FAILED.runs.length, 12);
  assert.match(
    FAILED.sample,
    /^Newest 12 additional completed CI runs with run conclusion failure/,
  );
  assert.ok(FAILED.runs.every((r) => r.conclusion === "failure"));
  const primaryIds = new Set(PRIMARY.runs.map((r) => r.id));
  assert.ok(
    FAILED.runs.every((r) => !primaryIds.has(r.id)),
    "the cohorts are disjoint",
  );
  // The evidence file names the cohorts by these file stems.
  assert.deepEqual(
    EVIDENCE.ci.snapshots.map((s) => [s.cohort, s.runs]),
    [
      ["forgekit_ci", 32],
      ["forgekit_failed", 12],
    ],
  );
});

test("ci-attention: kit snapshots replay to 16 NO, 6 YES, 8 ASK, 2 DEFER and 11 YES, 1 DEFER", () => {
  const { learned } = loadAttentionData();
  const outcomes = (cohort) => tally(cohort.runs.map((run) => runTable(learned, jobsToWord(run))));
  const primary = outcomes(PRIMARY);
  const failed = outcomes(FAILED);
  // [ESTABLISHED] preregistered kit numbers (README table, Research.md "Corrected cohort").
  assert.deepEqual(primary, { NO: 16, YES: 6, ASK: 8, DEFER: 2 });
  assert.deepEqual(failed, { YES: 11, DEFER: 1 });
  // Cross-check against results/evidence.json.
  const byCohort = Object.fromEntries(EVIDENCE.ci.snapshots.map((s) => [s.cohort, s.outcomes]));
  assert.deepEqual(primary, byCohort.forgekit_ci);
  assert.deepEqual(failed, byCohort.forgekit_failed);
});

test("ci-attention: all 44 archived snapshots — word + machine agree with jobOracle", () => {
  const { learned } = loadAttentionData();
  const ref = reference();
  const runs = [...PRIMARY.runs, ...FAILED.runs];
  assert.equal(runs.length, 44);
  const disagreements = [];
  for (const run of runs) {
    const w = jobsToWord(run);
    const answers = [runTable(learned, w), runTable(ref, w), verdict(w), jobOracle(run)];
    if (new Set(answers).size !== 1) disagreements.push({ id: run.id, answers });
  }
  assert.deepEqual(disagreements, []);
});

// ------------------------------------------------------------------------- live observations

/** Independent batch predicate over GitHub API rows (port of replay_live.provider_decision). */
function providerDecision(meta, page, scope) {
  const rows = page.jobs;
  if (
    meta.status !== "completed" ||
    meta.id !== scope.run_id ||
    meta.path !== scope.workflow ||
    meta.repository.full_name.toLowerCase() !== scope.repository ||
    meta.run_attempt !== scope.attempt ||
    meta.head_sha !== scope.head_sha ||
    rows.length === 0 ||
    rows.length !== page.total_count ||
    new Set(rows.map((j) => j.id)).size !== rows.length
  )
    return "DEFER";
  for (const r of rows)
    if (
      r.status !== "completed" ||
      !r.name ||
      r.run_id !== scope.run_id ||
      r.run_attempt !== scope.attempt ||
      r.head_sha !== scope.head_sha
    )
      return "DEFER";
  const statuses = new Set(rows.map((j) => j.conclusion));
  const optional = new Set(["timed_out", "action_required", "cancelled", "skipped"]);
  const clear = new Set(["success", "neutral", "failure"]);
  if ([...statuses].some((s) => !optional.has(s) && !clear.has(s))) return "DEFER";
  if (statuses.has("failure")) return "YES";
  return [...statuses].some((s) => optional.has(s)) ? "ASK" : "NO";
}

test("ci-attention: live observations reproduce results/live_replay.json [INFERENCE: signatures not re-verified in forgekit]", () => {
  // The study public key is not read (forgekit's guard refuses .pem paths), so the signature
  // step is skipped: each signed body is checked for scope, structure and freshness as of the
  // capture's end, then its word runs through the shipped machine.
  const { learned } = loadAttentionData();
  const when = Math.floor(Date.parse(READS.ended) / 1000);
  assert.equal(when, 1796066793);
  const detail = [];
  const signed = new Set();
  for (const [cohort, original] of [
    ["forgekit_ci", PRIMARY],
    ["forgekit_failed", FAILED],
  ]) {
    for (const run of original.runs) {
      const scope = {
        repository: original.repository.toLowerCase(),
        workflow: original.workflow,
        run_id: run.id,
        attempt: run.run_attempt,
        head_sha: run.head_sha,
      };
      const base = `https://api.github.com/repos/${scope.repository}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
      const meta = READS.responses[base];
      const page = READS.responses[`${base}/jobs?per_page=100&page=1`];
      const independent = providerDecision(meta, page, scope);
      const record = RECEIPTS[String(run.id)];
      let local;
      if (record.receipt) {
        const body = record.receipt.body;
        const checked = receiptsModule.checkUnsignedBodyForReplay(body, {
          expectedScope: scope,
          now: when,
        });
        assert.equal(checked.ok, true, String(run.id));
        assert.equal(checked.reason, "unsigned body checked");
        // The word verified_word would release: neutral as success, then the seal.
        const w = jobsToWord({ complete: true, total_count: body.total_count, jobs: body.jobs });
        assert.equal(ALPHABET[w.at(-1)], "seal");
        local = runTable(learned, w);
        const reduced = page.jobs
          .map((j) => ({ id: j.id, name: j.name, conclusion: j.conclusion }))
          .sort((a, b) => a.id - b.id);
        assert.deepEqual(reduced, body.jobs, "signed rows match the independent readback");
        signed.add(run.id);
      } else {
        assert.ok(record.reason, "an unsigned observation names its reason");
        local = "DEFER";
      }
      detail.push({
        cohort,
        run: run.id,
        attempt: run.run_attempt,
        github_conclusion: meta.conclusion,
        archived: jobOracle(run),
        local,
        independent,
        reason: record.reason ?? null,
      });
    }
  }
  assert.deepEqual(Object.keys(RECEIPTS).sort(), detail.map((r) => String(r.run)).sort());
  // The full per-attempt table, then the preregistered summary numbers.
  assert.deepEqual(detail, LIVE.attempts_detail);
  assert.equal(detail.length, 44);
  assert.equal(signed.size, 41, "[ESTABLISHED] 41 complete, signed attempts");
  const unsigned = tally(detail.filter((r) => r.reason).map((r) => r.reason));
  assert.deepEqual(unsigned, {
    "Nonterminal job in attempt": 2,
    "Attempt returned zero jobs or an invalid count": 1,
  });
  assert.deepEqual(
    detail.filter((r) => r.local !== r.independent),
    [],
    "the independent predicate agrees on all 44 outputs",
  );
  const definite = detail.filter((r) => r.local === "YES" || r.local === "NO");
  assert.equal(definite.length, 33, "33 definite answers");
  assert.deepEqual(
    definite.filter((r) => (r.local === "YES") !== (r.github_conclusion === "failure")),
    [],
    "GitHub's own failure flag agrees on every definite answer",
  );
  const asks = detail.filter((r) => r.local === "ASK");
  assert.equal(asks.length, 8, "8 need a choice");
  for (const r of asks) {
    const body = RECEIPTS[String(r.run)].receipt.body;
    const optional = new Set(
      body.jobs.map((j) => j.conclusion).filter((c) => !["success", "neutral"].includes(c)),
    );
    assert.deepEqual([...optional], ["skipped"], `run ${r.run}: the choice is about skipped jobs`);
  }
  const jobRows = Object.values(READS.responses)
    .filter((p) => Array.isArray(p.jobs))
    .reduce((n, p) => n + p.jobs.length, 0);
  assert.equal(jobRows, 301);
  assert.deepEqual(
    {
      attempts: detail.length,
      job_rows: jobRows,
      signed: signed.size,
      direct: definite.length,
      decisions: tally(detail.map((r) => r.local)),
      by_cohort: {
        forgekit_ci: tally(detail.filter((r) => r.cohort === "forgekit_ci").map((r) => r.local)),
        forgekit_failed: tally(
          detail.filter((r) => r.cohort === "forgekit_failed").map((r) => r.local),
        ),
      },
    },
    {
      attempts: LIVE.attempts,
      job_rows: LIVE.job_rows,
      signed: LIVE.signed,
      direct: LIVE.direct,
      decisions: LIVE.decisions,
      by_cohort: LIVE.by_cohort,
    },
  );
});

// ------------------------------------------------------------------------- decide + certificate

test("ci-attention: decideAttention on simulated events returns a verdict and a certificate", () => {
  const { verdict: v, certificate: cert } = decideAttention({ events: ["skipped", "seal"] });
  assert.equal(v, "ASK", "the kit README's `simulate skipped seal` example");
  assert.deepEqual(Object.keys(cert).sort(), [
    "answer",
    "assumptions",
    "checker",
    "kind",
    "question",
    "version",
    "witness",
  ]);
  assert.equal(cert.kind, "ci-attention");
  assert.equal(cert.version, 1);
  assert.equal(cert.answer, "ASK");
  assert.equal(cert.question.mode, "simulate");
  assert.deepEqual(cert.witness.word, ["skipped", "seal"]);
  assert.ok(cert.assumptions.length > 0 && cert.assumptions.every((a) => a.trim()));
  assert.deepEqual(Object.keys(cert.checker).sort(), ["name", "version"]);
  assert.deepEqual(checkAttentionCertificate(cert), {
    ok: true,
    reason: "consistent",
    mode: "simulate",
    signed: false,
  });
  // An unknown event name is invalid, as in try_workflow simulate.
  assert.equal(decideAttention({ events: ["success", "bogus", "seal"] }).verdict, "DEFER");
  assert.equal(decideAttention({ events: ["success"] }).verdict, "WAIT");
  assert.equal(decideAttention({ events: ["success", "seal"] }).verdict, "NO");
  assert.throws(() => decideAttention({}), TypeError);
  assert.throws(() => decideAttention({ events: [], snapshot: {} }), TypeError);
});

test("ci-attention: decideAttention on an archived snapshot certifies against jobOracle", () => {
  for (const run of [...PRIMARY.runs, ...FAILED.runs]) {
    const { verdict: v, certificate: cert } = decideAttention({ snapshot: run });
    assert.equal(v, jobOracle(run), String(run.id));
    assert.equal(cert.question.mode, "snapshot");
    assert.deepEqual(checkAttentionCertificate(cert), {
      ok: true,
      reason: "consistent",
      mode: "snapshot",
      signed: false,
    });
  }
});

test("ci-attention: the certificate checker rejects a changed answer, word or snapshot", () => {
  const run = PRIMARY.runs.find((r) => r.jobs.some((j) => j.conclusion === "failure"));
  const { certificate } = decideAttention({ snapshot: run });
  assert.equal(certificate.answer, "YES");
  const clone = () => JSON.parse(JSON.stringify(certificate));

  const wrongAnswer = clone();
  wrongAnswer.answer = "NO";
  assert.equal(checkAttentionCertificate(wrongAnswer).ok, false);

  const wrongWord = clone();
  wrongWord.witness.word = ["success", "seal"];
  wrongWord.answer = "NO";
  assert.equal(checkAttentionCertificate(wrongWord).ok, false, "word no longer matches the jobs");

  const wrongJobs = clone();
  for (const j of wrongJobs.witness.snapshot.jobs) j.conclusion = "success";
  assert.equal(checkAttentionCertificate(wrongJobs).ok, false);

  const wrongKind = clone();
  wrongKind.kind = "reach";
  assert.equal(checkAttentionCertificate(wrongKind).ok, false);

  const extraKey = { ...clone(), extra: 1 };
  assert.equal(checkAttentionCertificate(extraKey).ok, false);

  const unknownEvent = clone();
  unknownEvent.witness.word = ["bogus", "seal"];
  assert.equal(checkAttentionCertificate(unknownEvent).ok, false);

  assert.equal(checkAttentionCertificate(null).ok, false);
  assert.equal(checkAttentionCertificate("cert").ok, false);
});

test("ci-attention: the certificate codec round-trips canonical JSON", () => {
  const { certificate } = decideAttention({ snapshot: FAILED.runs[0] });
  const encoded = attentionCertificateCodec.encode(certificate);
  assert.equal(typeof encoded, "string");
  assert.ok(!encoded.includes("\n"));
  const decoded = attentionCertificateCodec.decode(encoded);
  assert.deepEqual(decoded, certificate);
  assert.equal(attentionCertificateCodec.encode(decoded), encoded, "one text form");
  // Key order does not matter on decode.
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(certificate).reverse()));
  assert.deepEqual(attentionCertificateCodec.decode(reordered), certificate);
  assert.throws(() => attentionCertificateCodec.decode("{"), SyntaxError);
  assert.throws(() => attentionCertificateCodec.decode('{"kind":"ci-attention"}'), TypeError);
});

// ------------------------------------------------------------------------- stage 2: u62's checker

/** The shipped tables as plain data, straight from the file (not through the loader). */
const SHIPPED = JSON.parse(text(ROOT, "data", "ci_attention.json"));

test("ci-attention: the shipped relation passes checkRelation — 68 pairs, 544 successor obligations", () => {
  const ref = reference();
  const { learned, relation } = SHIPPED;
  assert.equal(relation.length, 68, "[ESTABLISHED] relation pairs, preregistered");
  assert.equal(checkRelation(ref, learned, relation), true);
  // The obligations, counted one by one: every related pair has equal outputs, and every
  // symbol leads from a related pair to a related pair.
  const pairs = new Set(relation.map(([p, q]) => `${p},${q}`));
  assert.equal(pairs.size, 68, "no repeated pair");
  assert.ok(pairs.has(`${ref.start},${learned.start}`), "the start pair is related");
  let obligations = 0;
  for (const [p, q] of relation) {
    assert.equal(ref.outputs[p], learned.outputs[q], `outputs of (${p}, ${q})`);
    for (let a = 0; a < ALPHABET.length; a++) {
      assert.ok(
        pairs.has(`${ref.transitions[p][a]},${learned.transitions[q][a]}`),
        `(${p},${q})·${a}`,
      );
      obligations++;
    }
  }
  assert.equal(obligations, 544, "[ESTABLISHED] successor obligations, preregistered");
  assert.equal(EVIDENCE.ci.checked_successors, 544);
});

test("ci-attention: the kit's 5 malformed relations are all rejected", () => {
  // run_study.py ci_study: broken = [(), relation[1:], ((len(spec.outputs), 0),), ((True, 0),),
  // ((0,),)]. In the kit's sorted relation the first pair is the start pair (0, 0).
  const ref = reference();
  const { learned, relation } = SHIPPED;
  assert.deepEqual(relation[0], [0, 0]);
  const broken = [
    ["empty", []],
    ["start pair dropped", relation.slice(1)],
    ["state out of range", [[ref.outputs.length, 0]]],
    ["boolean for a state", [[true, 0]]],
    ["one-element pair", [[0]]],
  ];
  assert.equal(broken.length, EVIDENCE.ci.malformed_relations_rejected);
  for (const [name, r] of broken) assert.equal(checkRelation(ref, learned, r), false, name);
});

test("ci-attention: changing the learned start output from WAIT to YES breaks the relation", () => {
  // Not one of the five relations: this is the kit's Lean perturbation (audit_formal.py,
  // "changed WAIT to YES"), where Lean then rejected the proof. Here the checker rejects it.
  const ref = reference();
  const { learned, relation } = SHIPPED;
  assert.equal(learned.outputs[learned.start], "WAIT");
  const outputs = [...learned.outputs];
  outputs[learned.start] = "YES";
  assert.equal(checkRelation(ref, { ...learned, outputs }, relation), false);
});

test("ci-attention: all 448 transition and 32 output mutations of the learned machine are detected", () => {
  const ref = reference();
  const { learned, relation } = SHIPPED;
  const detected = { output: 0, transition: 0 };
  const longest = { output: 0, transition: 0 };
  const undetected = [];
  for (const mutant of mutations(learned)) {
    assert.equal(mutant.machine.start, learned.start, "the start state is kept");
    const result = equivalent(ref, mutant.machine);
    if (result.equal) {
      undetected.push({ kind: mutant.kind, state: mutant.state, symbol: mutant.symbol });
      continue;
    }
    // As run_study.py: the witness is a real counterexample, and the old relation no longer
    // passes for the mutant.
    assert.notEqual(verdict(result.word), run(mutant.machine, result.word));
    assert.equal(checkRelation(ref, mutant.machine, relation), false);
    detected[mutant.kind]++;
    longest[mutant.kind] = Math.max(longest[mutant.kind], result.word.length);
  }
  assert.deepEqual(undetected, []);
  // [ESTABLISHED] preregistered kit numbers (Research.md "What broke, and what held").
  assert.deepEqual(detected, { output: 32, transition: 448 });
  assert.deepEqual(longest, { output: 2, transition: 3 });
  assert.deepEqual(detected, {
    output: EVIDENCE.ci.mutations.detected_output,
    transition: EVIDENCE.ci.mutations.detected_transition,
  });
  assert.deepEqual(longest, EVIDENCE.ci.maximum_mutant_witness);
});

test("ci-attention: re-learning from the reference gives the shipped machine and relation", () => {
  const ref = reference();
  const asked = [];
  const query = (w) => {
    asked.push([...w]);
    return runTable(ref, w);
  };
  const equivalence = (hypothesis) => {
    const result = equivalent(ref, hypothesis);
    return result.equal ? null : result.word;
  };
  // [ASSUMPTION] bound 68: the reference's own state count, so it is a true bound here.
  const learned = learn({
    query,
    alphabetSize: ALPHABET.length,
    outputs: ["WAIT", "DEFER", "YES", "NO", "ASK"],
    bound: ref.outputs.length,
    equivalence,
  });
  // [ESTABLISHED] preregistered kit numbers: 122 distinct output queries, 2 equivalence
  // queries, one counterexample [0, 7] ("success, seal").
  assert.equal(learned.queries, 122);
  assert.equal(learned.equivalenceQueries, 2);
  assert.deepEqual(learned.counterexamples, [[0, 7]]);
  assert.equal(learned.queries, EVIDENCE.ci.distinct_output_queries);
  assert.equal(learned.equivalenceQueries, EVIDENCE.ci.equivalence_queries);
  assert.deepEqual(learned.counterexamples, EVIDENCE.ci.counterexamples);
  // The learner asks each distinct word once (it memoises), and the batch semantics agree with
  // the reference on every word it asked.
  assert.equal(new Set(asked.map((w) => w.join(","))).size, asked.length);
  assert.equal(asked.length, 122);
  assert.deepEqual(
    asked.filter((w) => verdict(w) !== runTable(ref, w)),
    [],
  );
  // The same table, state for state, and the same relation.
  const machine = {
    outputs: [...learned.machine.outputs],
    transitions: learned.machine.transitions.map((row) => [...row]),
    start: learned.machine.start,
  };
  assert.deepEqual(machine, SHIPPED.learned);
  const result = equivalent(ref, learned.machine);
  assert.equal(result.equal, true);
  assert.deepEqual(result.relation, SHIPPED.relation);
});

test("ci-attention: the loader runs checkRelation and refuses a tampered copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-attention-"));
  try {
    const write = (name, data) => {
      const file = join(dir, name);
      writeFileSync(file, JSON.stringify(data));
      return file;
    };
    // An untampered copy at another path loads, and is not the cached default.
    const copy = loadAttentionData(write("copy.json", SHIPPED));
    assert.deepEqual(copy.learned, SHIPPED.learned);
    assert.notEqual(copy, loadAttentionData());
    const refused = /relation does not prove/;
    const tampered = (mutate) => {
      const data = structuredClone(SHIPPED);
      mutate(data);
      return data;
    };
    // Each of these passes the older checks (alphabet, reference, table shape) and fails only
    // the relation, as the kit's try_workflow.checked_machine would.
    const cases = [
      ["start pair dropped", (d) => d.relation.shift()],
      [
        "start output WAIT -> YES",
        (d) => {
          d.learned.outputs[d.learned.start] = "YES";
        },
      ],
      [
        "one transition redirected",
        (d) => {
          d.learned.transitions[0][1] = d.learned.transitions[0][0];
        },
      ],
      ["a pair with different outputs", (d) => d.relation.push([7, 0])],
    ];
    for (const [name, mutate] of cases) {
      const file = write(`${name.replace(/\W+/g, "-")}.json`, tampered(mutate));
      assert.throws(() => loadAttentionData(file), refused, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------- review round 3

test("ci-attention: options.machine must be equivalent to reference()", () => {
  const events = { events: ["skipped", "seal"] };
  // An equivalent machine is accepted: the reference itself, or the learned machine.
  assert.equal(decideAttention(events, { machine: reference() }).verdict, "ASK");
  assert.equal(decideAttention(events, { machine: SHIPPED.learned }).verdict, "ASK");
  // A single-change mutant that would answer differently is refused before it answers.
  const wrong = mutations(SHIPPED.learned).find(
    (m) => run(m.machine, [sym.skipped, sym.seal]) !== "ASK",
  );
  assert.ok(wrong, "some mutant changes this answer");
  assert.throws(() => decideAttention(events, { machine: wrong.machine }), TypeError);
  // So is any other mutant, and a malformed table.
  for (const m of mutations(SHIPPED.learned).slice(0, 40))
    assert.throws(() => decideAttention(events, { machine: m.machine }), TypeError);
  assert.throws(
    () => decideAttention(events, { machine: { outputs: [], transitions: [], start: 0 } }),
    TypeError,
  );
});

test("ci-attention: the checker reports the mode and whether the answer is signed", () => {
  const simulated = checkAttentionCertificate(
    decideAttention({ events: ["failure", "seal"] }).certificate,
  );
  assert.deepEqual(simulated, { ok: true, reason: "consistent", mode: "simulate", signed: false });
  const replayed = checkAttentionCertificate(
    decideAttention({ snapshot: FAILED.runs[0] }).certificate,
  );
  assert.deepEqual(replayed, { ok: true, reason: "consistent", mode: "snapshot", signed: false });
  const refused = checkAttentionCertificate({ kind: "reach" });
  assert.equal(refused.ok, false);
  assert.equal(refused.signed, false);
  assert.ok("mode" in refused);
  const forged = decideAttention({ snapshot: FAILED.runs[0] }).certificate;
  forged.answer = "NO";
  assert.deepEqual(
    { ...checkAttentionCertificate(forged), reason: "" },
    { ok: false, reason: "", mode: "snapshot", signed: false },
  );
});

test("ci-attention: a snapshot is read once — an accessor snapshot defers", () => {
  // Reads of a getter can differ, so the decision would not follow from what the witness
  // records. Data properties only.
  const run = structuredClone(FAILED.runs[0]);
  assert.equal(decideAttention({ snapshot: run }).verdict, "YES");
  const clean = structuredClone(run.jobs).map((j) => ({ ...j, conclusion: "success" }));
  let reads = 0;
  Object.defineProperty(run, "jobs", {
    enumerable: true,
    get: () => (reads++ === 0 ? structuredClone(FAILED.runs[0].jobs) : clean),
  });
  const out = decideAttention({ snapshot: run });
  assert.equal(out.verdict, "DEFER");
  assert.deepEqual(checkAttentionCertificate(out.certificate), {
    ok: true,
    reason: "consistent",
    mode: "snapshot",
    signed: false,
  });
  // An accessor on the certificate itself is refused by the checker.
  const cert = decideAttention({ snapshot: FAILED.runs[0] }).certificate;
  let n = 0;
  const word = cert.witness.word;
  Object.defineProperty(cert.witness, "word", {
    enumerable: true,
    get: () => (n++ === 0 ? word : ["success", "seal"]),
  });
  assert.equal(checkAttentionCertificate(cert).ok, false);
});

test("ci-attention: the codec writes a shared in-memory DAG under the size cap, never expanding it", () => {
  const { certificate } = decideAttention({ snapshot: FAILED.runs[0] });
  // 2^20 leaves as text (over 4 MiB), 21 objects in memory.
  let dag = { leaf: 1 };
  for (let i = 0; i < 20; i++) dag = { a: dag, b: dag };
  const started = performance.now();
  assert.throws(
    () => attentionCertificateCodec.encode({ ...certificate, witness: dag }),
    RangeError,
  );
  assert.ok(performance.now() - started < 1000, "the cap is enforced while writing");
});

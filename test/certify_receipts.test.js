// Receipts: a port of the kit's src/attestation.py (exact guarantees kit 1.1.0, MIT, (c) 2026
// Juber Shaikh) to Ed25519 through node:crypto. Keys are generated here; the study key is never
// read. All tests below are EXECUTED.
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkAttentionCertificate, decideAttention } from "../src/certify/ci_attention.js";
import * as receiptsModule from "../src/certify/receipts.js";
import {
  canonicalReceiptBytes,
  generateReceiptKeyPair,
  KNOWN_CONCLUSIONS,
  MAX_AGE_SECONDS,
  PAGE_SIZE,
  RECEIPT_SCHEMA,
  ReceiptError,
  signReceipt,
  verifyReceipt,
} from "../src/certify/receipts.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(ROOT, "test", "fixtures", "exact_guarantees");
const fixture = (name) =>
  JSON.parse(readFileSync(join(FIXTURES, name), "utf8").replace(/\r\n/g, "\n"));

const KEYS = generateReceiptKeyPair();
const OTHER = generateReceiptKeyPair();
const T0 = 1_800_000_000;
const SCOPE = Object.freeze({
  repository: "Acme/Widgets",
  workflow: ".github/workflows/ci.yml",
  run_id: 4242,
  attempt: 2,
  head_sha: "0123456789abcdef0123456789abcdef01234567",
});

/** A GitHub API job row for SCOPE. */
const apiRow = (id, conclusion, status = "completed") => ({
  id,
  name: `job ${id}`,
  conclusion,
  status,
  run_id: SCOPE.run_id,
  run_attempt: SCOPE.attempt,
  head_sha: SCOPE.head_sha,
});
const pagesFor = (n) =>
  Array.from({ length: Math.ceil(n / PAGE_SIZE) }, (_, i) =>
    Math.min(PAGE_SIZE, n - PAGE_SIZE * i),
  );
/** A collector read of `rows`: complete pagination, the API's total. */
const read = (rows, extra = {}) => ({
  scope: SCOPE,
  capturedAt: T0,
  pages: pagesFor(rows.length),
  jobs: rows,
  totalCount: rows.length,
  ...extra,
});
const ROWS = [apiRow(30, "success"), apiRow(10, "neutral"), apiRow(20, "skipped")];
const verifyAt = (receipt, now = T0 + 60, opts = {}) =>
  verifyReceipt(receipt, { publicKey: KEYS.publicKey, expectedScope: SCOPE, now, ...opts });
/** Signs any body with the collector key, bypassing the collector's own checks. */
const handSign = (body, privateKey = KEYS.privateKey) => ({
  body,
  signature: sign(null, canonicalReceiptBytes(body), createPrivateKey(privateKey)).toString(
    "base64",
  ),
});
const goodBody = () => structuredClone(signReceipt(read(ROWS), KEYS.privateKey).body);
const decide = (receipt, now = T0 + 60) =>
  decideAttention(
    { receipt },
    { publicKey: KEYS.publicKey, expectedScope: SCOPE, now, maxAgeSeconds: MAX_AGE_SECONDS },
  );

test("receipts: constants follow attestation.py", () => {
  assert.equal(RECEIPT_SCHEMA, "ci-attention/github-attempt/v1");
  assert.equal(PAGE_SIZE, 100);
  assert.equal(MAX_AGE_SECONDS, 900);
  assert.deepEqual([...KNOWN_CONCLUSIONS].sort(), [
    "action_required",
    "cancelled",
    "failure",
    "neutral",
    "skipped",
    "success",
    "timed_out",
  ]);
});

test("receipts: generated keys are Ed25519 PEM strings for the caller to write", () => {
  assert.match(KEYS.publicKey, /^-----BEGIN PUBLIC KEY-----\n/);
  assert.match(KEYS.privateKey, /^-----BEGIN PRIVATE KEY-----\n/);
  assert.equal(createPublicKey(KEYS.publicKey).asymmetricKeyType, "ed25519");
  assert.notEqual(KEYS.publicKey, OTHER.publicKey);
});

test("receipts: sign then verify is ok", () => {
  const receipt = signReceipt(read(ROWS), KEYS.privateKey);
  assert.deepEqual(Object.keys(receipt).sort(), ["body", "signature"]);
  const verified = verifyAt(receipt);
  assert.equal(verified.ok, true);
  assert.equal(verified.reason, "verified");
  // The result carries the exact snapshot it verified: equal to the signed body, frozen, and not
  // the caller's object.
  assert.deepEqual(verified.body, receipt.body);
  assert.notEqual(verified.body, receipt.body);
  assert.ok(Object.isFrozen(verified.body) && Object.isFrozen(verified.body.jobs[0]));
  assert.equal(verified.signature, receipt.signature);
  // KeyObjects work as well as PEM text.
  const viaObjects = signReceipt(read(ROWS), createPrivateKey(KEYS.privateKey));
  const viaKeyObject = verifyReceipt(viaObjects, {
    publicKey: createPublicKey(KEYS.publicKey),
    expectedScope: SCOPE,
    now: T0,
  });
  assert.equal(viaKeyObject.ok, true);
  assert.equal(viaKeyObject.reason, "verified");
});

test("receipts: the body binds the versioned scope, capture time, page counts and ordered rows", () => {
  const { body } = signReceipt(read(ROWS), KEYS.privateKey);
  assert.deepEqual(body, {
    schema: "ci-attention/github-attempt/v1",
    scope: {
      repository: "acme/widgets",
      workflow: ".github/workflows/ci.yml",
      run_id: 4242,
      attempt: 2,
      head_sha: "0123456789abcdef0123456789abcdef01234567",
    },
    observed_at: T0,
    total_count: 3,
    page_counts: [3],
    jobs: [
      { id: 10, name: "job 10", conclusion: "neutral" },
      { id: 20, name: "job 20", conclusion: "skipped" },
      { id: 30, name: "job 30", conclusion: "success" },
    ],
  });
});

test("receipts: canonical bytes match Python json.dumps(sort_keys, ensure_ascii, compact)", () => {
  // Golden text produced by CPython's json module with the attestation.py settings.
  const body = {
    schema: "ci-attention/github-attempt/v1",
    scope: {
      repository: "acme/widgets",
      workflow: ".github/workflows/ci.yml",
      run_id: 12,
      attempt: 1,
      head_sha: "0".repeat(40),
    },
    observed_at: 1796066768,
    total_count: 2,
    page_counts: [2],
    jobs: [
      {
        id: 5,
        name: 'Test \u00e9 \u007f "q" \\ \t \u0001 \u{1F600} \u2028',
        conclusion: "neutral",
      },
      { id: 9, name: "Lint", conclusion: "skipped" },
    ],
  };
  const golden =
    '{"jobs":[{"conclusion":"neutral","id":5,"name":"Test \\u00e9 \\u007f \\"q\\" \\\\ \\t \\u0001 \\ud83d\\ude00 \\u2028"},{"conclusion":"skipped","id":9,"name":"Lint"}],"observed_at":1796066768,"page_counts":[2],"schema":"ci-attention/github-attempt/v1","scope":{"attempt":1,"head_sha":"0000000000000000000000000000000000000000","repository":"acme/widgets","run_id":12,"workflow":".github/workflows/ci.yml"},"total_count":2}';
  assert.equal(canonicalReceiptBytes(body).toString("latin1"), golden);
  assert.equal(
    canonicalReceiptBytes({ b: 1, a: [true, false, null] }).toString("latin1"),
    '{"a":[true,false,null],"b":1}',
  );
  for (const bad of [{ x: 1.5 }, { x: Number.NaN }, { x: undefined }, { x: () => 1 }, { x: 2n }])
    assert.throws(() => canonicalReceiptBytes(bad), ReceiptError);
});

test("receipts: a tampered row is refused and DEFERs", () => {
  const receipt = structuredClone(signReceipt(read(ROWS), KEYS.privateKey));
  receipt.body.jobs[0].conclusion = "failure";
  assert.deepEqual(verifyAt(receipt), {
    ok: false,
    reason: "Signature does not verify with the pinned key",
  });
  const out = decide(receipt);
  assert.equal(out.verdict, "DEFER");
  assert.deepEqual(out.certificate.witness.word, ["invalid"]);
  assert.equal(out.reason, "Signature does not verify with the pinned key");
});

test("receipts: the wrong scope is refused and DEFERs", () => {
  const receipt = signReceipt(read(ROWS), KEYS.privateKey);
  const changes = [
    { repository: "acme/gadgets" },
    { workflow: ".github/workflows/release.yml" },
    { run_id: 4243 },
    { attempt: 1 },
    { head_sha: "f".repeat(40) },
  ];
  for (const change of changes) {
    const expectedScope = { ...SCOPE, ...change };
    assert.deepEqual(
      verifyAt(receipt, T0, { expectedScope }),
      { ok: false, reason: "Receipt scope differs from request" },
      JSON.stringify(change),
    );
    const out = decideAttention({ receipt }, { publicKey: KEYS.publicKey, expectedScope, now: T0 });
    assert.equal(out.verdict, "DEFER");
  }
  // The repository compares case-insensitively, as GitHub does.
  assert.equal(
    verifyAt(receipt, T0, { expectedScope: { ...SCOPE, repository: "ACME/widgets" } }).ok,
    true,
  );
  // An invalid expected scope is refused, never guessed.
  for (const [change, reason] of [
    [{ head_sha: "abc123" }, "Expected a full Git commit SHA"],
    [{ repository: "acme/.." }, "Invalid repository"],
    [{ workflow: "ci.yml" }, "Invalid workflow"],
    [{ run_id: 0 }, "Invalid run or attempt"],
    [{ attempt: true }, "Invalid run or attempt"],
  ])
    assert.deepEqual(verifyAt(receipt, T0, { expectedScope: { ...SCOPE, ...change } }), {
      ok: false,
      reason,
    });
});

test("receipts: a receipt older than 900 s, or from the future, is refused and DEFERs", () => {
  const receipt = signReceipt(read(ROWS), KEYS.privateKey);
  assert.equal(verifyAt(receipt, T0 + 900).ok, true, "exactly 900 s is still fresh");
  const stale = { ok: false, reason: "Stale or future-dated receipt" };
  assert.deepEqual(verifyAt(receipt, T0 + 901), stale);
  assert.deepEqual(verifyAt(receipt, T0 - 1), stale);
  assert.equal(decide(receipt, T0 + 901).verdict, "DEFER");
  assert.equal(verifyAt(receipt, T0 + 1000, { maxAgeSeconds: 1000 }).ok, true);
  assert.equal(verifyAt(receipt, T0 + 0.9).ok, true, "seconds are floored as int(clock())");
  // No hidden clock: a missing decision time is refused.
  assert.deepEqual(verifyReceipt(receipt, { publicKey: KEYS.publicKey, expectedScope: SCOPE }), {
    ok: false,
    reason: "A decision time (now, in seconds) is required",
  });
  assert.equal(verifyAt(receipt, T0, { maxAgeSeconds: -1 }).ok, false);
});

test("receipts: the wrong key is refused and DEFERs", () => {
  const receipt = signReceipt(read(ROWS), OTHER.privateKey);
  assert.deepEqual(verifyAt(receipt), {
    ok: false,
    reason: "Signature does not verify with the pinned key",
  });
  assert.equal(decide(receipt).verdict, "DEFER");
  // Only a pinned Ed25519 public key is accepted.
  const keyRequired = {
    ok: false,
    reason: "An operator-pinned Ed25519 public key is required",
  };
  for (const publicKey of [undefined, "", KEYS.privateKey, createPrivateKey(KEYS.privateKey)])
    assert.deepEqual(
      verifyReceipt(receipt, { publicKey, expectedScope: SCOPE, now: T0 }),
      keyRequired,
    );
});

test("receipts: an unknown conclusion is refused by the collector and the verifier", () => {
  assert.throws(
    () => signReceipt(read([apiRow(1, "mystery")]), KEYS.privateKey),
    (e) => e instanceof ReceiptError && e.message === "Invalid name or unsupported conclusion",
  );
  const body = goodBody();
  body.jobs[1].conclusion = "mystery";
  const receipt = handSign(body);
  assert.deepEqual(verifyAt(receipt), {
    ok: false,
    reason: "Invalid name or unsupported conclusion",
  });
  assert.equal(decide(receipt).verdict, "DEFER");
});

test("receipts: duplicate job ids are refused by the collector and the verifier", () => {
  assert.throws(
    () => signReceipt(read([apiRow(7, "success"), apiRow(7, "success")]), KEYS.privateKey),
    (e) => e instanceof ReceiptError && e.message === "Unordered, duplicated or invalid job ID",
  );
  const body = goodBody();
  body.jobs[1].id = body.jobs[0].id;
  const receipt = handSign(body);
  assert.deepEqual(verifyAt(receipt), {
    ok: false,
    reason: "Unordered, duplicated or invalid job ID",
  });
  assert.equal(decide(receipt).verdict, "DEFER");
  // Rows out of id order are refused too.
  const unordered = goodBody();
  unordered.jobs.reverse();
  assert.equal(verifyAt(handSign(unordered)).reason, "Unordered, duplicated or invalid job ID");
});

test("receipts: a nonterminal job is refused by the collector and the verifier", () => {
  assert.throws(
    () =>
      signReceipt(read([apiRow(1, "success"), apiRow(2, null, "in_progress")]), KEYS.privateKey),
    (e) => e instanceof ReceiptError && e.message === "Nonterminal job in attempt",
  );
  // A signed body cannot carry a status; a nonterminal row shows as a null conclusion.
  const body = goodBody();
  body.jobs[2].conclusion = null;
  const receipt = handSign(body);
  assert.deepEqual(verifyAt(receipt), {
    ok: false,
    reason: "Invalid name or unsupported conclusion",
  });
  assert.equal(decide(receipt).verdict, "DEFER");
});

test("receipts: counts, pagination, fields and encoding are checked", () => {
  const refuse = (mutate, reason) => {
    const body = goodBody();
    mutate(body);
    assert.deepEqual(verifyAt(handSign(body)), { ok: false, reason }, reason);
  };
  refuse((b) => {
    b.total_count = 4;
  }, "Missing jobs or count mismatch");
  refuse((b) => {
    b.page_counts = [2, 1];
  }, "Incomplete pagination");
  refuse((b) => {
    b.extra = true;
  }, "Unexpected receipt fields");
  refuse((b) => {
    b.schema = "ci-attention/github-attempt/v2";
  }, "Receipt scope differs from request");
  refuse((b) => {
    b.observed_at = 0;
  }, "Invalid observation time");
  refuse((b) => {
    b.jobs[0].name = "";
  }, "Invalid name or unsupported conclusion");
  refuse((b) => {
    b.jobs[0].status = "completed";
  }, "Unordered, duplicated or invalid job ID");
  refuse((b) => {
    b.scope.extra = 1;
  }, "Malformed receipt");
  const receipt = signReceipt(read(ROWS), KEYS.privateKey);
  for (const bad of [null, "receipt", { body: receipt.body }, { ...receipt, extra: 1 }])
    assert.deepEqual(verifyAt(bad), {
      ok: false,
      reason: "Receipt and detached signature required",
    });
  for (const signature of ["not base64!", `${receipt.signature}=`, receipt.signature.slice(1), 7])
    assert.equal(verifyAt({ ...receipt, signature }).ok, false, String(signature));
  // The collector refuses an attempt with no jobs, as the kit recorded for run 46345228437.
  assert.throws(
    () => signReceipt(read([]), KEYS.privateKey),
    (e) => e.message === "Attempt returned zero jobs or an invalid count",
  );
  assert.throws(
    () => signReceipt(read(ROWS, { totalCount: 4 }), KEYS.privateKey),
    (e) => e.message === "Incomplete job page",
  );
});

test("receipts: pagination over 100 jobs binds every page count", () => {
  const rows = Array.from({ length: 150 }, (_, i) => apiRow(i + 1, "success"));
  const receipt = signReceipt(read(rows), KEYS.privateKey);
  assert.deepEqual(receipt.body.page_counts, [100, 50]);
  assert.equal(verifyAt(receipt).ok, true);
  assert.throws(
    () => signReceipt(read(rows, { pages: [150] }), KEYS.privateKey),
    (e) => e.message === "Incomplete job page",
  );
  const body = structuredClone(receipt.body);
  body.page_counts = [150];
  assert.equal(verifyAt(handSign(body)).reason, "Incomplete pagination");
});

test("receipts: the collector checks row identities and the attempt itself", () => {
  const foreign = { ...apiRow(5, "success"), run_id: 1 };
  assert.throws(
    () => signReceipt(read([foreign]), KEYS.privateKey),
    (e) => e.message === "Job belongs to a different attempt or commit",
  );
  const projected = [{ id: 5, name: "x", conclusion: "success" }];
  assert.throws(
    () => signReceipt(read(projected), KEYS.privateKey),
    (e) => e.message === "Job belongs to a different attempt or commit",
  );
  const meta = {
    id: SCOPE.run_id,
    run_attempt: SCOPE.attempt,
    head_sha: SCOPE.head_sha,
    path: SCOPE.workflow,
    status: "completed",
    conclusion: "success",
    repository: { full_name: "acme/WIDGETS" },
  };
  assert.equal(verifyAt(signReceipt(read(ROWS, { meta }), KEYS.privateKey)).ok, true);
  assert.throws(
    () => signReceipt(read(ROWS, { meta: { ...meta, run_attempt: 1 } }), KEYS.privateKey),
    (e) => e.message === "GitHub attempt differs from requested scope",
  );
  assert.throws(
    () =>
      signReceipt(
        read(ROWS, { meta: { ...meta, status: "in_progress", conclusion: null } }),
        KEYS.privateKey,
      ),
    (e) => e.message === "Run attempt has no supported terminal conclusion",
  );
  assert.throws(
    () => signReceipt(read(ROWS), KEYS.publicKey),
    (e) => e.message === "Expected an Ed25519 collector key",
  );
  assert.throws(
    () => signReceipt(read(ROWS, { capturedAt: 1.5 }), KEYS.privateKey),
    (e) => e.message === "Invalid observation time",
  );
});

test("receipts: only a verified receipt releases the seal, and its certificate re-checks", () => {
  const ok = decide(signReceipt(read([...ROWS, apiRow(40, "failure")]), KEYS.privateKey));
  assert.equal(ok.verdict, "YES");
  assert.equal(ok.reason, null);
  assert.deepEqual(ok.certificate.witness.word, [
    "success",
    "skipped",
    "success",
    "failure",
    "seal",
  ]);
  assert.equal(ok.certificate.question.mode, "receipt");
  assert.equal(ok.certificate.question.scope.repository, "acme/widgets");
  const context = { publicKey: KEYS.publicKey, expectedScope: SCOPE, now: T0 + 60 };
  assert.deepEqual(checkAttentionCertificate(ok.certificate, context), {
    ok: true,
    reason: "consistent",
    mode: "receipt",
    signed: true,
  });
  assert.equal(
    checkAttentionCertificate(ok.certificate).ok,
    false,
    "a definite receipt answer needs the pinned key to re-check",
  );
  assert.equal(checkAttentionCertificate(ok.certificate, { publicKey: OTHER.publicKey }).ok, false);
  const forged = structuredClone(ok.certificate);
  forged.witness.receipt.body.jobs[3].conclusion = "success";
  forged.witness.word[3] = "success";
  forged.answer = "ASK";
  assert.equal(checkAttentionCertificate(forged, context).ok, false);

  const asks = decide(signReceipt(read(ROWS), KEYS.privateKey));
  assert.equal(asks.verdict, "ASK", "a skipped job needs a choice");
  const refused = decide({ body: {}, signature: "" });
  assert.equal(refused.verdict, "DEFER");
  assert.ok(!refused.certificate.witness.word.includes("seal"));
  assert.deepEqual(checkAttentionCertificate(refused.certificate), {
    ok: true,
    reason: "consistent",
    mode: "receipt",
    signed: false,
  });
});

test("receipts: the signer port reproduces each kit receipt body from the GitHub reads [INFERENCE: signatures not re-verified in forgekit]", () => {
  // The kit signed with an ephemeral study key; its public half is a .pem that forgekit's
  // guard refuses, so the kit signatures are not re-verified here. What is checked: from the
  // same GitHub reads, this signer builds the very bodies the kit signed (so the canonical
  // bytes agree), refuses the three attempts the kit refused with the kit's reasons, and its
  // own receipts verify as of the capture's end.
  const reads = fixture("live_github_reads.json");
  const receipts = fixture("live_receipts.json");
  const when = Math.floor(Date.parse(reads.ended) / 1000);
  let signed = 0;
  let refused = 0;
  for (const name of ["forgekit_ci.json", "forgekit_failed.json"]) {
    const cohort = fixture(name);
    for (const run of cohort.runs) {
      const scope = {
        repository: cohort.repository,
        workflow: cohort.workflow,
        run_id: run.id,
        attempt: run.run_attempt,
        head_sha: run.head_sha,
      };
      const base = `https://api.github.com/repos/${cohort.repository.toLowerCase()}/actions/runs/${run.id}/attempts/${run.run_attempt}`;
      const meta = reads.responses[base];
      const page = reads.responses[`${base}/jobs?per_page=100&page=1`];
      const record = receipts[String(run.id)];
      const attempt = {
        scope,
        capturedAt: record.receipt?.body.observed_at ?? when,
        pages: [page.jobs.length],
        jobs: page.jobs,
        totalCount: page.total_count,
        meta,
      };
      if (record.receipt) {
        const mine = signReceipt(attempt, KEYS.privateKey);
        assert.deepEqual(mine.body, record.receipt.body, String(run.id));
        assert.deepEqual(
          canonicalReceiptBytes(mine.body),
          canonicalReceiptBytes(record.receipt.body),
        );
        assert.equal(Buffer.from(record.receipt.signature, "base64").length, 64);
        const mineChecked = verifyReceipt(mine, {
          publicKey: KEYS.publicKey,
          expectedScope: scope,
          now: when,
        });
        assert.equal(mineChecked.ok, true, String(run.id));
        const replay = receiptsModule.checkUnsignedBodyForReplay(record.receipt.body, {
          expectedScope: scope,
          now: when,
        });
        assert.equal(replay.ok, true, String(run.id));
        assert.equal(replay.reason, "unsigned body checked");
        signed++;
      } else {
        assert.throws(
          () => signReceipt(attempt, KEYS.privateKey),
          (e) => e instanceof ReceiptError && e.message === record.reason,
          String(run.id),
        );
        refused++;
      }
    }
  }
  assert.equal(signed, 41);
  assert.equal(refused, 3);
});

// ------------------------------------------------------------------------- review round 3

test("receipts: one snapshot is verified and used — an accessor receipt never yields an unsigned answer", () => {
  // The signed body has a failure (YES). The forged body drops it (NO) and is never signed.
  const rows = [apiRow(10, "success"), apiRow(20, "neutral"), apiRow(40, "failure")];
  const signed = signReceipt(read(rows), KEYS.privateKey);
  const unsigned = structuredClone(signed.body);
  unsigned.jobs[2].conclusion = "success";
  const swapping = (first, later) => {
    let reads = 0;
    return () => (reads++ === 0 ? first : later);
  };
  const getterBody = { signature: signed.signature };
  Object.defineProperty(getterBody, "body", {
    enumerable: true,
    get: swapping(structuredClone(signed.body), unsigned),
  });
  const nested = structuredClone(signed);
  Object.defineProperty(nested.body, "jobs", {
    enumerable: true,
    get: swapping(structuredClone(signed.body.jobs), unsigned.jobs),
  });
  const proxied = {
    signature: signed.signature,
    body: new Proxy(structuredClone(signed.body), {
      get: (target, key, receiver) => {
        const value = Reflect.get(target, key, receiver);
        if (key === "jobs") target.jobs = unsigned.jobs;
        return value;
      },
    }),
  };
  for (const [name, receipt] of [
    ["getter body", getterBody],
    ["getter jobs", nested],
    ["proxy body", proxied],
  ]) {
    const out = decide(receipt);
    assert.notEqual(out.verdict, "NO", `${name}: never an answer from the unsigned body`);
    assert.equal(out.verdict, "DEFER", name);
    assert.equal(out.reason, "Malformed receipt", name);
  }
  // canonicalReceiptBytes takes data properties only.
  const accessor = {};
  Object.defineProperty(accessor, "x", { enumerable: true, get: () => 1 });
  assert.throws(() => canonicalReceiptBytes(accessor), ReceiptError);
  assert.throws(() => canonicalReceiptBytes(new Proxy({}, {})), ReceiptError);
  // A plain receipt still decides from the signed body.
  assert.equal(decide(signed).verdict, "YES");
});

test("receipts: the certificate checker takes scope and time from the operator, not the certificate", () => {
  const { certificate } = decide(
    signReceipt(read([...ROWS, apiRow(40, "failure")]), KEYS.privateKey),
  );
  assert.equal(certificate.answer, "YES");
  const context = { publicKey: KEYS.publicKey, expectedScope: SCOPE, now: T0 + 60 };
  assert.equal(checkAttentionCertificate(certificate, context).ok, true);
  // Every one of publicKey, expectedScope and now is required for a definite receipt answer.
  for (const missing of ["publicKey", "expectedScope", "now"]) {
    const partial = { ...context };
    delete partial[missing];
    const result = checkAttentionCertificate(certificate, partial);
    assert.equal(result.ok, false, `missing ${missing}`);
    assert.equal(result.signed, false);
  }
  // Freshness uses the supplied now: an old receipt is refused.
  const stale = checkAttentionCertificate(certificate, { ...context, now: T0 + 901 });
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /Stale or future-dated receipt/);
  // The operator's scope must match the receipt's signed scope...
  const elsewhere = { ...SCOPE, run_id: SCOPE.run_id + 1 };
  const wrongScope = checkAttentionCertificate(certificate, {
    ...context,
    expectedScope: elsewhere,
  });
  assert.equal(wrongScope.ok, false);
  // ...and the certificate's own claim, which cannot stand in for it.
  const claimed = structuredClone(certificate);
  claimed.question.scope = { ...claimed.question.scope, run_id: SCOPE.run_id + 1 };
  assert.equal(checkAttentionCertificate(claimed, context).ok, false);
  assert.equal(
    checkAttentionCertificate(claimed, { ...context, expectedScope: elsewhere }).ok,
    false,
    "matching the claim is not enough: the signed scope differs",
  );
  // An invalid operator scope is refused, never repaired.
  assert.equal(
    checkAttentionCertificate(certificate, {
      ...context,
      expectedScope: { ...SCOPE, head_sha: "abc" },
    }).ok,
    false,
  );
  // DEFER certificates still check without any context.
  const deferred = decide(signReceipt(read(ROWS), OTHER.privateKey));
  assert.equal(deferred.verdict, "DEFER");
  assert.deepEqual(checkAttentionCertificate(deferred.certificate), {
    ok: true,
    reason: "consistent",
    mode: "receipt",
    signed: false,
  });
});

test("receipts: the replay-only body check is named for what it skips", () => {
  assert.equal("checkReceiptBody" in receiptsModule, false);
  const check = receiptsModule.checkUnsignedBodyForReplay;
  assert.equal(typeof check, "function");
  const body = goodBody();
  const result = check(body, { expectedScope: SCOPE, now: T0 });
  assert.equal(result.ok, true);
  assert.equal(result.reason, "unsigned body checked");
  assert.deepEqual(result.body, body);
  // It checks no signature: a body nobody signed still passes, which is why it is replay only.
  const forged = goodBody();
  forged.jobs[0].conclusion = "failure";
  assert.equal(check(forged, { expectedScope: SCOPE, now: T0 }).ok, true);
  assert.equal(check(forged, { expectedScope: SCOPE, now: T0 + 901 }).ok, false);
});

test("receipts: a shared in-memory DAG is copied once per node and keeps the nesting cap exact", () => {
  const { dataSnapshot } = receiptsModule;
  // Each level points at the one below twice: 2^20 leaves as a tree, 21 nodes in memory.
  let dag = { leaf: 1 };
  for (let i = 0; i < 20; i++) dag = { a: dag, b: dag };
  const started = performance.now();
  const copy = dataSnapshot(dag);
  assert.ok(performance.now() - started < 1000, "copying must cost the DAG's size, not its tree");
  assert.equal(copy.a, copy.b, "a shared node stays shared in the copy");
  assert.ok(Object.isFrozen(copy.a));
  // A node first met shallow and again deeper is held to the cap at the deeper place.
  let shared = { v: 0 };
  for (let i = 0; i < 9; i++) shared = { n: shared }; // ten levels: its leaf is 10 below it
  const wrap = (node, levels) => {
    let out = node;
    for (let i = 0; i < levels; i++) out = { n: out };
    return out;
  };
  // At depth 1 + 52 = 53 the leaf sits at 63: allowed. At 1 + 53 = 54 it sits at 64: refused.
  assert.doesNotThrow(() => dataSnapshot({ shallow: shared, deep: wrap(shared, 52) }));
  assert.throws(() => dataSnapshot({ shallow: shared, deep: wrap(shared, 53) }), ReceiptError);
  // A cycle is refused at once, not walked to the cap along every branch.
  const cyclic = { a: null, b: null };
  cyclic.a = cyclic;
  cyclic.b = cyclic;
  assert.throws(() => dataSnapshot(cyclic), ReceiptError);
});

// forge certify ci-attention with signed receipts: --keygen writes the collector's key pair,
// the collector reads every jobs page (here through a mocked GitHub, never the network) and
// signs, --receipt verifies against the operator's pinned key, scope flags and clock before it
// decides, and check re-verifies a receipt answer only with the operator's key and scope.
// A wrong scope, a stale receipt and a wrong key each give DEFER. Every test here is EXECUTED.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyReceipt } from "../src/certify/receipts.js";
import { KEY_FILES as KEY_NAMES } from "../src/cli/certify_attention.js";
import { collectReceipt } from "../src/cli/certify_collect.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "forge-receipt-"));
const POSIX = process.platform !== "win32";
const posixModes = { skip: !POSIX && "POSIX file modes and symlinks" };

const SHA = "a".repeat(40);
const SCOPE = {
  repository: "octo/demo",
  workflow: ".github/workflows/ci.yml",
  run_id: 4242,
  attempt: 1,
  head_sha: SHA,
};
const SCOPE_FLAGS = [
  "--repo",
  "octo/demo",
  "--workflow",
  ".github/workflows/ci.yml",
  "--run",
  "4242",
  "--attempt",
  "1",
  "--sha",
  SHA,
];
const clock = () => Math.floor(Date.now() / 1000);

function certify(args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, "certify", ...args], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...env },
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function both(args, code) {
  const json = certify([...args, "--json"]);
  assert.equal(json.code, code, `${args.join(" ")} --json exits ${code}\n${json.stderr}`);
  const text = certify(args);
  assert.equal(text.code, code, `${args.join(" ")} exits ${code} without --json too`);
  return { body: JSON.parse(json.stdout), text: text.stdout };
}

const save = (name, value) => {
  const file = join(dir, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};

/**
 * A mocked GitHub: the attempt object and its jobs pages, recording every request.
 * @param {string[]} conclusions one job per entry
 * @param {{total?: (page: number) => number, status?: number, meta?: object, job?: object,
 *   metaLater?: object}} [o]  metaLater: fields that differ on every read of the attempt after
 *   the first
 */
function mockGitHub(conclusions, o = {}) {
  const base = "https://api.github.com/repos/octo/demo/actions/runs/4242/attempts/1";
  const meta = {
    id: 4242,
    run_attempt: 1,
    head_sha: SHA,
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion: conclusions.includes("failure") ? "failure" : "success",
    repository: { full_name: "Octo/Demo" },
    ...o.meta,
  };
  const jobs = conclusions.map((conclusion, i) => ({
    id: 1000 + i,
    name: `job ${i}`,
    conclusion,
    status: "completed",
    run_id: 4242,
    run_attempt: 1,
    head_sha: SHA,
    ...(i === 0 ? o.job : {}),
  }));
  /** @type {{url: string, headers: Record<string, string>}[]} */
  const calls = [];
  let attemptReads = 0;
  const get = ({ url, headers }) => {
    calls.push({ url, headers });
    if (o.status) return { status: o.status, body: "{}" };
    if (url === base) {
      attemptReads++;
      const current = attemptReads > 1 ? { ...meta, ...o.metaLater } : meta;
      return { status: 200, body: JSON.stringify(current) };
    }
    const m = /^(.*)\/jobs\?per_page=100&page=(\d+)$/.exec(url);
    if (!m || m[1] !== base) return { status: 404, body: "{}" };
    const page = Number(m[2]);
    const rows = jobs.slice((page - 1) * 100, page * 100);
    return {
      status: 200,
      body: JSON.stringify({ total_count: o.total ? o.total(page) : jobs.length, jobs: rows }),
    };
  };
  return { get, calls, base };
}

/** A key pair written by the CLI, read back as PEM text. */
function keygen(name) {
  const keys = join(dir, name);
  const r = certify(["ci-attention", "--keygen", keys, "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const files = JSON.parse(r.stdout);
  return { ...files, privatePem: readFileSync(files.privateKey, "utf8") };
}

test(
  "keygen refuses a folder others can write to and a symlinked folder; accepts a private or sticky one",
  posixModes,
  () => {
    const keyFiles = (d) => Object.values(KEY_NAMES).map((f) => join(d, f));
    const open = join(dir, "open-keys");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const refused = certify(["ci-attention", "--keygen", open]);
    assert.equal(refused.code, 1, refused.stderr);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /open-keys can be written by other users/);
    assert.ok(
      keyFiles(open).every((f) => !existsSync(f)),
      "no key is written",
    );
    const own = join(dir, "own-keys");
    mkdirSync(own);
    chmodSync(own, 0o700);
    assert.equal(certify(["ci-attention", "--keygen", own]).code, 0);
    assert.equal(statSync(own).mode & 0o777, 0o700);
    assert.ok(keyFiles(own).every((f) => existsSync(f)));
    const sticky = join(dir, "sticky-keys");
    mkdirSync(sticky);
    chmodSync(sticky, 0o1777);
    assert.equal(certify(["ci-attention", "--keygen", sticky]).code, 0, "a sticky shared folder");
    const target = join(dir, "target-keys");
    mkdirSync(target, { mode: 0o700 });
    const link = join(dir, "linked-keys");
    symlinkSync(target, link);
    const linked = certify(["ci-attention", "--keygen", link]);
    assert.equal(linked.code, 1);
    assert.match(linked.stderr, /linked-keys is a symbolic link/);
    // A trailing separator makes lstat follow the link; the folder is still named by the link.
    const slashed = certify(["ci-attention", "--keygen", `${link}/`]);
    assert.equal(slashed.code, 1, slashed.stderr);
    assert.match(slashed.stderr, /linked-keys is a symbolic link/);
    assert.ok(keyFiles(target).every((f) => !existsSync(f)));
  },
);

test("keygen writes a 0600 private key in a 0700 folder and never overwrites a key", () => {
  const keys = keygen("keys-a");
  assert.match(keys.publicKey, /collector-public\.pem$/);
  if (POSIX) {
    assert.equal(statSync(keys.privateKey).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "keys-a")).mode & 0o777, 0o700);
  }
  const again = certify(["ci-attention", "--keygen", join(dir, "keys-a")]);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists/);
});

test("collector: every jobs page in order, no token, then a receipt the pinned key verifies", () => {
  const keys = keygen("keys-collect");
  const conclusions = Array.from({ length: 150 }, (_, i) => (i === 120 ? "failure" : "success"));
  const gh = mockGitHub(conclusions);
  const receipt = collectReceipt({ scope: SCOPE, privateKey: keys.privatePem, get: gh.get });
  assert.deepEqual(
    gh.calls.map((c) => c.url),
    [
      gh.base,
      `${gh.base}/jobs?per_page=100&page=1`,
      `${gh.base}/jobs?per_page=100&page=2`,
      gh.base,
    ],
  );
  for (const { headers } of gh.calls) {
    assert.ok(!Object.keys(headers).some((h) => /authorization/i.test(h)), "no token is sent");
    assert.equal(headers["X-GitHub-Api-Version"], "2022-11-28");
  }
  assert.deepEqual(receipt.body.page_counts, [100, 50]);
  const publicPem = readFileSync(keys.publicKey, "utf8");
  const checked = verifyReceipt(receipt, {
    publicKey: publicPem,
    expectedScope: SCOPE,
    now: clock(),
  });
  assert.equal(checked.ok, true, checked.reason);
});

test("collector refusals: a count that changes, HTTP errors, no network, a running job, another commit", () => {
  const keys = keygen("keys-refuse");
  const jobs = Array.from({ length: 150 }, () => "success");
  const cases = [
    [mockGitHub(jobs, { total: (page) => (page === 1 ? 150 : 151) }).get, /Job count changed/],
    [mockGitHub(jobs, { status: 404 }).get, /HTTP 404/],
    [() => null, /GitHub could not be reached/],
    [mockGitHub(["success"], { job: { status: "in_progress" } }).get, /Nonterminal job/],
    [
      mockGitHub(["success"], { meta: { head_sha: "b".repeat(40) } }).get,
      /differs from requested scope/,
    ],
    [
      mockGitHub(jobs, { metaLater: { updated_at: "2026-12-01T00:00:09Z" } }).get,
      /The attempt changed while it was read/,
    ],
    [
      mockGitHub(["success"], { metaLater: { conclusion: "failure" } }).get,
      /The attempt changed while it was read/,
    ],
  ];
  for (const [get, reason] of cases)
    assert.throws(() => collectReceipt({ scope: SCOPE, privateKey: keys.privatePem, get }), reason);
});

test("--collect without a reachable GitHub is DEFER (exit 2); a readable private key is refused", () => {
  const keys = keygen("keys-cli");
  const offline = { FORGE_NO_CATALOG_FETCH: "1" };
  const args = ["ci-attention", "--collect", "--private-key", keys.privateKey, ...SCOPE_FLAGS];
  const text = certify(args, offline);
  assert.equal(text.code, 2);
  assert.equal(text.stdout, "");
  assert.match(text.stderr, /DEFER: GitHub could not be reached/);
  const json = certify([...args, "--json"], offline);
  assert.equal(json.code, 2);
  assert.equal(JSON.parse(json.stdout).verdict, "DEFER");
  if (POSIX) {
    const loose = save("loose-private.pem", keys.privatePem);
    chmodSync(loose, 0o644); // readable by others whatever the umask
    const r = certify(
      ["ci-attention", "--collect", "--private-key", loose, ...SCOPE_FLAGS],
      offline,
    );
    assert.equal(r.code, 1);
    assert.match(r.stderr, /can be read by other users/);
  }
});

test("receipt round trip: collect, verify and decide, then check with the operator's key and scope", () => {
  const keys = keygen("keys-trip");
  const conclusions = ["success", "failure", "success"];
  const receipt = collectReceipt({
    scope: SCOPE,
    privateKey: keys.privatePem,
    get: mockGitHub(conclusions).get,
  });
  const file = save("receipt-yes.json", receipt);
  const yes = both(
    ["ci-attention", "--receipt", file, "--public-key", keys.publicKey, ...SCOPE_FLAGS],
    0,
  );
  assert.equal(yes.body.verdict, "YES");
  assert.equal(yes.body.certificate.question.mode, "receipt");
  assert.match(yes.text, /YES/);
  const cert = save("cert-receipt.json", yes.body.certificate);
  const pinned = both(["check", cert, "--public-key", keys.publicKey, ...SCOPE_FLAGS], 0);
  assert.deepEqual([pinned.body.ok, pinned.body.signed, pinned.body.mode], [true, true, "receipt"]);
  assert.match(pinned.text, /signed: true/);
  // Without the operator's key and scope a definite receipt answer never passes.
  const bare = both(["check", cert], 1);
  assert.deepEqual([bare.body.ok, bare.body.signed], [false, false]);
  assert.match(bare.text, /signed: false/);
  assert.match(bare.text, /--public-key <file>/);
  // The scope comes from the operator, so another run's scope fails the check.
  const other = SCOPE_FLAGS.map((f) => (f === "4242" ? "4243" : f));
  assert.equal(both(["check", cert, "--public-key", keys.publicKey, ...other], 1).body.ok, false);
  // An old decision time is the operator's choice; a time before capture fails freshness.
  const early = both(
    ["check", cert, "--public-key", keys.publicKey, ...SCOPE_FLAGS, "--now", "1"],
    1,
  );
  assert.match(early.body.reason, /Stale or future-dated receipt/);
});

test("receipt ASK prints the clarifying question; a wrong scope, a stale receipt and a wrong key are DEFER", () => {
  const keys = keygen("keys-defer");
  const other = keygen("keys-other");
  const fresh = (conclusions, now = clock) =>
    collectReceipt({
      scope: SCOPE,
      privateKey: keys.privatePem,
      get: mockGitHub(conclusions).get,
      now,
    });
  const ask = both(
    [
      "ci-attention",
      "--receipt",
      save("receipt-ask.json", fresh(["success", "skipped"])),
      "--public-key",
      keys.publicKey,
      ...SCOPE_FLAGS,
    ],
    2,
  );
  assert.equal(ask.body.verdict, "ASK");
  assert.equal(ask.body.question.text, "Should skipped jobs count as needing attention?");
  assert.match(ask.text, /ASK {2}Should skipped jobs count as needing attention\?/);
  const good = save("receipt-good.json", fresh(["success"]));
  const stale = save(
    "receipt-stale.json",
    fresh(["success"], () => clock() - 2000),
  );
  const wrongScope = SCOPE_FLAGS.map((f) => (f === "4242" ? "4243" : f));
  const cases = [
    [[good, "--public-key", keys.publicKey, ...wrongScope], /Receipt scope differs from request/],
    [[stale, "--public-key", keys.publicKey, ...SCOPE_FLAGS], /Stale or future-dated receipt/],
    [[good, "--public-key", other.publicKey, ...SCOPE_FLAGS], /Signature does not verify/],
  ];
  for (const [rest, reason] of cases) {
    const r = both(["ci-attention", "--receipt", ...rest], 2);
    assert.equal(r.body.verdict, "DEFER");
    assert.match(r.body.reason, reason);
    assert.match(r.text, /DEFER/);
    // A DEFER certificate re-checks without any context: it claims nothing.
    assert.equal(both(["check", save("cert-defer.json", r.body.certificate)], 0).body.ok, true);
  }
});

test("receipt input is read strictly, and the receipt and collect forms refuse what they lack (exit 1)", () => {
  const keys = keygen("keys-usage");
  const receipt = collectReceipt({
    scope: SCOPE,
    privateKey: keys.privatePem,
    get: mockGitHub(["success"]).get,
  });
  const text = JSON.stringify(receipt);
  const twice = save(
    "receipt-twice.json",
    text.replace('"signature":', '"signature":"AAAA","signature":'),
  );
  const file = save("receipt-ok.json", receipt);
  const cases = [
    [
      ["--receipt", twice, "--public-key", keys.publicKey, ...SCOPE_FLAGS],
      /repeats the key "signature"/,
    ],
    [["--receipt", file, ...SCOPE_FLAGS], /--receipt needs the pinned --public-key/],
    [["--receipt", file, "--public-key", keys.publicKey], /--receipt needs the scope flags/],
    [
      ["--receipt", file, "--public-key", keys.publicKey, "--repo", "octo/demo"],
      /give all five scope flags/,
    ],
    [
      [
        "--receipt",
        file,
        "--public-key",
        keys.publicKey,
        ...SCOPE_FLAGS.slice(0, 8),
        "--sha",
        "abc",
      ],
      /scope flags are invalid/,
    ],
    [["--snapshot", file, ...SCOPE_FLAGS], /scope flags apply to --receipt and --collect/],
    [
      ["--receipt", file, "--private-key", keys.privateKey],
      /--private-key only applies together with --collect/,
    ],
    [["--collect", ...SCOPE_FLAGS], /--collect needs the collector's --private-key/],
    [["--snapshot", file, "--receipt", file], /not --snapshot and --receipt/],
  ];
  for (const [args, reason] of cases) {
    const r = certify(["ci-attention", ...args]);
    assert.equal(r.code, 1, `${args.join(" ")} exits 1\n${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /** @type {RegExp} */ (reason));
  }
});

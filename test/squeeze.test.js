// squeeze: deterministic command-output compression (src/squeeze.js) and its wrapper
// (src/cli/squeeze.js). Every fixture is realistic output written inline; the assertions are
// the contract: evidence survives, savings are real, budgets hold, order is kept.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { commandLine } from "../src/brand.js";
import {
  cleanLines,
  collapseRuns,
  detectRunner,
  estimateTokens,
  extractEvidence,
  foldPaths,
  pruneJson,
  squeeze,
  stripAnsi,
  templateCollapse,
} from "../src/squeeze.js";
import { cliArgv } from "./_cli.js";

const ESC = "\u001b";

// ── fixtures ──────────────────────────────────────────────────────────────────────────

const PKGS = [
  "lodash",
  "react",
  "react-dom",
  "scheduler",
  "loose-envify",
  "js-tokens",
  "@babel/core",
  "@babel/parser",
  "semver",
  "debug",
  "ms",
  "chalk",
  "ansi-styles",
  "supports-color",
  "has-flag",
  "glob",
  "inflight",
  "once",
  "wrappy",
  "minimatch",
  "brace-expansion",
  "balanced-match",
  "rimraf",
  "fs.realpath",
  "inherits",
  "esbuild",
  "vite",
  "postcss",
  "nanoid",
  "picocolors",
  "source-map-js",
  "rollup",
  "typescript",
  "eslint",
  "espree",
  "acorn",
  "ajv",
  "http-errors",
  "on-finished",
  "es-errors",
];

/** npm install with --loglevel http: fetch lines, progress bars (both \r-redrawn and not),
 *  deprecation warnings that repeat across workspaces, then the summary. */
function npmInstallLog() {
  const L = [
    "npm verb cli /usr/local/bin/node /usr/local/bin/npm",
    "npm info using npm@10.8.2",
    "npm info using node@v20.17.0",
  ];
  for (let round = 0; round < 6; round++) {
    PKGS.forEach((p, k) => {
      const ms = 8 + ((k * 37 + round * 11) % 190);
      L.push(
        `npm http fetch GET 200 https://registry.npmjs.org/${p.replaceAll("/", "%2f")} ${ms}ms (cache ${k % 3 ? "hit" : "revalidated"})`,
      );
      if (k % 4 === 0)
        L.push(
          `${ESC}[2K⸨${"█".repeat(k % 18)}${"░".repeat(18 - (k % 18))}⸩ ⠙ idealTree:${p}: ${ESC}[35msill${ESC}[0m fetch manifest ${p}@^${k}.0.0`,
        );
    });
    L.push(
      `${ESC}[33mnpm WARN${ESC}[0m deprecated inflight@1.0.6: This module is not supported, and leaks memory. Do not use it. Check out lru-cache if you want a good and tested way to coalesce async requests by a key value, which is much more comprehensive and powerful.`,
      `${ESC}[33mnpm WARN${ESC}[0m deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported`,
      `${ESC}[33mnpm WARN${ESC}[0m deprecated rimraf@3.0.2: Rimraf versions prior to v4 are no longer supported`,
    );
  }
  let redraw = "";
  for (let pct = 0; pct <= 100; pct += 5)
    redraw += `\r[${"#".repeat(pct / 5).padEnd(20, ".")}] ${pct}% reify:${PKGS[pct % PKGS.length]}`;
  L.push(redraw);
  for (let i = 0; i < 30; i++)
    L.push(`⠋ reify:${PKGS[i % PKGS.length]}: timing reifyNode Completed in ${i}ms`);
  L.push(
    "",
    "added 1287 packages, and audited 1288 packages in 41s",
    "",
    "214 packages are looking for funding",
    "  run `npm fund` for details",
    "",
    "3 vulnerabilities (1 moderate, 2 high)",
    "",
    "To address all issues, run:",
    "  npm audit fix",
    "",
    "Run `npm audit` for details.",
  );
  return L.join("\n");
}

const TAP_FAILS = {
  57: {
    name: "rejects negative quantities",
    error: ["Expected values to be strictly equal:", "", "-1 !== 0", ""],
    extra: ["  expected: 0", "  actual: -1", "  operator: 'strictEqual'"],
  },
  143: {
    name: "rounds totals half-even",
    error: [
      "Expected values to be strictly deep-equal:",
      "+ actual - expected",
      "",
      "  {",
      "+   total: 41",
      "-   total: 42",
      "  }",
    ],
    extra: ["  operator: 'deepStrictEqual'"],
  },
};

/** node --test --test-reporter=tap: 2 failures among 200 passes, the default TAP shape. */
function tapRun() {
  const L = ["TAP version 13"];
  for (let i = 1; i <= 202; i++) {
    const fail = TAP_FAILS[i];
    const name = fail
      ? fail.name
      : i % 25 === 0
        ? `throws an error on malformed input #${i}`
        : `computes line item ${i} for cart`;
    L.push(`# Subtest: ${name}`);
    if (!fail) {
      L.push(
        `ok ${i} - ${name}`,
        "  ---",
        `  duration_ms: ${(0.1 + (i % 17) * 0.07).toFixed(6)}`,
        "  type: 'test'",
        "  ...",
      );
      continue;
    }
    L.push(
      `not ok ${i} - ${name}`,
      "  ---",
      `  duration_ms: ${(1.2 + i / 100).toFixed(6)}`,
      "  type: 'test'",
      `  location: '/home/dev/projects/storefront/test/cart.test.js:${i}:3'`,
      "  failureType: 'testCodeFailure'",
      "  error: |-",
      ...fail.error.map((l) => (l ? `    ${l}` : "    ")),
      "  code: 'ERR_ASSERTION'",
      "  name: 'AssertionError'",
      ...fail.extra,
      "  stack: |-",
      `    TestContext.<anonymous> (file:///home/dev/projects/storefront/test/cart.test.js:${i + 2}:12)`,
      "    Test.runInAsyncScope (node:internal/test_runner/test:1062:25)",
      "    Test.run (node:internal/test_runner/test:1062:25)",
      "    Test.processPendingSubtests (node:internal/test_runner/test:744:18)",
      "    Test.postRun (node:internal/test_runner/test:1173:19)",
      "    Test.run (node:internal/test_runner/test:1101:12)",
      "    async startSubtestAfterBootstrap (node:internal/test_runner/harness:296:3)",
      "    async Promise.all (index 0)",
      "  ...",
    );
  }
  L.push(
    "1..202",
    "# tests 202",
    "# suites 0",
    "# pass 200",
    "# fail 2",
    "# cancelled 0",
    "# skipped 0",
    "# todo 0",
    "# duration_ms 612.348912",
  );
  return L.join("\n");
}

/** pytest -v: 150 tests, one failing with a traceback through two source frames. */
function pytestRun() {
  const L = [
    "============================= test session starts ==============================",
    "platform linux -- Python 3.12.1, pytest-8.2.0, pluggy-1.5.0 -- /home/dev/projects/billing/.venv/bin/python",
    "cachedir: .pytest_cache",
    "rootdir: /home/dev/projects/billing",
    "configfile: pyproject.toml",
    "collecting ... collected 150 items",
    "",
  ];
  for (let i = 0; i < 150; i++) {
    const pct = String(Math.round(((i + 1) / 150) * 100)).padStart(3);
    const file =
      i < 50 ? "tests/test_invoice.py" : i < 100 ? "tests/test_settings.py" : "tests/test_tax.py";
    const name = i === 77 ? "test_load_settings_from_toml" : `test_case_${i}[region-${i % 7}]`;
    const id = `${file}::${name}`;
    L.push(`${`${id} ${i === 77 ? "FAILED" : "PASSED"}`.padEnd(73)}[${pct}%]`);
  }
  L.push(
    "",
    "=================================== FAILURES ===================================",
    "_________________________ test_load_settings_from_toml _________________________",
    "",
    "tmp_path = PosixPath('/tmp/pytest-of-dev/pytest-12/test_load_settings_from_toml0')",
    "",
    "    def test_load_settings_from_toml(tmp_path):",
    '        path = tmp_path / "settings.toml"',
    ">       cfg = load_settings(path)",
    "",
    "tests/test_settings.py:42: ",
    "_ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ ",
    "src/billing/settings.py:18: in load_settings",
    "    raw = _read(path)",
    "_ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ ",
    "",
    "path = PosixPath('/tmp/pytest-of-dev/pytest-12/test_load_settings_from_toml0/settings.toml')",
    "",
    "    def _read(path):",
    '>       with open(path, "rb") as fh:',
    "E       FileNotFoundError: [Errno 2] No such file or directory: '/tmp/pytest-of-dev/pytest-12/test_load_settings_from_toml0/settings.toml'",
    "",
    "src/billing/settings.py:9: FileNotFoundError",
    "------------------------------ Captured log call -------------------------------",
    "ERROR    billing.settings:settings.py:20 could not load settings",
    "Traceback (most recent call last):",
    '  File "/home/dev/projects/billing/src/billing/settings.py", line 18, in load_settings',
    "    raw = _read(path)",
    "          ^^^^^^^^^^^",
    '  File "/home/dev/projects/billing/src/billing/settings.py", line 9, in _read',
    '    with open(path, "rb") as fh:',
    "         ^^^^^^^^^^^^^^^^",
    "FileNotFoundError: [Errno 2] No such file or directory: '/tmp/pytest-of-dev/pytest-12/test_load_settings_from_toml0/settings.toml'",
    "=========================== short test summary info ============================",
    "FAILED tests/test_settings.py::test_load_settings_from_toml - FileNotFoundError: [Errno 2] No such file or directory: '/tmp/pytest-of-dev/pytest-12/test_load_settings_from_toml0/settings.toml'",
    "======================== 1 failed, 149 passed in 2.31s =========================",
  );
  return L.join("\n");
}

const CRATES = [
  "proc-macro2 v1.0.86",
  "unicode-ident v1.0.12",
  "quote v1.0.36",
  "syn v2.0.72",
  "libc v0.2.155",
  "cfg-if v1.0.0",
  "autocfg v1.3.0",
  "serde v1.0.204",
  "serde_derive v1.0.204",
  "itoa v1.0.11",
  "ryu v1.0.18",
  "memchr v2.7.4",
  "serde_json v1.0.120",
  "once_cell v1.19.0",
  "pin-project-lite v0.2.14",
  "bytes v1.6.1",
  "smallvec v1.13.2",
  "scopeguard v1.2.0",
  "lock_api v0.4.12",
  "parking_lot_core v0.9.10",
  "parking_lot v0.12.3",
  "mio v1.0.1",
  "socket2 v0.5.7",
  "tokio-macros v2.4.0",
  "tokio v1.39.1",
  "futures-core v0.3.30",
  "futures-sink v0.3.30",
  "futures-channel v0.3.30",
  "futures-util v0.3.30",
  "slab v0.4.9",
  "tracing-core v0.1.32",
  "tracing-attributes v0.1.27",
  "tracing v0.1.40",
  "http v1.1.0",
  "httparse v1.9.4",
  "http-body v1.0.1",
  "hyper v1.4.1",
  "tower-service v0.3.2",
  "tower-layer v0.3.2",
  "mime v0.3.17",
  "percent-encoding v2.3.1",
  "form_urlencoded v1.2.1",
  "thiserror-impl v1.0.63",
  "thiserror v1.0.63",
  "failure v0.1.8",
  "error-chain v0.12.4",
  "anyhow v1.0.86",
  "regex-syntax v0.8.4",
  "aho-corasick v1.1.3",
  "regex-automata v0.4.7",
  "regex v1.10.5",
  "log v0.4.22",
  "getrandom v0.2.15",
  "rand_core v0.6.4",
  "ppv-lite86 v0.2.17",
  "rand_chacha v0.3.1",
  "rand v0.8.5",
  "uuid v1.10.0",
  "time-core v0.1.2",
  "time v0.3.36",
];

/** cargo build: index update, downloads, ~120 Compiling lines, a warning and error[E0308]. */
function cargoBuild() {
  const L = [
    "    Updating crates.io index",
    "     Locking 118 packages to latest compatible versions",
  ];
  for (const c of CRATES) L.push(`  Downloaded ${c}`);
  L.push(`  Downloaded ${CRATES.length} crates (5.9 MB) in 2.31s`);
  for (const c of CRATES) L.push(`   Compiling ${c}`);
  for (const c of CRATES.slice(0, 58)) L.push(`   Compiling ${c.replace(" v", "-sys v")}`);
  L.push(
    "   Compiling storefront v0.1.0 (/home/dev/projects/storefront)",
    "warning: unused variable: `coupon`",
    "  --> src/cart.rs:31:9",
    "   |",
    "31 |     let coupon = lookup_coupon(&code);",
    "   |         ^^^^^^ help: if this is intentional, prefix it with an underscore: `_coupon`",
    "   |",
    "   = note: `#[warn(unused_variables)]` on by default",
    "",
    "error[E0308]: mismatched types",
    "  --> src/cart.rs:48:24",
    "   |",
    "48 |     let total: u64 = subtotal * TAX_RATE;",
    "   |                ---   ^^^^^^^^^^^^^^^^^^^ expected `u64`, found `f64`",
    "   |                |",
    "   |                expected due to this",
    "   |",
    "help: you can convert an `f64` to a `u64`, producing the floor of the value",
    "   |",
    "48 |     let total: u64 = (subtotal * TAX_RATE) as u64;",
    "   |                      +                   ++++++++",
    "",
    "For more information about this error, try `rustc --explain E0308`.",
    'warning: `storefront` (bin "storefront") generated 1 warning',
    'error: could not compile `storefront` (bin "storefront") due to 1 previous error; 1 warning emitted',
  );
  return L.join("\n");
}

/** A paginated REST response, pretty-printed: 120 products with long descriptions. */
function apiResponse() {
  const data = Array.from({ length: 120 }, (_, i) => ({
    id: `prod_${String(i).padStart(5, "0")}`,
    type: "product",
    attributes: {
      name: `Trail Runner ${i}`,
      description: `Lightweight trail shoe number ${i}. `.repeat(14).trim(),
      price: { amount: 8900 + i * 25, currency: "EUR" },
      tags: ["outdoor", "running", "trail", "lightweight", "breathable", `size-${36 + (i % 12)}`],
      inventory: { warehouse: `wh-${i % 4}`, quantity: (i * 7) % 90, reserved: i % 5 },
      created_at: `2026-0${1 + (i % 9)}-1${i % 9}T08:${String(i % 60).padStart(2, "0")}:00Z`,
    },
    relationships: { brand: { data: { id: `brand_${i % 9}`, type: "brand" } } },
  }));
  return JSON.stringify(
    {
      data,
      meta: { total: 4380, page: 1, per_page: 120, request_id: "req_7f3a9c2e41b8" },
      links: {
        self: "/v2/products?page=1",
        next: "/v2/products?page=2",
        last: "/v2/products?page=37",
      },
    },
    null,
    2,
  );
}

const LOG_ERRORS = {
  1234: "ERROR [db] query failed: connection terminated unexpectedly (pool=primary, attempt=3)",
  3017: "ERROR [payments] charge declined by upstream gateway (order=ord_3017, code=card_declined)",
  4800: "FATAL [worker] out of memory: heap limit reached (rss=2.1GB, limit=2GB)",
};

/** A service log: 5,000 lines from five templates, three of them errors. */
function serviceLog() {
  const L = [];
  const t0 = Date.UTC(2026, 10, 29, 9, 0, 0);
  for (let i = 0; i < 5000; i++) {
    const ts = new Date(t0 + i * 137).toISOString();
    const rid = ((i * 2654435761) >>> 0).toString(16).padStart(8, "0");
    if (LOG_ERRORS[i]) {
      L.push(`${ts} ${LOG_ERRORS[i]} req=${rid}`);
      continue;
    }
    const line = [
      `INFO  [http] GET /api/products/${1000 + (i % 377)} 200 ${3 + (i % 40)}ms req=${rid}`,
      `INFO  [http] POST /api/cart/${i % 911}/items 201 ${9 + (i % 60)}ms req=${rid}`,
      `DEBUG [cache] hit products:${1000 + (i % 377)} ttl=${300 - (i % 300)}s`,
      `DEBUG [db] pool primary: ${i % 20}/20 connections busy`,
      `INFO  [worker] job ${rid} completed in ${(i % 900) / 10}s`,
    ][i % 5];
    L.push(`${ts} ${line}`);
  }
  L.push("shutdown complete: drained 0 jobs, exit code 0");
  return L.join("\n");
}

// ── helpers ───────────────────────────────────────────────────────────────────────────

/** The squeezed text with folded paths expanded back through the legend line (dropped). */
function expand(text) {
  const m = /^\[…([/\\]) = (.+)\]\n/.exec(text);
  return m ? text.slice(m[0].length).replaceAll(`…${m[1]}`, m[2]) : text;
}

/** A kept line's original text: fold suffixes removed. */
const original = (line) => line.replace(/ {2}\(×\d+\)/, "").replace(/ {2}\(… \d+ similar\)$/, "");
const isNote = (line) => /^\s*\[(?:…|paths?:|…\/|…\\)/.test(line);

/** Assert every non-note output line appears, verbatim and in order, among the input lines. */
function assertOrderedSubset(input, output) {
  const lines = cleanLines(input);
  let at = -1;
  for (const line of expand(output).split("\n")) {
    if (!line.trim() || isNote(line)) continue;
    const want = original(line);
    const next = lines.indexOf(want, at + 1);
    assert.ok(next > at, `out of order or not from the input: ${JSON.stringify(want)}`);
    at = next;
  }
}

const savedAtLeast = (r, pct, label) =>
  assert.ok(r.stats.savedPct >= pct, `${label}: saved ${r.stats.savedPct}% (< ${pct}%)`);

// ── terminal residue ──────────────────────────────────────────────────────────────────

test("stripAnsi removes colour, cursor and OSC hyperlink sequences", () => {
  const s = `${ESC}[1;31merror${ESC}[0m ${ESC}]8;;https://x.dev${ESC}\\link${ESC}]8;;${ESC}\\ ${ESC}[2K${ESC}[1Gdone`;
  assert.equal(stripAnsi(s), "error link done");
});

test("cleanLines keeps a \\r-redrawn line's final state and drops spinner and bar-only lines", () => {
  const lines = cleanLines(
    [
      "Downloading 10%\rDownloading 55%\rDownloading 100%",
      "⠋",
      "⠙ resolving dependencies",
      "[=========>          ] 45% 1.2MB/s eta 3s",
      "     |████████████████████████████████| 1.2 MB 3.4 MB/s eta 0:00:01",
      "100%|██████████| 50/50 [00:01<00:00, 45.2it/s]",
      "Coverage: 85%",
      "42",
      "⠋ Error: registry unreachable",
      "windows line\r",
    ].join("\n"),
  );
  assert.deepEqual(lines, [
    "Downloading 100%",
    "Coverage: 85%",
    "42",
    "⠋ Error: registry unreachable",
    "windows line",
  ]);
});

// ── folding ───────────────────────────────────────────────────────────────────────────

test("collapseRuns folds identical consecutive lines into line  (×N)", () => {
  assert.deepEqual(
    collapseRuns(["a", "retrying connection", "retrying connection", "retrying connection", "b"]),
    ["a", "retrying connection  (×3)", "b"],
  );
  // Folding `x` twice into `x  (×2)` would cost bytes, so it stays.
  assert.deepEqual(collapseRuns(["x", "x"]), ["x", "x"]);
});

test("templateCollapse keeps the first and last of lines equal after masking", () => {
  const lines = [
    "2026-11-29T09:00:00.000Z GET /api/users/17 200 12ms req=9f3ac2e1",
    "2026-11-29T09:00:00.137Z GET /api/users/942 200 3ms req=0b44d1f7",
    "2026-11-29T09:00:00.274Z GET /api/users/5 200 41ms req=77ac0e9d",
    "deploy finished",
    "2026-11-29T09:00:00.411Z GET /api/users/66 200 8ms req=c1d2e3f4",
  ];
  assert.deepEqual(templateCollapse(lines), [
    "2026-11-29T09:00:00.000Z GET /api/users/17 200 12ms req=9f3ac2e1  (… 2 similar)",
    "deploy finished",
    "2026-11-29T09:00:00.411Z GET /api/users/66 200 8ms req=c1d2e3f4",
  ]);
});

test("foldPaths replaces a shared directory prefix with …/ and one legend", () => {
  const base = "/home/dev/projects/storefront/src/";
  const lines = ["a.js", "b/c.js", "d.js", "e.js"].map(
    (f, i) => `    at fn${i} (${base}${f}:1:${i})`,
  );
  lines.push("see https://example.com/home/dev/projects/storefront/src/x.js");
  const r = foldPaths(lines);
  assert.equal(r.prefix, base);
  assert.equal(r.legend, `[…/ = ${base}]`);
  assert.equal(r.lines[0], "    at fn0 (…/a.js:1:0)");
  assert.equal(r.lines[4], lines[4], "a URL path is never folded");
  assert.equal(
    foldPaths(["/a/b/c.js", "/a/b/d.js"]).prefix,
    null,
    "too few lines to be worth a legend",
  );
});

// ── evidence ──────────────────────────────────────────────────────────────────────────

test("extractEvidence keeps an error with ±2 context and only 6 frames of its stack", () => {
  const lines = [
    "booting",
    "loading config",
    "connecting",
    "TypeError: Cannot read properties of undefined (reading 'id')",
    ...Array.from({ length: 12 }, (_, i) => `    at handler${i} (/srv/app/routes.js:${10 + i}:5)`),
    "request aborted",
    "retrying",
    "idle",
    "idle again",
  ];
  const ev = extractEvidence(lines);
  const roles = Object.fromEntries(ev.map((e) => [e.index, e.role]));
  assert.equal(roles[3], "error");
  assert.equal(roles[1], "context");
  assert.equal(roles[2], "context");
  assert.equal(roles[0], undefined);
  const frames = ev.filter((e) => e.role === "frame").map((e) => e.index);
  assert.deepEqual(frames, [4, 5, 6, 7, 8, 9], "the first 6 frames");
  assert.equal(roles[16], "context");
  assert.equal(roles[17], "context");
  assert.equal(roles[18], undefined);
});

test("a Python traceback keeps the 6 frames nearest the raise, not the first 6", () => {
  const frames = Array.from({ length: 9 }, (_, i) => [
    `  File "/srv/app/step${i}.py", line ${i + 1}, in step${i}`,
    `    step${i + 1}()`,
  ]).flat();
  const lines = ["Traceback (most recent call last):", ...frames, "ValueError: bad step"];
  const kept = extractEvidence(lines).map((e) => e.text);
  assert.ok(!kept.some((t) => t.includes("step0.py")) && !kept.some((t) => t.includes("step2.py")));
  for (let i = 3; i < 9; i++)
    assert.ok(
      kept.some((t) => t.includes(`step${i}.py`)),
      `frame ${i}`,
    );
  assert.ok(kept.includes("ValueError: bad step"));
  assert.match(squeeze(lines.join("\n")).text, /\[… 3 more frames\]/);
});

test("zero counts and package names that look alarming are not errors", () => {
  const lines = ["Compiling failure v0.1.8", "found 0 vulnerabilities", "errors: 0", "build ok"];
  assert.deepEqual(
    extractEvidence(lines).filter((e) => e.role === "error"),
    [],
  );
});

test("detectRunner recognises each supported test runner", () => {
  const cases = {
    tap: ["TAP version 13"],
    node: ["ℹ tests 12"],
    vitest: [" Test Files  1 failed | 3 passed (4)"],
    jest: ["PASS src/cart.test.js"],
    pytest: ["============================= test session starts =============================="],
    go: ["=== RUN   TestDivide"],
    cargo: ["running 12 tests"],
    mocha: ["  12 passing (40ms)"],
  };
  for (const [name, lines] of Object.entries(cases)) assert.equal(detectRunner(lines), name);
  assert.equal(detectRunner(["hello", "world"]), null);
});

// ── the fixtures ──────────────────────────────────────────────────────────────────────

test("npm install: progress gone, repeated warnings folded, every warning and the summary kept", () => {
  const input = npmInstallLog();
  const r = squeeze(input);
  const out = expand(r.text);
  assert.ok(!/[█░⠋⠙]|\[#{4}/.test(out), "no progress bar or spinner survives");
  assert.ok(!out.includes(ESC), "no ANSI escape survives");
  for (const w of [
    "deprecated inflight@1.0.6",
    "deprecated glob@7.2.3",
    "deprecated rimraf@3.0.2",
  ]) {
    assert.ok(out.includes(`npm WARN ${w}`), w);
    assert.ok(out.split("\n").filter((l) => l.includes(w)).length <= 2, `${w} folded`);
  }
  for (const s of [
    "added 1287 packages, and audited 1288 packages in 41s",
    "3 vulnerabilities (1 moderate, 2 high)",
    "Run `npm audit` for details.",
  ])
    assert.ok(out.includes(s), s);
  assert.ok(r.stats.kept.warnings >= 3);
  assert.equal(r.stats.kept.errors, 0, "http-errors and es-errors are package names, not errors");
  savedAtLeast(r, 60, "npm");
  assertOrderedSubset(input, r.text);
});

test("node:test TAP: both failures with their assertions, the summary, passes folded to counts", () => {
  const input = tapRun();
  const r = squeeze(input);
  const out = expand(r.text);
  for (const [n, f] of Object.entries(TAP_FAILS)) {
    assert.ok(out.includes(`not ok ${n} - ${f.name}`), `failure ${n} named`);
    for (const l of f.error.filter(Boolean))
      assert.ok(out.includes(`    ${l}`), `assertion line ${l}`);
    assert.ok(
      out.includes(
        `TestContext.<anonymous> (file:///home/dev/projects/storefront/test/cart.test.js:${Number(n) + 2}:12)`,
      ),
    );
  }
  for (const s of ["# tests 202", "# pass 200", "# fail 2", "# duration_ms 612.348912"])
    assert.ok(out.includes(s), s);
  const counted = [...out.matchAll(/\[… (\d+) passing tests\]/g)].reduce(
    (n, m) => n + Number(m[1]),
    0,
  );
  assert.ok(counted >= 190 && counted <= 200, `passing tests counted: ${counted}`);
  assert.ok(!out.includes("ok 100 - "), "a passing test far from any failure is folded");
  assert.equal(r.stats.kept.errors >= 2, true);
  savedAtLeast(r, 60, "tap");
});

test("pytest: the failing test, its E line, the traceback and the summary survive", () => {
  const input = pytestRun();
  const r = squeeze(input);
  const out = expand(r.text);
  for (const s of [
    "tests/test_settings.py::test_load_settings_from_toml FAILED",
    "_________________________ test_load_settings_from_toml _________________________",
    ">       cfg = load_settings(path)",
    "E       FileNotFoundError: [Errno 2] No such file or directory:",
    "src/billing/settings.py:9: FileNotFoundError",
    "Traceback (most recent call last):",
    '  File "/home/dev/projects/billing/src/billing/settings.py", line 9, in _read',
    "FAILED tests/test_settings.py::test_load_settings_from_toml - FileNotFoundError",
    "======================== 1 failed, 149 passed in 2.31s =========================",
  ])
    assert.ok(out.includes(s), s);
  assert.match(out, /\[… \d+ passing tests\]/);
  savedAtLeast(r, 60, "pytest");
  assertOrderedSubset(input, r.text);
});

test("cargo build: error[E0308] with its whole diagnostic, the warning, Compiling lines folded", () => {
  const input = cargoBuild();
  const r = squeeze(input);
  const out = expand(r.text);
  for (const s of [
    "error[E0308]: mismatched types",
    "  --> src/cart.rs:48:24",
    "48 |     let total: u64 = subtotal * TAX_RATE;",
    "   |                ---   ^^^^^^^^^^^^^^^^^^^ expected `u64`, found `f64`",
    "help: you can convert an `f64` to a `u64`, producing the floor of the value",
    "48 |     let total: u64 = (subtotal * TAX_RATE) as u64;",
    "warning: unused variable: `coupon`",
    "  --> src/cart.rs:31:9",
    'error: could not compile `storefront` (bin "storefront") due to 1 previous error; 1 warning emitted',
  ])
    assert.ok(out.includes(s), s);
  assert.ok(out.split("\n").filter((l) => l.includes("Compiling")).length <= 6, "Compiling folded");
  assert.match(out, /Compiling \S+ v[\d.]+ {2}\(… \d+ similar\)/);
  assert.ok(!out.includes("error-chain") || !/error-chain.*\berror\b/.test(out));
  assert.equal(
    r.stats.kept.errors,
    2,
    "error[E0308] and could-not-compile; failure/error-chain are crates",
  );
  savedAtLeast(r, 60, "cargo");
  assertOrderedSubset(input, r.text);
});

test("JSON: pruned structurally, still valid, every key kept", () => {
  const input = apiResponse();
  const r = squeeze(input);
  const v = JSON.parse(r.text);
  assert.equal(r.text.includes("\n"), false, "compact");
  assert.equal(v.data.length, 4);
  assert.equal(v.data[3], "… 117 more");
  assert.deepEqual(Object.keys(v.data[0].attributes), [
    "name",
    "description",
    "price",
    "tags",
    "inventory",
    "created_at",
  ]);
  assert.match(v.data[0].attributes.description, /…\(\+\d+ chars\)$/);
  assert.equal(v.data[0].attributes.description.indexOf("…"), 200);
  assert.equal(v.meta.request_id, "req_7f3a9c2e41b8");
  savedAtLeast(r, 60, "json");
});

test("pruneJson: depth limit, short arrays untouched, __proto__ kept as data", () => {
  const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
  assert.deepEqual(pruneJson(deep), { a: { b: { c: { d: { e: { f: "{… 1 keys}" } } } } } });
  assert.deepEqual(pruneJson([1, 2, 3, 4, 5]), [1, 2, 3, 4, 5]);
  const tricky = JSON.parse('{"__proto__": {"x": 1}}');
  assert.equal(JSON.stringify(pruneJson(tricky)), '{"__proto__":{"x":1}}');
});

test("a 5,000-line log with 3 errors: each error survives with its context", () => {
  const input = serviceLog();
  const r = squeeze(input);
  const out = r.text;
  for (const e of Object.values(LOG_ERRORS)) assert.ok(out.includes(e), e);
  assert.equal(r.stats.kept.errors, 3);
  assert.ok(out.includes("shutdown complete: drained 0 jobs, exit code 0"), "the last line");
  assert.ok(r.stats.lines.out < 60, `${r.stats.lines.out} lines out`);
  savedAtLeast(r, 95, "log");
  assertOrderedSubset(input, out);
});

// ── budget ────────────────────────────────────────────────────────────────────────────

test("--budget: within budget, original order, errors first, last line and markers kept", () => {
  for (const [label, input, budget, must] of [
    ["log", serviceLog(), 200, Object.values(LOG_ERRORS)],
    [
      "tap",
      tapRun(),
      400,
      ["not ok 57 - rejects negative quantities", "not ok 143 - rounds totals half-even"],
    ],
    ["cargo", cargoBuild(), 250, ["error[E0308]: mismatched types"]],
    ["npm", npmInstallLog(), 150, ["Run `npm audit` for details."]],
  ]) {
    const r = squeeze(input, { budget });
    assert.ok(r.stats.outTokens <= budget * 1.05, `${label}: ${r.stats.outTokens} > ${budget}`);
    assert.ok(
      r.stats.outTokens >= budget * 0.6,
      `${label}: budget mostly used (${r.stats.outTokens})`,
    );
    const out = expand(r.text);
    for (const m of must) assert.ok(out.includes(m), `${label}: ${m}`);
    assert.match(r.text, /\[… \d+ lines? omitted\]/, `${label}: gaps marked`);
    const last = cleanLines(input)
      .filter((l) => l.trim())
      .at(-1);
    assert.ok(out.endsWith(last), `${label}: last line kept`);
    assertOrderedSubset(input, r.text);
  }
});

test("--budget never drops the exit-status line, even when it is not last", () => {
  const input = [
    ...Array.from({ length: 400 }, (_, i) => `step ${i}: copying asset bundle-${i}.js into dist`),
    "npm ERR! code ELIFECYCLE",
    "npm ERR! errno 2",
    ...Array.from(
      { length: 50 },
      (_, i) => `npm ERR! A complete log of this run can be found in: /root/.npm/_logs/${i}.log`,
    ),
    "done",
  ].join("\n");
  const r = squeeze(input, { budget: 40 });
  assert.ok(r.text.includes("npm ERR! code ELIFECYCLE"));
  assert.ok(r.text.endsWith("done"));
});

test("squeeze is deterministic and never grows a small output", () => {
  const input = cargoBuild();
  assert.equal(squeeze(input).text, squeeze(input).text);
  const small = "hello\nworld";
  assert.equal(squeeze(small).text, small);
  assert.equal(squeeze("").text, "");
  assert.ok(squeeze(small).stats.savedPct >= 0);
});

test("a very long line is clipped and stays fast (no regex backtracking blow-up)", () => {
  for (const unit of ["x", "a.", "a/", "    word (", "["]) {
    const started = performance.now();
    const r = squeeze(unit.repeat(Math.ceil(2_000_000 / unit.length)));
    assert.ok(performance.now() - started < 5000, `${JSON.stringify(unit)} took too long`);
    assert.match(r.text, /…\(\+\d+ chars\)$/);
    assert.ok(r.stats.outTokens < 1100);
  }
  assert.equal(squeeze(`${"a".repeat(50)}${"\b".repeat(50)}ok`).text, "ok", "backspaces erase");
});

test("token estimate is ceil(utf8 bytes / 4)", () => {
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
  assert.equal(estimateTokens("…"), 1); // 3 bytes
});

// ── the wrapper ───────────────────────────────────────────────────────────────────────

const RUNNER = `import { handleSqueeze } from ${JSON.stringify(new URL("../src/cli/squeeze.js", import.meta.url).href)};
await handleSqueeze(process.argv.slice(1));`;
// A throwaway project: a run writes its recall store and savings ledger under <state>/squeeze/.
const PROJECT = mkdtempSync(join(tmpdir(), "squeeze-cli-"));
after(() => rmSync(PROJECT, { recursive: true, force: true }));
const cli = (args, input) =>
  spawnSync(process.execPath, ["--input-type=module", "-e", RUNNER, "squeeze", ...args], {
    cwd: PROJECT,
    input,
    encoding: "utf8",
  });

test("squeeze -- <command> passes the command's exit code through", () => {
  const r = cli(["--", process.execPath, "-e", "console.log('x'); process.exit(3)"]);
  assert.equal(r.status, 3, r.stderr);
  // Nothing to cut: exactly what the command printed, no footer added.
  assert.equal(r.stdout, "x\n");
  const big = cli([
    "--",
    process.execPath,
    "-e",
    "for (let i = 0; i < 200; i++) console.log('row ' + i); process.exitCode = 3",
  ]);
  assert.equal(big.status, 3, big.stderr);
  assert.match(big.stdout, /squeeze\] exit 3 · /);
});

test("the dispatcher leaves -h / --help after `--` to the wrapped command", () => {
  // Regression: src/cli.js caught `-h` anywhere in argv and printed squeeze's own help. The
  // command line as installed: the full tool's CLI, or the package's own executable.
  const CLI = cliArgv("squeeze");
  const echo = join(PROJECT, "echo-args.mjs");
  writeFileSync(echo, "console.log('ARGS ' + process.argv.slice(2).join(' '));\n");
  for (const flag of ["-h", "--help"]) {
    const r = spawnSync(process.execPath, [...CLI, "--", process.execPath, echo, flag], {
      cwd: PROJECT,
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `ARGS ${flag}\n`, flag);
  }
  // Before `--`, the flag is still squeeze's own.
  const help = spawnSync(process.execPath, [...CLI, "--help"], {
    cwd: PROJECT,
    encoding: "utf8",
  });
  assert.match(help.stdout, /compress a command's output/);
});

test("squeeze captures stdout and stderr, squeezes, and reports stats as JSON", () => {
  // process.exitCode, not process.exit(): a child's stdout to a spawn pipe is asynchronous,
  // and exit() would cut off its own queued output before the wrapper ever saw it.
  const script =
    "for (let i = 0; i < 300; i++) console.log('GET /api/items/' + i + ' 200 ' + (i % 9) + 'ms'); console.error('Error: upstream timed out'); process.exitCode = 1";
  const r = cli(["--json", "--budget", "500", "--", process.execPath, "-e", script]);
  assert.equal(r.status, 1, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.exitCode, 1);
  assert.match(j.text, /Error: upstream timed out/);
  assert.ok(j.stats.lines.in === 301 && j.stats.savedPct > 60, JSON.stringify(j.stats));
});

test("squeeze --stdin reads piped output; usage errors exit 1", () => {
  const r = cli(["--stdin"], tapRun());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /not ok 57 - rejects negative quantities/);
  assert.match(r.stdout, /squeeze\] stdin · /);
  assert.equal(cli([]).status, 1);
  // Through the installed command line, the refusal starts with the command's own name, like
  // every other squeeze refusal, and no stack trace.
  const bare = spawnSync(process.execPath, cliArgv("squeeze"), { cwd: PROJECT, encoding: "utf8" });
  assert.equal(bare.status, 1);
  assert.ok(bare.stderr.startsWith(`${commandLine("squeeze")}: name the command`), bare.stderr);
  assert.doesNotMatch(bare.stderr, /\n\s+at /);
  assert.equal(cli(["--budget", "zero", "--", "true"]).status, 1);
  const missing = cli(["--", "squeeze-no-such-command-xyz"]);
  assert.equal(missing.status, 127);
  assert.match(missing.stderr, /could not run "squeeze-no-such-command-xyz"/);
});

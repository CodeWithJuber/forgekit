import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importScannerReport, rankScannerReports } from "@codewithjuber/forgekit/scanner-reports";
import { toSarif } from "../src/config_audit.js";

const normalized = (...findings) => ({ schemaVersion: 1, findings });
const finding = (extra = {}) => ({
  tool: "analyzer",
  ruleId: "R1",
  uri: "src/a.js",
  line: 4,
  ...extra,
});
const result = (extra = {}) => ({ ruleId: "R1", message: { text: "check this site" }, ...extra });
const run = (...results) => ({ tool: { driver: { name: "analyzer" } }, results });
const sarif = (...runs) => ({ version: "2.1.0", runs });
const rank = (...reports) => rankScannerReports(reports);
const fingerprint = (row) => [...importScannerReport(normalized(row))][0].id;

test("imports ForgeKit's own config SARIF and keeps its finding without inventing EPSS", () => {
  const report = toSarif({
    findings: [
      {
        id: "perm.bypass-mode",
        why: "why",
        evidence: "private excerpt",
        file: ".claude/settings.json",
        severity: "critical",
      },
    ],
  });
  const {
    counts,
    findings: [f],
  } = rank(report);
  assert.deepEqual(counts, { imported: 1, unique: 1, unscored: 1 });
  assert.match(f.id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(f.sources[0].ruleId, "perm.bypass-mode");
  assert.equal(f.sources[0].uri, ".claude/settings.json");
  assert.deepEqual(
    [f.epssAvailable, f.epss, f.priority, f.pReach, f.verdict, f.suppressible],
    [false, null, null, 1, "unknown", false],
  );
  assert.ok(!JSON.stringify(f).includes("private excerpt"));
});

test("reads all runs, inline extension rules, indexed artifacts and logical locations", () => {
  const extension = { name: "extension", rules: [{ id: "rule-from-index" }] };
  const report = {
    tool: { driver: { name: "driver" }, extensions: [extension] },
    artifacts: [{ location: { uri: "a.ts", uriBaseId: "SRCROOT" } }],
    logicalLocations: [{ fullyQualifiedName: "pkg.f" }],
    results: [
      {
        rule: { index: 0, toolComponent: { index: 0 } },
        message: { id: "msg", arguments: ["x"] },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { index: 0 },
              region: { startLine: 9, startColumn: 3 },
            },
            logicalLocations: [{ index: 0 }],
          },
        ],
        level: "error",
        properties: { forgekit: { epss: 0.6, reach: "no" } },
      },
    ],
  };
  const other = run(result({ ruleId: "OTHER", message: { markdown: "another result" } }));
  const ranked = rank(sarif(report, other)).findings;
  assert.equal(ranked.length, 2);
  const s = ranked[0].sources[0];
  assert.deepEqual(
    [s.tool, s.ruleId, s.uri, s.uriBaseId, s.logicalName, s.line, s.column, s.severity],
    ["extension", "rule-from-index", "a.ts", "SRCROOT", "pkg.f", 9, 3, "error"],
  );
  assert.equal(ranked[0].priority, 0.6);
  report.results[0].rule.toolComponent = { name: "extension" };
  assert.deepEqual(rank(sarif(other, report)).findings, ranked);
});

test("full and partial fingerprints survive reordered keys, moved lines and changed scores", () => {
  for (const field of ["fingerprints", "partialFingerprints"]) {
    const first = finding({ [field]: { b: "b", a: "a" } });
    const moved = { ...first, line: 50, message: "reworded", epss: 0, [field]: { a: "a", b: "b" } };
    const a = fingerprint(first);
    assert.equal(fingerprint(moved), a);
    assert.notEqual(fingerprint({ ...moved, tool: "other" }), a);
    assert.notEqual(fingerprint({ ...moved, ruleId: "other" }), a);
    if (field === "partialFingerprints") assert.notEqual(fingerprint({ ...moved, uri: "b.js" }), a);
    const imported = sarif(
      run(
        result({
          [field]: moved[field],
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: "./src/a.js" },
                region: { startLine: 71 },
              },
            },
          ],
        }),
      ),
    );
    const merged = rank(normalized(first, moved), imported);
    assert.deepEqual(merged.counts, { imported: 3, unique: 1, unscored: 0 });
    assert.equal(merged.findings[0].id, a);
    assert.equal(merged.findings[0].epss, 0);
  }
});

test("fallback uses inline snippets or positions and distinguishes unlocated messages", () => {
  const f = finding({ snippet: "return oldApi();" });
  assert.equal(fingerprint(f), fingerprint({ ...f, uri: ".\\src\\a.js", line: 400 }));
  assert.notEqual(fingerprint(f), fingerprint({ ...f, uriBaseId: "other" }));
  assert.notEqual(fingerprint(finding({ column: 3 })), fingerprint(finding({ column: 7 })));
  assert.notEqual(
    fingerprint(finding({ line: undefined, message: "one" })),
    fingerprint(finding({ line: undefined, message: "two" })),
  );
  const msg = { id: "site", arguments: ["A"] };
  const records = rank(
    sarif(run(result({ message: msg }), result({ message: { ...msg, arguments: ["B"] } }))),
  );
  assert.equal(records.counts.unique, 2);
});

test("an advisory, package and manifest identify dependency duplicates across scanners", () => {
  const dep = finding({
    ruleId: "CVE-2099-0001",
    package: "pkg:npm/example",
    uri: "package-lock.json",
  });
  const second = { ...dep, tool: "scanner-b", line: 90, epss: 0.75 };
  const sarifDep = sarif(
    run(
      result({
        ruleId: dep.ruleId,
        properties: { forgekit: { package: dep.package } },
        locations: [{ physicalLocation: { artifactLocation: { uri: dep.uri } } }],
      }),
    ),
  );
  const extra = [
    { ...dep, uri: "other/package-lock.json" },
    { ...dep, package: "pkg:npm/other" },
    { ...dep, ruleId: "CVE-2099-0002" },
  ];
  const a = rank(normalized(dep, second, ...extra), sarifDep);
  assert.deepEqual(a.counts, { imported: 6, unique: 4, unscored: 3 });
  assert.equal(a.findings[0].occurrences, 3);
  assert.equal(a.findings[0].sources.length, 3);
  assert.deepEqual(a, rank(sarifDep, normalized(...extra.reverse(), second, dep)));
});

test("duplicate evidence keeps the highest supplied EPSS and requires unanimous complete negatives", () => {
  const f = finding({ reach: "no", graphComplete: true, epss: 0.8 });
  const seen = (...rows) => rank(normalized(...rows)).findings[0];
  const proven = seen(f, f);
  assert.deepEqual(
    [proven.occurrences, proven.sources.length, proven.priority, proven.suppressible],
    [2, 1, 0, true],
  );
  for (const more of [
    { reach: "no", graphComplete: false },
    { reach: "unknown", graphComplete: true },
    { reach: "no" },
    {},
  ]) {
    const g = finding({ ...more, epss: 0.1 });
    const mixed = seen(f, g);
    assert.deepEqual(
      [mixed.epss, mixed.verdict, mixed.pReach, mixed.priority, mixed.suppressible],
      [0.8, "unknown", 1, 0.8, false],
    );
    assert.deepEqual(mixed, seen(g, f));
  }
  const positive = seen(f, finding({ epss: null, reach: "yes" }));
  assert.deepEqual(
    [positive.priority, positive.verdict, positive.suppressible],
    [0.8, "reachable", false],
  );
});

test("zero scores precede unscored findings; equal priorities and the unscored tail tie-break by fingerprint", () => {
  const values = [0.75, null, 0, 0.75, undefined, 0];
  const rows = values.map((epss, i) => finding({ ruleId: `R${i}`, epss }));
  const forward = rank(normalized(...rows));
  assert.deepEqual(forward, rank(normalized(...rows.reverse())));
  assert.deepEqual(
    forward.findings.map((f) => f.priority),
    [0.75, 0.75, 0, 0, null, null],
  );
  for (const i of [0, 2, 4]) assert.ok(forward.findings[i].id < forward.findings[i + 1].id);
  assert.deepEqual(
    forward.findings.map((f) => f.epssAvailable),
    [true, true, true, true, false, false],
  );
  assert.deepEqual(rank(sarif(run()), normalized()).counts, {
    imported: 0,
    unique: 0,
    unscored: 0,
  });
});

test("rejects malformed structures, unavailable result sets and malformed evidence with row context", () => {
  const invalidReports = [
    null,
    [],
    { findings: [] },
    { schemaVersion: 2, findings: [] },
    { schemaVersion: 1, findings: {} },
    { version: "2.0.0", runs: [] },
    { version: "2.1.0", runs: null },
    sarif({}),
    sarif({ tool: { driver: { name: "x" } } }),
    sarif({ ...run(), results: null }),
    sarif({
      ...run(),
      externalPropertyFileReferences: { results: [{ location: { uri: "external.sarif" } }] },
    }),
    sarif(run({ ruleId: "R" })),
    sarif(run(result({ ruleId: undefined, ruleIndex: 10 }))),
    sarif(run(result({ locations: [null] }))),
    sarif(run(result({ properties: { forgekit: { graphComplete: "true" } } }))),
  ];
  for (const report of invalidReports) assert.throws(() => rank(report), /report 1:/);
  for (const bad of [
    ...[-0.1, 1.1, "0.3", false, {}, Infinity, NaN].map((epss) => ({ epss })),
    { graphComplete: "true" },
    { graphComplete: 1 },
    { reach: "maybe" },
    { reach: null },
    { tool: "" },
    { ruleId: [] },
    { line: -1 },
    { column: 1.5 },
    { fingerprints: [] },
    { partialFingerprints: { a: 1 } },
  ])
    assert.throws(
      () => rank(normalized(), normalized(finding(), finding(bad))),
      /report 2: findings\[1\]/,
    );
  assert.throws(
    () =>
      rank(
        normalized(...Array(12_000).fill(finding())),
        normalized(...Array(8_001).fill(finding())),
      ),
    /at most 20000 observations/,
  );
});

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), "forge-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const execute = (cwd, ...args) =>
  spawnSync(process.execPath, [cli, "vuln-rank", ...args], { cwd, encoding: "utf8" });

test("CLI imports hostile metadata as data, prints all findings, leaves the project untouched", (t) => {
  const dir = directory(t);
  const marker = "private artifact content";
  writeFileSync(join(dir, "source.txt"), marker);
  const report = sarif(
    run(
      result({
        ruleId: "R1\u001b[2J\n‮END",
        message: { text: marker },
        locations: [{ physicalLocation: { artifactLocation: { uri: "source.txt" } } }],
        suppressions: [{ kind: "external" }],
        fixes: [{ description: { text: "edit source.txt" } }],
        properties: {
          forgekit: { epss: 1, reach: "no", graphComplete: true },
          package: { vendorField: true },
        },
      }),
    ),
  );
  report.runs[0].invocations = [
    { commandLine: "scanner-from-the-report", executionSuccessful: true },
  ];
  writeFileSync(join(dir, "in.sarif"), JSON.stringify(report));
  writeFileSync(
    join(dir, "two.json"),
    JSON.stringify(normalized(finding({ uri: "https://example.invalid/unread" }))),
  );
  const r = execute(dir, "in.sarif", "two.json", "--json");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.findings.length, 2);
  assert.equal(out.findings[0].suppressible, true);
  assert.ok(!r.stdout.includes(marker));
  assert.ok(!r.stdout.includes("scanner-from-the-report"));
  const human = execute(dir, "two.json", "in.sarif");
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /unscored \(EPSS unavailable\)/);
  assert.ok(!human.stdout.includes("\x1b") && !human.stdout.includes("‮"));
  assert.equal(readFileSync(join(dir, "source.txt"), "utf8"), marker);
  assert.deepEqual(readdirSync(dir).sort(), ["in.sarif", "source.txt", "two.json"]);
});

test("CLI rejects invalid input atomically without echoing report bytes", (t) => {
  const dir = directory(t);
  writeFileSync(join(dir, "valid"), JSON.stringify(normalized(finding())));
  writeFileSync(join(dir, "invalid"), "private-malformed-content\n".repeat(3));
  writeFileSync(join(dir, "bad-utf8"), Buffer.from([0xff]));
  for (const args of [
    [],
    ["--wrong"],
    ["absent"],
    ["."],
    ["valid", "invalid", "--json"],
    ["bad-utf8"],
  ]) {
    const r = execute(dir, ...args);
    assert.equal(r.status, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.ok(!r.stderr.includes("private-malformed-content"));
    if (args.includes("invalid")) assert.match(r.stderr, /report 2: invalid UTF-8 or JSON/);
  }
  const large = join(dir, "large");
  writeFileSync(large, "");
  truncateSync(large, 16 * 1024 * 1024 + 1);
  assert.match(execute(dir, "large").stderr, /16 MiB/);
});

test("CLI rejects a report symlink", { skip: process.platform === "win32" }, (t) => {
  const dir = directory(t);
  writeFileSync(join(dir, "actual"), JSON.stringify(normalized()));
  symlinkSync("actual", join(dir, "link"));
  const r = execute(dir, "link");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
});

test("imports with artifact reads, writes, child processes and network connections denied", (t) => {
  // Canonical from the start: under --permission the CLI cannot read a symlink outside its grants,
  // such as macOS's /var -> /private/var temp folder, to resolve a report path through it.
  const reports = realpathSync.native(directory(t));
  const artifacts = directory(t);
  const path = join(artifacts, "private.txt");
  writeFileSync(path, "artifact contents");
  const name = join(reports, "scan.sarif");
  const observations = [path, "https://example.invalid/source"].map((uri) =>
    result({
      locations: [{ physicalLocation: { artifactLocation: { uri } } }],
      fixes: [{ description: { text: "scanner suggestion" } }],
      suppressions: [{ kind: "inSource" }],
    }),
  );
  writeFileSync(name, JSON.stringify(sarif(run(...observations))));
  // Exiting on attempts also catches a network error silently handled by an importer.
  const blockNetwork =
    "import { Socket } from 'node:net'; Socket.prototype.connect = globalThis.fetch = () => process.exit(86);";
  const r = spawnSync(
    process.execPath,
    [
      "--permission",
      // Grants name real paths, as the CLI resolves them (Windows can hand out 8.3 short names).
      `--allow-fs-read=${realpathSync.native(fileURLToPath(new URL("../", import.meta.url)))}`,
      `--allow-fs-read=${reports}`,
      "--import",
      `data:text/javascript,${encodeURIComponent(blockNetwork)}`,
      cli,
      "vuln-rank",
      name,
      "--json",
    ],
    { cwd: reports, encoding: "utf8" },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).counts.unique, 2);
  assert.ok(!r.stdout.includes("artifact contents"));
  assert.equal(readFileSync(path, "utf8"), "artifact contents");
});

test("weak fallback locations distinguish reported offsets and different messages on one line", () => {
  const at = (byteOffset) =>
    result({
      locations: [
        { physicalLocation: { artifactLocation: { uri: "firmware.bin" }, region: { byteOffset } } },
      ],
    });
  const observations = rank(sarif(run(at(0), at(10), at(0))));
  assert.deepEqual(observations.counts, { imported: 3, unique: 2, unscored: 2 });
  assert.notEqual(
    fingerprint(finding({ message: "first" })),
    fingerprint(finding({ message: "second" })),
  );
});

test("bounds the expanded evidence when many results share an indexed artifact", () => {
  const first = run();
  first.artifacts = [{ location: { uri: `${"module/".repeat(530)}index.js` } }];
  first.results = Array.from({ length: 5000 }, (_, i) =>
    result({
      locations: [
        { physicalLocation: { artifactLocation: { index: 0 }, region: { startLine: i + 1 } } },
      ],
    }),
  );
  const report = sarif(first);
  assert.ok(Buffer.byteLength(JSON.stringify(report)) < 1024 * 1024);
  assert.throws(() => rank(report), /expanded source evidence exceeds 16 MiB/);
});

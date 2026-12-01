// Phase 3 of the November 2026 upgrades: sheet export, data views, boards, and the installable
// dashboard (manifest, icons, data-views API).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { appIconPng, dashManifest, encodePng } from "../src/app_icon.js";
import { decisionsGraph, impactGraph, toCanvas, toMermaid } from "../src/board.js";
import { pagePolicy, serve } from "../src/dash.js";
import {
  addView,
  aggregate,
  certifyView,
  isCertified,
  loadViews,
  removeView,
  runView,
  viewsPath,
  windowStart,
} from "../src/data_views.js";
import { activeMs, costOf, DATASETS, datasetRows } from "../src/datasets.js";
import { columnsOf, toDelimited } from "../src/sheet.js";
import { dashSession } from "./_dash_session.js";

const tmp = () => mkdtempSync(join(tmpdir(), "forge-labs-"));

test("CSV follows RFC 4180 and neutralizes formula-looking text", () => {
  const rows = [
    { name: 'say "hi", ok', n: -5, note: "=HYPERLINK(1)" },
    { name: "line\nbreak", n: 3, extra: "+1", flag: true },
  ];
  assert.deepEqual(columnsOf(rows), ["name", "n", "note", "extra", "flag"]);
  const csv = toDelimited(rows);
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "name,n,note,extra,flag");
  assert.equal(lines[1], `"say ""hi"", ok",-5,'=HYPERLINK(1),,`, "numbers stay numbers");
  assert.ok(csv.includes(`"line\nbreak",3,,'+1,true`));
  assert.ok(csv.endsWith("\r\n"));
  const tsv = toDelimited([{ a: "x\ty", b: "@cmd" }], { format: "tsv" });
  assert.equal(tsv, "a\tb\nx y\t'@cmd\n");
  assert.equal(toDelimited([]), "");
});

test("aggregate counts, sums and averages per group", () => {
  const rows = [
    { model: "a", cost: 2 },
    { model: "a", cost: 3 },
    { model: "b", cost: 10 },
    { model: "b" },
    { cost: 1 },
  ];
  assert.deepEqual(aggregate(rows, { group: "model", metric: "count" }), [
    { key: "a", value: 2 },
    { key: "b", value: 2 },
    { key: "(none)", value: 1 },
  ]);
  assert.deepEqual(aggregate(rows, { group: "model", metric: "sum:cost" })[0], {
    key: "b",
    value: 10,
  });
  assert.deepEqual(aggregate(rows, { group: "model", metric: "avg:cost" }), [
    { key: "b", value: 10 },
    { key: "a", value: 2.5 },
    { key: "(none)", value: 1 },
  ]);
});

test("a certified view keeps its badge only while its spec is unchanged", async () => {
  const root = tmp();
  addView(root, "by-kind", { dataset: "ledger", group: "kind" });
  const certified = certifyView(root, "by-kind", {
    by: "Ann",
    now: new Date("2026-11-20T00:00:00Z"),
  });
  assert.equal(certified.certified.by, "Ann");
  assert.equal(isCertified(loadViews(root).views["by-kind"]), true);
  // Re-adding the same spec keeps it; a changed spec drops it.
  assert.equal(addView(root, "by-kind", { dataset: "ledger", group: "kind" }).certified, true);
  const changed = addView(root, "by-kind", { dataset: "ledger", group: "kind", since: "7d" });
  assert.equal(changed.certified, false);
  assert.equal(changed.droppedCertification, true);
  // Editing the file by hand cannot keep a stale badge either.
  certifyView(root, "by-kind", { by: "Ann" });
  const view = loadViews(root).views["by-kind"];
  assert.equal(isCertified({ ...view, group: "id" }), false);
  const run = await runView(root, "by-kind", view);
  assert.equal(run.rows, 0);
  assert.equal(removeView(root, "by-kind"), true);
  assert.equal(removeView(root, "by-kind"), false);
  assert.ok(viewsPath(root).endsWith(join(".forge", "data-views.json")));
});

test("view specs are validated", () => {
  const root = tmp();
  assert.throws(() => addView(root, "Bad Name", { dataset: "spend", group: "model" }), /view name/);
  assert.throws(() => addView(root, "x", { dataset: "nope", group: "model" }), /unknown dataset/);
  assert.throws(
    () => addView(root, "x", { dataset: "spend", group: "model", metric: "max:a" }),
    /metric/,
  );
  assert.throws(
    () => addView(root, "x", { dataset: "spend", group: "model", since: "soon" }),
    /since/,
  );
  assert.equal(windowStart("7d", new Date("2026-11-29T12:00:00Z")), "2026-11-22");
  assert.equal(windowStart("", new Date()), "");
});

test("the months dataset rolls sessions up by month; helpers are pure", async () => {
  const root = tmp();
  const dir = join(root, "projects");
  mkdirSync(join(dir, "-repo"), { recursive: true });
  const line = (o) => JSON.stringify(o);
  writeFileSync(
    join(dir, "-repo", "s1.jsonl"),
    [
      line({
        type: "user",
        sessionId: "s1",
        timestamp: "2026-10-02T10:00:00Z",
        message: { role: "user", content: "fix the build" },
      }),
      line({
        type: "assistant",
        sessionId: "s1",
        timestamp: "2026-10-02T10:10:00Z",
        message: {
          id: "m1",
          model: "claude-haiku-5-5",
          usage: { input_tokens: 1000, output_tokens: 100 },
          content: [{ type: "tool_use", name: "Bash", input: {} }],
        },
      }),
    ].join("\n"),
  );
  const [month] = await datasetRows(root, "months", { dir, allProjects: true });
  assert.equal(month.month, "2026-10");
  assert.equal(month.sessions, 1);
  assert.equal(month.prompts, 1);
  assert.equal(month.toolCalls, 1);
  assert.equal(activeMs([0, 60_000, 60_000 + 31 * 60_000]), 60_000, "a 31-minute gap is idle");
  assert.equal(costOf("no-such-model", { inTokens: 1 }), null, "an unpriced model is not billed");
});

test("every dataset reads an empty repo without throwing", async () => {
  const root = tmp();
  for (const name of DATASETS)
    assert.ok(Array.isArray(await datasetRows(root, name, { dir: join(root, "none") })), name);
  await assert.rejects(() => datasetRows(root, "nope"), /unknown dataset/);
});

test("an impact result becomes JSON Canvas columns by hop, with edges along the path", () => {
  const result = {
    target: "computeTax",
    impacted: [
      {
        id: "a",
        node: { file: "src/a.js", kind: "function" },
        confidence: 0.9,
        hopDistance: 1,
        path: ["computeTax", "a"],
        edgeKinds: ["calls"],
      },
      {
        id: "b",
        node: { file: "src/b.js", kind: "module" },
        confidence: 0.4,
        hopDistance: 2,
        path: ["computeTax", "a", "b"],
        edgeKinds: ["imports"],
      },
    ],
  };
  const g = impactGraph(result);
  assert.equal(g.nodes.length, 3);
  const canvas = toCanvas(g);
  for (const n of canvas.nodes) {
    assert.equal(n.type, "text");
    for (const k of ["id", "x", "y", "width", "height", "text"]) assert.ok(k in n, k);
  }
  assert.deepEqual(
    canvas.nodes.map((n) => n.x),
    [0, 380, 760],
    "one column per hop",
  );
  const b = canvas.nodes.find((n) => n.text.startsWith("src/b.js"));
  const a = canvas.nodes.find((n) => n.text.startsWith("src/a.js"));
  assert.ok(
    canvas.edges.some((e) => e.fromNode === a.id && e.toNode === b.id && e.label === "imports"),
  );
  const mermaid = toMermaid(g);
  assert.match(mermaid, /^flowchart LR\n/);
  assert.match(mermaid, /-->\|calls\|/);
});

test("Mermaid labels can't break out of their quotes", () => {
  const g = decisionsGraph([
    { id: "D-0001", date: "2026-11-01", text: 'use "x" [not y] | z <b>' },
    { id: "D-0002", date: "2026-11-02", text: "second" },
  ]);
  const m = toMermaid(g);
  assert.ok(!m.includes('"x"'));
  assert.ok(!/\[not y\]/.test(m));
  assert.match(m, /n0 --> n1/);
});

test("the app icon is a valid PNG of the requested size", () => {
  const png = appIconPng(192);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 192);
  assert.equal(png.readUInt32BE(20), 192);
  const tiny = encodePng(1, 1, Buffer.from([1, 2, 3, 255]));
  const idatLen = tiny.readUInt32BE(33);
  const raw = inflateSync(tiny.subarray(41, 41 + idatLen));
  assert.deepEqual([...raw], [0, 1, 2, 3, 255], "filter byte + one RGBA pixel");
  const m = dashManifest("Forge");
  assert.equal(m.id, "/");
  assert.deepEqual(
    m.icons.map((i) => i.sizes),
    ["192x192", "512x512"],
  );
});

test("forge dash serves the manifest, icons and live data views; its CSP allows only its own manifest", async () => {
  assert.match(pagePolicy("n"), /manifest-src 'self'/);
  const root = tmp();
  addView(root, "spend-by-model", { dataset: "spend", group: "model" });
  const server = serve(root, { port: 0 });
  await new Promise((r) => server.once("listening", r));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const manifest = await fetch(`${base}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get("content-type"), /application\/manifest\+json/);
    assert.equal((await manifest.json()).start_url, "/");
    const icon = await fetch(`${base}/icon-512.png`);
    assert.equal(icon.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await icon.arrayBuffer()).readUInt32BE(16), 512);
    assert.equal((await fetch(`${base}/icon-64.png`)).status, 404);
    const { cookie } = await dashSession(server, base); // the data routes need a session
    const views = await (await fetch(`${base}/api/data-views`, { headers: { cookie } })).json();
    assert.equal(views.views[0].name, "spend-by-model");
    const page = await (await fetch(`${base}/`)).text();
    assert.match(page, /<link rel="manifest" href="\/manifest.webmanifest">/);
    assert.ok(!page.includes("serviceWorker"), "nothing caches the token-bearing page");
    assert.ok(readFileSync(viewsPath(root), "utf8").includes("spend-by-model"));
  } finally {
    server.close();
  }
});

test("a view name that is an inherited object property is not a view", () => {
  const root = tmp();
  assert.throws(() => certifyView(root, "constructor", { by: "x" }), /no view named/);
  assert.equal(removeView(root, "constructor"), false);
  assert.equal(Object.hasOwn(Object, "certified"), false, "the global Object is untouched");
  addView(root, "constructor", { dataset: "ledger", group: "kind" });
  assert.equal(certifyView(root, "constructor", { by: "x" }).certified.by, "x");
});

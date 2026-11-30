import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { observeWebMCP } from "../src/ui_webmcp.js";
import { runJourney, validateJourney } from "../src/uijourney.js";

const step = { role: "heading", name: "Catalog", expect: "visible" };
const origin = "http://localhost";

test("the journey CLI reports incomplete when its optional runtime is missing", (t) => {
  const root = mkdtempSync(join(tmpdir(), "forge-no-webmcp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const spec = fileURLToPath(new URL("../examples/webmcp/journey.json", import.meta.url));
  const result = spawnSync(
    process.execPath,
    [cli, "uicheck", "journey", origin, "--spec", spec, "--json"],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, FORGE_PLAYWRIGHT: join(root, "absent") },
    },
  );
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, "incomplete");
  assert.deepEqual(report.steps, []);
  assert.equal(JSON.parse(readFileSync(report.receipt, "utf8")).status, "incomplete");
});

test("simulated producer signals every route until its late registration settles", async () => {
  const html = readFileSync(new URL("../examples/webmcp/index.html", import.meta.url), "utf8");
  // Our own demo page, not a filter over untrusted HTML: take the text between its one exact
  // <script> and </script> markers (a regex here reads as a tag filter to CodeQL).
  const open = html.indexOf("<script>");
  const close = html.indexOf("</script>", open);
  assert.ok(open >= 0 && close > open, "the demo page has one inline <script> block");
  const script = html.slice(open + "<script>".length, close);
  const batches = [];
  const tools = new Set();
  const timers = new Set();
  const events = new Map();
  const location = { hash: "#catalog" };
  const modelContext = {
    async registerTool({ name }, { signal }) {
      if (tools.has(name)) throw new Error("duplicate");
      tools.add(name);
      signal.addEventListener("abort", () => tools.delete(name), { once: true });
    },
    waitForToolsUntil: (promise) => batches.push(promise),
  };
  runInNewContext(script, {
    document: { modelContext, querySelector: () => ({}), querySelectorAll: () => [] },
    location,
    AbortController,
    addEventListener: (type, fn) => events.set(type, fn),
    setTimeout: (fn) => {
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
  });
  assert.equal(batches.length, 1);
  let settled = false;
  batches[0]
    .finally(() => {
      settled = true;
    })
    .catch(() => {});
  await flush();
  assert.deepEqual([...tools], ["catalog_summary"]);
  assert.equal(settled, false, "a duplicate must not release the readiness signal early");
  for (const tick of timers) tick();
  await batches[0];
  assert.deepEqual([...tools], ["catalog_summary", "catalog_search"]);

  location.hash = "#pending";
  events.get("hashchange")();
  await flush();
  assert.deepEqual([...tools], ["pending_summary"]);
  location.hash = "#details";
  events.get("hashchange")();
  await batches[1]; // Leaving the pending route also releases its readiness signal.
  assert.equal(batches.length, 3);
  for (const tick of timers) tick();
  await batches[2];
  assert.deepEqual([...tools], ["order_summary", "order_status"]);
});

// Simulated page realm. Run the same projection Playwright sends to a page.
function fixture() {
  const window = {};
  const location = { origin, href: `${origin}/#catalog` };
  const context = {};
  const page = {
    url: () => location.href,
    evaluate: (fn, input) =>
      runInNewContext(`(${fn})(input)`, {
        document: { modelContext: context },
        window,
        location,
        input,
      }),
  };
  return { context, window, location, page };
}

test("observeTools is opt-in and accepts only bounded, distinct journey identifiers", () => {
  assert.doesNotThrow(() => validateJourney({ steps: [step] }));
  const validate = (observeTools) => validateJourney({ steps: [{ ...step, observeTools }] });
  assert.doesNotThrow(() => validate(["find_2", "order.status"]));
  for (const bad of [
    [],
    "read",
    [7],
    Array(1),
    ["read", "read"],
    ["x".repeat(65)],
    ["a\nrun this"],
    Array.from({ length: 17 }, (_, n) => `t${n}`),
  ])
    assert.throws(() => validate(bad), /observeTools/);
});

test("a local preview cannot turn on the feature on a remote target", async () => {
  await assert.rejects(
    runJourney(
      "https://example.com/",
      { steps: [step] },
      {
        remote: true,
        webmcpPreview: true,
        resolve: () => assert.fail("browser started"),
      },
    ),
    /local journeys/,
  );
  await assert.rejects(
    runJourney(
      "https://example.com/",
      { steps: [step] },
      {
        webmcpPreview: true,
        resolve: () => assert.fail("browser started"),
      },
    ),
    /refusing non-local URL/,
  );
});

test("simulated discovery reads a fresh snapshot and uses only the expected top-document names", async () => {
  const { context, window, page } = fixture();
  let reads = 0;
  const tool = Object.create({
    name: "read",
    origin,
    source: window,
    get description() {
      return assert.fail("untrusted description read");
    },
    get inputSchema() {
      return assert.fail("untrusted schema read");
    },
    get execute() {
      return assert.fail("tool invoked");
    },
  });
  context.waitForToolsUntil = () => assert.fail("consumer called the producer API");
  context.executeTool = () => assert.fail("consumer executed a tool");
  context.getTools = () => {
    reads++;
    return reads === 1
      ? [
          { name: "read", origin, source: {} },
          { name: "read", origin: "https://other.test", source: window },
        ]
      : [tool, { name: "unrequested", window, origin }];
  };
  const report = await observeWebMCP(page, ["read"], 1500);
  assert.deepEqual(report, {
    status: "observed",
    expected: ["read"],
    observed: ["read"],
    hasReadinessSignal: true,
  });
  assert.equal(reads, 2);
});

test("simulated rejection, inaccessible context and missing API degrade without leaking page text", async () => {
  const { context, page } = fixture();
  assert.equal((await observeWebMCP(page, ["read"], 200)).status, "unsupported");
  for (const [name, status] of [
    ["NotAllowedError", "denied"],
    ["SecurityError", "denied"],
    ["Error", "unavailable"],
  ]) {
    context.getTools = async () => {
      throw Object.assign(new Error("untrusted page instruction"), { name });
    };
    const result = await observeWebMCP(page, ["read"], 200);
    assert.equal(result.status, status);
    assert.doesNotMatch(JSON.stringify(result), /untrusted page instruction/);
  }
});

test("simulated hanging discovery obeys the host deadline and retains only the latest partial list", async () => {
  const { context, page, window } = fixture();
  let reads = 0;
  context.getTools = () => {
    if (++reads === 1) return [{ name: "first", origin, window }];
    return new Promise(() => {});
  };
  const report = await observeWebMCP(page, ["first", "late"], 200);
  assert.equal(report.status, "timeout");
  assert.equal(report.hasReadinessSignal, false);
  assert.deepEqual(report.observed, ["first"]);
  assert.equal(reads, 2);
});

test("simulated successive snapshots cannot combine tools that never coexisted", async () => {
  const { context, page, window } = fixture();
  let reads = 0;
  context.getTools = () => [{ name: ++reads === 1 ? "one" : "two", origin, window }];
  const r = await observeWebMCP(page, ["one", "two"], 250);
  assert.equal(r.status, "timeout");
  assert.deepEqual(r.observed, ["two"]);
});

test("simulated route change during a pending read discards that observation", async () => {
  const { context, page, window, location } = fixture();
  context.getTools = () => {
    location.href = `${origin}/#details`;
    return [{ name: "old", origin, source: window }];
  };
  const old = await observeWebMCP(page, ["old"], 200);
  assert.equal(old.status, "route-changed");
  assert.deepEqual(old.observed, []);
  context.getTools = () => [{ name: "new", origin, window }];
  const current = await observeWebMCP(page, ["new"], 200);
  assert.equal(current.status, "observed");
  assert.equal(current.hasReadinessSignal, false);
});

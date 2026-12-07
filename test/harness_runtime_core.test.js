// The single-executor rule and the core runtime's adapters. src/harness_runtime_core.js is the
// only module that may import the loop; every transport (CLI, MCP, queue, dashboard) reaches it
// through runProjectHarness, which adds forge's adapters. Without a receipt adapter the core
// still runs, and its receipt and file-assertion verifiers fail closed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initHarness, trustHarness } from "../src/harness_config.js";
import { harnessReceipt } from "../src/harness_receipt.js";
import { harnessRouteFingerprint } from "../src/harness_router.js";
import { FORGE_HARNESS_ADAPTERS } from "../src/harness_runtime.js";
import { runHarnessCore } from "../src/harness_runtime_core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir = join(ROOT, "src")) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(?:js|mjs)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test("only the core runtime imports the loop: one executor, whatever the transport", () => {
  const importers = sourceFiles()
    .filter((f) => /["'`](?:\.{1,2}\/)+harness_loop\.js["'`]/.test(readFileSync(f, "utf8")))
    .map((f) => relative(ROOT, f).split("\\").join("/"));
  assert.deepEqual(importers, ["src/harness_runtime_core.js"]);
  // The core names no forge adapter: memory, sources, receipts, extensions and skills come in.
  const core = readFileSync(join(ROOT, "src/harness_runtime_core.js"), "utf8");
  for (const module of [
    "harness_memory",
    "harness_receipt",
    "harness_skills",
    "harness_extensions",
    "verify",
    "sources",
  ])
    assert.ok(!core.includes(`"./${module}.js"`), `the core imports ./${module}.js`);
});

test("forge's adapters are the complete set the core accepts", () => {
  assert.deepEqual(Object.keys(FORGE_HARNESS_ADAPTERS).sort(), [
    "extensions",
    "memory",
    "receipt",
    "skills",
    "slices",
  ]);
  assert.equal(FORGE_HARNESS_ADAPTERS.receipt, harnessReceipt);
  assert.ok(Object.isFrozen(FORGE_HARNESS_ADAPTERS));
});

test("without a receipt adapter the core runs, but file assertions cannot pass the run", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "forge-harness-core-"));
  const root = join(folder, "project");
  mkdirSync(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const saved = {};
  const env = {
    FORGE_HOME: join(folder, "private"),
    FORGE_NO_HINT: "1",
    FORGE_NO_CATALOG_FETCH: "1",
    FORGE_EVIDENCE_WEB: "0",
  };
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  let calls = 0;
  const srv = createServer(async (req, res) => {
    for await (const _ of req);
    calls++;
    const message =
      calls === 1
        ? {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "write-1",
                type: "function",
                function: {
                  name: "write_file",
                  arguments: JSON.stringify({
                    path: "ticket.txt",
                    content: "closed\n",
                    expectedSha256: null,
                  }),
                },
              },
            ],
          }
        : { role: "assistant", content: "Updated ticket.txt." };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 15, total_tokens: 115 },
      }),
    );
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(folder, { recursive: true, force: true });
  });
  initHarness(root);
  const route = {
    id: "local",
    baseUrl: `http://127.0.0.1:${srv.address().port}/v1`,
    model: "harness-core",
    inputUsdPerMillion: 0,
    outputUsdPerMillion: 0,
    maxOutputTokens: 512,
  };
  writeFileSync(join(root, "harness/routing.yaml"), JSON.stringify({ routes: [route] }));
  saved.FORGE_HARNESS_TRUSTED_ROUTES = process.env.FORGE_HARNESS_TRUSTED_ROUTES;
  process.env.FORGE_HARNESS_TRUSTED_ROUTES = harnessRouteFingerprint(route);
  trustHarness(root);
  const task = "Close the sample ticket",
    criterion = "ticket.txt contains closed and a newline";
  const verifier = (runId) => ({
    mode: "assertions",
    task,
    runId,
    acceptance: [criterion],
    assertions: [{ criterion: 0, path: "ticket.txt", textEquals: "closed\n" }],
  });
  const request = (id) => ({ task, id, acceptance: [criterion] });

  const bare = await runHarnessCore(root, request("core-bare"), {
    verifier: verifier("core-bare"),
  });
  assert.equal(readFileSync(join(root, "ticket.txt"), "utf8"), "closed\n", "the run ran");
  assert.notEqual(bare.status, "done");
  assert.equal(bare.evidence?.ok, false);
  assert.match(String(bare.evidence?.output), /No suite planner/);
  assert.ok(!bare.events.some((e) => e.type === "memory.recorded"), "no memory adapter");

  calls = 0;
  rmSync(join(root, "ticket.txt"));
  const gated = await runHarnessCore(
    root,
    request("core-gated"),
    { verifier: verifier("core-gated") },
    { receipt: harnessReceipt },
  );
  assert.equal(gated.status, "done", gated.reason);
  assert.equal(gated.evidence.ok, true);
  assert.equal(gated.evidence.scope, "file-assertions");
});

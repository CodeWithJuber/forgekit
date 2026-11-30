import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { observeWebMCP } from "../src/ui_webmcp.js";
import { runJourney } from "../src/uijourney.js";
import { launchChromium, resolvePlaywright } from "../src/uivisual.js";
import { serveFixture } from "./_ui_server.js";

const demo = fileURLToPath(new URL("../examples/webmcp/index.html", import.meta.url));
const specPath = join(dirname(demo), "journey.json");
const spec = JSON.parse(readFileSync(specPath, "utf8"));
const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
/** @typedef {import("../src/ui_webmcp.js").PreviewDocument} PreviewDocument */

test("real Chromium on loopback exercises discovery and the keyboard fallback", async (t) => {
  const pw = await resolvePlaywright();
  if (!pw) return t.skip("Optional Playwright runtime unavailable");
  const root = mkdtempSync(join(tmpdir(), "forge-webmcp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = await serveFixture(t, demo);

  for (const preview of [false, true]) {
    await t.test(preview ? "experimental feature enabled" : "browser defaults", async (t) => {
      const browser = await launchChromium(pw, root, { webmcpPreview: preview });
      t.after(() => browser.close());
      const page = await browser.newPage();
      await page.goto(target);
      const capabilities = await page.evaluate(() => {
        const context = /** @type {PreviewDocument} */ (document).modelContext;
        return {
          discover: typeof context?.getTools === "function",
          signal: typeof context?.waitForToolsUntil === "function",
        };
      });
      t.diagnostic(
        `Chrome ${browser.version()}, getTools=${capabilities.discover}, waitForToolsUntil=${capabilities.signal}`,
      );

      // Exercise the public CLI against the same fixture. The browser creates
      // every registry entry itself. No modelContext shim is installed.
      const args = [cli, "uicheck", "journey", target, "--spec", specPath, "--json"];
      if (preview) args.push("--webmcp-preview");
      const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: root });
      const report = JSON.parse(stdout);
      assert.equal(report.status, "pass", report.detail);
      assert.deepEqual(
        report.steps.map((s) => s.matched),
        [true, true, true],
      );
      assert.equal("webmcp" in report.steps[1], false);
      for (const i of [0, 2]) {
        const observation = report.steps[i].webmcp;
        assert.equal(observation.status, capabilities.discover ? "observed" : "unsupported");
        assert.deepEqual(
          observation.observed,
          capabilities.discover ? spec.steps[i].observeTools : [],
        );
        if (capabilities.discover)
          assert.equal(observation.hasReadinessSignal, capabilities.signal);
      }
      for (const step of report.steps) {
        const image = readFileSync(join(dirname(report.receipt), step.screenshot));
        assert.equal(createHash("sha256").update(image).digest("hex"), step.sha256);
      }
      assert.doesNotMatch(readFileSync(report.receipt, "utf8"), /WEBMCP_DEMO_CANARY/);

      if (!preview) {
        const baseline = await runJourney(
          target,
          {
            steps: spec.steps.map(({ observeTools, ...step }) => step),
          },
          { root },
        );
        assert.equal(baseline.status, "pass", baseline.detail);
        assert.ok(baseline.steps.every((s) => s.matched && !("webmcp" in s)));
      }
      if (!preview) return;
      await t.test(
        "native registry removes stale routes and finishes a batch with a rejected sibling",
        async (t) => {
          if (!capabilities.discover) return t.skip("Browser has no native getTools");
          await page.getByRole("link", { name: "Pending registration" }).click();
          await page.getByRole("heading", { name: "Pending registration" }).waitFor();
          await page.getByRole("link", { name: "Order details" }).click();
          await page.getByText("2 registered, 1 rejected", { exact: true }).waitFor();
          const fixture = await page.evaluate(async () => {
            const context = /** @type {PreviewDocument} */ (document).modelContext;
            const tools = await context.getTools();
            return {
              names: tools.map((tool) => tool.name).sort(),
              canaryPresent: tools.some((tool) => tool.description.includes("WEBMCP_DEMO_CANARY")),
            };
          });
          assert.deepEqual(fixture, {
            names: ["order_status", "order_summary"],
            canaryPresent: true,
          });
          const evidence = await observeWebMCP(page, fixture.names, 1000);
          assert.equal(evidence.status, "observed");
          assert.doesNotMatch(JSON.stringify(evidence), /WEBMCP_DEMO_CANARY/);
          assert.equal(await page.locator("#calls").textContent(), "0");
        },
      );
      await t.test(
        "a missing registration times out and a wrong accessible name still fails",
        async (t) => {
          if (!capabilities.discover) return t.skip("Browser has no native getTools");
          const step = {
            role: "heading",
            name: "Pending registration",
            expect: "visible",
            observeTools: ["pending_summary", "pending_lookup"],
          };
          const report = await runJourney(
            `${target}#pending`,
            { timeoutMs: 1000, steps: [step] },
            { root, webmcpPreview: true },
          );
          assert.equal(report.status, "pass", report.detail);
          assert.equal(report.steps[0].webmcp.status, "timeout");
          // A browser may itself hold getTools until its UA timeout. In that
          // case ForgeKit's shorter host deadline precedes the first snapshot.
          assert.ok(report.steps[0].webmcp.observed.every((n) => n === "pending_summary"));
          const wrong = await runJourney(
            target,
            { timeoutMs: 500, steps: [{ ...spec.steps[0], name: "Missing heading" }] },
            { root, webmcpPreview: true },
          );
          assert.equal(wrong.status, "fail", wrong.detail);
          assert.equal(wrong.steps[0].matched, false);
          assert.equal(wrong.steps[0].webmcp.status, "observed");
        },
      );
      await t.test("document permissions policy is respected", async () => {
        const denied = await serveFixture(t, demo, { "Permissions-Policy": "tools=()" });
        const report = await runJourney(
          denied,
          { steps: [spec.steps[0]] },
          { root, webmcpPreview: true },
        );
        assert.equal(report.status, "pass", report.detail);
        assert.ok(["denied", "unsupported"].includes(report.steps[0].webmcp.status));
        assert.deepEqual(report.steps[0].webmcp.observed, []);
      });
    });
  }
});

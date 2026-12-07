// uicheck scroll: scroll checkpoints for scroll-driven pages. The analysis runs on
// recorded frames; the browser flow runs against a fake Playwright, so no browser is needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { analyze, parseList, scrollCheck } from "../src/uiscroll.js";
import { cliArgv } from "./_cli.js";

const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = join(here, "..", "global", "tools", "scroll-story", "references", "example.html");
const frame = (rows, overflow = 0) => ({ rows, overflow, range: 1000 });

test("checkpoint and width lists", () => {
  assert.deepEqual(parseList("50,0,25,25", { min: 0, max: 100, name: "--at" }), [0, 25, 50]);
  assert.throws(
    () => parseList("0,120", { min: 0, max: 100, name: "--at" }),
    /--at is a comma list of whole numbers from 0 to 100/,
  );
  assert.throws(() => parseList("wide", { min: 240, max: 3840, name: "--widths" }), /--widths/);
});

test("analysis: still animations, sideways overflow on a phone, motion under reduced motion", () => {
  const moving = { 0: frame([{ key: "#a", sig: "1" }]), 50: frame([{ key: "#a", sig: "2" }]) };
  assert.deepEqual(analyze({ 1280: moving }), []);
  const still = analyze({
    1280: { 0: frame([{ key: "#b", sig: "x" }]), 50: frame([{ key: "#b", sig: "x" }]) },
  });
  assert.deepEqual(
    still.map((f) => [f.rule, f.level]),
    [["static-animation", "warn"]],
  );
  assert.match(still[0].message, /#b/);
  const wide = analyze({
    390: { 0: frame([], 0), 50: frame([], 120) },
    1280: { 0: frame([], 40) },
  });
  assert.deepEqual(
    wide.map((f) => [f.width, f.rule, f.level]),
    [
      [390, "horizontal-overflow", "error"],
      [1280, "horizontal-overflow", "warn"],
    ],
  );
  const rm = analyze(
    { 390: moving },
    { 390: [frame([{ key: "#a", sig: "1" }]), frame([{ key: "#a", sig: "9" }])] },
  );
  assert.deepEqual(
    rm.map((f) => f.rule),
    ["reduced-motion"],
  );
});

/** A fake Playwright: one animated element whose transform follows the scroll unless motion is reduced. */
function fakePw({ overflowAt390 = 0 } = {}) {
  return {
    chromium: {
      launch: async () => ({
        newPage: async ({ viewport }) => {
          let pct = 0;
          let reduced = false;
          return {
            emulateMedia: async ({ reducedMotion }) => {
              reduced = reducedMotion === "reduce";
            },
            goto: async () => {},
            evaluate: async (fn, arg) => {
              if (arg !== undefined) pct = arg;
              if (String(fn).includes("querySelectorAll"))
                return frame(
                  [{ key: "#hero", sig: reduced ? "none" : `translateY(${pct}px)` }],
                  viewport.width < 768 ? overflowAt390 : 0,
                );
            },
            waitForTimeout: async () => {},
            screenshot: async ({ path }) => writeFileSync(path, "png"),
            close: async () => {},
          };
        },
        close: async () => {},
      }),
    },
  };
}

test("scrollCheck: screenshots every checkpoint at every width and reports the findings", async () => {
  const root = mkdtempSync(join(tmpdir(), "uiscroll-"));
  writeFileSync(join(root, "page.html"), "<!doctype html><p>hi</p>");
  const r = await scrollCheck("page.html", { root, pw: fakePw() });
  assert.equal(r.skipped, false);
  assert.equal(r.screenshots.length, 10);
  assert.deepEqual(
    readdirSync(join(root, BRAND.dir, "uicheck", "scroll"))
      .sort()
      .slice(0, 2),
    ["1280w-0.png", "1280w-100.png"],
  );
  assert.deepEqual(r.findings, []);
  const bad = await scrollCheck("page.html", {
    root,
    pw: fakePw({ overflowAt390: 60 }),
    at: [0, 100],
  });
  assert.deepEqual(
    bad.findings.map((f) => [f.width, f.rule]),
    [[390, "horizontal-overflow"]],
  );
  await assert.rejects(
    scrollCheck("https://example.com", { root, pw: fakePw() }),
    /refusing non-local URL/,
  );
});

test("uicheck scroll through the command line: skipped without a browser, usage errors exit 1", () => {
  const cli = (...args) =>
    spawnSync(process.execPath, [...cliArgv("uicheck"), "scroll", ...args], { encoding: "utf8" });
  assert.ok(existsSync(EXAMPLE), "the skill ships its example page");
  const skipped = cli(EXAMPLE, "--json");
  assert.equal(skipped.status, 0, skipped.stderr);
  const body = JSON.parse(skipped.stdout);
  assert.ok(body.skipped === true || Array.isArray(body.findings));
  assert.equal(cli().status, 1);
  assert.match(cli(EXAMPLE, "--at", "0,150").stderr, /--at is a comma list/);
  assert.match(cli("https://example.com").stderr, /refusing non-local URL/);
});

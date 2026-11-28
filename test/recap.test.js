// forge recap over fixture Claude Code transcripts: month and project filters, prompt and tool
// counts, active hours, one count per message id, advisor iterations priced at their model.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  activeMs,
  monthRange,
  priceModels,
  recap,
  recapHtml,
  renderRecap,
  transcriptMonth,
} from "../src/recap.js";
import { claudeProjectsDir, projectSlug } from "../src/transcripts.js";

const at = (iso) => ({ timestamp: iso, sessionId: "s1" });
const assistant = (iso, id, content, usage, model = "claude-opus-5-5") => ({
  ...at(iso),
  type: "assistant",
  message: { id, model, role: "assistant", content, ...(usage ? { usage } : {}) },
});
const user = (iso, content, extra = {}) => ({
  ...at(iso),
  type: "user",
  message: { role: "user", content },
  ...extra,
});

function fixture() {
  const cfg = mkdtempSync(join(tmpdir(), "forge-recap-"));
  const dir = join(cfg, "projects");
  mkdirSync(dir);
  const project = projectSlug("/work/app");
  mkdirSync(join(dir, project));
  mkdirSync(join(dir, "-other"));
  const usage = { input_tokens: 1000000, output_tokens: 100000 };
  const lines = [
    user("2026-11-03T10:00:00Z", "add a retry"),
    // One API response on two lines (one per content block): counted once.
    assistant("2026-11-03T10:01:00Z", "m1", [{ type: "tool_use", name: "Bash" }], usage),
    assistant("2026-11-03T10:02:00Z", "m1", [{ type: "tool_use", name: "REPL" }], usage),
    user("2026-11-03T10:03:00Z", [{ type: "tool_result", content: "ok" }]),
    user("2026-11-03T10:04:00Z", "meta", { isMeta: true }),
    // Two hours later: a new burst, the idle gap is not counted.
    user("2026-11-03T12:04:00Z", [{ type: "text", text: "now the tests" }]),
    assistant("2026-11-03T12:10:00Z", "m2", [{ type: "tool_use", name: "Bash" }], {
      input_tokens: 0,
      output_tokens: 0,
      iterations: [
        {
          type: "advisor_message",
          model: "claude-fable-5-2",
          input_tokens: 1000000,
          output_tokens: 0,
        },
      ],
    }),
    // Another month: ignored.
    user("2026-10-30T09:00:00Z", "old work"),
  ];
  writeFileSync(
    join(dir, project, "s1.jsonl"),
    `${lines.map((l) => JSON.stringify(l)).join("\n")}\n{broken`,
  );
  writeFileSync(
    join(dir, "-other", "s9.jsonl"),
    `${JSON.stringify(user("2026-11-05T10:00:00Z", "elsewhere"))}\n`,
  );
  return { cfg, dir, project };
}

test("transcriptMonth counts sessions, prompts, tools and active time for one project", () => {
  const { dir, project } = fixture();
  const t = transcriptMonth({ month: "2026-11", project, dir });
  assert.equal(t.sessions, 1);
  assert.equal(t.activeDays, 1);
  assert.equal(t.prompts, 2, "typed prompts only: no tool results, no meta lines");
  assert.deepEqual(t.tools, [
    { name: "Bash", calls: 2 },
    { name: "REPL", calls: 1 },
  ]);
  assert.equal(t.activeHours, 0.2, "4 minutes + 6 minutes; the two-hour gap is idle");
  assert.equal(t.tokens.get("claude-opus-5-5").inTokens, 1000000, "one message id, counted once");
  assert.equal(t.tokens.get("claude-fable-5-2").inTokens, 1000000, "the advisor's own tokens");
  const all = transcriptMonth({ month: "2026-11", dir });
  assert.equal(all.prompts, 3, "every project when none is named");
});

test("priceModels prices each model at its own rate and lists the unpriced", () => {
  const tokens = new Map([
    [
      "claude-opus-5-5",
      {
        inTokens: 1000000,
        outTokens: 100000,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        cacheReadTokens: 0,
      },
    ],
    [
      "claude-fable-5-2",
      {
        inTokens: 1000000,
        outTokens: 0,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        cacheReadTokens: 0,
      },
    ],
    [
      "mystery-model",
      {
        inTokens: 5,
        outTokens: 5,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        cacheReadTokens: 0,
      },
    ],
  ]);
  const p = priceModels(tokens, { root: mkdtempSync(join(tmpdir(), "forge-price-")) });
  assert.equal(p.total, 14, "opus 4 + 2 (out) and fable 8, from the shipped snapshot");
  assert.deepEqual(p.unpriced, ["mystery-model"]);
});

test("recap joins transcripts with the repo's own record and renders text and HTML", async () => {
  const { dir } = fixture();
  const root = mkdtempSync(join(tmpdir(), "forge-recap-repo-"));
  const r = await recap(root, { month: "2026-11", allProjects: true, dir });
  assert.equal(r.scope, "all projects");
  assert.equal(r.toolCalls, 3);
  assert.equal(r.repo.commits, null, "not a git repo");
  assert.match(renderRecap(r), /Recap 2026-11/);
  const html = recapHtml(r);
  assert.match(html, /^<!doctype html>/);
  assert.doesNotMatch(html, /<script/i, "a static page");
});

test("months are validated and the helpers are pure", () => {
  assert.throws(() => monthRange("2026-13"), /YYYY-MM/);
  assert.equal(monthRange("2026-12").end, Date.UTC(2027, 0, 1));
  assert.equal(activeMs([0, 60_000, 60_000 + 31 * 60_000]), 60_000);
  assert.equal(projectSlug("/workspace/My_App.v2"), "-workspace-My-App-v2");
  assert.equal(claudeProjectsDir({ CLAUDE_CONFIG_DIR: "/cfg" }), join("/cfg", "projects"));
});

test("forge recap through the CLI reads CLAUDE_CONFIG_DIR and writes the HTML page", () => {
  const { cfg } = fixture();
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), "forge-recap-cwd-"));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: cfg };
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "recap", ...args], { encoding: "utf8", env, cwd });
  const r = run("--month", "2026-11", "--all-projects", "--json");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.month, "2026-11");
  assert.equal(out.prompts, 3);
  assert.equal(JSON.parse(run("--month", "2026-11", "--json").stdout).prompts, 0, "this repo only");
  const html = run("--month", "2026-11", "--html");
  assert.equal(html.status, 0, html.stderr);
  assert.match(readFileSync(join(cwd, ".forge", "recap-2026-11.html"), "utf8"), /Recap 2026-11/);
  assert.equal(run("--month", "nope").status, 1);
});

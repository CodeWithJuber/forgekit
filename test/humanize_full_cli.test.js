// The humanize command through forgekit's full CLI, with the model client and the embedding
// backend that program supplies: score, calibrate, check, taboo, the refusals, and rewrite against
// a fake model API. Also the writing-voice skill's taboo list. Kept out of test/humanize.test.js,
// which packages built from this repository copy and which needs only src/humanize.js.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BRAND } from "../src/brand.js";
import { DECORATION } from "../src/humanize_lexicon.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

// The scheduling-tool example from the humanizer method, with a restating closer added.
const DRAFT =
  "I'm thrilled to announce our new scheduling tool isn't just a calendar, it's a game-changer: fast, simple, and powerful. Forty of us tried it for a month. Double bookings dropped from nine to one. In short, the tool is really fast and simple. Booking a room now takes two clicks.";
const FACTS =
  "40 staff piloted the scheduling tool for a month.\nDouble bookings fell from 9 to 1.\nBooking a room takes two clicks.";

// A plain author: short sentences, contractions, "I", few commas.
const PLAIN = [
  "I write short notes. I keep them plain. We ship on Fridays and I check the logs first. It works. Most days I don't add much more than that. I'd rather fix it than explain it.",
  "Booking was a mess last year. I fixed it with a small script. It ran for months. Nobody noticed, which was the point. I'm still a bit proud of it. It's the boring fixes that last.",
];

// A rewrite of the scheduling-tool draft that keeps every fact, carries no taboo phrase, has a
// varied rhythm with every sentence 8–25 words, and keeps most of the draft's words.
const GOOD =
  "The new scheduling tool is ready, and it replaces the calendar we use for rooms. Forty of us tried it for a month. Double bookings dropped from nine to one over that month, so rooms were free when people arrived. Booking a room now takes just two clicks.";

test("every built-in taboo word is listed in references/taboo-phrases.md", () => {
  const ref = readFileSync(
    fileURLToPath(
      new URL("../global/tools/writing-voice/references/taboo-phrases.md", import.meta.url),
    ),
    "utf8",
  ).toLowerCase();
  for (const [kind, cat] of Object.entries(DECORATION))
    for (const w of "words" in cat ? cat.words : [])
      assert.match(
        ref,
        new RegExp(`(^|[^a-z-])${w.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}([^a-z-]|$)`),
        `${kind}: ${w}`,
      );
});

// ── CLI ─────────────────────────────────────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), "forge-humanize-cli-"));
writeFileSync(join(dir, "draft.md"), DRAFT);
writeFileSync(join(dir, "facts.md"), FACTS);
writeFileSync(join(dir, "a1.md"), PLAIN[0]);
writeFileSync(join(dir, "a2.md"), PLAIN[1]);

const KEY_VAR = (vendor) => [vendor, "API", "KEY"].join("_");
const cleanEnv = () => {
  const env = { ...process.env, HOME: dir, FORGE_EMBED: "" };
  for (const k of Object.keys(env))
    if (/^(ANTHROPIC_|LITELLM_|OPENAI_|GEMINI_|GOOGLE_|FORGE_MODEL)/.test(k)) delete env[k];
  return env;
};
const cli = (args, env = cleanEnv()) =>
  spawnSync(process.execPath, [CLI, "humanize", ...args], { cwd: dir, encoding: "utf8", env });

test("forge humanize score --json and calibrate", () => {
  const r = cli(["score", "draft.md", "--facts", "facts.md", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.B, 0.8);
  assert.equal(out.idle[0].sentence, 4);
  assert.equal(out.claims.find((c) => c.text === "thrilled").backed, false);
  const cal = cli(["calibrate", "--author", "a1.md", "a2.md"]);
  assert.equal(cal.status, 0, cal.stderr);
  assert.match(cal.stdout, /voice-profile\.json/);
  const withProfile = JSON.parse(cli(["score", "draft.md", "--json"]).stdout);
  assert.equal(withProfile.voiceSource, `${BRAND.dir}/voice-profile.json`);
  assert.ok(withProfile.V > 0);
});

test("forge humanize refuses what it cannot do", () => {
  const audit = cli(["audit", "draft.md"]);
  assert.equal(audit.status, 1);
  assert.match(audit.stderr, /needs --facts/);
  const noModel = cli(["rewrite", "draft.md", "--facts", "facts.md"]);
  assert.equal(noModel.status, 1);
  assert.match(noModel.stderr, /needs a language model/);
  const flag = cli(["score", "draft.md", "--nope"]);
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /unknown flag --nope/);
  assert.equal(cli(["score", "missing.md"]).status, 1);
});

test("forge humanize check exits 1 on a failing gate and 0 on a passing one", () => {
  writeFileSync(join(dir, "good.md"), GOOD);
  writeFileSync(join(dir, "hype.md"), GOOD.replace("is ready", "is a game-changer"));
  const pass = cli(["check", "draft.md", "good.md", "--facts", "facts.md"]);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /PASS/);
  const failed = cli(["check", "draft.md", "hype.md", "--facts", "facts.md", "--json"]);
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).checks.find((c) => c.id === "banned").pass, false);
  assert.equal(cli(["check", "draft.md", "good.md", "--preset", "nope"]).status, 1);
});

test("forge humanize taboo add and list", () => {
  const add = cli(["taboo", "add", "circle back", "--category", "template"]);
  assert.equal(add.status, 0, add.stderr);
  const list = JSON.parse(cli(["taboo", "list", "--json"]).stdout);
  assert.deepEqual(list.phrases, [{ phrase: "circle back", category: "template" }]);
});

// The runner blocks this process with spawnSync while it waits, so the fake API runs in its own.
const SERVER = join(dir, "server.mjs");
writeFileSync(
  SERVER,
  `import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
const [log] = process.argv.slice(2);
const edits = JSON.stringify([
  { op: "replace", sentence: 1, text: "The new scheduling tool is ready.", why: "drop the hype" },
  { op: "delete", sentence: 4, why: "repeats sentence 1" },
]);
let n = 0;
createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    appendFileSync(log, body + "\\n");
    res.setHeader("content-type", "application/json");
    const text = n++ === 0 ? edits : "[]";
    res.end(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }));
  });
}).listen(0, "127.0.0.1", function () { process.stdout.write(String(this.address().port) + "\\n"); });
`,
);
const servers = [];
after(() => {
  for (const s of servers) s.kill();
});

test("forge humanize rewrite runs the loop against a model and writes --out", async () => {
  const log = join(dir, "requests.jsonl");
  writeFileSync(log, "");
  const child = spawn(process.execPath, [SERVER, log], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(child);
  const port = await new Promise((resolve) =>
    child.stdout.once("data", (d) => resolve(String(d).trim())),
  );
  const env = {
    ...cleanEnv(),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    [KEY_VAR("ANTHROPIC")]: ["test", "key", "not", "real"].join("-"),
    ANTHROPIC_MODEL: "claude-haiku-5-5",
  };
  const r = cli(["rewrite", "draft.md", "--facts", "facts.md", "--out", "new.md", "--json"], env);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.accepted.length, 2);
  assert.equal(out.after.B, 1);
  assert.equal(
    readFileSync(join(dir, "new.md"), "utf8").trim(),
    "The new scheduling tool is ready. Forty of us tried it for a month. Double bookings dropped from nine to one. Booking a room now takes two clicks.",
  );
  const sent = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(sent.length, 2, "one call per pass until a pass proposes nothing");
  assert.match(JSON.stringify(sent[0]), /FACTS/);
});

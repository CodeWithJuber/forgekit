// The advisor tool on forgekit's own direct Messages API calls, against a fake API server in
// its own process (the runner blocks this one with spawnSync while it waits).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ADVISOR_BETA, buildHttpRunner, callWithAdvisor } from "../src/llm.js";

// Assembled at runtime, like test/_fixtures.js, so no key-shaped literal sits in the source.
const KEY_VAR = (vendor) => [vendor, "API", "KEY"].join("_");
const FAKE_KEY = ["test", "key", "not", "real"].join("-");

const dir = mkdtempSync(join(tmpdir(), "forge-llm-advisor-"));
const LOG = join(dir, "requests.jsonl");
const SERVER = join(dir, "server.mjs");
// Mode "advise": a pause_turn first, then the advisor's result and the rest of the answer.
// Mode "refuse": 400 to any request that carries tools, a plain answer otherwise.
writeFileSync(
  SERVER,
  `import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
const [log, mode] = process.argv.slice(2);
let n = 0;
createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const parsed = JSON.parse(body);
    appendFileSync(log, JSON.stringify({ headers: req.headers, body: parsed }) + "\\n");
    res.setHeader("content-type", "application/json");
    if (mode === "refuse" && parsed.tools) { res.statusCode = 400; return res.end("{}"); }
    if (mode === "refuse") return res.end(JSON.stringify({ content: [{ type: "text", text: "plain" }], stop_reason: "end_turn" }));
    n++;
    if (n === 1)
      return res.end(JSON.stringify({ stop_reason: "pause_turn", content: [
        { type: "text", text: "part one, " },
        { type: "server_tool_use", id: "srvtoolu_1", name: "advisor", input: {} } ] }));
    res.end(JSON.stringify({ stop_reason: "end_turn", content: [
      { type: "advisor_tool_result", tool_use_id: "srvtoolu_1", content: { type: "advisor_redacted_result", encrypted_content: "x" } },
      { type: "text", text: "part two" } ] }));
  });
}).listen(0, "127.0.0.1", function () { process.stdout.write(String(this.address().port) + "\\n"); });
`,
);

const servers = [];
after(() => {
  for (const s of servers) s.kill();
});

async function startServer(mode) {
  const log = `${LOG}.${mode}`;
  writeFileSync(log, "");
  const child = spawn(process.execPath, [SERVER, log, mode], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  servers.push(child);
  const port = await new Promise((resolve) =>
    child.stdout.once("data", (d) => resolve(String(d).trim())),
  );
  return { url: `http://127.0.0.1:${port}`, log };
}

const requests = (log) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

function withProvider(url, fn) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env))
    if (/^(ANTHROPIC_|LITELLM_|OPENAI_|GEMINI_|GOOGLE_|FORGE_MODEL)/.test(k)) delete process.env[k];
  process.env.ANTHROPIC_BASE_URL = url;
  process.env[KEY_VAR("ANTHROPIC")] = FAKE_KEY;
  try {
    return fn();
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test("an advisor call sends the beta header and tool, resumes a pause_turn, and joins the text", async () => {
  const { url, log } = await startServer("advise");
  const r = withProvider(url, () =>
    callWithAdvisor("plan the fix", { model: "claude-haiku-5-5", advisor: "claude-fable-5-2" }),
  );
  assert.equal(r.text, "part one, part two");
  assert.equal(r.advisorCalls, 1);
  assert.equal(r.fellBack, false);
  const [first, second] = requests(log);
  assert.equal(first.headers["anthropic-beta"], ADVISOR_BETA);
  assert.deepEqual(first.body.tools, [
    { type: "advisor_20260301", name: "advisor", model: "claude-fable-5-2", max_uses: 2 },
  ]);
  assert.equal(first.body.model, "claude-haiku-5-5");
  // The resumed turn sends the paused assistant content back, with the tool still defined.
  assert.equal(second.body.messages.length, 2);
  assert.equal(second.body.messages[1].role, "assistant");
  assert.equal(second.body.tools[0].name, "advisor");
});

test("a pair the API refuses falls back to a plain call", async () => {
  const { url, log } = await startServer("refuse");
  const r = withProvider(url, () =>
    callWithAdvisor("q", { model: "claude-opus-5-5", advisor: "claude-sonnet-5-5" }),
  );
  assert.equal(r.text, "plain");
  assert.equal(r.fellBack, true);
  const sent = requests(log);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.tools, undefined, "the retry carries no advisor tool");
  // The runner contract stays (prompt) => string.
  const text = withProvider(url, () =>
    buildHttpRunner({ model: "claude-opus-5-5", advisor: "claude-sonnet-5-5" })("q"),
  );
  assert.equal(text, "plain");
});

test("the advisor needs an Anthropic-format provider", () => {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env))
    if (/^(ANTHROPIC_|LITELLM_|OPENAI_|GEMINI_|GOOGLE_)/.test(k)) delete process.env[k];
  process.env[KEY_VAR("OPENAI")] = FAKE_KEY;
  try {
    assert.throws(() => callWithAdvisor("q", { advisor: "opus" }), /Anthropic Messages API/);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test("forge advisor test makes one live call with the configured pair", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const { url } = await startServer("advise");
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  const repo = mkdtempSync(join(tmpdir(), "forge-advisor-live-"));
  const env = {
    ...process.env,
    HOME: repo,
    FORGE_SETTINGS_PATH: join(repo, "user-settings.json"),
    ANTHROPIC_BASE_URL: url,
    [KEY_VAR("ANTHROPIC")]: FAKE_KEY,
    ANTHROPIC_MODEL: "claude-haiku-5-5",
  };
  const run = (...args) =>
    spawnSync(process.execPath, [cli, "advisor", ...args], { cwd: repo, encoding: "utf8", env });
  const none = run("test");
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no advisor is configured/);
  const set = run("set", "fable");
  assert.equal(set.status, 0, set.stderr);
  assert.match(set.stdout, /\/model fable/, "the usage-credits consent note is shown");
  const r = run("test", "--json");
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verdict, "ok");
  assert.equal(out.advisor, "claude-fable-5-2", "the fable alias resolves to a concrete id");
  assert.equal(out.main, "claude-haiku-5-5");
});

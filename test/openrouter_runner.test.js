// OpenRouter end to end: with only an OpenRouter key and the model vote on, `route` must send
// its vote to OpenRouter's chat/completions endpoint (spec one-provider-for-the-text-runner,
// FR-005, FR-009, FR-010). The "OpenRouter" here is a node:http stub on 127.0.0.1, reached through
// the base-URL override `.forge/providers.json` already supports. Nothing leaves this machine:
// the suite's setup turns catalog fetches off (FORGE_NO_CATALOG_FETCH=1) and scrubs every
// provider variable, so the only key the CLI sees is the dummy one set below.
//
// The CLI runs with an ASYNC spawn: the runner inside it blocks on spawnSync, but this process
// stays free to answer from the in-process stub.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
// Assembled at runtime, like test/_fixtures.js, so no key-shaped literal sits in the source.
const KEY_VAR = ["OPENROUTER", "API", "KEY"].join("_");
const DUMMY = ["dummy", "openrouter", "marker"].join("-");
const TASK = "fix a typo in the README";

/** @type {{method?: string, url?: string, auth?: string, body: any}[]} */
const requests = [];
let mode = "vote";
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => {
    raw += d;
  });
  req.on("end", () => {
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = { unparsed: raw.slice(0, 200) };
    }
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    res.setHeader("content-type", "application/json");
    if (mode === "fail") {
      res.statusCode = 500;
      return res.end("{}");
    }
    if (req.method !== "POST" || req.url !== "/api/v1/chat/completions") {
      res.statusCode = 404;
      return res.end("{}");
    }
    const content = JSON.stringify({ band: "premium", reason: "stub vote" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }));
  });
});

let base = "";
before(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  base = `http://127.0.0.1:${port}/api/v1`;
});
after(() => server.close());

/** A project whose `.forge/providers.json` selects OpenRouter at the local stub. */
function openRouterProject() {
  const root = mkdtempSync(join(tmpdir(), "forge-openrouter-"));
  mkdirSync(join(root, ".forge"), { recursive: true });
  writeFileSync(
    join(root, ".forge", "providers.json"),
    JSON.stringify({ active: "openrouter", providers: { openrouter: { baseUrl: base } } }),
  );
  return root;
}

/**
 * Run the CLI in `cwd` with the model vote on.
 * @param {string[]} args
 * @param {{cwd: string, env?: Record<string, string>}} opts
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
function forge(args, { cwd, env = {} }) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        cwd,
        env: { ...process.env, FORGE_LLM: "1", FORGE_LLM_HTTP: "1", NO_COLOR: "1", ...env },
        timeout: 60000,
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

test("route: an OpenRouter-only setup sends the vote to OpenRouter and uses it", async () => {
  mode = "vote";
  requests.length = 0;
  const r = await forge(["route", TASK, "--json"], {
    cwd: openRouterProject(),
    env: { [KEY_VAR]: DUMMY },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(requests.length, 1, "exactly one model call, and nothing else reached the stub");
  const [call] = requests;
  assert.equal(call.method, "POST");
  assert.equal(call.url, "/api/v1/chat/completions");
  assert.equal(call.auth, `Bearer ${DUMMY}`);
  assert.match(
    String(call.body?.model),
    /^anthropic\//,
    "an OpenRouter id carries the vendor prefix",
  );
  assert.equal(typeof call.body?.max_tokens, "number");
  assert.match(String(call.body?.messages?.[0]?.content), /complexity/i, "the complexity vote");
  const out = JSON.parse(r.stdout);
  assert.equal(out.llm?.band, "premium", "the stub's vote reached the router");
  assert.equal(out.llm?.provider, "text");
  assert.notEqual(out.provenance.path, "deterministic");
  assert.equal(out.provenance.fallback, undefined);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(DUMMY), "the credential is never printed");
});

test("route: a failing OpenRouter call falls back and says why", async () => {
  mode = "fail";
  requests.length = 0;
  const r = await forge(["route", TASK, "--json"], {
    cwd: openRouterProject(),
    env: { [KEY_VAR]: DUMMY },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(requests.length, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.llm, null);
  assert.equal(out.provenance.path, "deterministic");
  assert.match(String(out.provenance.fallback), /http 500/);
  assert.ok(!`${r.stdout}${r.stderr}`.includes(DUMMY), "the credential is never printed");
});

test("route: with the vote on and no provider, JSON and text output both say why", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "forge-noprovider-"));
  const json = await forge(["route", TASK, "--json"], { cwd });
  assert.equal(json.code, 0, json.stderr);
  const out = JSON.parse(json.stdout);
  assert.equal(out.provenance.path, "deterministic");
  assert.match(String(out.provenance.fallback), /^no LLM provider configured/);
  const text = await forge(["route", TASK], { cwd });
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /model vote not used: no LLM provider configured/);
});

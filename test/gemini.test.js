// forge gemini: request bodies, dated estimates, consent before spending, outputs and
// transcripts, polling, and the CLI against a local server standing in for the API. Offline: no
// key is needed and nothing reaches Google.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  badFlag,
  buildRequest,
  call,
  consent,
  estimate,
  inputBlock,
  outputs,
  parseSegments,
  renderTranscript,
  toWav,
  waitFor,
} from "../src/gemini.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.js");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("request bodies: image size, voice, background video, files, the research agent", () => {
  assert.deepEqual(buildRequest("image", { prompt: "a cat", size: "2K", aspect: "16:9" }), {
    model: "gemini-nano-banana-2.1",
    input: "a cat",
    response_format: { type: "image", image_size: "2K", aspect_ratio: "16:9" },
  });
  assert.deepEqual(buildRequest("tts", { prompt: "hello" }).generation_config, {
    speech_config: [{ voice: "Kore" }],
  });
  const v = buildRequest("video", { prompt: "waves" });
  assert.equal(v.background, true);
  assert.equal(v.store, true);
  assert.deepEqual(v.response_format, { type: "video", resolution: "720p", delivery: "inline" });
  const a = buildRequest("analyze", {
    prompt: "total?",
    inputs: [{ block: { type: "document", data: "QQ==", mime_type: "application/pdf" } }],
  });
  assert.deepEqual(a.input[0], { type: "text", text: "total?" });
  assert.equal(a.input[1].type, "document");
  assert.equal(a.generation_config.max_output_tokens, 8192);
  const r = buildRequest("research", { prompt: "q" });
  assert.equal(r.agent, "deep-research-preview-04-2026");
  assert.equal(r.model, undefined);
  assert.equal(r.background, true);
  assert.throws(() => buildRequest(/** @type {any} */ ("poem"), {}), /unknown command/);
});

test("estimates: per image, dated token prices, no fixed price for research or unknown models", () => {
  assert.equal(estimate("image", {}).usd, 0.0336);
  assert.equal(estimate("image", { size: "4K" }).high, 0.113);
  assert.equal(estimate("image", { model: "other-model" }).usd, null);
  const before = estimate("analyze", { prompt: "x" }, "2026-12-31");
  const after = estimate("analyze", { prompt: "x" }, "2027-01-01");
  assert.ok(
    Math.abs(/** @type {number} */ (after.high) / /** @type {number} */ (before.high) - 2) < 1e-9,
    "Flash doubles on 2027-01-01",
  );
  const r = estimate("research", {});
  assert.equal(r.usd, null);
  assert.equal(r.high, 3);
  assert.match(r.basis, /no fixed price/);
  const v = estimate("video", { resolution: "360p" });
  assert.ok(/** @type {number} */ (v.usd) < /** @type {number} */ (estimate("video", {}).usd));
  assert.equal(estimate("video", { resolution: "4k" }).usd, null);
});

test("consent: shown without --yes; refused over --max-usd, with no price to check, or over the day's budget", () => {
  const e = { usd: 0.03, high: 0.05 };
  assert.deepEqual(consent({ estimate: e }), {
    ok: false,
    needsYes: true,
    reason: "nothing sent: add --yes to spend this",
  });
  assert.equal(consent({ estimate: e, yes: true }).ok, true);
  assert.match(consent({ estimate: e, yes: true, maxUsd: 0.04 }).reason, /above --max-usd/);
  assert.match(
    consent({ estimate: { usd: null, high: null }, yes: true, maxUsd: 5 }).reason,
    /cannot be checked/,
  );
  assert.match(
    consent({ estimate: e, yes: true, daily: 1, spent: 0.97 }).reason,
    /passes the \$1.00 daily budget/,
  );
  assert.equal(
    consent({ estimate: { usd: null, high: null }, yes: true, daily: 1, spent: 1 }).ok,
    false,
  );
  assert.equal(consent({ estimate: e, yes: true, daily: 1, spent: 0.5 }).ok, true);
});

test("outputs: text and media from model_output steps; user input ignored; a uri is listed", () => {
  const o = outputs({
    steps: [
      { type: "user_input", content: [{ type: "text", text: "the prompt" }] },
      {
        type: "model_output",
        content: [
          { type: "text", text: "Here " },
          { type: "image", mime_type: "image/png", data: PNG.toString("base64") },
          { type: "video", uri: "https://example.test/v.mp4" },
          { type: "text", text: "it is" },
        ],
      },
    ],
  });
  assert.equal(o.text, "Here it is");
  assert.deepEqual(o.media[0].data, PNG);
  assert.deepEqual(o.uris, ["https://example.test/v.mp4"]);
  assert.deepEqual(outputs({}), { text: "", media: [], uris: [] });
});

test("toWav wraps raw 16-bit PCM and leaves a WAV file alone", () => {
  const pcm = Buffer.alloc(480);
  const wav = toWav(pcm, "audio/l16;rate=24000");
  assert.equal(wav.subarray(0, 4).toString("latin1"), "RIFF");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 44 + 480);
  assert.equal(toWav(wav, "audio/wav"), wav);
  const mp3 = Buffer.from("ID3...");
  assert.equal(toWav(mp3, "audio/mpeg"), mp3);
});

test("transcripts: segments from the reply, rendered as md, srt, json and text", () => {
  const segs = parseSegments(
    'Sure:\n[{"start": 0, "end": 2.5, "speaker": "Speaker 1", "text": "Hello."}, {"start": 61.2, "end": 63, "speaker": "Speaker 2", "text": "Hi."}, {"oops": 1}]',
  );
  assert.equal(segs.length, 2);
  assert.equal(
    renderTranscript(segs, "srt"),
    "1\n00:00:00,000 --> 00:00:02,500\nSpeaker 1: Hello.\n\n2\n00:01:01,200 --> 00:01:03,000\nSpeaker 2: Hi.\n",
  );
  assert.match(
    renderTranscript(segs, "md"),
    /^- \*\*00:00:00\*\* Speaker 1: Hello\.\n- \*\*00:01:01\*\* Speaker 2: Hi\.\n$/,
  );
  assert.equal(renderTranscript(segs, "text"), "Hello.\nHi.\n");
  assert.equal(JSON.parse(renderTranscript(segs, "json"))[1].start, 61.2);
  assert.throws(() => parseSegments("no json here"), /no JSON array/);
});

test("inputBlock: PDF pages counted, text inlined, size and type checked", () => {
  const d = mkdtempSync(join(tmpdir(), "forge-gemini-in-"));
  writeFileSync(join(d, "a.pdf"), "%PDF /Type /Pages /Type /Page x /Type /Page y");
  writeFileSync(join(d, "n.md"), "# notes");
  writeFileSync(join(d, "x.bin"), "?");
  const pdf = inputBlock(join(d, "a.pdf"));
  assert.equal(pdf.pages, 2);
  assert.equal(pdf.block.type, "document");
  assert.deepEqual(inputBlock(join(d, "n.md")).block, { type: "text", text: "# notes" });
  assert.throws(() => inputBlock(join(d, "x.bin")), /unknown type/);
  writeFileSync(join(d, "big.mp3"), Buffer.alloc(15 * 1024 * 1024));
  assert.throws(() => inputBlock(join(d, "big.mp3")), /under 14 MB/);
});

test("call: the key goes in a header, never into an error; no key is refused", async () => {
  /** @type {any} */
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400 });
  };
  await assert.rejects(
    call({
      method: "POST",
      path: "/interactions",
      body: {},
      key: "k-secret",
      base: "https://x",
      fetchImpl,
    }),
    (err) => /Gemini API 400: bad model/.test(err.message) && !err.message.includes("k-secret"),
  );
  assert.equal(seen.url, "https://x/interactions");
  assert.equal(seen.init.headers["x-goog-api-key"], "k-secret");
  await assert.rejects(call({ method: "GET", path: "/x", key: "" }), /set GEMINI_API_KEY/);
});

test("waitFor polls with a growing delay until the job ends or needs the person", async () => {
  const states = ["in_progress", "in_progress", "completed"];
  const naps = [];
  const fetchImpl = async () => new Response(JSON.stringify({ id: "j", status: states.shift() }));
  const j = await waitFor("j", {
    key: "k",
    base: "https://x",
    fetchImpl,
    sleep: async (ms) => void naps.push(ms),
  });
  assert.equal(j.status, "completed");
  assert.deepEqual(naps, [5000, 7500]);
  const held = await waitFor("j", {
    key: "k",
    base: "https://x",
    fetchImpl: async () => new Response(JSON.stringify({ id: "j", status: "requires_action" })),
    sleep: async () => {},
  });
  assert.equal(held.status, "requires_action");
});

// ── The CLI against a local stand-in for the API ────────────────────────────

/** A server that records requests and answers from a queue of [status, body]. */
async function fakeApi(replies) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
    });
    req.on("end", () => {
      requests.push({
        method: req.method,
        url: req.url,
        key: req.headers["x-goog-api-key"],
        body: raw ? JSON.parse(raw) : null,
      });
      const [status, body] = replies.shift() ?? [500, { error: { message: "no reply queued" } }];
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
  return { base: `http://127.0.0.1:${addr.port}/v1beta`, requests, close: () => server.close() };
}

/** Run the CLI without blocking this process's event loop (the fake server lives here). */
function run(cwd, env, ...args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, "gemini", ...args],
      {
        cwd,
        // No ccusage on PATH and a bare HOME, so the day's measured spend is predictable.
        env: { PATH: dirname(process.execPath), HOME: cwd, NO_COLOR: "1", ...env },
        encoding: "utf8",
      },
      (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
    );
  });
}

const completedImage = (id) => [
  200,
  {
    id,
    status: "completed",
    model: "gemini-nano-banana-2.1",
    steps: [
      {
        type: "model_output",
        content: [{ type: "image", mime_type: "image/png", data: PNG.toString("base64") }],
      },
    ],
  },
];

test("cli: without --yes the estimate is shown and nothing is sent; with --yes the image is saved once", async () => {
  const api = await fakeApi([completedImage("int-1")]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  const env = { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" };
  try {
    const ask = await run(root, env, "image", "a lighthouse", "--out", "media/l.png");
    assert.equal(ask.code, 0, ask.stderr);
    assert.match(ask.stdout, /estimated \$0\.0336/);
    assert.match(ask.stdout, /nothing sent: add --yes/);
    assert.equal(api.requests.length, 0);

    const go = await run(root, env, "image", "a lighthouse", "--out", "media/l.png", "--yes");
    assert.equal(go.code, 0, go.stderr);
    assert.equal(api.requests.length, 1);
    assert.equal(api.requests[0].url, "/v1beta/interactions");
    assert.equal(api.requests[0].key, "test-key");
    assert.equal(api.requests[0].body.model, "gemini-nano-banana-2.1");
    assert.deepEqual(readFileSync(join(root, "media", "l.png")), PNG);
    const side = JSON.parse(readFileSync(join(root, "media", "l.png.json"), "utf8"));
    assert.equal(side.id, "int-1");
    assert.equal(side.estimateUsd, 0.0336);
    assert.doesNotMatch(go.stdout + go.stderr, /test-key/);

    const again = await run(root, env, "image", "a lighthouse", "--out", "media/l.png", "--yes");
    assert.equal(again.code, 1);
    assert.match(again.stderr + again.stdout, /exists; pass --force/);
    assert.equal(api.requests.length, 1, "an existing file is refused before anything is spent");

    const jobs = await run(root, env, "jobs", "--json");
    const list = JSON.parse(jobs.stdout);
    assert.equal(list[0].status, "completed");
    assert.deepEqual(list[0].files, [join("media", "l.png")]);
  } finally {
    api.close();
  }
});

test("cli: --max-usd and the daily budget refuse before sending; --dry-run needs no key", async () => {
  const api = await fakeApi([]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  const env = { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" };
  try {
    const cap = await run(root, env, "image", "x", "--yes", "--max-usd", "0.01");
    assert.equal(cap.code, 1);
    assert.match(cap.stderr + cap.stdout, /above --max-usd/);

    mkdirSync(join(root, ".forge", "gemini"), { recursive: true });
    writeFileSync(
      join(root, ".forge", "forge.config.json"),
      JSON.stringify({ budget: { daily: 0.05 } }),
    );
    writeFileSync(
      join(root, ".forge", "gemini", "jobs.jsonl"),
      `${JSON.stringify({ at: new Date().toISOString(), id: "old", kind: "image", estimateUsd: 0.04 })}\n`,
    );
    const over = await run(root, env, "image", "x", "--yes");
    assert.equal(over.code, 1);
    assert.match(over.stderr + over.stdout, /daily budget/);

    const dry = await run(
      root,
      { FORGE_GEMINI_BASE_URL: api.base },
      "tts",
      "hello there",
      "--dry-run",
      "--json",
    );
    assert.equal(dry.code, 0, dry.stderr);
    assert.equal(JSON.parse(dry.stdout).body.generation_config.speech_config[0].voice, "Kore");
    assert.equal(api.requests.length, 0);
  } finally {
    api.close();
  }
});

test("cli: a background video starts a job; result saves it; research needs --yes even with no price", async () => {
  const video = Buffer.from("fake mp4 bytes");
  const api = await fakeApi([
    [200, { id: "vid-1", status: "in_progress" }],
    [
      200,
      {
        id: "vid-1",
        status: "completed",
        steps: [
          {
            type: "model_output",
            content: [{ type: "video", mime_type: "video/mp4", data: video.toString("base64") }],
          },
        ],
      },
    ],
  ]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  const env = { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" };
  try {
    const start = await run(root, env, "video", "waves at night", "--yes", "--out", "waves.mp4");
    assert.equal(start.code, 0, start.stderr);
    assert.match(start.stdout, /started vid-1 \(in_progress\)/);
    assert.equal(api.requests[0].body.background, true);
    assert.equal(existsSync(join(root, "waves.mp4")), false);

    const done = await run(root, env, "result", "vid-1");
    assert.equal(done.code, 0, done.stderr);
    assert.equal(api.requests[1].method, "GET");
    assert.equal(api.requests[1].url, "/v1beta/interactions/vid-1");
    assert.deepEqual(
      readFileSync(join(root, "waves.mp4")),
      video,
      "the --out given at start is used",
    );

    const research = await run(root, env, "research", "a question");
    assert.equal(research.code, 0);
    assert.match(research.stdout, /up to about \$3\.00/);
    assert.match(research.stdout, /nothing sent/);
    assert.equal(api.requests.length, 2);
    assert.equal((await run(root, env, "result", "../etc")).code, 1, "a job id is checked");
  } finally {
    api.close();
  }
});

test("cli: transcribe renders the requested format and saves it", async () => {
  const reply = JSON.stringify([{ start: 0, end: 1.5, speaker: "Speaker 1", text: "Hello team." }]);
  const api = await fakeApi([
    [
      200,
      {
        id: "tr-1",
        status: "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text: reply }] }],
      },
    ],
  ]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  writeFileSync(join(root, "rec.mp3"), Buffer.alloc(32000));
  try {
    const r = await run(
      root,
      { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" },
      "transcribe",
      "rec.mp3",
      "--format",
      "srt",
      "--out",
      "rec.srt",
      "--yes",
    );
    assert.equal(r.code, 0, r.stderr);
    assert.equal(api.requests[0].body.input[1].type, "audio");
    assert.equal(
      readFileSync(join(root, "rec.srt"), "utf8"),
      "1\n00:00:00,000 --> 00:00:01,500\nSpeaker 1: Hello team.\n",
    );
  } finally {
    api.close();
  }
});

// ── Review fixes: the spend gate, output paths, and what the API sends back ─────

test("a price lookup never reads an inherited key, and a non-finite estimate is unknown", () => {
  assert.equal(estimate("video", { resolution: "constructor" }).usd, null);
  assert.equal(estimate("image", { size: "toString" }).usd, null);
  assert.equal(
    badFlag({ resolution: "constructor" }),
    "--resolution is one of 360p, 720p, 1080p, 4k",
  );
  assert.equal(badFlag({ aspect: "wide" }), "--aspect is a ratio such as 16:9");
  assert.equal(badFlag({ size: "2K", aspect: "9:16", format: "srt" }), "");
  const nan = { usd: Number.NaN, high: Number.NaN };
  assert.equal(consent({ estimate: nan, yes: true, maxUsd: 0.001 }).ok, false);
  assert.equal(consent({ estimate: nan, yes: true, daily: 1, spent: 0.99 }).ok, false);
});

test("transcribe's worst case is what the request allows, whatever the input", () => {
  const e = estimate("transcribe", { inputs: [{ mime: "text/plain", bytes: 100 }] }, "2026-12-01");
  assert.ok(/** @type {number} */ (e.high) >= (65536 * 3.75) / 1e6, `high ${e.high}`);
  assert.equal(buildRequest("transcribe", {}).generation_config.max_output_tokens, 65536);
});

test("an unpriced call under a daily budget is refused, even with --yes", () => {
  const r = consent({ estimate: { usd: null, high: null }, yes: true, daily: 5, spent: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no price on file/);
  assert.equal(consent({ estimate: { usd: null, high: null }, yes: true }).ok, true);
});

test("call: the key goes only over https or to this machine; a non-object reply is an error", async () => {
  const fetchImpl = async () => new Response("null");
  await assert.rejects(
    call({ method: "GET", path: "/x", key: "k", base: "http://example.test/v1beta", fetchImpl }),
    /only over https/,
  );
  await assert.rejects(
    call({ method: "GET", path: "/x", key: "k", base: "http://127.0.0.1:9/v1beta", fetchImpl }),
    /something other than an object/,
  );
});

test("cli: an --out outside the repository is refused before anything is sent", async () => {
  const api = await fakeApi([completedImage("int-9")]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  try {
    const r = await run(
      root,
      { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" },
      "image",
      "x",
      "--out",
      "../x.png",
      "--yes",
    );
    assert.equal(r.code, 1);
    assert.match(r.stderr + r.stdout, /outside the repository/);
    assert.equal(api.requests.length, 0);
  } finally {
    api.close();
  }
});

test("cli: an id with control characters from the API is refused, never printed", async () => {
  const esc = String.fromCharCode(27);
  const api = await fakeApi([[200, { id: `x${esc}[2J; rm -rf ~`, status: "in_progress" }]]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  try {
    const r = await run(
      root,
      { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" },
      "video",
      "x",
      "--yes",
    );
    assert.equal(r.code, 1);
    assert.match(r.stderr + r.stdout, /no usable interaction id/);
    assert.ok(!(r.stdout + r.stderr).includes(esc));
    assert.equal(existsSync(join(root, ".forge", "gemini", "jobs.jsonl")), false);
  } finally {
    api.close();
  }
});

test("cli: a transcript that is not timed segments is kept as text; a saved job is not written twice", async () => {
  const api = await fakeApi([
    [
      200,
      {
        id: "tr-2",
        status: "completed",
        steps: [
          { type: "model_output", content: [{ type: "text", text: "Hello, no JSON here." }] },
        ],
      },
    ],
    [
      200,
      {
        id: "tr-2",
        status: "completed",
        steps: [
          { type: "model_output", content: [{ type: "text", text: "Hello, no JSON here." }] },
        ],
      },
    ],
  ]);
  const root = mkdtempSync(join(tmpdir(), "forge-gemini-cli-"));
  writeFileSync(join(root, "rec.mp3"), Buffer.alloc(16000));
  const env = { FORGE_GEMINI_BASE_URL: api.base, GEMINI_API_KEY: "test-key" };
  try {
    const r = await run(root, env, "transcribe", "rec.mp3", "--out", "rec.srt", "--yes");
    assert.equal(r.code, 1);
    assert.match(r.stderr, /saved as text/);
    assert.equal(readFileSync(join(root, "rec.srt.txt"), "utf8"), "Hello, no JSON here.");
    const again = await run(root, env, "result", "tr-2");
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /already saved: rec\.srt\.txt/);
  } finally {
    api.close();
  }
});

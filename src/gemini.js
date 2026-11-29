// forge gemini — the Gemini API's media and research tools through its Interactions endpoint,
// with Node's own fetch: images, speech, music, video, questions about files, transcripts and
// background Deep Research. Every paid call is estimated from a dated price table first and sent
// only with consent (--yes), under --max-usd and the day's forge budget. The command set follows
// google-gemini/gemini-api-cli (Apache-2.0); the code is forgekit's own.
//
// Checked on 2026-11-29 against aistudio.google.com/docs (the Interactions API reference, the
// pricing, speech, music, Omni video and Deep Research pages, and the breaking-changes page: the
// Api-Revision header has been ignored since 2026-06-08, so none is sent). Re-check the models
// and PRICES when they change; `forge gemini models` prints the date.
import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { cleanText } from "./loop.js";

export const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const PRICES_CHECKED = "2026-11-29";
export const PRICES_SOURCE = "https://aistudio.google.com/docs/pricing";
/** The whole request, base64 included, must stay under 20 MB; base64 adds a third. */
export const MAX_INLINE_BYTES = 14 * 1024 * 1024;

/** USD per 1M tokens, or per item; `from` dates are when a price starts. */
const FLASH = [
  { from: "2000-01-01", input: 0.75, output: 3.75 },
  { from: "2027-01-01", input: 1.5, output: 7.5 },
];
const TTS = [
  { from: "2000-01-01", input: 0.5, output: 9.0 },
  { from: "2027-01-01", input: 1.0, output: 18.0 },
];
/** The price row in force on `day` (YYYY-MM-DD). */
const at = (rows, day) => rows.filter((r) => r.from <= day).at(-1) ?? rows[0];

export const IMAGE_PRICE = { 512: 0.0336, "1K": 0.0336, "2K": 0.0504, "4K": 0.113 };
export const MUSIC_PRICE = { "lyria-3.5": 0.08, "lyria-3-clip-preview": 0.04 };
/** Omni video: $12 per 1M output tokens; tokens per second by resolution. */
const VIDEO_USD_PER_TOKEN = 12 / 1e6;
const VIDEO_TOKENS_PER_SECOND = { "360p": 1931, "720p": 5792 };
/** Omni picks a clip's length; the estimate assumes this many seconds, and up to the high. */
const VIDEO_SECONDS = { typical: 8, high: 15 };
const RESEARCH_USD = {
  "deep-research-preview-04-2026": [1, 3],
  "deep-research-max-preview-04-2026": [3, 7],
};

/** A table's own entry, never an inherited one ("constructor", "toString"). */
const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

/** The values each flag may take, as the API reference lists them. */
export const ALLOWED = {
  size: ["512", "1K", "2K", "4K"],
  resolution: ["360p", "720p", "1080p", "4k"],
  format: ["md", "srt", "json", "text"],
};
const ASPECT = /^\d{1,2}:\d{1,2}$/;

/**
 * Check the flag values a command takes; returns the first problem, or "".
 * @param {{size?: string, resolution?: string, format?: string, aspect?: string}} o
 */
export function badFlag(o) {
  for (const k of /** @type {const} */ (["size", "resolution", "format"]))
    if (o[k] !== undefined && !ALLOWED[k].includes(o[k]))
      return `--${k} is one of ${ALLOWED[k].join(", ")}`;
  if (o.aspect !== undefined && !ASPECT.test(o.aspect)) return "--aspect is a ratio such as 16:9";
  return "";
}

/** Input tokens per unit of media (Gemini 4 and 3 defaults). */
const TOKENS = { image: 1120, pdfPage: 560, audioSecond: 32, videoSecond: 102 };

/**
 * The commands that call the API. `background` jobs return an id at once and are fetched with
 * `forge gemini result`.
 */
export const KINDS = {
  image: { model: "gemini-nano-banana-2.1", out: "image", background: false },
  tts: { model: "gemini-3.8-flash-tts", out: "audio", background: false, voice: "Kore" },
  music: { model: "lyria-3.5", out: "audio", background: false },
  video: { model: "gemini-omni-1.2-flash", out: "video", background: true },
  analyze: { model: "gemini-3.8-flash", out: "text", background: false, maxOutput: 8192 },
  transcribe: { model: "gemini-3.8-flash", out: "text", background: false },
  research: { agent: "deep-research-preview-04-2026", out: "text", background: true },
};

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
};
const EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/ogg": "ogg",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/** The API key: GEMINI_API_KEY first, then GOOGLE_API_KEY (the order src/llm.js uses). */
export function apiKey(env = process.env) {
  return env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "";
}

/** The endpoint base: FORGE_GEMINI_BASE_URL (a proxy, or a test server) or Google's. */
export function baseUrl(env = process.env) {
  return (env.FORGE_GEMINI_BASE_URL || API_BASE).replace(/\/+$/, "");
}

/** Dollars: three significant figures under $1 ($0.0336), cents above. */
export const usd = (n) => `$${n < 1 ? Number(n.toPrecision(3)).toString() : n.toFixed(2)}`;

/**
 * One input file, ready to send: an inline media block, or a text block for a text file.
 * @param {string} file
 */
export function inputBlock(file) {
  const st = statSync(file);
  if (!st.isFile()) throw new Error(`${file} is not a file`);
  const mime = MIME[extname(file).toLowerCase()];
  if (!mime)
    throw new Error(`${basename(file)}: unknown type; send PDF, image, audio, video or text`);
  if (st.size > MAX_INLINE_BYTES)
    throw new Error(
      `${basename(file)} is ${(st.size / 1048576).toFixed(1)} MB; inline files must stay under ${MAX_INLINE_BYTES / 1048576} MB`,
    );
  const bytes = readFileSync(file);
  if (mime.startsWith("text/") || mime === "application/json")
    return { block: { type: "text", text: bytes.toString("utf8") }, mime, bytes: st.size };
  const type = mime.startsWith("image/")
    ? "image"
    : mime.startsWith("audio/")
      ? "audio"
      : mime.startsWith("video/")
        ? "video"
        : "document";
  return {
    block: { type, data: bytes.toString("base64"), mime_type: mime },
    mime,
    bytes: st.size,
    pages: mime === "application/pdf" ? pdfPages(bytes) : undefined,
  };
}

/** Page count of a PDF from its page objects; at least 1. */
function pdfPages(bytes) {
  const n = bytes.toString("latin1").match(/\/Type\s*\/Page(?!s)\b/g)?.length ?? 0;
  return Math.max(1, n);
}

/**
 * Input tokens for the files: by the documented rate per image, per PDF page, and per second of
 * audio or video. A recording's length is bounded from its size at a low bitrate (16 kbit/s audio,
 * 250 kbit/s video), so the bound is high, not typical.
 * @param {{mime: string, bytes: number, pages?: number}[]} inputs
 */
function mediaTokens(inputs) {
  let tokens = 0;
  for (const i of inputs) {
    if (i.mime.startsWith("image/")) tokens += TOKENS.image;
    else if (i.mime === "application/pdf") tokens += (i.pages ?? 1) * TOKENS.pdfPage;
    else if (i.mime.startsWith("audio/")) tokens += ((i.bytes * 8) / 16000) * TOKENS.audioSecond;
    else if (i.mime.startsWith("video/")) tokens += ((i.bytes * 8) / 250000) * TOKENS.videoSecond;
    else tokens += i.bytes / 4;
  }
  return Math.ceil(tokens);
}

/** Seconds a recording lasts at most, from its size at 16 kbit/s. */
const audioSecondsHigh = (bytes) => (bytes * 8) / 16000;

/**
 * Build the request body for a command. Pure: files are already read into `inputs`.
 * @param {keyof typeof KINDS} kind
 * @param {{prompt?: string, model?: string, voice?: string, size?: string, aspect?: string,
 *   resolution?: string, format?: string, inputs?: {block: object}[]}} o
 */
export function buildRequest(kind, o = {}) {
  const k = KINDS[kind];
  if (!k) throw new Error(`unknown command ${kind}`);
  const prompt = String(o.prompt ?? "").trim();
  /** @type {Record<string, any>} */
  const body = k.agent ? { agent: o.model || k.agent } : { model: o.model || k.model };
  switch (kind) {
    case "image":
      body.input = prompt;
      body.response_format = { type: "image", image_size: o.size || "1K" };
      if (o.aspect) body.response_format.aspect_ratio = o.aspect;
      break;
    case "tts":
      body.input = prompt;
      body.response_format = { type: "audio" };
      body.generation_config = { speech_config: [{ voice: o.voice || k.voice }] };
      break;
    case "music":
      body.input = prompt;
      body.response_format = { type: "audio" };
      break;
    case "video":
      body.input = prompt;
      body.response_format = {
        type: "video",
        resolution: o.resolution || "720p",
        delivery: "inline",
      };
      if (o.aspect) body.response_format.aspect_ratio = o.aspect;
      break;
    case "analyze":
      body.input = [{ type: "text", text: prompt }, ...(o.inputs ?? []).map((i) => i.block)];
      body.generation_config = { max_output_tokens: k.maxOutput };
      break;
    case "transcribe":
      body.input = [
        { type: "text", text: TRANSCRIBE_PROMPT },
        ...(o.inputs ?? []).map((i) => i.block),
      ];
      body.generation_config = { max_output_tokens: TRANSCRIBE_MAX_OUTPUT };
      break;
    case "research":
      body.input = prompt;
      break;
  }
  if (k.background) {
    body.background = true;
    body.store = true;
  }
  return body;
}

export const TRANSCRIBE_MAX_OUTPUT = 65536;

export const TRANSCRIBE_PROMPT =
  "Transcribe this recording verbatim. Reply with JSON only: an array of segments, each " +
  '{"start": seconds, "end": seconds, "speaker": "Speaker 1", "text": "..."}, in order. ' +
  "Label speakers Speaker 1, Speaker 2 and so on. Do not summarise or add anything.";

/**
 * What a call is expected to cost. `usd` is the typical case; `high` the worst case the consent
 * check uses; `null` when there is no fixed price.
 * @param {keyof typeof KINDS} kind
 * @param {{model?: string, size?: string, resolution?: string, prompt?: string,
 *   inputs?: {mime: string, bytes: number, pages?: number}[]}} o
 * @param {string} [day] YYYY-MM-DD, for prices that change on a date
 * @returns {{usd: number|null, high: number|null, basis: string}}
 */
export function estimate(kind, o = {}, day = new Date().toISOString().slice(0, 10)) {
  const k = KINDS[kind];
  const model = o.model || k.model || k.agent;
  const words = String(o.prompt ?? "")
    .split(/\s+/)
    .filter(Boolean).length;
  const promptTokens = Math.ceil(String(o.prompt ?? "").length / 4);
  switch (kind) {
    case "image": {
      const size = o.size || "1K";
      const p = own(IMAGE_PRICE, size);
      if (p == null || model !== KINDS.image.model)
        return { usd: null, high: null, basis: `no price on file for ${model} at ${size}` };
      return { usd: p, high: p, basis: `one ${size} image at ${usd(p)}` };
    }
    case "tts": {
      if (model !== KINDS.tts.model)
        return { usd: null, high: null, basis: `no price on file for ${model}` };
      const r = at(TTS, day);
      // About 150 words a minute, 25 audio tokens a second.
      const seconds = Math.max(1, words / 2.5);
      const cost = (s) => (promptTokens * r.input + s * 25 * r.output) / 1e6;
      return {
        usd: cost(seconds),
        high: cost(seconds * 2),
        basis: `about ${Math.round(seconds)} s of speech at 25 tokens/s, ${usd(r.output)}/1M audio tokens`,
      };
    }
    case "music": {
      const p = own(MUSIC_PRICE, model);
      if (p == null) return { usd: null, high: null, basis: `no price on file for ${model}` };
      return { usd: p, high: p, basis: `one track at ${usd(p)}` };
    }
    case "video": {
      const res = o.resolution || "720p";
      const tps = own(VIDEO_TOKENS_PER_SECOND, res);
      if (!tps || model !== KINDS.video.model)
        return { usd: null, high: null, basis: `no price on file for ${model} at ${res}` };
      const per = tps * VIDEO_USD_PER_TOKEN;
      return {
        usd: per * VIDEO_SECONDS.typical,
        high: per * VIDEO_SECONDS.high,
        basis: `${usd(per)}/s at ${res}; Omni picks the length, assumed ${VIDEO_SECONDS.typical} s (up to ${VIDEO_SECONDS.high} s)`,
      };
    }
    case "analyze":
    case "transcribe": {
      if (model !== KINDS.analyze.model)
        return { usd: null, high: null, basis: `no price on file for ${model}` };
      const r = at(FLASH, day);
      const inTokens = promptTokens + mediaTokens(o.inputs ?? []) + 100;
      // The worst case is what the request allows (max_output_tokens); the typical case for a
      // transcript is about 12 tokens a second of the longest the recording can be.
      const outHigh = kind === "analyze" ? KINDS.analyze.maxOutput : TRANSCRIBE_MAX_OUTPUT;
      const outTypical =
        kind === "analyze"
          ? 1500
          : Math.min(
              TRANSCRIBE_MAX_OUTPUT,
              Math.ceil((o.inputs ?? []).reduce((s, i) => s + audioSecondsHigh(i.bytes), 0) * 12),
            );
      const cost = (out) => (inTokens * r.input + out * r.output) / 1e6;
      return {
        usd: cost(outTypical),
        high: cost(outHigh),
        basis: `about ${inTokens} input tokens at ${usd(r.input)}/1M and up to ${outHigh} output tokens at ${usd(r.output)}/1M`,
      };
    }
    case "research": {
      const range = own(RESEARCH_USD, model);
      return {
        usd: null,
        high: range ? range[1] : null,
        basis: range
          ? `no fixed price: tokens and searches, Google's estimate ${usd(range[0])}–${usd(range[1])} per task`
          : `no fixed price for ${model}`,
      };
    }
  }
  return { usd: null, high: null, basis: "unknown" };
}

/**
 * Whether a call may spend. Pure: the caller passes what it measured.
 * - `--max-usd` caps the worst case; with no estimate it cannot be checked, so it refuses.
 * - A daily `forge budget`: refused once today's spend reaches it, or would pass it with this
 *   call's worst case.
 * - Otherwise it needs `--yes`: without it the estimate is shown and nothing is sent.
 * @param {{estimate: {usd: number|null, high?: number|null}, yes?: boolean, maxUsd?: number|null,
 *   daily?: number|null, spent?: number|null}} o
 * @returns {{ok: boolean, needsYes?: boolean, reason: string}}
 */
export function consent({ estimate: e, yes = false, maxUsd = null, daily = null, spent = null }) {
  const raw = e.high ?? e.usd;
  const worst = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (maxUsd != null) {
    if (worst == null)
      return {
        ok: false,
        reason: `this call has no fixed price, so --max-usd ${usd(maxUsd)} cannot be checked`,
      };
    if (worst > maxUsd)
      return { ok: false, reason: `the estimate ${usd(worst)} is above --max-usd ${usd(maxUsd)}` };
  }
  if (daily != null && worst == null)
    return {
      ok: false,
      reason: `this call has no price on file, and a ${usd(daily)} daily budget is set (forge budget): use a priced model, or clear the budget`,
    };
  if (
    daily != null &&
    spent != null &&
    (spent >= daily || spent + /** @type {number} */ (worst) > daily)
  )
    return {
      ok: false,
      reason: `today's spend ${usd(spent)} plus this call's ${worst == null ? "unknown cost" : usd(worst)} passes the ${usd(daily)} daily budget (forge budget)`,
    };
  if (!yes) return { ok: false, needsYes: true, reason: "nothing sent: add --yes to spend this" };
  return { ok: true, reason: "approved with --yes" };
}

/** A request body for printing: base64 data shown as its size, not its bytes. */
export function redactBody(body) {
  return JSON.parse(
    JSON.stringify(body, (k, v) =>
      k === "data" && typeof v === "string"
        ? `<${Math.round((v.length * 3) / 4)} bytes, base64>`
        : v,
    ),
  );
}

// ── The API ─────────────────────────────────────────────────────────────────

/**
 * One call to the Interactions API. Errors carry the status and a short, cleaned message; the
 * key is sent in a header and never appears in an error.
 * @param {{method: string, path: string, body?: object, key: string, base?: string,
 *   fetchImpl?: typeof fetch, timeoutMs?: number}} o
 */
export async function call({
  method,
  path,
  body,
  key,
  base = baseUrl(),
  fetchImpl = fetch,
  timeoutMs = 10 * 60000,
}) {
  if (!key) throw new Error("set GEMINI_API_KEY (or GOOGLE_API_KEY) to call the Gemini API");
  const url = new URL(`${base}${path}`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new Error(
      `the API key is sent only over https (or to this machine), not to ${url.origin}`,
    );
  const res = await fetchImpl(`${base}${path}`, {
    method,
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = JSON.parse(text)?.error?.message ?? text;
    } catch {}
    throw new Error(`Gemini API ${res.status}: ${clean(msg, 300)}`);
  }
  let j;
  try {
    j = text ? JSON.parse(text) : {};
  } catch {
    throw new Error("the Gemini API returned no JSON");
  }
  if (!j || typeof j !== "object" || Array.isArray(j))
    throw new Error("the Gemini API returned something other than an object");
  return j;
}

/** Printable text from the API: no control, bidi or invisible characters, capped. */
export const clean = (s, max = 1_000_000) => cleanText(String(s ?? ""), max);

/** What a job id may look like before it is stored, printed or put in a URL. */
export const JOB_ID = /^[\w.:-]{1,200}$/;

export const TERMINAL = new Set([
  "completed",
  "failed",
  "cancelled",
  "incomplete",
  "budget_exceeded",
]);
/** Statuses that stop polling but need the person: the job is waiting on them. */
export const NEEDS_PERSON = new Set(["requires_action", "requires_continuation"]);

/**
 * Poll an interaction until it ends: every 5 s, then 1.5 times longer each round up to 30 s,
 * until `timeoutMs`.
 * @param {string} id
 * @param {{key: string, base?: string, fetchImpl?: typeof fetch, timeoutMs?: number,
 *   sleep?: (ms: number) => Promise<void>, onTick?: (j: any) => void}} o
 */
export async function waitFor(id, { key, base, fetchImpl, timeoutMs = 15 * 60000, sleep, onTick }) {
  const nap = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const started = Date.now();
  let delay = 5000;
  for (;;) {
    const j = await call({
      method: "GET",
      path: `/interactions/${encodeURIComponent(id)}`,
      key,
      base,
      fetchImpl,
    });
    onTick?.(j);
    if (TERMINAL.has(j.status) || NEEDS_PERSON.has(j.status)) return j;
    if (Date.now() - started + delay > timeoutMs) return j;
    await nap(delay);
    delay = Math.min(30000, Math.round(delay * 1.5));
  }
}

/**
 * What an interaction produced: the text, and each media block decoded. Output steps are
 * `model_output` steps with `content` blocks.
 * @param {any} j
 * @returns {{text: string, media: {type: string, mime: string, data: Buffer}[], uris: string[]}}
 */
export function outputs(j) {
  const blocks = (j?.steps ?? [])
    .filter((s) => s?.type === "model_output")
    .flatMap((s) => (Array.isArray(s.content) ? s.content : []));
  const text = blocks
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("");
  const media = [];
  const uris = [];
  for (const b of blocks) {
    if (!b || !["image", "audio", "video"].includes(b.type)) continue;
    if (typeof b.data === "string" && b.data)
      media.push({
        type: b.type,
        mime: String(b.mime_type ?? ""),
        data: Buffer.from(b.data, "base64"),
      });
    else if (typeof b.uri === "string") uris.push(b.uri);
  }
  return { text: clean(text), media, uris };
}

/** The file extension for a media block's mime type. */
export const extFor = (mime, type) =>
  EXT[mime.toLowerCase().split(";")[0]] ??
  (type === "image" ? "png" : type === "video" ? "mp4" : "wav");

/**
 * Raw 16-bit PCM (audio/l16, audio/pcm) wrapped as a WAV file, so any player opens it. Audio that
 * already has a header is returned as is.
 * @param {Buffer} data
 * @param {string} mime
 */
export function toWav(data, mime) {
  if (data.subarray(0, 4).toString("latin1") === "RIFF") return data;
  if (!/^audio\/(?:l16|pcm)/i.test(mime) && mime) return data;
  const rate = Number(mime.match(/rate=(\d+)/)?.[1] ?? 24000);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ── Transcripts ─────────────────────────────────────────────────────────────

/**
 * Segments from the model's reply: the first JSON array in it, each entry with numbers for start
 * and end and text. Anything else is dropped.
 * @param {string} reply
 */
export function parseSegments(reply) {
  const s = String(reply ?? "");
  const from = s.indexOf("[");
  const to = s.lastIndexOf("]");
  if (from < 0 || to <= from) throw new Error("the transcript reply holds no JSON array");
  let arr;
  try {
    arr = JSON.parse(s.slice(from, to + 1));
  } catch {
    throw new Error("the transcript reply is not valid JSON");
  }
  if (!Array.isArray(arr)) throw new Error("the transcript reply is not a list of segments");
  return arr
    .filter((x) => x && typeof x.text === "string")
    .map((x) => ({
      start: Math.max(0, Number(x.start) || 0),
      end: Math.max(0, Number(x.end) || Number(x.start) || 0),
      speaker: clean(x.speaker ?? "", 60),
      text: clean(x.text, 10000).trim(),
    }));
}

const clock = (t, sep) => {
  const ms = Math.round(t * 1000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}${sep}${p(ms % 1000, 3)}`;
};

/**
 * A transcript in one of the formats: md (speaker and time per line), srt, json or text.
 * @param {{start: number, end: number, speaker: string, text: string}[]} segs
 * @param {"md"|"srt"|"json"|"text"} format
 */
export function renderTranscript(segs, format = "md") {
  if (format === "json") return `${JSON.stringify(segs, null, 2)}\n`;
  if (format === "text") return `${segs.map((s) => s.text).join("\n")}\n`;
  if (format === "srt")
    return segs
      .map(
        (s, i) =>
          `${i + 1}\n${clock(s.start, ",")} --> ${clock(s.end, ",")}\n${s.speaker ? `${s.speaker}: ` : ""}${s.text}\n`,
      )
      .join("\n");
  return `${segs.map((s) => `- **${clock(s.start, ".").slice(0, 8)}**${s.speaker ? ` ${s.speaker}:` : ""} ${s.text}`).join("\n")}\n`;
}

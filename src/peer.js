// Peer messaging — ask a teammate's agent a question, with a person approving every message that
// leaves. Each machine has an identity (X25519 for key agreement, Ed25519 for signatures); two
// people exchange invite codes and compare a safety number by voice. A message is sealed per
// recipient with an ephemeral X25519 key, HKDF-SHA256 and AES-256-GCM, and signed with Ed25519
// over the whole envelope; ids and timestamps stop replays. Envelopes travel through a shared
// folder or a small mailbox server that stores ciphertext only. Keys never leave the machine.
// Nothing is sent until `approve`, which the CLI runs only at an interactive terminal; what
// arrives is shown as data from a peer, never as instructions. The wire format (the invite prefix
// and the HKDF label) is the same in every package that ships this module, so they all talk to each
// other, and mailbox tokens are read from the same FORGE_PEER_* variables in each.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { commandLine } from "./brand.js";
import { cleanText } from "./clean_text.js";

export const VERSION = 1;
export const MAX_TEXT = 32_000;
export const MAX_ENVELOPE = 256_000;
export const MAX_AGE_MS = 30 * 86400_000;
export const MAX_SKEW_MS = 10 * 60_000;
export const MAX_BOX = 1000;
export const DEFAULT_TOKEN_ENV = "FORGE_PEER_TOKEN";
const INVITE_PREFIX = "forgepeer1.";
const HEX32 = /^[0-9a-f]{32}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (s) => Buffer.from(String(s), "base64url");
const rawPub = (key) => unb64u(/** @type {any} */ (key.export({ format: "jwk" })).x);
const pubFrom = (crv, x) => createPublicKey({ key: { kty: "OKP", crv, x }, format: "jwk" });
const privFrom = (jwk) => createPrivateKey({ key: jwk, format: "jwk" });
/** The address of an identity: 16 bytes of SHA-256 over both public keys, as hex. */
export const fingerprint = (x, e) =>
  createHash("sha256").update(unb64u(x)).update(unb64u(e)).digest("hex").slice(0, 32);

// ── Private state: atomic writes, owner-only ────────────────────────────────

function writeAtomic(file, data, mode) {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, file);
}
const writePrivate = (file, data) => writeAtomic(file, data, 0o600);
const readJson = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
const ensure = (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 });

/** This machine's identity, or a clear error when there is none. */
export function loadIdentity(home) {
  const id = readJson(join(home, "identity.json"), null);
  if (!id)
    throw new Error(`no peer identity on this machine: run ${commandLine("peer")} init first`);
  return id;
}

/** Create this machine's identity. Never replaces one. */
export function init(home, { name }) {
  const n = String(name ?? "").trim();
  if (!NAME.test(n)) throw new Error("--name is 1-32 letters, digits, - or _");
  ensure(home);
  if (existsSync(join(home, "identity.json")))
    throw new Error(`an identity already exists in ${home}`);
  const x = generateKeyPairSync("x25519");
  const e = generateKeyPairSync("ed25519");
  const id = {
    v: VERSION,
    name: n,
    x: { pub: b64u(rawPub(x.publicKey)), jwk: x.privateKey.export({ format: "jwk" }) },
    e: { pub: b64u(rawPub(e.publicKey)), jwk: e.privateKey.export({ format: "jwk" }) },
    created: new Date().toISOString(),
  };
  const fp = fingerprint(id.x.pub, id.e.pub);
  writeFileSync(join(home, "identity.json"), JSON.stringify({ ...id, fp }, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
  return { name: n, fp };
}

/** The code to send a teammate: name and both public keys. Public, but compare the safety number. */
export function inviteCode(identity) {
  return (
    INVITE_PREFIX +
    b64u(JSON.stringify({ v: VERSION, name: identity.name, x: identity.x.pub, e: identity.e.pub }))
  );
}

export function parseInvite(code) {
  const c = String(code ?? "").trim();
  if (!c.startsWith(INVITE_PREFIX)) throw new Error(`not a ${commandLine("peer")} invite code`);
  let o;
  try {
    o = JSON.parse(unb64u(c.slice(INVITE_PREFIX.length)).toString("utf8"));
  } catch {
    throw new Error("the invite code is damaged");
  }
  if (
    o?.v !== VERSION ||
    !NAME.test(o.name ?? "") ||
    !B64U.test(o.x ?? "") ||
    !B64U.test(o.e ?? "")
  )
    throw new Error("the invite code is damaged");
  if (unb64u(o.x).length !== 32 || unb64u(o.e).length !== 32)
    throw new Error("the invite code is damaged");
  pubFrom("X25519", o.x);
  pubFrom("Ed25519", o.e);
  return { name: o.name, x: o.x, e: o.e, fp: fingerprint(o.x, o.e) };
}

/** Thirty digits both sides compute the same way: read them to each other by voice. */
export function safetyNumber(fpA, fpB) {
  const h = createHash("sha256").update([fpA, fpB].sort().join(":")).digest();
  const groups = [];
  for (let i = 0; i < 6; i++) groups.push(String(h.readUInt32BE(i * 4) % 100000).padStart(5, "0"));
  return groups.join(" ");
}

export const loadPeers = (home) => readJson(join(home, "peers.json"), []);

/**
 * Add a teammate from their invite code, with the way envelopes reach them: a shared folder
 * or a mailbox URL (https, or http on loopback only).
 * @param {string} home
 * @param {string} code
 * @param {{name?: string, folder?: string, url?: string, tokenEnv?: string}} [o]
 */
export function addPeer(home, code, { name, folder, url, tokenEnv } = {}) {
  const me = loadIdentity(home);
  const inv = parseInvite(code);
  if (inv.fp === me.fp) throw new Error("that is this machine's own invite code");
  const alias = String(name ?? inv.name);
  if (!NAME.test(alias)) throw new Error("--name is 1-32 letters, digits, - or _");
  if (Boolean(folder) === Boolean(url))
    throw new Error("give one transport: --folder <shared dir> or --url <mailbox>");
  if (folder && !(existsSync(folder) && statSync(folder).isDirectory()))
    throw new Error(`${folder} is not a folder`);
  if (url) checkMailboxUrl(url);
  if (tokenEnv && !TOKEN_ENV.test(tokenEnv))
    throw new Error(
      "--token-env must name a FORGE_PEER_* variable (for example FORGE_PEER_TOKEN_WORK)",
    );
  const peers = loadPeers(home);
  if (peers.some((p) => p.name === alias)) throw new Error(`a peer called ${alias} exists`);
  if (peers.some((p) => p.fp === inv.fp))
    throw new Error(`that key is already added as ${peers.find((p) => p.fp === inv.fp).name}`);
  /** @type {{name: string, fp: string, x: string, e: string, folder?: string, url?: string, tokenEnv?: string, added: string}} */
  const peer = {
    name: alias,
    fp: inv.fp,
    x: inv.x,
    e: inv.e,
    ...(folder
      ? { folder }
      : { url: String(url).replace(/\/+$/, ""), tokenEnv: tokenEnv ?? DEFAULT_TOKEN_ENV }),
    added: new Date().toISOString(),
  };
  writePrivate(join(home, "peers.json"), JSON.stringify([...peers, peer], null, 2));
  return { peer, safety: safetyNumber(me.fp, inv.fp) };
}

export function checkMailboxUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`${url} is not a URL`);
  }
  const loop =
    ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname) ||
    u.hostname.startsWith("127.");
  if (u.protocol === "https:" || (u.protocol === "http:" && loop)) return u;
  throw new Error(
    "a mailbox URL must be https (http only on loopback): the token would travel in the clear",
  );
}

// ── Messages: queue, approve, seal ──────────────────────────────────────────

const newId = () => randomBytes(16).toString("hex");

/** Queue a message for approval. Nothing is sent. */
export function queue(home, { to, text, kind = "ask", replyTo = null }) {
  const peers = loadPeers(home);
  const peer = peers.find((p) => p.name === to);
  if (!peer) throw new Error(`no peer called ${to} (${commandLine("peer")} add first)`);
  const t = cleanText(stripVTControlCharacters(String(text ?? "")), Number.MAX_SAFE_INTEGER).trim();
  if (!t) throw new Error("the message is empty");
  if (t.length > MAX_TEXT) throw new Error(`the message is over ${MAX_TEXT} characters`);
  ensure(join(home, "outbox"));
  const item = {
    id: newId(),
    to: peer.name,
    kind,
    replyTo,
    text: t,
    queued: new Date().toISOString(),
  };
  writePrivate(join(home, "outbox", `${item.id}.json`), JSON.stringify(item, null, 2));
  return item;
}

export function outbox(home) {
  const dir = join(home, "outbox");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^[0-9a-f]{32}\.json$/.test(f))
    .map((f) => readJson(join(dir, f), null))
    .filter(Boolean)
    .sort((a, b) => a.queued.localeCompare(b.queued));
}

export function pending(home, id) {
  if (!HEX32.test(String(id))) throw new Error("not a message id");
  const item = readJson(join(home, "outbox", `${id}.json`), null);
  if (!item) throw new Error(`no queued message ${id}`);
  return item;
}

export function discard(home, id) {
  const item = pending(home, id);
  unlinkSync(join(home, "outbox", `${id}.json`));
  log(home, { dir: "discarded", peer: item.to, id, kind: item.kind });
  return item;
}

const signed = (env) =>
  Buffer.from(
    JSON.stringify([
      env.v,
      env.id,
      env.from,
      env.to,
      env.ts,
      env.kind,
      env.replyTo,
      env.eph,
      env.nonce,
      env.ct,
      env.tag,
    ]),
  );
const header = (env) =>
  Buffer.from(
    JSON.stringify({
      v: env.v,
      id: env.id,
      from: env.from,
      to: env.to,
      ts: env.ts,
      kind: env.kind,
      replyTo: env.replyTo,
    }),
  );
const keyFor = (shared, ephRaw, toX, id) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      Buffer.concat([ephRaw, unb64u(toX)]),
      Buffer.from(`forge-peer/${VERSION} ${id}`),
      32,
    ),
  );

/** Seal a message for one peer: ephemeral X25519 → HKDF → AES-256-GCM, signed with Ed25519. */
export function seal(me, peer, { id, kind, replyTo = null, text, ts = Date.now() }) {
  const eph = generateKeyPairSync("x25519");
  const ephRaw = rawPub(eph.publicKey);
  const shared = diffieHellman({
    privateKey: eph.privateKey,
    publicKey: pubFrom("X25519", peer.x),
  });
  const env = { v: VERSION, id, from: me.fp, to: peer.fp, ts, kind, replyTo, eph: b64u(ephRaw) };
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(shared, ephRaw, peer.x, id), nonce);
  cipher.setAAD(header(env));
  const ct = Buffer.concat([cipher.update(JSON.stringify({ text }), "utf8"), cipher.final()]);
  const full = { ...env, nonce: b64u(nonce), ct: b64u(ct), tag: b64u(cipher.getAuthTag()) };
  return { ...full, sig: b64u(sign(null, signed(full), privFrom(me.e.jwk))) };
}

/** The shape every envelope must have before anything else is tried. Throws the reason. */
export function checkShape(env) {
  if (!env || typeof env !== "object" || Array.isArray(env)) throw new Error("not an envelope");
  if (env.v !== VERSION) throw new Error("unknown envelope version");
  for (const k of ["id", "from", "to"]) if (!HEX32.test(env[k] ?? "")) throw new Error(`bad ${k}`);
  if (!Number.isSafeInteger(env.ts)) throw new Error("bad ts");
  if (env.kind !== "ask" && env.kind !== "reply") throw new Error("bad kind");
  if (env.replyTo !== null && !HEX32.test(env.replyTo ?? "")) throw new Error("bad replyTo");
  for (const k of ["eph", "nonce", "ct", "tag", "sig"])
    if (typeof env[k] !== "string" || !B64U.test(env[k])) throw new Error(`bad ${k}`);
  if (
    unb64u(env.eph).length !== 32 ||
    unb64u(env.nonce).length !== 12 ||
    unb64u(env.tag).length !== 16 ||
    unb64u(env.sig).length !== 64
  )
    throw new Error("bad key, nonce, tag or signature length");
  if (env.ct.length > MAX_ENVELOPE) throw new Error("envelope too large");
}

/**
 * Open an envelope addressed to this machine: the sender must be a known peer, the signature
 * must verify, the time must be recent, the id unseen, and the ciphertext must authenticate.
 * @returns {{peer: any, id: string, ts: number, kind: string, replyTo: string|null, text: string}}
 */
export function open(me, peers, env, { seen = new Set(), now = Date.now() } = {}) {
  checkShape(env);
  if (env.to !== me.fp) throw new Error("not addressed to this machine");
  const peer = peers.find((p) => p.fp === env.from);
  if (!peer) throw new Error("from an unknown sender");
  if (!verify(null, signed(env), pubFrom("Ed25519", peer.e), unb64u(env.sig)))
    throw new Error("bad signature");
  if (now - env.ts > MAX_AGE_MS) throw new Error("too old");
  if (env.ts - now > MAX_SKEW_MS) throw new Error("dated in the future");
  if (seen.has(env.id)) throw new Error("already received (a replay)");
  const shared = diffieHellman({
    privateKey: privFrom(me.x.jwk),
    publicKey: pubFrom("X25519", env.eph),
  });
  let body;
  try {
    const d = createDecipheriv(
      "aes-256-gcm",
      keyFor(shared, unb64u(env.eph), me.x.pub, env.id),
      unb64u(env.nonce),
    );
    d.setAAD(header(env));
    d.setAuthTag(unb64u(env.tag));
    body = JSON.parse(Buffer.concat([d.update(unb64u(env.ct)), d.final()]).toString("utf8"));
  } catch {
    throw new Error("cannot decrypt (tampered, or not for this key)");
  }
  if (typeof body?.text !== "string" || body.text.length > MAX_TEXT)
    throw new Error("bad message body");
  return { peer, id: env.id, ts: env.ts, kind: env.kind, replyTo: env.replyTo, text: body.text };
}

// ── The local log, the inbox and replay memory ──────────────────────────────

export function log(home, entry) {
  ensure(home);
  appendFileSync(
    join(home, "log.jsonl"),
    `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    { mode: 0o600 },
  );
}
export function readLog(home) {
  const file = join(home, "log.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function seenIds(home, now) {
  const m = readJson(join(home, "seen.json"), {});
  for (const [k, t] of Object.entries(m)) if (now - Number(t) > MAX_AGE_MS + 86400_000) delete m[k];
  return m;
}

export function inbox(home) {
  const dir = join(home, "inbox");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^[0-9a-f]{32}\.json$/.test(f))
    .map((f) => readJson(join(dir, f), null))
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts);
}

export function received(home, id) {
  if (!HEX32.test(String(id))) throw new Error("not a message id");
  const m = readJson(join(home, "inbox", `${id}.json`), null);
  if (!m) throw new Error(`no received message ${id}`);
  return m;
}

// ── Transports ──────────────────────────────────────────────────────────────

/** Mailbox tokens come only from FORGE_PEER_* variables, so a peer entry can never name
 *  another secret (a cloud key, a GitHub token) to be sent as a Bearer token. */
export const TOKEN_ENV = /^FORGE_PEER_[A-Z0-9_]{1,48}$/;

function mailboxToken(peer) {
  const name = peer.tokenEnv ?? DEFAULT_TOKEN_ENV;
  if (!TOKEN_ENV.test(name))
    throw new Error(`${name}: a mailbox token must come from a FORGE_PEER_* variable`);
  const t = name === DEFAULT_TOKEN_ENV ? process.env.FORGE_PEER_TOKEN : process.env[name];
  if (!t)
    throw new Error(`${name} is not set: the mailbox needs its token in that environment variable`);
  return t;
}

// Never follow a redirect with a token attached.
const call = (fetchImpl, url, init) =>
  fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });

async function deliver(peer, env, fetchImpl) {
  const body = JSON.stringify(env);
  if (peer.folder) {
    const box = join(peer.folder, peer.fp);
    mkdirSync(box, { recursive: true });
    // Readable by the other person's account on a network share: it is ciphertext.
    writeAtomic(join(box, `${env.id}.json`), body, 0o644);
    return `folder ${peer.folder}`;
  }
  const u = checkMailboxUrl(peer.url);
  const res = await call(fetchImpl, `${u.href.replace(/\/+$/, "")}/v1/box/${peer.fp}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${mailboxToken(peer)}` },
    body,
  });
  if (res.status !== 201) throw new Error(`the mailbox answered ${res.status}`);
  return `mailbox ${u.origin}`;
}

/** What a person approves: recipient, kind, reply link and text, as one hash. */
export const digest = (item) =>
  createHash("sha256")
    .update(JSON.stringify([item.to, item.kind, item.replyTo ?? null, item.text]))
    .digest("hex");

/**
 * Send one queued message: called by `approve` only after a person said yes at a terminal.
 * `expect` is the digest of the message as it was shown; if the queued file changed since,
 * nothing is sent.
 * @param {string} home
 * @param {string} id
 * @param {{expect: string, fetchImpl?: typeof fetch}} o
 */
export async function send(home, id, { expect, fetchImpl = fetch }) {
  const me = loadIdentity(home);
  const item = pending(home, id);
  if (typeof expect !== "string" || digest(item) !== expect)
    throw new Error("the message changed after it was shown; nothing was sent, approve it again");
  const peer = loadPeers(home).find((p) => p.name === item.to);
  if (!peer) throw new Error(`peer ${item.to} is no longer added`);
  const env = seal(me, peer, {
    id: item.id,
    kind: item.kind,
    replyTo: item.replyTo,
    text: item.text,
  });
  const via = await deliver(peer, env, fetchImpl);
  unlinkSync(join(home, "outbox", `${id}.json`));
  log(home, {
    dir: "out",
    peer: peer.name,
    id,
    kind: item.kind,
    replyTo: item.replyTo,
    text: item.text,
    via,
  });
  return { peer: peer.name, via };
}

/** How long an envelope from a sender not yet added waits before it is removed. */
export const UNKNOWN_KEEP_MS = 7 * 86400_000;

/** One envelope file from a shared folder: a plain regular file, bounded, never followed. */
function readEnvelopeFile(file) {
  const st = lstatSync(file);
  if (!st.isFile() || st.size > MAX_ENVELOPE * 2) return null;
  const fd = openSync(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const size = fstatSync(fd).size;
    if (size > MAX_ENVELOPE * 2) return null;
    const buf = Buffer.alloc(size);
    let pos = 0;
    while (pos < size) {
      const n = readSync(fd, buf, pos, size - pos, null);
      if (!n) break;
      pos += n;
    }
    return JSON.parse(buf.subarray(0, pos).toString("utf8"));
  } finally {
    closeSync(fd);
  }
}

/**
 * Fetch, verify and store everything waiting for this machine, from every shared folder and
 * mailbox the peers use. Each accepted message is stored and remembered before its envelope is
 * removed, so a failure part-way loses nothing and cannot replay. An envelope from a sender not
 * yet added waits (up to 7 days); any other rejected envelope is removed and the reason logged.
 * A transport that fails is reported in `errors`; the others are still read.
 * @param {string} home
 * @param {{fetchImpl?: typeof fetch, now?: number}} [o]
 */
export async function fetchInbox(home, { fetchImpl = fetch, now = Date.now() } = {}) {
  const me = loadIdentity(home);
  const peers = loadPeers(home);
  const seen = seenIds(home, now);
  const got = [];
  const rejected = [];
  const waiting = [];
  const errors = [];
  ensure(join(home, "inbox"));
  const take = (env, source) => {
    try {
      const m = open(me, peers, env, { seen: new Set(Object.keys(seen)), now });
      const stored = {
        id: m.id,
        from: m.peer.name,
        fp: m.peer.fp,
        ts: m.ts,
        kind: m.kind,
        replyTo: m.replyTo,
        text: m.text,
        received: new Date(now).toISOString(),
      };
      writePrivate(join(home, "inbox", `${m.id}.json`), JSON.stringify(stored, null, 2));
      seen[m.id] = m.ts;
      writePrivate(join(home, "seen.json"), JSON.stringify(seen));
      log(home, {
        dir: "in",
        peer: m.peer.name,
        id: m.id,
        kind: m.kind,
        replyTo: m.replyTo,
        text: m.text,
      });
      got.push(stored);
      return "remove";
    } catch (err) {
      const reason = String(err?.message ?? err);
      // Already stored on an earlier run whose clean-up did not finish: just clean up.
      if (
        reason === "already received (a replay)" &&
        existsSync(join(home, "inbox", `${env.id}.json`))
      ) {
        log(home, { dir: "duplicate", source, id: env.id });
        return "remove";
      }
      // Kept only while its time is plausible: within a week back and not in the future,
      // so a far-future timestamp cannot keep junk in the box for ever.
      if (
        reason === "from an unknown sender" &&
        now - env.ts <= UNKNOWN_KEEP_MS &&
        env.ts - now <= MAX_SKEW_MS
      ) {
        waiting.push({ source, from: env?.from ?? null });
        return "keep";
      }
      rejected.push({ source, reason });
      log(home, { dir: "rejected", source, id: HEX32.test(env?.id ?? "") ? env.id : null, reason });
      return "remove";
    }
  };
  for (const folder of [...new Set(peers.filter((p) => p.folder).map((p) => p.folder))]) {
    const box = join(folder, me.fp);
    try {
      if (!existsSync(box)) continue;
      for (const f of readdirSync(box)
        .filter((n) => n.endsWith(".json"))
        .slice(0, MAX_BOX)) {
        const file = join(box, f);
        let env = null;
        try {
          env = readEnvelopeFile(file);
        } catch {}
        if (take(env, `folder ${folder}`) === "remove") unlinkSync(file);
      }
    } catch (err) {
      errors.push({ source: `folder ${folder}`, error: String(err?.message ?? err) });
    }
  }
  const boxes = new Map();
  for (const p of peers.filter((x) => x.url)) boxes.set(p.url, p);
  for (const [url, p] of boxes) {
    try {
      const u = checkMailboxUrl(url);
      const base = `${u.href.replace(/\/+$/, "")}/v1/box/${me.fp}`;
      const auth = { authorization: `Bearer ${mailboxToken(p)}` };
      const res = await call(fetchImpl, base, { headers: auth });
      if (res.status !== 200) throw new Error(`answered ${res.status}`);
      const list = /** @type {any} */ (await res.json())?.envelopes ?? [];
      for (const env of Array.isArray(list) ? list.slice(0, MAX_BOX) : [])
        if (take(env, `mailbox ${u.origin}`) === "remove" && HEX32.test(env?.id ?? "")) {
          const del = await call(fetchImpl, `${base}/${env.id}`, {
            method: "DELETE",
            headers: auth,
          });
          if (del.status !== 200 && del.status !== 404)
            errors.push({
              source: `mailbox ${u.origin}`,
              error: `could not remove ${env.id}: ${del.status}`,
            });
        }
    } catch (err) {
      errors.push({ source: `mailbox ${url}`, error: String(err?.message ?? err) });
    }
  }
  return { received: got, rejected, waiting, errors };
}

// ── The mailbox server: ciphertext only, a token per person ─────────────────

const tokenHash = (t) => createHash("sha256").update(String(t)).digest("hex");
/** Envelopes one sender may have waiting in one box. */
export const MAX_PER_SENDER = 100;

/** Issue a token for the owner of a fingerprint; only its hash is stored. Printed once. */
export function addToken(dir, fp, name = "") {
  if (!HEX32.test(String(fp)))
    throw new Error("--add-token takes a peer fingerprint (32 hex characters)");
  ensure(dir);
  const file = join(dir, "tokens.json");
  const tokens = readJson(file, {});
  const token = b64u(randomBytes(32));
  tokens[tokenHash(token)] = {
    fp,
    name: String(name).slice(0, 64),
    added: new Date().toISOString(),
  };
  writePrivate(file, JSON.stringify(tokens, null, 2));
  return token;
}

/**
 * The mailbox. POST /v1/box/<fp> stores an envelope for a person who has a token here, sent
 * as the poster's own fingerprint (the token names it), at most 100 waiting per sender.
 * GET /v1/box/<fp> lists and DELETE /v1/box/<fp>/<id> removes them, with that fingerprint's
 * own token only. It checks each envelope's shape and size and never sees a key.
 * @param {{dir: string}} o
 */
export function createMailbox({ dir }) {
  ensure(join(dir, "boxes"));
  const tokens = () => readJson(join(dir, "tokens.json"), {});
  const who = (req) => {
    const m = String(req.headers.authorization ?? "").match(/^Bearer ([A-Za-z0-9_-]{20,200})$/);
    if (!m) return null;
    const all = tokens();
    const h = tokenHash(m[1]);
    const hit = Object.keys(all).find(
      (k) => k.length === h.length && timingSafeEqual(Buffer.from(k), Buffer.from(h)),
    );
    return hit ? all[hit] : null;
  };
  const reply = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const files = (box) =>
    existsSync(box)
      ? readdirSync(box).filter((f) => /^[0-9a-f]{32}\.[0-9a-f]{32}\.json$/.test(f))
      : [];
  return createServer((req, res) => {
    const m = (req.url ?? "").match(/^\/v1\/box\/([0-9a-f]{32})(?:\/([0-9a-f]{32}))?$/);
    if (!m) return reply(res, 404, { error: "not found" });
    const user = who(req);
    if (!user) return reply(res, 401, { error: "a valid token is required" });
    const [, fp, id] = m;
    const box = join(dir, "boxes", fp);
    if (req.method === "POST" && !id) {
      let size = 0;
      const chunks = [];
      let over = false;
      req.on("data", (c) => {
        size += c.length;
        if (size > MAX_ENVELOPE * 2) over = true;
        else chunks.push(c);
      });
      req.on("end", () => {
        if (over) return reply(res, 413, { error: "too large" });
        let env;
        try {
          env = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          checkShape(env);
        } catch (err) {
          return reply(res, 400, { error: String(err?.message ?? "bad envelope") });
        }
        if (env.to !== fp)
          return reply(res, 400, { error: "the envelope is not addressed to this box" });
        if (env.from !== user.fp)
          return reply(res, 403, { error: "an envelope must be sent as your own fingerprint" });
        if (!Object.values(tokens()).some((t) => t.fp === fp))
          return reply(res, 404, { error: "no such box" });
        const waiting = files(box);
        if (waiting.length >= MAX_BOX) return reply(res, 507, { error: "the box is full" });
        if (waiting.filter((f) => f.startsWith(`${env.from}.`)).length >= MAX_PER_SENDER)
          return reply(res, 429, { error: "too many envelopes from you are waiting in this box" });
        ensure(box);
        try {
          writeFileSync(join(box, `${env.from}.${env.id}.json`), JSON.stringify(env), {
            flag: "wx",
            mode: 0o600,
          });
        } catch {
          return reply(res, 409, { error: "an envelope with that id exists" });
        }
        return reply(res, 201, { stored: env.id });
      });
      return;
    }
    if (user.fp !== fp) return reply(res, 403, { error: "only the box's owner may read it" });
    if (req.method === "GET" && !id)
      return reply(res, 200, {
        envelopes: files(box)
          .slice(0, 200)
          .map((f) => readJson(join(box, f), null))
          .filter(Boolean),
      });
    if (req.method === "DELETE" && id) {
      const name = files(box).find((f) => f.endsWith(`.${id}.json`));
      if (!name) return reply(res, 404, { error: "no such envelope" });
      unlinkSync(join(box, name));
      return reply(res, 200, { deleted: id });
    }
    return reply(res, 405, { error: "method not allowed" });
  });
}

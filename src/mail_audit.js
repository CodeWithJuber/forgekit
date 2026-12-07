// Email deliverability audit: reads a domain's MX, SPF, DKIM, DMARC, MTA-STS, TLS-RPT and BIMI
// records from DNS (and the MTA-STS policy file when an `_mta-sts` record exists) and reports
// what stops its mail being accepted. Every rule cites the primary source it comes from, read on
// CHECKED. The resolver and fetch are injected, so tests run offline; nothing here writes a file
// or logs. DNS text is untrusted: it is capped before parsing and cut before it reaches a message.
import { createPublicKey } from "node:crypto";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { createPinnedFetch, PROXY_UNSUPPORTED } from "./pinned_fetch.js";
import { isPrivateAddress } from "./private_address.js";

/** The date the sources below were read. */
export const CHECKED = "2026-11-30";

// ── Limits quoted from the sources ──────────────────────────────────────────
/** RFC 7208 §4.6.4: at most 10 DNS-querying terms, else permerror. */
export const MAX_SPF_LOOKUPS = 10;
/** RFC 7208 §4.6.4: void lookups SHOULD be limited to two (the RECOMMENDED default). */
export const MAX_VOID_LOOKUPS = 2;
/** RFC 7208 §4.6.4: one `mx` term MUST NOT query more than 10 address records. */
export const MAX_MX_PER_TERM = 10;
/** RFC 8301 §3.2: signers MUST use RSA keys of at least 1024 bits. */
export const RSA_MIN_BITS = 1024;
/** RFC 8301 §3.2: signers SHOULD use RSA keys of at least 2048 bits (Google recommends 2048). */
export const RSA_GOOD_BITS = 2048;
/** RFC 8463 §4.2: an Ed25519 key is 256 bits. */
export const ED25519_KEY_BYTES = 32;
/** RFC 8461 §3.2: the largest max_age. */
export const MAX_POLICY_AGE = 31557600;
/** RFC 8461 §3.3: "a suggested maximum policy size is 64 kilobytes". */
export const MAX_POLICY_BYTES = 65536;

// ── Hand-set limits ─────────────────────────────────────────────────────────
/** Hand-set: most DKIM selectors checked in one audit. */
export const MAX_SELECTORS = 10;
/** Hand-set: most MX hosts kept and matched against an MTA-STS policy. */
export const MAX_MX_HOSTS = 50;
/** Hand-set: deepest include/redirect chain followed. */
export const MAX_SPF_DEPTH = 10;
/** Hand-set: most DNS queries the SPF walk makes, so a hostile include tree ends. */
export const MAX_SPF_QUERIES = 50;
/** Hand-set: longest piece of DNS text echoed into a message. */
export const MAX_ECHO_CHARS = 100;
/** Hand-set: longest TXT record parsed (a 4096-bit DKIM key is about 740 characters). */
export const MAX_RECORD_CHARS = 4096;
/** Hand-set: most TXT records read at one name. */
export const MAX_TXT_RECORDS = 20;
/** Hand-set: how long one DNS query may take. */
export const DNS_TIMEOUT_MS = 5000;
/** Hand-set: how long the MTA-STS policy fetch may take (RFC 8461 §3.3 suggests one minute). */
export const FETCH_TIMEOUT_MS = 10_000;

const RFC = (n, at) => `https://www.rfc-editor.org/rfc/rfc${n}.html#${at}`;
/** The primary source of each rule, read on CHECKED. */
export const SOURCES = Object.freeze({
  smtp: RFC(5321, "section-5.1"),
  nullMx: RFC(7505, "section-3"),
  spfDns: RFC(7208, "section-4.4"),
  spfRecords: RFC(7208, "section-4.5"),
  spfSyntax: RFC(7208, "section-4.6"),
  spfLimits: RFC(7208, "section-4.6.4"),
  spfDefault: RFC(7208, "section-4.7"),
  spfAll: RFC(7208, "section-5.1"),
  spfInclude: RFC(7208, "section-5.2"),
  spfPtr: RFC(7208, "section-5.5"),
  spfModifiers: RFC(7208, "section-6"),
  spfRedirect: RFC(7208, "section-6.1"),
  dkimRecord: RFC(6376, "section-3.6.1"),
  dkimName: RFC(6376, "section-3.6.2.1"),
  rsaSize: RFC(8301, "section-3.2"),
  ed25519: RFC(8463, "section-4.2"),
  dmarcTags: RFC(9989, "section-4.7"),
  dmarcDiscovery: RFC(9989, "section-4.10"),
  dmarcNoPolicy: RFC(9989, "section-4.10.1"),
  dmarcPct: RFC(9989, "appendix-A.6"),
  google: "https://support.google.com/a/answer/81126",
  yahoo: "https://senders.yahooinc.com/best-practices/",
  stsRecord: RFC(8461, "section-3.1"),
  stsPolicy: RFC(8461, "section-3.2"),
  stsFetch: RFC(8461, "section-3.3"),
  stsMatch: RFC(8461, "section-4.1"),
  stsModes: RFC(8461, "section-5"),
  tlsRpt: RFC(8460, "section-3"),
  bimi: "https://bimigroup.org/implementation-guide/",
});

// ── Text and names ──────────────────────────────────────────────────────────

/** True for control, bidi, zero-width and tag characters, which must not reach a terminal. */
const hidden = (c) =>
  c < 32 ||
  (c >= 127 && c <= 159) ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x2028 && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x2069) ||
  c === 0x061c ||
  c === 0xfeff ||
  (c >= 0xe0000 && c <= 0xe007f);

/** DNS text as one printable line, cut at MAX_ECHO_CHARS. Never echo DNS text without it. */
function show(value) {
  const s = String(value);
  let out = "";
  let n = 0;
  for (const ch of s) {
    if (n === MAX_ECHO_CHARS) return `${out}… (cut; ${s.length} characters)`;
    out += hidden(ch.codePointAt(0) ?? 0) ? "?" : ch;
    n++;
  }
  return out;
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// SPF targets such as _spf.example.com hold underscores; mail domains and selectors do not.
const LABEL_US = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

/**
 * A host name in lower-case ASCII without a trailing dot, or null. Refuses a scheme, path,
 * port, user, IP address, single label and numeric top-level label.
 * @param {unknown} input
 * @param {{underscore?: boolean}} [o]
 */
function hostName(input, { underscore = false } = {}) {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (!s || s.length > 1024 || /[/:@\s[\]?#\\%]/.test(s)) return null;
  s = s.replace(/\.$/, "");
  if (isIP(s)) return null;
  const ascii = [...s].some((ch) => (ch.codePointAt(0) ?? 0) > 126)
    ? domainToASCII(s)
    : s.toLowerCase();
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split(".");
  if (labels.length < 2 || /^\d+$/.test(labels[labels.length - 1])) return null;
  const re = underscore ? LABEL_US : LABEL;
  return labels.every((l) => re.test(l)) ? ascii : null;
}

/** A DKIM selector: one or more letter-digit-hyphen labels, as in the s= example of RFC 6376 §3.6.2.1. */
function selectorOf(input) {
  if (typeof input !== "string" || !input || input.length > 253) return null;
  const s = input.toLowerCase();
  return s.split(".").every((l) => LABEL.test(l)) ? s : null;
}

/** A tag=value list (DMARC, DKIM, MTA-STS, TLS-RPT) in a Map, so no tag name touches a prototype. */
function tagList(text) {
  const tags = new Map();
  const order = [];
  const repeated = [];
  for (const part of text.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const name = part.slice(0, at).trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(name)) continue;
    if (tags.has(name)) {
      repeated.push(name);
      continue;
    }
    tags.set(name, part.slice(at + 1).trim());
    order.push(name);
  }
  return { tags, order, repeated };
}

/** The common guard of every parser: a string no longer than `max`. */
function tooLong(text, max, errors) {
  if (typeof text !== "string") {
    errors.push("not a string");
    return true;
  }
  if (text.length > max) {
    errors.push(`longer than ${max} characters; not parsed`);
    return true;
  }
  return false;
}

/**
 * Whether the first tag of `text` is `name=value` (the version tag of most mail records). The
 * tag name is matched without case, as tagList() reads it: in RFC 9989's ABNF `"v"` is a quoted
 * string, which ABNF matches case-insensitively, while the value `%s"DMARC1"` is case-sensitive.
 */
const firstTag = (text, name, value) => {
  const head = String(text).slice(0, 64).split(";")[0];
  const at = head.indexOf("=");
  return (
    at > 0 && head.slice(0, at).trim().toLowerCase() === name && head.slice(at + 1).trim() === value
  );
};

// ── Parsers ─────────────────────────────────────────────────────────────────

const MECHANISMS = new Set(["all", "include", "a", "mx", "ptr", "ip4", "ip6", "exists"]);
/** RFC 7208 §4.6.4: the terms that cause DNS queries (redirect is the modifier). */
const COUNTED = new Set(["include", "a", "mx", "ptr", "exists"]);
const isSpf = (s) => /^v=spf1(?: |$)/i.test(String(s).slice(0, 7));

/**
 * An SPF record (RFC 7208): its mechanisms and modifiers in order, and its syntax errors.
 * @param {string} text
 */
export function parseSpf(text) {
  /** @type {{valid: boolean, terms: {kind: string, name: string, qualifier?: string, domain?: string|null, arg?: string|null, value?: string}[], errors: string[]}} */
  const out = { valid: false, terms: [], errors: [] };
  if (tooLong(text, MAX_RECORD_CHARS, out.errors)) return out;
  if (!isSpf(text)) {
    out.errors.push('does not begin with "v=spf1"');
    return out;
  }
  out.valid = true;
  const once = new Map();
  // §4.6.1: terms are separated by one or more SP characters.
  for (const raw of text.slice(6).split(" ")) {
    if (!raw) continue;
    const mod = /^([A-Za-z][A-Za-z0-9_.-]*)=(.*)$/.exec(raw);
    if (mod) {
      const name = mod[1].toLowerCase();
      if (name === "redirect" || name === "exp") {
        once.set(name, (once.get(name) ?? 0) + 1);
        if (once.get(name) === 2) out.errors.push(`"${name}" appears more than once`);
        if (!mod[2]) out.errors.push(`"${name}=" has no domain`);
      }
      out.terms.push({ kind: "modifier", name, value: mod[2] });
      continue;
    }
    const m = /^([+\-~?]?)([A-Za-z0-9]+)(.*)$/.exec(raw);
    const name = m?.[2].toLowerCase() ?? "";
    const rest = m?.[3] ?? "";
    if (!m || !MECHANISMS.has(name) || (rest && rest[0] !== ":" && rest[0] !== "/")) {
      out.errors.push(`"${show(raw)}" is not a mechanism or modifier`);
      continue;
    }
    let domain = null;
    if (rest.startsWith(":")) {
      const value = rest.slice(1);
      if (name === "ip4" || name === "ip6") {
        if (isIP(value.split("/")[0]) !== (name === "ip4" ? 4 : 6))
          out.errors.push(`"${show(raw)}" is not an ${name} address`);
      } else if (name === "all") {
        out.errors.push(`"${show(raw)}" takes no argument`);
      } else {
        // A CIDR length follows "/" for a and mx; include, exists and ptr take a domain only.
        domain = name === "a" || name === "mx" ? value.split("/")[0] : value;
        if (!domain) out.errors.push(`"${show(raw)}" has no domain`);
      }
    } else if (name === "include" || name === "exists" || name === "ip4" || name === "ip6") {
      out.errors.push(`"${show(raw)}" needs a value after ":"`);
    } else if (rest && name !== "a" && name !== "mx") {
      out.errors.push(`"${show(raw)}" is not a mechanism or modifier`);
    }
    out.terms.push({
      kind: "mechanism",
      qualifier: m[1] || "+",
      name,
      domain: domain || null,
      arg: rest || null,
    });
  }
  return out;
}

/**
 * A DMARC record (RFC 9989 §4.7; `pct` from RFC 7489 §6.3). Valid when its first tag is
 * v=DMARC1. Policy values are lower-cased; `pct` stays the text it was.
 * @param {string} text
 */
export function parseDmarc(text) {
  const out = {
    valid: false,
    p: null,
    sp: null,
    np: null,
    rua: [],
    pct: null,
    t: null,
    adkim: null,
    aspf: null,
    errors: [],
  };
  if (tooLong(text, MAX_RECORD_CHARS, out.errors)) return out;
  const { tags, order, repeated } = tagList(text);
  if (order[0] !== "v" || tags.get("v") !== "DMARC1") {
    out.errors.push('does not begin with "v=DMARC1"');
    return out;
  }
  out.valid = true;
  const low = (k) => (tags.has(k) ? tags.get(k).toLowerCase() : null);
  out.p = low("p");
  out.sp = low("sp");
  out.np = low("np");
  out.t = low("t");
  out.adkim = low("adkim");
  out.aspf = low("aspf");
  out.pct = tags.has("pct") ? tags.get("pct") : null;
  out.rua = tags.has("rua")
    ? tags
        .get("rua")
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean)
    : [];
  for (const k of repeated) out.errors.push(`"${k}" appears more than once`);
  return out;
}

/** The size of an RSA key, or why it cannot be read. RFC 6376 §3.6.1 names RSAPublicKey; keys in the wild are SubjectPublicKeyInfo, so both are tried. */
function rsaBits(der) {
  let code = "";
  for (const type of /** @type {const} */ (["spki", "pkcs1"])) {
    try {
      const key = createPublicKey({ key: der, format: "der", type });
      if (key.asymmetricKeyType !== "rsa")
        return { error: `holds a ${show(key.asymmetricKeyType)} key, not an RSA key` };
      return { bits: key.asymmetricKeyDetails?.modulusLength ?? null };
    } catch (err) {
      // Only the code is kept: OpenSSL's message adds nothing a site owner can act on.
      code = typeof err?.code === "string" ? ` (${show(err.code)})` : "";
    }
  }
  return { error: `is not a readable RSA public key${code}` };
}

/**
 * A DKIM key record (RFC 6376 §3.6.1; Ed25519 from RFC 8463 §4.2). `bits` is the RSA modulus
 * size read from p=; `valid` means the key can verify a signature.
 * @param {string} text
 */
export function parseDkimKey(text) {
  const out = {
    valid: false,
    version: null,
    keyType: "rsa",
    revoked: false,
    bits: null,
    testing: false,
    errors: [],
  };
  if (tooLong(text, MAX_RECORD_CHARS, out.errors)) return out;
  const { tags, order } = tagList(text);
  if (tags.has("v")) {
    out.version = show(tags.get("v"));
    if (order[0] !== "v") out.errors.push('"v=" is not the first tag');
    if (tags.get("v") !== "DKIM1") out.errors.push(`v=${out.version} is not "DKIM1"`);
  }
  out.keyType = show((tags.get("k") ?? "rsa").toLowerCase());
  out.testing = (tags.get("t") ?? "").split(":").some((f) => f.trim().toLowerCase() === "y");
  if (!tags.has("p")) {
    out.errors.push("no p= tag (the public key)");
    return out;
  }
  // Folding white space may sit inside the base64 value.
  const p = tags.get("p").replace(/\s+/g, "");
  if (!p) {
    out.revoked = true;
    return out;
  }
  if (out.keyType === "rsa" || out.keyType === "ed25519") {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(p)) {
      out.errors.push(
        `p= is not base64, so it is not a readable ${out.keyType === "rsa" ? "RSA" : "Ed25519"} public key`,
      );
    } else if (out.keyType === "rsa") {
      const r = rsaBits(Buffer.from(p, "base64"));
      if (r.error) out.errors.push(`p= ${r.error}`);
      else out.bits = r.bits;
    } else {
      const n = Buffer.from(p, "base64").length;
      if (n !== ED25519_KEY_BYTES) out.errors.push(`p= is ${n} bytes; an Ed25519 key is 32 bytes`);
    }
  }
  out.valid =
    !out.errors.length &&
    (out.keyType === "ed25519" || (out.keyType === "rsa" && (out.bits ?? 0) >= RSA_MIN_BITS));
  return out;
}

/**
 * An `_mta-sts` TXT record (RFC 8461 §3.1): v=STSv1 first and an id of 1 to 32 letters and digits.
 * @param {string} text
 */
export function parseMtaSts(text) {
  const out = { valid: false, id: null, errors: [] };
  if (tooLong(text, MAX_RECORD_CHARS, out.errors)) return out;
  const { tags, order } = tagList(text);
  if (!text.startsWith("v=STSv1") || order[0] !== "v" || tags.get("v") !== "STSv1") {
    out.errors.push('does not begin with "v=STSv1"');
    return out;
  }
  const id = tags.get("id");
  if (!id) out.errors.push("no id= tag, which RFC 8461 §3.1 requires");
  else if (!/^[A-Za-z0-9]{1,32}$/.test(id))
    out.errors.push(`id=${show(id)} is not 1 to 32 letters and digits`);
  out.id = id ? show(id) : null;
  out.valid = !out.errors.length;
  return out;
}

const MODES = ["enforce", "testing", "none"];

/**
 * An MTA-STS policy file (RFC 8461 §3.2): `key: value` lines; unknown keys are ignored, and a
 * repeated key other than mx keeps its first value.
 * @param {string} text
 */
export function parseMtaStsPolicy(text) {
  const out = { version: null, mode: null, maxAge: null, mx: [], repeated: [], errors: [] };
  if (tooLong(text, MAX_POLICY_BYTES, out.errors)) return out;
  if (Buffer.byteLength(text) > MAX_POLICY_BYTES) {
    out.errors.push(`larger than ${MAX_POLICY_BYTES} bytes; not parsed`);
    return out;
  }
  const seen = new Map();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (key === "mx") out.mx.push(value);
    else if (key === "version" || key === "mode" || key === "max_age") {
      if (seen.has(key)) out.repeated.push(key);
      else seen.set(key, value);
    }
  }
  const version = seen.get("version");
  const mode = seen.get("mode");
  const age = seen.get("max_age");
  out.version = version === undefined ? null : show(version);
  out.mode = mode === undefined ? null : show(mode);
  if (version === undefined) out.errors.push('there is no "version" line');
  else if (version !== "STSv1") out.errors.push(`version ${show(version)} is not "STSv1"`);
  if (mode === undefined) out.errors.push('there is no "mode" line');
  else if (!MODES.includes(mode))
    out.errors.push(`mode ${show(mode)} is not enforce, testing or none`);
  if (age === undefined) out.errors.push('there is no "max_age" line');
  else if (!/^\d{1,10}$/.test(age) || Number(age) > MAX_POLICY_AGE)
    out.errors.push(`max_age ${show(age)} is not a number of seconds up to ${MAX_POLICY_AGE}`);
  else out.maxAge = Number(age);
  if (!out.mx.length && mode !== "none")
    out.errors.push('there is no mx: line; one is required unless the mode is "none"');
  return out;
}

/**
 * An `_smtp._tls` TXT record (RFC 8460 §3): v=TLSRPTv1 first and a rua of mailto: or https: URIs.
 * @param {string} text
 */
export function parseTlsRpt(text) {
  const out = { valid: false, rua: [], errors: [] };
  if (tooLong(text, MAX_RECORD_CHARS, out.errors)) return out;
  const { tags, order } = tagList(text);
  if (!text.startsWith("v=TLSRPTv1") || order[0] !== "v" || tags.get("v") !== "TLSRPTv1") {
    out.errors.push('does not begin with "v=TLSRPTv1"');
    return out;
  }
  if (!tags.get("rua")) out.errors.push("no rua= tag, which RFC 8460 §3 requires");
  else
    for (const uri of tags
      .get("rua")
      .split(",")
      .map((u) => u.trim())) {
      if (/^(?:mailto|https):\S/i.test(uri)) out.rua.push(show(uri));
      else out.errors.push(`rua ${show(uri)} is not a mailto: or https: URI`);
    }
  out.valid = !out.errors.length;
  return out;
}

// ── DNS ─────────────────────────────────────────────────────────────────────

/** An error's upper-case code only; its message may hold anything. */
const codeOf = (err) =>
  typeof err?.code === "string" && /^[A-Z][A-Z0-9_]{1,30}$/.test(err.code) ? err.code : "EDNS";

/** @typedef {{ok: boolean, data?: any, code?: string}} Answer `data` when ok, else `code`. */

/**
 * One DNS question, raced against a ref'd timer that is always cleared, so a resolver that never
 * answers still ends the audit. Never throws.
 * @returns {Promise<Answer>}
 */
async function ask(a, method, name) {
  if (typeof a.resolver?.[method] !== "function") return { ok: false, code: "ENOTIMP" };
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, code: "ETIMEOUT" }), a.dnsMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => a.resolver[method](name))
        .then(
          (data) => ({ ok: true, data }),
          (err) => ({ ok: false, code: codeOf(err) }),
        ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * TXT records at `name`, each with its strings joined, at most MAX_TXT_RECORDS.
 * @returns {Promise<Answer>}
 */
async function txt(a, name) {
  const r = await ask(a, "resolveTxt", name);
  if (!r.ok) return r;
  if (!Array.isArray(r.data)) return { ok: false, code: "EBADRESP" };
  return {
    ok: true,
    data: r.data
      .slice(0, MAX_TXT_RECORDS)
      .map((chunks) => (Array.isArray(chunks) ? chunks.map(String).join("") : String(chunks))),
  };
}

/** RFC 7208 §4.6.4: an answer with no records, or a name that does not exist. */
const isVoid = (r) =>
  r.ok
    ? Array.isArray(r.data) && r.data.length === 0
    : r.code === "ENOTFOUND" || r.code === "ENODATA";

// ── Checks ──────────────────────────────────────────────────────────────────

async function checkMx(a) {
  const r = await ask(a, "resolveMx", a.domain);
  if (!r.ok && r.code === "ENOTFOUND") {
    a.add(
      "error",
      "mx",
      `${a.domain} does not exist in DNS (the MX query answered ENOTFOUND); mail to it fails, so nothing else was checked.`,
      SOURCES.smtp,
    );
    return false;
  }
  if (isVoid(r)) {
    a.add(
      "warn",
      "mx",
      `${a.domain} has no MX record, so senders treat the domain itself as its mail host (an implicit MX, RFC 5321 §5.1); publish MX records for the hosts that receive its mail.`,
      SOURCES.smtp,
    );
    return true;
  }
  if (!r.ok || !Array.isArray(r.data)) {
    a.add(
      "warn",
      "mx",
      `the MX query for ${a.domain} failed (${r.ok ? "EBADRESP" : r.code}), so its mail hosts are unknown.`,
      SOURCES.smtp,
    );
    return true;
  }
  const list = r.data
    .map((m) => ({
      host: String(m?.exchange ?? "")
        .toLowerCase()
        .replace(/\.$/, ""),
      priority: Number(m?.priority),
    }))
    .sort((x, y) => x.priority - y.priority);
  // RFC 7505 §3: a null MX is preference 0 with exchange "." (node:dns gives ""). An empty
  // exchange at another preference is not one; it is reported on its own below.
  const empty = list.filter((m) => m.host === "");
  const nulls = empty.filter((m) => m.priority === 0);
  const misplaced = empty.filter((m) => m.priority !== 0);
  if (nulls.length && list.length === 1) {
    a.summary.mx.nullMx = true;
    a.add(
      "info",
      "mx",
      `${a.domain} publishes a null MX (RFC 7505): it accepts no mail.`,
      SOURCES.nullMx,
    );
  } else if (nulls.length) {
    a.add(
      "error",
      "mx",
      `${a.domain} publishes a null MX next to ${list.length - nulls.length} other MX record(s); RFC 7505 §3 says a domain with a null MX MUST NOT publish any other MX.`,
      SOURCES.nullMx,
    );
  }
  if (misplaced.length)
    a.add(
      "warn",
      "mx",
      `${a.domain} has an MX record with an empty exchange (".") at preference ${misplaced.map((m) => (Number.isFinite(m.priority) ? m.priority : "?")).join(", ")}; that is not a null MX, which RFC 7505 §3 defines as a single MX of preference 0 with exchange ".". Set the preference to 0 to say the domain accepts no mail, or remove the record.`,
      SOURCES.nullMx,
    );
  a.mxHosts = [...new Set(list.filter((m) => m.host).map((m) => m.host))].slice(0, MAX_MX_HOSTS);
  a.summary.mx.hosts = a.mxHosts.map(show);
  return true;
}

/** A DNS query made by the SPF walk, or null when the walk's query budget is spent. */
async function spfAsk(a, w, method, name) {
  if (w.queries >= MAX_SPF_QUERIES) {
    w.truncated = true;
    return null;
  }
  w.queries++;
  return method === "resolveTxt" ? txt(a, name) : ask(a, method, name);
}

/**
 * Walk one SPF record and what it includes or redirects to. `role` is "top" (the domain's own
 * record), "redirect" (its policy is the domain's) or "include".
 */
async function walkSpf(a, w, record, chain, role) {
  const here = chain[chain.length - 1];
  const p = parseSpf(record);
  if (!p.valid) {
    a.add(
      "error",
      "spf",
      `the SPF record of ${here} is ${record.length} characters, longer than ${MAX_RECORD_CHARS} (the most this audit reads), so it was not checked.`,
      SOURCES.spfRecords,
    );
    w.unread = true;
    return;
  }
  for (const e of p.errors)
    a.add(
      "error",
      "spf",
      `the SPF record of ${here} has a syntax error, so receivers return "permerror" (RFC 7208 §4.6): ${e}.`,
      e.includes("more than once") ? SOURCES.spfModifiers : SOURCES.spfSyntax,
    );
  const allAt = p.terms.findIndex((t) => t.kind === "mechanism" && t.name === "all");
  const live = allAt < 0 ? p.terms : p.terms.slice(0, allAt + 1);
  const all = allAt < 0 ? null : p.terms[allAt];
  const redirect = p.terms.find((t) => t.kind === "modifier" && t.name === "redirect");
  if (role !== "include") {
    if (all && p.terms.slice(allAt + 1).some((t) => t.kind === "mechanism"))
      a.add(
        "warn",
        "spf",
        `the SPF record of ${here} has mechanisms after "${all.qualifier}all"; RFC 7208 §5.1 says they MUST be ignored.`,
        SOURCES.spfAll,
      );
    if (all && redirect)
      a.add(
        "warn",
        "spf",
        `the SPF record of ${here} has both "all" and "redirect="; the redirect is ignored (RFC 7208 §5.1).`,
        SOURCES.spfAll,
      );
    if (all?.qualifier === "+")
      a.add(
        "error",
        "spf",
        `the SPF record of ${here} ends in "+all" (a bare "all" means the same), so every host on the internet passes SPF for ${a.domain}.`,
        SOURCES.spfAll,
      );
    else if (all?.qualifier === "?")
      a.add(
        "warn",
        "spf",
        `the SPF record of ${here} ends in "?all", so hosts it does not list get "neutral" rather than "fail" or "softfail".`,
        SOURCES.spfDefault,
      );
    else if (!all && !redirect)
      a.add(
        "warn",
        "spf",
        `the SPF record of ${here} has neither "all" nor "redirect=", so hosts it does not list get "neutral" (RFC 7208 §4.7); end it with "-all" or "~all".`,
        SOURCES.spfDefault,
      );
    if (live.some((t) => t.kind === "mechanism" && t.name === "ptr"))
      a.add(
        "warn",
        "spf",
        `the SPF record of ${here} uses "ptr", which RFC 7208 §5.5 says SHOULD NOT be published.`,
        SOURCES.spfPtr,
      );
  } else if (all?.qualifier === "+") {
    a.add(
      "error",
      "spf",
      `include:${here} ends in "+all", so every host matches that include and passes SPF for ${a.domain} (RFC 7208 §5.2).`,
      SOURCES.spfInclude,
    );
  }

  for (const t of live) {
    if (t.kind !== "mechanism" || !COUNTED.has(t.name)) continue;
    w.lookups++;
    if (t.name === "ptr") continue; // its query depends on the connecting address
    const target = t.domain ?? (t.name === "a" || t.name === "mx" ? here : null);
    if (target === null) continue; // a syntax error, reported above
    if (target.includes("%")) {
      w.macros++;
      continue;
    }
    const host = hostName(target, { underscore: true });
    if (!host) {
      a.add(
        "error",
        "spf",
        `${t.name}:${show(target)} in the SPF record of ${here} is not a domain name.`,
        SOURCES.spfSyntax,
      );
      continue;
    }
    if (t.name === "include") {
      await followSpf(a, w, host, chain, "include", "include");
    } else if (t.name === "a") {
      const r4 = await spfAsk(a, w, "resolve4", host);
      const r6 = r4 && (await spfAsk(a, w, "resolve6", host));
      if (r4 && r6 && isVoid(r4) && isVoid(r6)) w.voids++;
    } else if (t.name === "mx") {
      const r = await spfAsk(a, w, "resolveMx", host);
      if (r && isVoid(r)) w.voids++;
      else if (r?.ok && Array.isArray(r.data) && r.data.length > MAX_MX_PER_TERM)
        a.add(
          "error",
          "spf",
          `mx:${host} in the SPF record of ${here} has ${r.data.length} MX records; RFC 7208 §4.6.4 says one mx term MUST NOT query more than ${MAX_MX_PER_TERM}, else "permerror".`,
          SOURCES.spfLimits,
        );
    } else {
      // §5.7: exists is "a DNS A RR lookup (even when the connection type is IPv6)".
      const r = await spfAsk(a, w, "resolve4", host);
      if (r && isVoid(r)) w.voids++;
    }
  }
  // §5.1: a redirect next to "all" is ignored, so only a record without "all" follows it.
  if (!all && redirect) {
    w.lookups++;
    if (redirect.value.includes("%")) {
      w.macros++;
      return;
    }
    const host = hostName(redirect.value, { underscore: true });
    if (!host) {
      a.add(
        "error",
        "spf",
        `redirect=${show(redirect.value)} in the SPF record of ${here} is not a domain name, so receivers return "permerror" (RFC 7208 §6.1).`,
        SOURCES.spfRedirect,
      );
      return;
    }
    await followSpf(a, w, host, chain, role === "include" ? "include" : "redirect", "redirect");
  }
}

/** Follow an include or redirect to `host`, unless it closes a loop or passes a cap. */
async function followSpf(a, w, host, chain, role, how) {
  const label = how === "include" ? `include:${host}` : `redirect=${host}`;
  if (chain.includes(host)) {
    const path = [...chain, host].join(" → ");
    if (!w.loops.has(path))
      a.add(
        "error",
        "spf",
        `SPF ${how} loop: ${path}. A receiver follows it until it passes ${MAX_SPF_LOOKUPS} lookups and returns "permerror" (RFC 7208 §4.6.4).`,
        SOURCES.spfLimits,
      );
    w.loops.add(path);
    return;
  }
  if (chain.length > MAX_SPF_DEPTH) {
    w.truncated = true;
    return;
  }
  const r = await spfAsk(a, w, "resolveTxt", host);
  if (!r) return;
  if (isVoid(r)) w.voids++;
  if (!r.ok && !isVoid(r)) {
    a.add(
      "warn",
      "spf",
      `${label} could not be read (${r.code}), so a receiver gets "temperror" for ${a.domain} (RFC 7208 §4.4).`,
      SOURCES.spfDns,
    );
    return;
  }
  const records = r.ok ? r.data.filter(isSpf) : [];
  if (records.length !== 1) {
    a.add(
      "error",
      "spf",
      records.length
        ? `${label} has ${records.length} SPF records, so a receiver returns "permerror" (RFC 7208 §4.5).`
        : `${label} has no SPF record, so a receiver returns "permerror" for ${a.domain} (RFC 7208 §${how === "include" ? "5.2" : "6.1"}).`,
      records.length
        ? SOURCES.spfRecords
        : how === "include"
          ? SOURCES.spfInclude
          : SOURCES.spfRedirect,
    );
    return;
  }
  await walkSpf(a, w, records[0], [...chain, host], role);
}

async function checkSpf(a) {
  const w = {
    lookups: 0,
    voids: 0,
    queries: 0,
    macros: 0,
    truncated: false, // a depth or query cap was hit
    unread: false, // a record was too long to parse
    loops: new Set(),
  };
  const s = a.summary.spf;
  const r = await spfAsk(a, w, "resolveTxt", a.domain);
  if (r && !r.ok && !isVoid(r)) {
    a.add(
      "warn",
      "spf",
      `the TXT query for ${a.domain} failed (${r.code}), so SPF was not checked; receivers that see this get "temperror" (RFC 7208 §4.4).`,
      SOURCES.spfDns,
    );
    s.complete = false;
    return;
  }
  const records = r?.ok ? r.data.filter(isSpf) : [];
  if (records.length !== 1) {
    a.add(
      "error",
      "spf",
      records.length
        ? `${a.domain} has ${records.length} SPF records; a receiver returns "permerror" when it finds more than one (RFC 7208 §3.2, §4.5).`
        : `${a.domain} has no SPF record (a TXT record beginning "v=spf1"), so receivers cannot tell which hosts may send its mail.`,
      SOURCES.spfRecords,
    );
    return;
  }
  a.result.spf = true;
  s.record = show(records[0]);
  await walkSpf(a, w, records[0], [a.domain], "top");
  s.lookups = w.lookups;
  s.voidLookups = w.voids;
  s.complete = !w.truncated && !w.unread;
  if (w.lookups > MAX_SPF_LOOKUPS)
    a.add(
      "error",
      "spf",
      `SPF for ${a.domain} needs ${w.lookups}${s.complete ? "" : " or more"} lookups (include, a, mx, ptr, exists and redirect, counted through every include as if each term is evaluated); RFC 7208 §4.6.4 allows ${MAX_SPF_LOOKUPS} and a receiver returns "permerror" past that.`,
      SOURCES.spfLimits,
    );
  if (w.voids > MAX_VOID_LOOKUPS)
    a.add(
      "error",
      "spf",
      `SPF for ${a.domain} has ${w.voids} void lookups (names that answer with no record); RFC 7208 §4.6.4 recommends a limit of ${MAX_VOID_LOOKUPS}, and exceeding it gives "permerror".`,
      SOURCES.spfLimits,
    );
  if (w.truncated)
    a.add(
      "warn",
      "spf",
      `the SPF walk stopped at ${MAX_SPF_DEPTH} levels or ${MAX_SPF_QUERIES} DNS queries, so the lookup count (${w.lookups}) is a lower bound.`,
      SOURCES.spfLimits,
    );
  if (w.macros)
    a.add(
      "info",
      "spf",
      `${w.macros} SPF term(s) name a macro (%{…}); each was counted as a lookup but not followed, because its name depends on the message.`,
      SOURCES.spfLimits,
    );
}

async function checkDkim(a) {
  if (!a.selectors.length) {
    a.add(
      "info",
      "dkim",
      "DKIM was not checked: no selector was given. A selector is chosen by the signer and appears only in the s= tag of each DKIM-Signature, so it cannot be listed from DNS; pass the selectors from a message's headers.",
      SOURCES.dkimName,
    );
    return;
  }
  for (const selector of a.selectors) {
    const name = `${selector}._domainkey.${a.domain}`;
    const entry = { selector, status: "missing", keyType: null, bits: null };
    a.summary.dkim.push(entry);
    const r = await txt(a, name);
    if (isVoid(r)) {
      a.add("error", "dkim", `there is no DKIM key at ${name}.`, SOURCES.dkimName);
      continue;
    }
    if (!r.ok) {
      entry.status = "error";
      a.add("warn", "dkim", `the DKIM query for ${name} failed (${r.code}).`, SOURCES.dkimName);
      continue;
    }
    if (r.data.length > 1)
      a.add(
        "warn",
        "dkim",
        `${name} holds ${r.data.length} key records; this audit judges the first.`,
        SOURCES.dkimName,
      );
    const k = parseDkimKey(r.data[0]);
    entry.keyType = k.keyType;
    entry.bits = k.bits;
    entry.status = k.valid ? "ok" : k.revoked ? "revoked" : "invalid";
    for (const e of k.errors)
      a.add("error", "dkim", `the DKIM key at ${name}: ${e}.`, SOURCES.dkimRecord);
    if (!tagList(r.data[0].slice(0, MAX_RECORD_CHARS)).tags.has("p")) continue;
    if (k.revoked)
      a.add(
        "error",
        "dkim",
        `the DKIM key at ${name} has an empty p=, which means the key has been revoked (RFC 6376 §3.6.1).`,
        SOURCES.dkimRecord,
      );
    else if (k.keyType === "rsa" && k.bits !== null && k.bits < RSA_MIN_BITS)
      a.add(
        "error",
        "dkim",
        `the RSA key at ${name} has ${k.bits} bits; RFC 8301 §3.2 says signers MUST use at least ${RSA_MIN_BITS} bits.`,
        SOURCES.rsaSize,
      );
    else if (k.keyType === "rsa" && k.bits !== null && k.bits < RSA_GOOD_BITS)
      a.add(
        "warn",
        "dkim",
        `the RSA key at ${name} has ${k.bits} bits; RFC 8301 §3.2 says signers SHOULD use at least ${RSA_GOOD_BITS}, and Google recommends a 2048-bit key.`,
        SOURCES.rsaSize,
      );
    else if (k.keyType !== "rsa" && k.keyType !== "ed25519")
      a.add(
        "warn",
        "dkim",
        `the DKIM key at ${name} has k=${k.keyType}; RFC 6376 and RFC 8463 define only rsa and ed25519, and verifiers ignore key types they do not recognise.`,
        SOURCES.dkimRecord,
      );
    if (k.testing)
      a.add(
        "warn",
        "dkim",
        `the DKIM key at ${name} has t=y: the domain is testing DKIM, and verifiers MUST NOT treat its mail differently from unsigned mail (RFC 6376 §3.6.1).`,
        SOURCES.dkimRecord,
      );
  }
  a.result.dkim = a.summary.dkim.some((d) => d.status === "ok") ? "ok" : "missing";
}

const POLICIES = ["none", "quarantine", "reject"];
/**
 * A DMARC reporting URI receivers can use: RFC 9989 §4.10.1 asks for "at least one
 * syntactically valid reporting URI" in rua (read 2026-11-30). Here that is a mailto: with an
 * address, or an https: URI. The "!size" suffix of RFC 7489 is accepted, as RFC 9989's ABNF still
 * lists the obsolete form. Each class excludes the character that ends it, so the match is linear.
 */
const REPORT_URI =
  /^(?:mailto:[^\s@,;!]+@[^\s@,;!]+|https:\/\/[^\s,;!/][^\s,;!]*)(?:!\d+[kmgt]?)?$/i;

async function checkDmarc(a) {
  const name = `_dmarc.${a.domain}`;
  const r = await txt(a, name);
  if (!r.ok && !isVoid(r)) {
    a.add(
      "warn",
      "dmarc",
      `the DMARC query for ${name} failed (${r.code}).`,
      SOURCES.dmarcDiscovery,
    );
    return;
  }
  const records = (r.ok ? r.data : []).filter((s) => firstTag(s, "v", "DMARC1"));
  if (!records.length) {
    const deep = a.domain.split(".").length >= 3;
    a.add(
      deep ? "warn" : "error",
      "dmarc",
      deep
        ? `there is no DMARC record at ${name}; receivers may use a parent domain's record (RFC 9989 §4.10), which this audit does not check.`
        : `${a.domain} has no DMARC record at ${name}.`,
      SOURCES.dmarcDiscovery,
    );
    return;
  }
  if (records.length > 1) {
    a.add(
      "error",
      "dmarc",
      `${name} has ${records.length} DMARC records; receivers discard them all (RFC 9989 §4.10; RFC 7489 §6.6.3).`,
      SOURCES.dmarcDiscovery,
    );
    return;
  }
  const d = parseDmarc(records[0]);
  if (!d.valid) {
    a.add(
      "error",
      "dmarc",
      `the DMARC record at ${name} is ${records[0].length} characters, longer than ${MAX_RECORD_CHARS} (the most this audit reads), so it was not checked.`,
      SOURCES.dmarcTags,
    );
    return;
  }
  const s = a.summary.dmarc;
  const pOk = POLICIES.includes(d.p ?? "");
  const pct = d.pct !== null && /^\d{1,3}$/.test(d.pct) ? Number(d.pct) : null;
  s.record = show(records[0]);
  s.p = pOk ? d.p : null;
  s.rua = d.rua.some((u) => REPORT_URI.test(u));
  s.pct = pct;
  s.testing = d.t === "y";
  s.adkim = d.adkim === "s" ? "s" : "r";
  s.aspf = d.aspf === "s" ? "s" : "r";
  a.result.dmarc = { usable: pOk || s.rua, p: pOk ? d.p : s.rua ? "none" : null, pct };

  // The parser's own errors, such as a repeated tag: this audit reads the first value, and RFC
  // 9989 does not say which one a receiver uses.
  for (const e of d.errors)
    a.add(
      "warn",
      "dmarc",
      `the DMARC record at ${name}: ${e}; this audit read the first value, and receivers may read another, so keep one.`,
      SOURCES.dmarcTags,
    );

  if (!pOk)
    a.add(
      s.rua ? "warn" : "error",
      "dmarc",
      s.rua
        ? `the DMARC record at ${name} has no valid p= tag; with a rua= present, receivers act as if it said p=none (RFC 9989 §4.10.1).`
        : `the DMARC record at ${name} has no valid p= tag and no rua= with a valid mailto: or https: URI; RFC 9989 §4.10.1 says receivers then apply no DMARC processing.`,
      SOURCES.dmarcNoPolicy,
    );
  else if (d.p === "none")
    a.add(
      "warn",
      "dmarc",
      `the DMARC record at ${name} has p=none: it asks receivers for no action on mail that fails DMARC (monitoring only). Google and Yahoo accept p=none from bulk senders; move to quarantine or reject once the reports are clean.`,
      SOURCES.dmarcTags,
    );
  for (const tag of ["sp", "np"])
    if (d[tag] !== null && !POLICIES.includes(d[tag]))
      a.add(
        "warn",
        "dmarc",
        `${tag}=${show(d[tag])} in the DMARC record at ${name} is not none, quarantine or reject.`,
        SOURCES.dmarcTags,
      );
  if (!s.rua)
    a.add(
      "warn",
      "dmarc",
      `the DMARC record at ${name} has ${d.rua.length ? `rua=${show(d.rua.join(","))} but no valid mailto: address or https: URI in it` : "no rua="}, so receivers send no aggregate reports (RFC 9989 §4.7); Yahoo "strongly recommends" a rua tag and Google recommends DMARC reports.`,
      SOURCES.dmarcTags,
    );
  if (d.pct !== null && pct !== 100)
    a.add(
      "warn",
      "dmarc",
      `pct=${show(d.pct)} in the DMARC record at ${name}: receivers built on RFC 7489 apply the policy to only that share of failing mail, while RFC 9989 removed pct (Appendix A.6), so its receivers ignore it; use t=y to test instead.`,
      SOURCES.dmarcPct,
    );
  if (d.t === "y")
    a.add(
      "warn",
      "dmarc",
      `t=y in the DMARC record at ${name} asks receivers to apply one level below p= (testing; RFC 9989 §4.7).`,
      SOURCES.dmarcTags,
    );
  for (const tag of ["adkim", "aspf"])
    if (d[tag] !== null && d[tag] !== "r" && d[tag] !== "s")
      a.add(
        "warn",
        "dmarc",
        `${tag}=${show(d[tag])} in the DMARC record at ${name} is not r (relaxed) or s (strict); the default is r.`,
        SOURCES.dmarcTags,
      );
}

/** Google's and Yahoo's sender rules, from what SPF, DKIM and DMARC found. */
function checkSenders(a) {
  const { spf, dkim, dmarc } = a.result;
  if (!spf && dkim !== "ok")
    a.add(
      "error",
      "senders",
      `Google and Yahoo require every sender to set up SPF or DKIM; ${a.domain} has no SPF record${dkim === "unchecked" ? ", and no DKIM selector was given to check" : " and no valid DKIM key at the selectors checked"}.`,
      SOURCES.google,
    );
  const bulk = "Google (for 5,000 or more messages a day) and Yahoo (for bulk senders) require";
  if (!spf)
    a.add(
      "warn",
      "senders",
      `${bulk} both SPF and DKIM; ${a.domain} has no SPF record.`,
      SOURCES.google,
    );
  if (dkim === "missing")
    a.add(
      "warn",
      "senders",
      `${bulk} both SPF and DKIM; no valid DKIM key was found at the selectors checked.`,
      SOURCES.google,
    );
  else if (dkim === "unchecked")
    a.add(
      "info",
      "senders",
      "DKIM could not be confirmed because no selector was given; Google and Yahoo require DKIM from bulk senders.",
      SOURCES.google,
    );
  if (!dmarc?.usable)
    a.add(
      "warn",
      "senders",
      `${bulk} a DMARC record (p=none is enough; Yahoo: "at least p=none"); ${a.domain} has none that receivers can use.`,
      SOURCES.yahoo,
    );
  // Google lists "Use a TLS connection for transmitting email." under the requirements for all
  // senders and for 5,000 or more messages a day (support.google.com/a/answer/81126, 2026-11-30).
  a.add(
    "info",
    "senders",
    "DNS cannot show the rest of Google's and Yahoo's requirements: From: domain alignment with the SPF or DKIM domain (a property of each message), valid forward and reverse DNS for the sending IPs, a spam rate below 0.3%, and one-click unsubscribe for bulk mail. Google also requires every sender to \"Use a TLS connection for transmitting email.\"",
    SOURCES.google,
  );
}

/** Whether an MX host matches an MTA-STS mx pattern (RFC 8461 §4.1: "*." is one label). */
function mxMatches(pattern, host) {
  const p = pattern.toLowerCase().replace(/\.$/, "");
  if (!p.startsWith("*.")) return p === host;
  const suffix = p.slice(1);
  return (
    host.length > suffix.length &&
    host.endsWith(suffix) &&
    !host.slice(0, -suffix.length).includes(".")
  );
}

/** An error's name and upper-case code, never its message, which may hold a URL. */
function describe(err) {
  const name =
    typeof err?.name === "string" && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "Error";
  const code = [err?.cause?.code, err?.code].find(
    (c) => typeof c === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(c),
  );
  return code ? `${name} ${code}` : name;
}

/**
 * GET the MTA-STS policy: no redirects, at most MAX_POLICY_BYTES, within a.timeoutMs.
 * @returns {Promise<{ok: boolean, text?: string, type?: string, message?: string, proxy?: boolean}>}
 */
async function fetchPolicy(a, url, fetchFn) {
  // A plain timer, not AbortSignal.timeout(): that one is unref'd, so a request that holds no
  // socket open could let the process exit before it fired (see src/discover_crux.js). The fetch
  // and every body read race the timer, so a fetch that ignores its signal still settles.
  const controller = new AbortController();
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new DOMException("timed out", "TimeoutError");
      controller.abort(err);
      reject(err);
    }, a.timeoutMs);
  });
  const race = (p) => Promise.race([p, expired]);
  let reader = null;
  let done = false;
  try {
    const res = await race(
      Promise.resolve().then(() =>
        fetchFn(url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { accept: "text/plain" },
        }),
      ),
    );
    const status = Number(res?.status);
    if ((status >= 300 && status < 400) || res?.type === "opaqueredirect")
      return {
        ok: false,
        message: `${url} answered with a redirect (HTTP ${status || "3xx"}); RFC 8461 §3.3 says senders MUST NOT follow it, so they find no policy.`,
      };
    if (status !== 200)
      return {
        ok: false,
        message: `${url} answered HTTP ${Number.isFinite(status) ? status : "?"}; only a 200 answer is a valid policy (RFC 8461 §3.3).`,
      };
    const type = String(res.headers?.get?.("content-type") ?? "");
    const tooBig = {
      ok: false,
      message: `the MTA-STS policy at ${url} is larger than ${MAX_POLICY_BYTES} bytes (RFC 8461 §3.3 suggests that limit), so it was not read.`,
    };
    let text = "";
    if (res.body && typeof res.body.getReader === "function") {
      reader = res.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      for (;;) {
        const chunk = await race(reader.read());
        if (chunk.done) break;
        bytes += chunk.value?.byteLength ?? 0;
        if (bytes > MAX_POLICY_BYTES) return tooBig;
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = String(await race(Promise.resolve().then(() => res.text?.() ?? "")));
      if (Buffer.byteLength(text) > MAX_POLICY_BYTES) return tooBig;
    }
    done = true;
    return { ok: true, text, type };
  } catch (err) {
    if (err?.code === PROXY_UNSUPPORTED) {
      // Names only: they come from a fixed list in src/pinned_fetch.js; values may hold credentials.
      const names = (Array.isArray(err.variables) ? err.variables : [])
        .filter((n) => typeof n === "string" && /^[A-Za-z_]{1,40}$/.test(n))
        .join(" and ");
      const host = new URL(url).hostname;
      return {
        ok: false,
        proxy: true,
        message: `the MTA-STS policy was not fetched: ${names || "a proxy variable"} is set, and DNS pinning cannot apply through a proxy. Unset ${names || "the proxy variables"} for this command, or add ${host} to NO_PROXY.`,
      };
    }
    const timedOut =
      err?.name === "TimeoutError" ||
      (controller.signal.aborted && controller.signal.reason?.name === "TimeoutError");
    return {
      ok: false,
      message: timedOut
        ? `${url} did not answer within ${a.timeoutMs} ms.`
        : `could not fetch ${url} (${describe(err)}).`,
    };
  } finally {
    clearTimeout(timer);
    if (!done) {
      controller.abort();
      // Releasing the stream may reject once it is already closed; that is not a failure here.
      reader?.cancel().then(undefined, (err) => err);
    }
  }
}

async function checkMtaSts(a) {
  const name = `_mta-sts.${a.domain}`;
  const s = a.summary.mtaSts;
  const r = await txt(a, name);
  if (!r.ok && !isVoid(r)) {
    a.add(
      "warn",
      "mta-sts",
      `the MTA-STS query for ${name} failed (${r.code}).`,
      SOURCES.stsRecord,
    );
    return;
  }
  const started = (r.ok ? r.data : []).filter((t) => t.startsWith("v=STSv1"));
  if (!started.length) {
    a.add(
      "info",
      "mta-sts",
      `no MTA-STS record at ${name}; MTA-STS is optional and lets the domain ask senders to require TLS to its MX hosts (RFC 8461).`,
      SOURCES.stsRecord,
    );
    return;
  }
  s.record = true;
  const exact = started.filter((t) => t.startsWith("v=STSv1;"));
  if (exact.length !== 1)
    a.add(
      "error",
      "mta-sts",
      `${name} has ${exact.length} MTA-STS records (beginning "v=STSv1;"); unless there is exactly one, senders MUST assume there is no policy (RFC 8461 §3.1).`,
      SOURCES.stsRecord,
    );
  else
    for (const e of parseMtaSts(exact[0]).errors)
      a.add(
        "error",
        "mta-sts",
        `the MTA-STS record at ${name}: ${e}; senders assume there is no policy (RFC 8461 §3.1).`,
        SOURCES.stsRecord,
      );

  const host = `mta-sts.${a.domain}`;
  const answers = [await ask(a, "resolve4", host), await ask(a, "resolve6", host)];
  // Fail closed: the policy is fetched only from a host whose addresses were all checked.
  if (answers.some((x) => !x.ok && x.code === "ENOTIMP")) {
    a.add(
      "warn",
      "mta-sts",
      `the MTA-STS policy was not fetched: the resolver cannot look up both A and AAAA records, so the addresses of ${host} could not be checked.`,
      SOURCES.stsPolicy,
    );
    return;
  }
  const addrs = answers.flatMap((x) => (x.ok && Array.isArray(x.data) ? x.data.map(String) : []));
  if (!addrs.length) {
    const gone = answers.every(isVoid);
    a.add(
      gone ? "error" : "warn",
      "mta-sts",
      gone
        ? `${host} has no address, so senders cannot fetch the MTA-STS policy (RFC 8461 §3.2).`
        : `${host} could not be resolved (${answers.map((x) => (x.ok ? "ok" : x.code)).join(", ")}), so the policy was not fetched.`,
      SOURCES.stsPolicy,
    );
    return;
  }
  const inside = addrs.find((ip) => isPrivateAddress(ip));
  if (inside) {
    a.add(
      "warn",
      "mta-sts",
      `${host} resolves to a private address (${show(inside)}), so the policy was not fetched.`,
      SOURCES.stsPolicy,
    );
    return;
  }

  const url = `https://${host}/.well-known/mta-sts.txt`;
  // The default fetch is pinned to the addresses checked above: it never resolves the host
  // again, so a rebinding DNS server cannot swap in a private address after the check.
  const fetchFn =
    a.fetch ??
    createPinnedFetch({
      resolve: async () => addrs.map((address) => ({ address })),
      transport: a.transport,
    });
  const got = await fetchPolicy(a, url, fetchFn);
  if (got.proxy) {
    // Not the domain's fault: the policy stays "not fetched" and the audit says why.
    a.add("warn", "mta-sts", got.message, SOURCES.stsPolicy);
    return;
  }
  if (!got.ok) {
    s.policy = "failed";
    a.add("error", "mta-sts", got.message, SOURCES.stsFetch);
    return;
  }
  if (!/^text\/plain(?:\s*;|$)/i.test(got.type.trim()))
    a.add(
      "warn",
      "mta-sts",
      `${url} is served as ${got.type ? show(got.type) : "no media type"}; RFC 8461 §3.2 says senders SHOULD check that it is text/plain.`,
      SOURCES.stsPolicy,
    );
  const pol = parseMtaStsPolicy(got.text);
  s.policy = pol.errors.length ? "failed" : "ok";
  for (const e of pol.errors)
    a.add(
      "error",
      "mta-sts",
      `the MTA-STS policy at ${url}: ${e} (RFC 8461 §3.2).`,
      SOURCES.stsPolicy,
    );
  for (const k of new Set(pol.repeated))
    a.add(
      "warn",
      "mta-sts",
      `"${k}" appears more than once in the MTA-STS policy; senders use the first (RFC 8461 §3.2).`,
      SOURCES.stsPolicy,
    );
  const mode = MODES.includes(pol.mode ?? "") ? pol.mode : null;
  s.mode = mode;
  if (mode === "testing" || mode === "none")
    a.add(
      "warn",
      "mta-sts",
      mode === "testing"
        ? `the MTA-STS policy is in "testing" mode, so senders deliver even when TLS or MX checks fail (RFC 8461 §5).`
        : `the MTA-STS policy is in "none" mode, so senders treat the domain as if it had no policy (RFC 8461 §5).`,
      SOURCES.stsModes,
    );
  if ((mode === "enforce" || mode === "testing") && pol.mx.length)
    for (const mx of a.mxHosts)
      if (!pol.mx.some((p) => mxMatches(p, mx)))
        a.add(
          mode === "enforce" ? "error" : "warn",
          "mta-sts",
          `MX host ${show(mx)} matches no mx: line of the MTA-STS policy; ${mode === "enforce" ? "senders enforcing it MUST NOT deliver to that host" : "in testing mode senders still deliver but should report the failure"} (RFC 8461 §4.1, §5).`,
          SOURCES.stsMatch,
        );
}

async function checkTlsRpt(a) {
  const name = `_smtp._tls.${a.domain}`;
  const r = await txt(a, name);
  if (!r.ok && !isVoid(r)) {
    a.add("warn", "tls-rpt", `the TLS-RPT query for ${name} failed (${r.code}).`, SOURCES.tlsRpt);
    return;
  }
  const started = (r.ok ? r.data : []).filter((t) => t.startsWith("v=TLSRPTv1"));
  if (!started.length) {
    a.add(
      "info",
      "tls-rpt",
      `no TLS-RPT record at ${name}; TLS-RPT is optional and asks senders to report TLS failures to the domain (RFC 8460).`,
      SOURCES.tlsRpt,
    );
    return;
  }
  const exact = started.filter((t) => t.startsWith("v=TLSRPTv1;"));
  if (exact.length !== 1) {
    a.add(
      "error",
      "tls-rpt",
      `${name} has ${exact.length} TLS-RPT records (beginning "v=TLSRPTv1;"); unless there is exactly one, senders MUST assume the domain does not use TLS-RPT (RFC 8460 §3).`,
      SOURCES.tlsRpt,
    );
    return;
  }
  const t = parseTlsRpt(exact[0]);
  a.summary.tlsRpt.record = t.valid;
  for (const e of t.errors)
    a.add("error", "tls-rpt", `the TLS-RPT record at ${name}: ${e}.`, SOURCES.tlsRpt);
}

async function checkBimi(a) {
  const name = `default._bimi.${a.domain}`;
  const r = await txt(a, name);
  const records = (r.ok ? r.data : []).filter((t) => firstTag(t, "v", "BIMI1"));
  a.summary.bimi.record = records.length > 0;
  if (!records.length) {
    a.add(
      "info",
      "bimi",
      r.ok || isVoid(r)
        ? `no BIMI record at ${name}; BIMI is optional.`
        : `the BIMI query for ${name} failed (${r.code}); BIMI is optional.`,
      SOURCES.bimi,
    );
    return;
  }
  a.add("info", "bimi", `${name} has a BIMI record: ${show(records[0])}`, SOURCES.bimi);
  const d = a.result.dmarc;
  if (!d || (d.p !== "quarantine" && d.p !== "reject") || (d.pct !== null && d.pct < 100))
    a.add(
      "info",
      "bimi",
      `the BIMI Group's guide asks for DMARC at quarantine or reject and does not accept "none" or a pct under 100; this domain's DMARC policy is ${d?.p ?? "missing"}${d?.pct !== null && d?.pct !== undefined && d.pct < 100 ? ` with pct=${d.pct}` : ""}.`,
      SOURCES.bimi,
    );
}

// ── The audit ───────────────────────────────────────────────────────────────

const LEVELS = { error: 0, warn: 1, info: 2 };
const CHECKS = ["mx", "spf", "dkim", "dmarc", "senders", "mta-sts", "tls-rpt", "bimi"];

/**
 * Audit a domain's mail setup from DNS (and the MTA-STS policy file). Without `fetch`, the
 * policy is fetched through the DNS-pinned fetch of src/pinned_fetch.js, connected only to the
 * addresses the resolver gave; `transport` (for tests) is that fetch's request function.
 * @param {{domain: string, selectors?: string[], resolver?: object, fetch?: Function, transport?: (options: any, onResponse: (res: any) => void) => any, now?: () => Date|number|string, timeoutMs?: number, dnsTimeoutMs?: number}} o
 * @returns {Promise<{domain: string, findings: {level: "error"|"warn"|"info", check: string, message: string, source: string}[], summary: object}>}
 */
export async function mailAudit({
  domain,
  selectors = [],
  resolver,
  fetch: fetchFn,
  transport,
  now = () => new Date(),
  timeoutMs = FETCH_TIMEOUT_MS,
  dnsTimeoutMs = DNS_TIMEOUT_MS,
}) {
  const host = hostName(domain);
  if (!host)
    throw new Error(
      "domain must be a host name such as example.com (no scheme, path, port or IP address)",
    );
  if (!Array.isArray(selectors)) throw new Error("selectors is a list of DKIM selectors");
  if (selectors.length > MAX_SELECTORS)
    throw new Error(`at most ${MAX_SELECTORS} DKIM selectors are checked at once`);
  const sels = selectors.map(selectorOf);
  if (sels.some((s) => s === null))
    throw new Error("each DKIM selector is one or more DNS labels (letters, digits, hyphens)");
  const positive = (ms) => typeof ms === "number" && Number.isFinite(ms) && ms > 0;
  if (!positive(timeoutMs)) throw new Error("timeoutMs is a number of milliseconds above 0");
  if (!positive(dnsTimeoutMs)) throw new Error("dnsTimeoutMs is a number of milliseconds above 0");
  if (fetchFn !== undefined && typeof fetchFn !== "function")
    throw new Error("no fetch function to read the MTA-STS policy with");

  let checkedAt = null;
  const t = typeof now === "function" ? now() : null;
  if (t instanceof Date || typeof t === "number" || typeof t === "string") {
    const d = new Date(t);
    if (!Number.isNaN(d.getTime())) checkedAt = d.toISOString();
  }
  const summary = {
    checkedAt,
    mx: { hosts: [], nullMx: false },
    spf: { record: null, lookups: 0, voidLookups: 0, complete: true },
    dkim: [],
    dmarc: { record: null, p: null, rua: false, pct: null, testing: false, adkim: "r", aspf: "r" },
    mtaSts: { record: false, mode: null, policy: "not fetched" },
    tlsRpt: { record: false },
    bimi: { record: false },
    counts: { error: 0, warn: 0, info: 0 },
  };
  /** @type {{level: "error"|"warn"|"info", check: string, message: string, source: string}[]} */
  const findings = [];
  const a = {
    domain: host,
    selectors: [...new Set(sels)],
    resolver: resolver ?? (await import("node:dns/promises")),
    fetch: fetchFn,
    transport,
    timeoutMs,
    dnsMs: dnsTimeoutMs,
    summary,
    mxHosts: [],
    result: { spf: false, dkim: sels.length ? "missing" : "unchecked", dmarc: null },
    add: (level, check, message, source) => findings.push({ level, check, message, source }),
  };

  if (await checkMx(a)) {
    await Promise.all([checkSpf(a), checkDkim(a), checkDmarc(a), checkMtaSts(a), checkTlsRpt(a)]);
    await checkBimi(a);
    checkSenders(a);
  }
  findings.sort(
    (x, y) =>
      LEVELS[x.level] - LEVELS[y.level] || CHECKS.indexOf(x.check) - CHECKS.indexOf(y.check),
  );
  for (const f of findings) summary.counts[f.level]++;
  return { domain: host, findings, summary };
}

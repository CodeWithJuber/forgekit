// forge CLI — `forge certify ci-attention`: "Does at least one job need attention?" for one
// GitHub Actions attempt, answered by src/certify/ci_attention.js with a certificate.
//
//   --snapshot <file.json>   historical replay of an archived run; no receipt is involved.
//   --receipt <file.json>    a live answer: the receipt must verify against the operator's
//                            pinned --public-key, the scope flags and the clock before the
//                            stream is sealed; any refusal is DEFER.
//   --collect                the trusted collector: reads the attempt and every jobs page
//                            from GitHub, signs a receipt with --private-key and prints it.
//   --keygen <dir>           writes a fresh Ed25519 key pair for the collector.
//
// Trust model: the operator controls the transport, the key, the pin, the scope and the clock.
// The scope and the decision time come from the flags and the system clock, never from the
// receipt or the certificate. A trusted collector can still be mistaken, and a source that
// omits a row and understates its total cannot be detected by signatures alone.
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inputJson, out, printAssumptions, readInput, shown, tag, usage } from "./certify.js";
import { paint } from "./shared.js";

/** Cap for a PEM key file: an Ed25519 key in PEM is about 120 bytes. */
const MAX_KEY_BYTES = 16 * 1024;
/** Cap for a receipt: 10,000 job rows are well under 2 MiB. */
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
/** The scope flags, in the order the help lists them. */
const SCOPE_FLAGS = ["repo", "workflow", "run", "attempt", "sha"];
/** The files --keygen writes. */
export const KEY_FILES = Object.freeze({
  privateKey: "collector-private.pem",
  publicKey: "collector-public.pem",
});

/** Whole seconds since the epoch: the decision clock (the operator's, never the receipt's). */
const clockNow = () => Math.floor(Date.now() / 1000);

/**
 * The first object key that repeats inside one object, or null. JSON.parse keeps the last of
 * two equal keys silently; signed evidence must not be read two ways. `text` is valid JSON.
 * @param {string} text
 */
export function duplicateKey(text) {
  /** @type {({keys: Set<string>, expectKey: boolean} | null)[]} */
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack.at(-1);
      if (top?.expectKey) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (top.keys.has(key)) return key;
        top.keys.add(key);
        top.expectKey = false;
      }
      i = j;
    } else if (c === "{") stack.push({ keys: new Set(), expectKey: true });
    else if (c === "[") stack.push(null);
    else if (c === "}" || c === "]") stack.pop();
    else if (c === ",") {
      const top = stack.at(-1);
      if (top) top.expectKey = true;
    }
  }
  return null;
}

/** A JSON file read strictly: size cap, valid JSON, and no repeated key in any object. */
function strictInputJson(path, what, cap) {
  // One read: the text that is parsed is the text that is checked for repeated keys.
  const { text } = readInput(path, what, cap);
  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`the ${what} ${path} is not valid JSON: ${/** @type {Error} */ (err).message}`);
  }
  const repeated = duplicateKey(text);
  if (repeated !== null)
    throw new Error(
      `the ${what} ${path} repeats the key ${JSON.stringify(repeated)} in one object`,
    );
  return value;
}

/**
 * The operator's expected scope from the five scope flags: all five or none (null).
 * @param {Record<string, any>} v parsed flags
 * @param {string} sub for the usage message
 */
export async function scopeFromFlags(v, sub) {
  const given = SCOPE_FLAGS.filter((f) => v[f] !== undefined);
  if (given.length === 0) return null;
  if (given.length !== SCOPE_FLAGS.length)
    throw usage(
      sub,
      `give all five scope flags (--repo, --workflow, --run, --attempt, --sha); missing ${SCOPE_FLAGS.filter(
        (f) => v[f] === undefined,
      )
        .map((f) => `--${f}`)
        .join(", ")}`,
    );
  const { normalizeScope } = await import("../certify/receipts.js");
  try {
    return normalizeScope({
      repository: v.repo,
      workflow: v.workflow,
      run_id: Number(v.run),
      attempt: Number(v.attempt),
      head_sha: v.sha,
    });
  } catch (err) {
    throw usage(sub, `the scope flags are invalid: ${/** @type {Error} */ (err).message}`);
  }
}

/** The pinned public key, as PEM text. */
function publicKeyText(path) {
  return readInput(path, "public key file", MAX_KEY_BYTES).text;
}

/**
 * The operator context `check` hands the ci-attention checker: the pinned key, the expected
 * scope and the decision time, each from the flags or the clock, never from the certificate.
 * @param {Record<string, any>} v
 */
export async function operatorContext(v) {
  const expectedScope = await scopeFromFlags(v, "check");
  return {
    publicKey: v["public-key"] === undefined ? undefined : publicKeyText(v["public-key"]),
    expectedScope: expectedScope ?? undefined,
    now: v.now === undefined ? clockNow() : Number(v.now),
  };
}

/** The status set of the run, when the evidence is valid, for clarify's question. */
function statusesOf(certificate) {
  const w = certificate.witness;
  if (w.snapshot) return w.snapshot.jobs.map((j) => j.conclusion);
  if (w.receipt) return w.receipt.body.jobs.map((j) => j.conclusion);
  return [];
}

/** Frontier Research v2's "clarify, do not guess": the question that separates the meanings. */
async function clarifyingQuestion(certificate) {
  const { CI_MEANINGS, CI_QUESTIONS, decideOrAsk } = await import("../certify/clarify.js");
  const statuses = new Set(statusesOf(certificate).map((s) => (s === "neutral" ? "success" : s)));
  const d = decideOrAsk(/** @type {any} */ ([...CI_MEANINGS]), statuses, {
    questions: /** @type {any} */ ([...CI_QUESTIONS]),
  });
  return d.verdict === "ASK" ? d.question : null;
}

/** Prints and sets the exit status for one decision: 0 for YES or NO, 2 otherwise. */
async function report(decision, json, extra) {
  const { certificate } = decision;
  const { checkCertificate } = await import("../certify/index.js");
  const { verdict } = decision;
  let { reason } = decision;
  if (verdict === "DEFER" && !reason && certificate.question.mode === "snapshot") {
    const { ciStatusSet } = await import("../certify/clarify.js");
    const status = ciStatusSet(certificate.witness.snapshot);
    reason = "reason" in status ? status.reason : "the snapshot is not valid evidence";
  }
  const question = verdict === "ASK" ? await clarifyingQuestion(certificate) : null;
  // The producer's certificate passes the registered checker with the same operator context.
  const r = checkCertificate(certificate, extra.context);
  if (!r.ok)
    throw new Error(
      `internal error: the ci-attention checker rejected our own certificate: ${r.reason}`,
    );
  if (verdict !== "YES" && verdict !== "NO") process.exitCode = 2;
  if (json) return out({ verdict, reason, ...(question ? { question } : {}), certificate });
  const what = {
    YES: 'a job needs attention under all four meanings of "needs attention"',
    NO: "no job needs attention under any of the four meanings",
  };
  if (verdict === "ASK" && question) {
    console.log(`  ${tag("ASK")}  ${question.text}`);
    console.log(
      '  the four meanings of "needs attention" disagree on this run, so nothing is guessed',
    );
  } else if (verdict === "YES" || verdict === "NO") {
    console.log(`  ${tag(verdict)}  ${what[verdict]}`);
  } else {
    console.log(`  ${tag(verdict)}  ${reason ?? "no answer yet"}`);
  }
  console.log(paint(`  mode: ${certificate.question.mode}; ${extra.source}`, "dim"));
  printAssumptions(certificate.assumptions);
  console.log(paint("  re-checked by the independent ci-attention checker: accepted", "dim"));
}

async function snapshotMode(v, json) {
  const run = inputJson(v.snapshot, "snapshot file", 8 * 1024 * 1024);
  if (run === null || typeof run !== "object" || Array.isArray(run))
    throw new Error(
      `the snapshot file ${v.snapshot} must hold one run: {"complete", "total_count", "jobs": [{"id", "conclusion"}]}`,
    );
  const { decideAttention } = await import("../certify/ci_attention.js");
  const decision = decideAttention({ snapshot: run });
  return report(decision, json, {
    context: undefined,
    source: "historical replay: the seal comes from the archived snapshot, not a signature",
  });
}

async function receiptMode(v, json) {
  if (v["public-key"] === undefined)
    throw usage("ci-attention", "--receipt needs the pinned --public-key <file>");
  const expectedScope = await scopeFromFlags(v, "ci-attention");
  if (!expectedScope)
    throw usage(
      "ci-attention",
      "--receipt needs the scope flags --repo, --workflow, --run, --attempt and --sha",
    );
  const publicKey = publicKeyText(v["public-key"]);
  const receipt = strictInputJson(v.receipt, "receipt file", MAX_RECEIPT_BYTES);
  const now = clockNow();
  const { decideAttention } = await import("../certify/ci_attention.js");
  const decision = decideAttention({ receipt }, { publicKey, expectedScope, now });
  return report(decision, json, {
    context: { publicKey, expectedScope, now },
    source: `receipt checked against the pinned key, the scope flags and now=${now}`,
  });
}

async function collectMode(v, json) {
  if (v["private-key"] === undefined)
    throw usage("ci-attention", "--collect needs the collector's --private-key <file>");
  const scope = await scopeFromFlags(v, "ci-attention");
  if (!scope)
    throw usage(
      "ci-attention",
      "--collect needs the scope flags --repo, --workflow, --run, --attempt and --sha",
    );
  const { text, mode } = readInput(v["private-key"], "private key file", MAX_KEY_BYTES);
  if (process.platform !== "win32" && (mode & 0o077) !== 0)
    throw new Error(
      `the private key file ${v["private-key"]} can be read by other users (mode ${(mode & 0o777).toString(8)}); run chmod 600 on it first`,
    );
  const { collectReceipt } = await import("./certify_collect.js");
  let receipt;
  try {
    receipt = collectReceipt({ scope, privateKey: text });
  } catch (err) {
    // No receipt: the attempt is not complete evidence yet, or GitHub could not be read.
    process.exitCode = 2;
    const reason = /** @type {Error} */ (err).message;
    if (json) return out({ verdict: "DEFER", reason });
    console.error(`DEFER: ${reason}`);
    return;
  }
  // The receipt is the artifact: JSON with and without --json.
  out(receipt);
}

/**
 * An existing folder may hold the collector's private key only when it is a real folder (not a
 * symbolic link: lstat), owned by this user, and not writable by group or others unless the
 * sticky bit is set (then others cannot rename or replace the files written here). A folder
 * this command creates is 0700. On Windows there is no uid and the POSIX mode bits do not
 * describe access (ACLs do), so neither check applies there.
 * @param {string} dir
 */
function checkKeyFolder(dir) {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return;
  if (info.isSymbolicLink())
    throw new Error(`${dir} is a symbolic link; give the key folder itself`);
  if (!info.isDirectory()) throw new Error(`${dir} exists and is not a folder`);
  if (process.platform === "win32") return;
  const uid = process.getuid?.();
  if (uid !== undefined && info.uid !== uid)
    throw new Error(
      `${dir} belongs to another user; keep the collector's keys in a folder you own`,
    );
  if ((info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0)
    throw new Error(
      `${dir} can be written by other users (mode ${(info.mode & 0o7777).toString(8)}); use a folder only you can write to, such as one with mode 0700`,
    );
}

async function keygenMode(v, json) {
  // resolve() drops a trailing separator, which would make lstat follow a symbolic link.
  const dir = resolve(v.keygen);
  const files = {
    privateKey: join(dir, KEY_FILES.privateKey),
    publicKey: join(dir, KEY_FILES.publicKey),
  };
  for (const path of Object.values(files))
    if (existsSync(path)) throw new Error(`${path} already exists; refusing to overwrite a key`);
  checkKeyFolder(dir);
  const { generateReceiptKeyPair } = await import("../certify/receipts.js");
  const pair = generateReceiptKeyPair();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Checked again: a folder someone else made between the first check and mkdir is refused.
  checkKeyFolder(dir);
  // "wx" fails if the file appeared since the check above, so a key is never overwritten.
  writeFileSync(files.privateKey, pair.privateKey, { mode: 0o600, flag: "wx" });
  writeFileSync(files.publicKey, pair.publicKey, { mode: 0o644, flag: "wx" });
  if (json) return out(files);
  console.log(
    `  private key: ${shown(files.privateKey)} (mode 0600; keep it with the collector only)`,
  );
  console.log(
    `  public key:  ${shown(files.publicKey)} (pin it in the verifier with --public-key)`,
  );
}

/** `forge certify ci-attention`: exactly one of --snapshot, --receipt, --collect, --keygen. */
export async function attention(v, args, json) {
  if (args.length) throw usage("ci-attention", `unexpected argument ${args[0]}`);
  const modes = ["snapshot", "receipt", "collect", "keygen"].filter((m) => v[m] !== undefined);
  if (modes.length !== 1)
    throw usage(
      "ci-attention",
      modes.length
        ? `give one of --snapshot, --receipt, --collect or --keygen, not ${modes.map((m) => `--${m}`).join(" and ")}`
        : "give one of --snapshot <file.json>, --receipt <file.json>, --collect or --keygen <dir>",
    );
  const mode = modes[0];
  if (mode !== "receipt" && v["public-key"] !== undefined)
    throw usage("ci-attention", "--public-key applies to --receipt");
  if (mode !== "collect" && v["private-key"] !== undefined)
    throw usage("ci-attention", "--private-key applies to --collect");
  if ((mode === "snapshot" || mode === "keygen") && (await scopeFromFlags(v, "ci-attention")))
    throw usage("ci-attention", `the scope flags apply to --receipt and --collect, not --${mode}`);
  if (mode === "snapshot") return snapshotMode(v, json);
  if (mode === "receipt") return receiptMode(v, json);
  if (mode === "collect") return collectMode(v, json);
  return keygenMode(v, json);
}

// forge cortex check-ins — a confirmation before an MCP tool call changes durable state, for a
// client that can show one. MCP 2026-07-28 asks for input without a server-to-client request:
// the call is answered with `resultType: "input_required"`, an `elicitation/create` form in
// `inputRequests` and an opaque `requestState`; the client asks the person, then retries the
// same method under a new id with `inputResponses` and the echoed `requestState`.
//
// `requestState` passes through the client, so it is attacker-controlled input. It is signed
// with HMAC-SHA256 under a key that exists only in this process, and the signed payload binds
// the method, the tool, a digest of the exact arguments, the client's name and a ten-minute
// expiry. It is also single-use: its nonce is spent on the first retry that presents it. A
// forged, altered, expired or spent state, or one presented for other arguments or by another
// client, is refused and nothing is written.
//
// Only a client that declares `elicitation` (form mode) on the request is asked. Every other
// client, and every handshake-era client, keeps the behaviour it had: the call runs.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalize } from "./ledger.js";
import { hasSecret } from "./secrets.js";

/** The tools whose calls write durable state another session will read, or change the
 *  project (a supervised run edits files), so they ask first. */
export const CHECKIN_TOOLS = Object.freeze([
  "forge_remember",
  "forge_ledger_ratify",
  "forge_ledger_retract",
  "forge_tool_install",
  "forge_harness_run",
]);

export const CONFIRM_KEY = "confirm";
export const STATE_TTL_MS = 10 * 60 * 1000;
const STATE_VERSION = 1;
const MAX_STATE = 2048;
const MAX_SHOWN = 8000;

const KEY = randomBytes(32);
/** Nonce → expiry of every state this process has accepted. */
const spent = new Map();

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const mac = (payload) => createHmac("sha256", KEY).update(payload).digest();
const argsDigest = (tool, args) =>
  createHash("sha256")
    .update(canonicalize({ arguments: args ?? {}, tool }, (s) => s))
    .digest("hex");

/**
 * Whether the request's client capabilities allow a form elicitation. An empty `elicitation`
 * object means form mode, as the specification keeps for backwards compatibility.
 * @param {any} caps the request's `io.modelcontextprotocol/clientCapabilities`
 */
export function formElicitation(caps) {
  const e = caps && typeof caps === "object" ? caps.elicitation : undefined;
  if (!e || typeof e !== "object" || Array.isArray(e)) return false;
  return "form" in e || !("url" in e);
}

/**
 * Sign a state for one tool call.
 * @param {{tool: string, args: unknown, principal: string, now?: number}} call
 */
export function issueState({ tool, args, principal, now = Date.now() }) {
  const payload = b64(
    JSON.stringify({
      v: STATE_VERSION,
      m: "tools/call",
      t: tool,
      a: argsDigest(tool, args),
      p: principal,
      n: b64(randomBytes(16)),
      e: now + STATE_TTL_MS,
    }),
  );
  return `${payload}.${b64(mac(payload))}`;
}

/**
 * Check a presented state against the call it arrives on, and spend it.
 * @param {unknown} state
 * @param {{tool: string, args: unknown, principal: string, now?: number}} call
 * @returns {{ok: boolean, reason?: string}} `reason` says why a state was refused
 */
export function verifyState(state, { tool, args, principal, now = Date.now() }) {
  for (const [nonce, exp] of spent) if (exp <= now) spent.delete(nonce);
  if (typeof state !== "string" || state.length > MAX_STATE)
    return { ok: false, reason: "the requestState is not one this server issued" };
  const dot = state.indexOf(".");
  const payload = dot > 0 ? state.slice(0, dot) : "";
  let given;
  try {
    given = Buffer.from(state.slice(dot + 1), "base64url");
  } catch {
    given = Buffer.alloc(0);
  }
  const want = mac(payload);
  if (!payload || given.length !== want.length || !timingSafeEqual(given, want))
    return { ok: false, reason: "the requestState is not one this server issued" };
  let p;
  try {
    p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "the requestState is not one this server issued" };
  }
  if (p.v !== STATE_VERSION || p.m !== "tools/call" || p.t !== tool)
    return { ok: false, reason: "the requestState was issued for another call" };
  if (p.a !== argsDigest(tool, args))
    return { ok: false, reason: "the requestState was issued for other arguments" };
  if (p.p !== principal)
    return { ok: false, reason: "the requestState was issued to another client" };
  if (!(p.e > now)) return { ok: false, reason: "the confirmation expired" };
  if (spent.has(p.n)) return { ok: false, reason: "the requestState was already used" };
  spent.set(p.n, p.e);
  return { ok: true };
}

/** The InputRequiredResult that asks the person to confirm. */
export function inputRequired(message, state) {
  return {
    resultType: "input_required",
    inputRequests: {
      [CONFIRM_KEY]: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message,
          requestedSchema: {
            type: "object",
            properties: {
              [CONFIRM_KEY]: {
                type: "boolean",
                title: "Write this",
                description: "Leave unchecked, decline or cancel to write nothing.",
              },
            },
            required: [CONFIRM_KEY],
          },
        },
      },
    },
    requestState: state,
  };
}

/**
 * What the person answered: "accept" only for an accepted form with the box checked.
 * @param {unknown} responses the retry's `inputResponses`
 * @returns {"accept" | "decline" | "cancel" | "missing" | "invalid"}
 */
export function answerOf(responses) {
  if (responses === undefined || responses === null) return "missing";
  if (typeof responses !== "object" || Array.isArray(responses)) return "invalid";
  const r = /** @type {any} */ (responses)[CONFIRM_KEY];
  if (r === undefined) return "missing";
  if (!r || typeof r !== "object") return "invalid";
  if (r.action === "accept") return r.content?.[CONFIRM_KEY] === true ? "accept" : "decline";
  if (r.action === "decline" || r.action === "cancel") return r.action;
  return "invalid";
}

const shown = (text) => {
  const s = String(text);
  return s.length <= MAX_SHOWN
    ? s
    : `${s.slice(0, MAX_SHOWN)}\n… and ${s.length - MAX_SHOWN} more characters, written as given`;
};

const claimLine = (claim, claimText) => {
  const text = claimText(claim);
  return hasSecret(text)
    ? "(the claim's text is withheld here: it looks like a credential)"
    : shown(text.length > 600 ? `${text.slice(0, 600)}…` : text);
};

/**
 * What the call would write, for the confirmation form.
 * - `{message}`: ask the person, showing exactly this;
 * - `{refuse}`: write nothing and say why (the new text looks like a credential, which a form
 *   must never carry and a shared store must never keep);
 * - `null`: the call writes nothing whatever is answered (the tool refuses it on its own), so it
 *   runs at once and gives its own answer.
 * @param {string} root
 * @param {string} tool
 * @param {any} args
 * @returns {Promise<{message?: string, refuse?: string} | null>} exactly one of the two is set
 */
export async function preview(root, tool, args = {}) {
  const a = args && typeof args === "object" ? args : {};
  try {
    if (tool === "forge_remember") {
      const name = String(a.name ?? "");
      const body = String(a.body ?? "");
      // The store refuses secret-shaped content itself; asking first would echo it into a form.
      if (hasSecret(`${name}\n${body}`)) return null;
      return {
        message: [
          "Remember this fact in this repository's memory (.forge/brain and the repo ledger)?",
          "",
          `Name: ${shown(name)}`,
          ...(a.force === true
            ? ["Force: yes — store it even if Jev's semantic check judges it a one-off"]
            : []),
          "",
          shown(body),
          "",
          "An older, unconfirmed fact this one contradicts is moved to the attic (reversible).",
        ].join("\n"),
      };
    }
    if (tool === "forge_ledger_ratify" || tool === "forge_ledger_retract") {
      const { FULL_ID_RE, getClaimByPrefix, MCP_AUTHOR, repoLedger } = await import(
        "./ledger_store.js"
      );
      const { claimText } = await import("./ledger.js");
      const id = String(a.id ?? "").trim();
      if (tool === "forge_ledger_retract" && !FULL_ID_RE.test(id)) return null;
      const claim = getClaimByPrefix(repoLedger(root), id);
      if (!claim || (tool === "forge_ledger_retract" && claim.id !== id)) return null;
      if (tool === "forge_ledger_ratify")
        return {
          message: [
            `Record an agent-proposed ratification of ledger claim ${claim.id} (${claim.kind})?`,
            "",
            `It is written as a new decision claim authored by ${MCP_AUTHOR}. It changes no confidence; only a person ratifies, with \`forge ledger ratify\`.`,
            "",
            `Claim: ${claimLine(claim, claimText)}`,
          ].join("\n"),
        };
      const reason = String(a.reason ?? "");
      if (hasSecret(reason))
        return {
          refuse:
            "Refused: the retraction reason looks like a secret or credential, and the ledger is shared through git — nothing was written. Describe the reason without the value.",
        };
      return {
        message: [
          `Propose retracting ledger claim ${claim.id} (${claim.kind})?`,
          "",
          `The proposal is written as a decision claim authored by ${MCP_AUTHOR}. The claim stays live with unchanged confidence until a person confirms with \`forge ledger retract\`.`,
          "",
          `Claim: ${claimLine(claim, claimText)}`,
          `Reason: ${shown(reason)}`,
        ].join("\n"),
      };
    }
    if (tool === "forge_harness_run") {
      const accept = Array.isArray(a.acceptance)
        ? a.acceptance.map((c) => `- ${shown(String(c))}`)
        : [];
      return {
        message: [
          "Run this task through the project harness? It can edit files in this project, within the harness policy and budgets.",
          "",
          `Task: ${shown(String(a.task ?? ""))}`,
          ...(accept.length ? ["Accepted when:", ...accept] : []),
        ].join("\n"),
      };
    }
    if (tool === "forge_tool_install") {
      const id = String(a.id ?? "");
      const version = a.version === undefined ? "" : String(a.version);
      return {
        message: [
          `Install the reviewed MCP tool "${shown(id)}" at ${version ? `version ${shown(version)}` : "its current verified release"}?`,
          "",
          "The package is downloaded from the npm registry, checked against its registry and advisory evidence, unpacked into this user's private tools folder, and its exact version is recorded for this workspace.",
        ].join("\n"),
      };
    }
  } catch {
    // A preview that cannot be built never skips the question: show the raw call instead.
  }
  return {
    message: `Run ${tool} with these arguments? It writes durable state.\n\n${shown(JSON.stringify(a, null, 2))}`,
  };
}

/** The isError result a declined, cancelled or refused check-in answers with. */
export const notWritten = (text) => ({
  resultType: "complete",
  content: [{ type: "text", text }],
  isError: true,
});

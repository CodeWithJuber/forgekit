// The evidence key and the MAC over evidence files, on their own so a caller that only signs
// or checks a record (the session trail in src/session.js, which the capture hook runs on
// every tool call) does not load the verifier and everything it imports. Moved from
// src/verify.js, which re-exports both names.
import { createHmac, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { userStateDir } from "./util.js";

// ── Evidence authenticity (review B7). The provenance stamp and the Stop gate's
// block-once marker are plain files under `.forge/`, which the agent can write: a
// hand-written `{"tests":{"status":"PASS"}}` satisfied the gate's strong leg. They are now
// MAC'd with a machine-local key kept OUTSIDE the repo (the XDG state dir, mode 0600,
// created on first use), so a file written by hand — or copied from another checkout —
// does not verify.
//
// NOT a security boundary, and deliberately not sold as one: an agent with shell access can
// read the key. What it buys is that forging evidence is no longer a side effect of writing
// one JSON file in the project; it takes a deliberate, visible step outside the repo. Real
// unforgeability needs a signer the agent cannot reach (CI, or a helper process holding the
// key) — see the review's B7 note.
function evidenceKeyPath() {
  return join(userStateDir(), "evidence.key");
}

/**
 * The machine-local evidence key, created on first use. `null` only when the state dir is
 * unwritable AND no key exists — callers then degrade to unsigned evidence rather than
 * bricking the gate (a missing key cannot be an agent's doing: the gate creates it too).
 * @returns {string|null}
 */
export function evidenceKey() {
  const p = evidenceKeyPath();
  try {
    const k = readFileSync(p, "utf8").trim();
    if (k) return k;
  } catch {}
  try {
    mkdirSync(dirname(p), { recursive: true });
    const k = randomBytes(32).toString("hex");
    writeFileSync(p, `${k}\n`, { mode: 0o600 });
    try {
      chmodSync(p, 0o600);
    } catch {}
    return k;
  } catch {
    return null;
  }
}

/**
 * MAC over the claim an evidence file makes. `null` when no key is available.
 * @param {(string|null|undefined)[]} parts
 * @returns {string|null}
 */
export function evidenceMac(parts) {
  const key = evidenceKey();
  if (!key) return null;
  return createHmac("sha256", key)
    .update(parts.map((p) => String(p ?? "")).join("\u0000"))
    .digest("hex");
}

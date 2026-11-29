// forge steer — redirect a running agent from another terminal. `forge steer "<text>"` queues a
// message for the project; the next tool event of an agent working there (PreToolUse of an edit,
// or any PostToolUse) carries it as context, labelled as the person's, exactly once. Before this,
// the only way to correct a long autonomous run was to interrupt it.
//
// The queue lives in .forge/sessions/steer.queue (private runtime state, never committed, pruned
// with the rest). Taking it uses the exclusive-create claim hook_evidence.js uses for its deferred
// queries — one process wins on POSIX and Windows alike — so two parallel tool calls cannot both
// deliver it. A message that looks like a credential is refused: it would land in the model's
// context. FORGE_STEER=0 stops delivery (the queue waits).
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BRAND } from "./brand.js";
import { hasSecret } from "./secrets.js";
import { git } from "./util.js";

const MAX_TEXT = 2000;
const MAX_QUEUED = 20;
const CLAIM_STALE_MS = 60000;
/** How a message is labelled in the agent's context. */
export const STEER_LABEL = "[The person added while you worked]";

export const steerPath = (root) => join(root, ".forge", "sessions", "steer.queue");

/** @param {string} root @returns {{t: number, text: string}[]} */
export function listSteer(root) {
  let text = "";
  try {
    text = readFileSync(steerPath(root), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    try {
      const m = JSON.parse(line);
      if (typeof m?.text === "string" && m.text) out.push({ t: Number(m.t) || 0, text: m.text });
    } catch {}
  }
  return out;
}

/** Run `fn` holding the queue's exclusive claim; null when another process holds it. */
function withClaim(root, fn) {
  const claim = `${steerPath(root)}.claim`;
  let fd;
  try {
    mkdirSync(dirname(claim), { recursive: true });
    fd = openSync(claim, "wx", 0o600);
  } catch {
    try {
      // A claim left by a process that died expires.
      if (Date.now() - statSync(claim).mtimeMs > CLAIM_STALE_MS) rmSync(claim, { force: true });
    } catch {}
    return null;
  }
  try {
    return fn();
  } finally {
    try {
      closeSync(fd);
      rmSync(claim, { force: true });
    } catch {}
  }
}

/**
 * Queue one message. Refuses an empty message and one that looks like a credential; keeps at
 * most the latest 20.
 * @param {string} root @param {string} text @param {{t?: number}} [o]
 * @returns {{ok: true, count: number} | {ok: false, reason: string}}
 */
export function addSteer(root, text, { t = Date.now() } = {}) {
  const body = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT);
  if (!body) return { ok: false, reason: "empty message — say what the agent should change" };
  if (hasSecret(body))
    return { ok: false, reason: "refused: the message looks like it contains a secret/credential" };
  for (let i = 0; i < 50; i += 1) {
    const r = withClaim(root, () => {
      const next = [...listSteer(root), { t, text: body }].slice(-MAX_QUEUED);
      writeFileSync(steerPath(root), `${next.map((m) => JSON.stringify(m)).join("\n")}\n`, {
        mode: 0o600,
      });
      return next.length;
    });
    if (r !== null) return { ok: true, count: r };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return { ok: false, reason: "the queue is busy — try again" };
}

/** Take every queued message, once (a parallel caller that loses the claim gets none). */
export function takeSteer(root) {
  if (!existsSync(steerPath(root))) return [];
  return (
    withClaim(root, () => {
      const all = listSteer(root);
      rmSync(steerPath(root), { force: true });
      return all;
    }) ?? []
  );
}

/** Drop every queued message; how many there were. */
export function clearSteer(root) {
  const n = listSteer(root).length;
  rmSync(steerPath(root), { force: true });
  return n;
}

/**
 * The project root whose queue a hook running in `cwd` should read: `cwd` or the nearest
 * parent with a queue, never above a repository root. No spawn — this runs on every tool call.
 * @param {string} cwd @returns {string|null}
 */
export function findSteerRoot(cwd) {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (existsSync(steerPath(d))) return d;
    if (existsSync(join(d, ".git")) || d === dirname(d)) return null;
  }
}

/** The context a hook injects: one labelled line per message, or "" (none, or switched off). */
export function steerContext(cwd, env = process.env) {
  if (/^(0|false|off|no)$/i.test(String(env.FORGE_STEER ?? "").trim())) return "";
  const root = findSteerRoot(cwd);
  if (!root) return "";
  return takeSteer(root)
    .map((m) => `${STEER_LABEL}: ${m.text}`)
    .join("\n");
}

/** `forge steer "<text>" | --list | --clear [--json]`. @param {string[]} argv @param {string} cwd */
export function steerCommand(argv, cwd) {
  const json = argv.includes("--json");
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) || cwd;
  const print = (o, text) => console.log(json ? JSON.stringify(o, null, 2) : text);
  if (argv.includes("--list")) {
    const messages = listSteer(root);
    return print(
      { root, messages },
      messages.length
        ? messages.map((m) => `  ${new Date(m.t).toISOString()}  ${m.text}`).join("\n")
        : "  no message queued",
    );
  }
  if (argv.includes("--clear")) {
    const cleared = clearSteer(root);
    return print({ root, cleared }, `  cleared ${cleared} queued message(s)`);
  }
  const text = argv.filter((a) => a !== "--json").join(" ");
  if (!text.trim()) {
    console.error(
      `usage: ${BRAND.cli} steer "<text>" | ${BRAND.cli} steer --list | ${BRAND.cli} steer --clear`,
    );
    process.exitCode = 1;
    return;
  }
  const r = addSteer(root, text);
  if (r.ok === false) {
    if (json) console.log(JSON.stringify(r, null, 2));
    else console.error(`${BRAND.cli} steer: ${r.reason}`);
    process.exitCode = 1;
    return;
  }
  print(
    { ...r, root },
    `  queued (${r.count} waiting) — the next tool call of an agent working in ${root} receives it`,
  );
}

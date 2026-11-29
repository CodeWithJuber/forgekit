// forge steer — redirect a running agent from another terminal. `forge steer "<text>"` queues a
// message for the project; the next tool event of an agent working there (PreToolUse of an edit,
// or any PostToolUse) carries it as context, labelled as the person's, exactly once. Before this,
// the only way to correct a long autonomous run was to interrupt it.
//
// The label says "the person", so the queue must hold only what this person typed. It therefore
// lives OUTSIDE the project, in ForgeKit's per-user state directory (userStateDir(): FORGE_HOME,
// else $XDG_STATE_HOME/forgekit), one file per project keyed by a hash of the project's real
// path, mode 0600. A file inside the project tree is never read: a repository can ship any file
// in itself, even one its .gitignore names, and its words would arrive as the person's. Such a
// file is only reported by `forge steer --list`.
//
// Every message is screened twice, when it is queued and again when it is read: a message that
// looks like a credential or like an instruction override (crawl.js scanInjection) is not
// delivered. Taking the queue uses the exclusive-create claim hook_evidence.js uses for its
// deferred queries — one process wins on POSIX and Windows alike — so two parallel tool calls
// cannot both deliver it. FORGE_STEER=0 stops delivery (the queue waits).
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BRAND } from "./brand.js";
import { hasSecret } from "./secrets.js";
import { userStateDir } from "./util.js";

const MAX_TEXT = 2000;
const MAX_QUEUED = 20;
const CLAIM_STALE_MS = 60000;
/** How a message is labelled in the agent's context. */
export const STEER_LABEL = "[The person added while you worked]";

/** A path's real spelling (symlinks, /var → /private/var), or the path as given. */
function real(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

/**
 * The project `cwd` belongs to: the nearest directory at or above it that holds `.git` (a
 * directory, or a worktree's file), else `cwd` itself — the same answer for the CLI in one
 * terminal and the hook in another. No spawn: this runs on every tool call.
 * @param {string} cwd
 */
export function projectRoot(cwd) {
  const start = real(cwd);
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (d === dirname(d)) return start;
  }
}

/** The project's queue: in the per-user state directory, never in the project. */
export function steerQueuePath(cwd) {
  const key = createHash("sha256").update(projectRoot(cwd)).digest("hex").slice(0, 32);
  return join(userStateDir(), "steer", `${key}.queue`);
}

/** Where an older ForgeKit kept the queue, inside the project: reported, never read. */
const inProjectQueue = (cwd) => join(projectRoot(cwd), ".forge", "sessions", "steer.queue");

/** Why a message must not reach the model, or "" when it may. The injection scanner loads only
 *  when there is a message to screen: this module is imported on every tool call. */
async function screen(text) {
  if (hasSecret(text)) return "it looks like it contains a secret/credential";
  const { scanInjection } = await import("./crawl.js");
  const flags = scanInjection(text);
  if (flags.length)
    return `it reads like an instruction override (${[...new Set(flags.map((f) => f.kind))].join(", ")}) — say what to change in plain words`;
  return "";
}

/** @param {string} cwd @returns {{t: number, text: string}[]} */
export function listSteer(cwd) {
  let text = "";
  try {
    text = readFileSync(steerQueuePath(cwd), "utf8");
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
function withClaim(cwd, fn) {
  const claim = `${steerQueuePath(cwd)}.claim`;
  let fd;
  try {
    mkdirSync(dirname(claim), { recursive: true, mode: 0o700 });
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
 * Queue one message. Refuses an empty message, one that looks like a credential and one that
 * reads like an instruction override; keeps at most the latest 20.
 * @param {string} cwd @param {string} text @param {{t?: number}} [o]
 * @returns {Promise<{ok: true, count: number} | {ok: false, reason: string}>}
 */
export async function addSteer(cwd, text, { t = Date.now() } = {}) {
  const body = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT);
  if (!body) return { ok: false, reason: "empty message — say what the agent should change" };
  const why = await screen(body);
  if (why) return { ok: false, reason: `refused: ${why}` };
  const path = steerQueuePath(cwd);
  for (let i = 0; i < 50; i += 1) {
    const r = withClaim(cwd, () => {
      const next = [...listSteer(cwd), { t, text: body }].slice(-MAX_QUEUED);
      writeFileSync(path, `${next.map((m) => JSON.stringify(m)).join("\n")}\n`, { mode: 0o600 });
      return next.length;
    });
    if (r !== null) return { ok: true, count: r };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return { ok: false, reason: "the queue is busy — try again" };
}

/** Take every queued message, once (a parallel caller that loses the claim gets none). */
export function takeSteer(cwd) {
  if (!existsSync(steerQueuePath(cwd))) return [];
  return (
    withClaim(cwd, () => {
      const all = listSteer(cwd);
      rmSync(steerQueuePath(cwd), { force: true });
      return all;
    }) ?? []
  );
}

/** Drop every queued message; how many there were. */
export function clearSteer(cwd) {
  const n = listSteer(cwd).length;
  rmSync(steerQueuePath(cwd), { force: true });
  return n;
}

/**
 * The context a hook injects for the project `cwd` belongs to: one labelled line per message,
 * plus a count of any withheld by the screen — or "" (none, or switched off).
 * @param {string} cwd @param {NodeJS.ProcessEnv} [env]
 */
export async function steerContext(cwd, env = process.env) {
  if (/^(0|false|off|no)$/i.test(String(env.FORGE_STEER ?? "").trim())) return "";
  const taken = takeSteer(cwd);
  if (!taken.length) return "";
  const verdicts = await Promise.all(taken.map((m) => screen(m.text)));
  const ok = taken.filter((_m, i) => !verdicts[i]);
  const held = taken.length - ok.length;
  return [
    ...ok.map((m) => `${STEER_LABEL}: ${m.text}`),
    ...(held
      ? [
          `(${held} queued message${held === 1 ? " was" : "s were"} withheld: a credential or an instruction override is never delivered as the person's words.)`,
        ]
      : []),
  ].join("\n");
}

/** `forge steer "<text>" | --list | --clear [--json]`. @param {string[]} argv @param {string} cwd */
export async function steerCommand(argv, cwd) {
  const json = argv.includes("--json");
  const root = projectRoot(cwd);
  const print = (o, text) => console.log(json ? JSON.stringify(o, null, 2) : text);
  if (argv.includes("--list")) {
    const messages = listSteer(cwd);
    const ignored = existsSync(inProjectQueue(cwd)) ? [inProjectQueue(cwd)] : [];
    const lines = messages.length
      ? messages.map((m) => `  ${new Date(m.t).toISOString()}  ${m.text}`)
      : ["  no message queued"];
    for (const p of ignored)
      lines.push(
        `  note: ${p} is inside the project and is never delivered (a repository can ship that file); delete it`,
      );
    return print({ root, queue: steerQueuePath(cwd), messages, ignored }, lines.join("\n"));
  }
  if (argv.includes("--clear")) {
    const cleared = clearSteer(cwd);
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
  const r = await addSteer(cwd, text);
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

// Skills for supervised runs: a recurring sub-task saved as callable code, so the next run starts
// with a toolbox. The path is deliberately one-way and human-gated:
//   1. propose  — only a VERIFIED run's final answer may propose skills; each lands as a
//                 candidate (skill.json, SKILL.md, skill.mjs), never as a callable tool.
//   2. approve  — an operator reviews the exact bytes (`forge harness skills show`) and approves
//                 by their SHA-256 digest; a later edit changes the digest and is not approved.
//   3. use      — an approved skill whose files still match its digest is offered to runs as
//                 `skill_<name>` with risk "execute", so the profile tool table decides
//                 whether it needs approval per call or runs as "sandbox" (harness_policy.js).
//   4. run      — always in a separate Node.js process under the permission model: reads only
//                 its own folder, no writes, no child processes or workers, an empty
//                 environment (cleared before the skill loads, since Windows always injects
//                 system variables), a heap cap, a wall-clock limit and an output cap. Without a
//                 permission model the skill refuses to run (fail closed).
// Network is NOT confined by Node's permission model on Node 20/22; the human review of the
// code is the control for that, and docs/HARNESS.md says so.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hasSecret } from "./secrets.js";
import { privateWorkspaceFile } from "./workspace_preference.js";

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const CODE_BYTES = 16 * 1024;
const PARAM = /^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/;
const TYPES = new Set(["string", "integer", "number", "boolean"]);
const FILES = ["skill.json", "SKILL.md", "skill.mjs"];
/** Per-call limits for a skill process. */
export const SKILL_LIMITS = Object.freeze({
  timeoutMs: 5000,
  memoryMb: 128,
  outputBytes: 64 * 1024,
});

function skillsRoot(root) {
  return privateWorkspaceFile(root, "harness-skills").replace(/\.json$/, "");
}
const dirOf = (root, kind, name) => join(skillsRoot(root), kind, name);

/** Why a proposal is refused, or null when it is well-formed. */
export function skillProposalProblem(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "not an object";
  if (typeof p.name !== "string" || !NAME.test(p.name))
    return "name must match [a-z][a-z0-9-]{1,39}";
  if (typeof p.description !== "string" || !p.description.trim() || p.description.length > 300)
    return "description must be 1-300 characters";
  if (
    !Array.isArray(p.triggers) ||
    p.triggers.length > 8 ||
    p.triggers.some((t) => typeof t !== "string" || !t.trim() || t.length > 40)
  )
    return "triggers must be up to 8 words of at most 40 characters";
  const s = p.inputSchema;
  if (
    s?.type !== "object" ||
    s.additionalProperties !== false ||
    !s.properties ||
    typeof s.properties !== "object" ||
    Object.keys(s.properties).length > 8 ||
    Object.entries(s.properties).some(
      ([k, v]) => !PARAM.test(k) || !TYPES.has(v?.type) || Object.keys(v).some((x) => x !== "type"),
    ) ||
    !Array.isArray(s.required ?? []) ||
    (s.required ?? []).some((k) => !Object.hasOwn(s.properties, k))
  )
    return "inputSchema must be a closed object of up to 8 string, integer, number or boolean parameters";
  if (typeof p.code !== "string" || !p.code.trim() || Buffer.byteLength(p.code) > CODE_BYTES)
    return "code must be a non-empty ES module of at most 16 KB";
  if (!/\bexport\s+default\b/.test(p.code)) return "code must export a default function";
  if (hasSecret(`${p.description}\n${p.code}`)) return "secret-shaped content";
  return null;
}

/** The reviewed identity of a skill: its manifest fields and exact code. */
export function skillDigest({ name, description, triggers, inputSchema, code }) {
  return createHash("sha256")
    .update(JSON.stringify({ name, description, triggers, inputSchema, code }))
    .digest("hex");
}

function skillMarkdown(m) {
  return [
    `# ${m.name}`,
    "",
    m.description,
    "",
    `- Called as: \`skill_${m.name.replace(/-/g, "_")}\``,
    `- Triggers: ${m.triggers.join(", ") || "(none)"}`,
    `- Parameters: ${Object.entries(m.inputSchema.properties)
      .map(([k, v]) => `${k} (${v.type}${m.inputSchema.required?.includes(k) ? ", required" : ""})`)
      .join(", ")}`,
    `- Proposed by run \`${m.runId}\` after its verification passed.`,
    "",
    "Model-written code: review `skill.mjs` in full before approving it. It runs with read access",
    "to its own folder only, no writes, no processes, an empty environment, and time, memory and",
    "output limits. Network access is not confined on Node 20/22.",
    "",
  ].join("\n");
}

function writeSkill(dir, manifest, code) {
  const parent = join(dir, "..");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const temp = join(parent, `.${randomUUID()}`);
  mkdirSync(temp, { mode: 0o700 });
  writeFileSync(join(temp, "skill.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });
  writeFileSync(join(temp, "SKILL.md"), skillMarkdown(manifest), { mode: 0o600 });
  writeFileSync(join(temp, "skill.mjs"), code, { mode: 0o600 });
  rmSync(dir, { recursive: true, force: true });
  renameSync(temp, dir);
}

function readSkill(dir) {
  if (!existsSync(dir)) return null;
  if (realpathSync.native(dir) !== dir) throw new Error("Unsafe skill directory");
  for (const f of FILES) {
    const st = lstatSync(join(dir, f));
    if (!st.isFile() || st.nlink !== 1 || st.size > CODE_BYTES + 8192)
      throw new Error(`Unsafe skill file ${f}`);
  }
  const manifest = JSON.parse(readFileSync(join(dir, "skill.json"), "utf8"));
  const code = readFileSync(join(dir, "skill.mjs"), "utf8");
  const digest = skillDigest({ ...manifest, code });
  return { manifest, code, digest, markdown: readFileSync(join(dir, "SKILL.md"), "utf8") };
}

/**
 * Store a verified run's skill proposals as candidates (never callable until approved).
 * @param {string} root
 * @param {{runId: string, proposals: any[]}} input
 */
export function proposeHarnessSkills(root, { runId, proposals }) {
  const out = [];
  for (const p of (Array.isArray(proposals) ? proposals : []).slice(0, 4)) {
    const problem = skillProposalProblem(p);
    if (problem) {
      out.push({
        name: typeof p?.name === "string" ? p.name.slice(0, 40) : null,
        status: "refused",
        reason: problem,
      });
      continue;
    }
    const manifest = {
      name: p.name,
      description: p.description.trim(),
      triggers: p.triggers.map((t) => t.trim()),
      inputSchema: {
        type: "object",
        properties: p.inputSchema.properties,
        required: p.inputSchema.required ?? [],
        additionalProperties: false,
      },
      runId,
    };
    const digest = skillDigest({ ...manifest, code: p.code });
    const active = readSkill(dirOf(root, "active", p.name));
    if (active?.digest === digest) {
      out.push({ name: p.name, status: "already approved", digest });
      continue;
    }
    const existing = readSkill(dirOf(root, "candidates", p.name));
    if (existing?.digest !== digest)
      writeSkill(dirOf(root, "candidates", p.name), manifest, p.code);
    out.push({ name: p.name, status: "candidate", digest });
  }
  return out;
}

/** Candidates awaiting review and approved skills (with whether their files still match). */
export function listHarnessSkills(root) {
  const list = (kind) => {
    const base = join(skillsRoot(root), kind);
    if (!existsSync(base)) return [];
    return readdirSync(base)
      .filter((n) => NAME.test(n))
      .sort()
      .map((n) => {
        const s = readSkill(join(base, n));
        const approved = kind === "active" ? readApproval(root, n) : null;
        return {
          name: n,
          status:
            kind === "active"
              ? approved === s?.digest
                ? "approved"
                : "changed since approval"
              : "candidate",
          digest: s?.digest,
          description: s?.manifest.description,
          runId: s?.manifest.runId,
        };
      });
  };
  return { candidates: list("candidates"), approved: list("active") };
}

/** Everything a reviewer needs: the manifest, SKILL.md, the exact code and its digest. */
export function showHarnessSkill(root, name) {
  if (!NAME.test(name)) throw new Error("Invalid skill name");
  const s = readSkill(dirOf(root, "candidates", name)) ?? readSkill(dirOf(root, "active", name));
  if (!s) throw new Error(`No skill ${name}`);
  return { name, digest: s.digest, manifest: s.manifest, skillMd: s.markdown, code: s.code };
}

const approvalFile = (root) => join(skillsRoot(root), "approvals.json");
function readApprovals(root) {
  const f = approvalFile(root);
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
}
function readApproval(root, name) {
  return readApprovals(root)[name]?.digest ?? null;
}

/** Approve a reviewed candidate by the digest of the bytes that were reviewed. */
export function approveHarnessSkill(root, name, digest) {
  if (!NAME.test(name)) throw new Error("Invalid skill name");
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Approve with --digest <sha256> from forge harness skills show");
  const candidate = readSkill(dirOf(root, "candidates", name));
  if (!candidate) throw new Error(`No candidate skill ${name}`);
  if (candidate.digest !== digest)
    throw new Error("The candidate changed since that digest was reviewed: show it again");
  writeSkill(dirOf(root, "active", name), candidate.manifest, candidate.code);
  const approvals = {
    ...readApprovals(root),
    [name]: { digest, approvedAt: new Date().toISOString() },
  };
  const f = approvalFile(root);
  writeFileSync(`${f}.tmp`, JSON.stringify(approvals, null, 2), { mode: 0o600 });
  renameSync(`${f}.tmp`, f);
  rmSync(dirOf(root, "candidates", name), { recursive: true, force: true });
  return { name, status: "approved", digest, tool: `skill_${name.replace(/-/g, "_")}` };
}

/** Drop a candidate (reject) or an approved skill (remove). */
export function removeHarnessSkill(root, name, kind) {
  if (!NAME.test(name)) throw new Error("Invalid skill name");
  const dir = dirOf(root, kind === "active" ? "active" : "candidates", name);
  if (!existsSync(dir))
    throw new Error(`No ${kind === "active" ? "approved" : "candidate"} skill ${name}`);
  rmSync(dir, { recursive: true, force: true });
  if (kind === "active") {
    const approvals = readApprovals(root);
    delete approvals[name];
    writeFileSync(approvalFile(root), JSON.stringify(approvals, null, 2), { mode: 0o600 });
  }
  return { name, status: kind === "active" ? "removed" : "rejected" };
}

/** The permission-model flag of this Node.js, or null: then nothing may run sandboxed. */
export function sandboxPermissionFlag() {
  const flags = process.allowedNodeEnvironmentFlags;
  if (flags.has("--permission")) return "--permission";
  if (flags.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

// A runner clears the environment before any confined code loads: on Windows, libuv injects
// required system variables (PATH, TEMP, USERNAME, USERPROFILE, …) into every child even when it
// is given an empty env. SystemRoot stays, since Windows system calls rely on it.
export const SANDBOX_ENV_PRELUDE =
  "for(const k of Object.keys(process.env))if(k.toLowerCase()!=='systemroot')delete process.env[k];";

/**
 * Start a confined Node.js process running `runner` (an ES module source) under the permission
 * model: file reads only inside `readDir` (none at all when it is null), no writes, no child
 * processes, workers, addons or WASI, a heap cap and an empty environment. Skills and Code Mode
 * scripts share it. Throws when this Node.js has no permission model (fail closed).
 * @param {string} runner
 * @param {{readDir?: string|null, memoryMb: number, flags?: string[], argv?: string[]}} options
 */
export function spawnSandboxedNode(runner, { readDir = null, memoryMb, flags = [], argv = [] }) {
  const flag = sandboxPermissionFlag();
  if (!flag) throw new Error("This Node.js has no permission model: nothing can run sandboxed");
  return spawn(
    process.execPath,
    [
      flag,
      ...(readDir ? [`--allow-fs-read=${readDir}`] : []),
      `--max-old-space-size=${memoryMb}`,
      ...flags,
      "--input-type=module",
      "-e",
      runner,
      ...argv,
    ],
    {
      ...(readDir ? { cwd: readDir } : {}),
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot ?? "" } : {},
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
}

const RUNNER =
  SANDBOX_ENV_PRELUDE +
  "const c=[];for await(const b of process.stdin)c.push(b);" +
  "const a=JSON.parse(Buffer.concat(c).toString()||'{}');" +
  "const m=await import(process.argv[1]);" +
  "if(typeof m.default!=='function')throw new Error('skill has no default function');" +
  "const r=await m.default(a);process.stdout.write(JSON.stringify(r===undefined?null:r));";

/**
 * Run one skill call in a confined child process. Resolves with the skill's JSON result.
 * @param {string} given the approved skill's folder (a symlink is resolved)
 * @param {any} args
 * @param {{timeoutMs?: number, memoryMb?: number, outputBytes?: number, signal?: AbortSignal}} [limits]
 */
export function runSkillSandbox(given, args, limits = {}) {
  const { timeoutMs, memoryMb, outputBytes } = { ...SKILL_LIMITS, ...limits };
  // The permission model checks resolved paths: grant the real folder, or a symlinked one
  // (macOS /var → /private/var) would deny the skill its own module.
  let dir;
  try {
    dir = realpathSync.native(given);
  } catch (e) {
    return Promise.reject(e);
  }
  if (!sandboxPermissionFlag())
    return Promise.reject(
      new Error("This Node.js has no permission model: skills cannot run sandboxed"),
    );
  return new Promise((resolve, reject) => {
    const child = spawnSandboxedNode(RUNNER, {
      readDir: dir,
      memoryMb,
      argv: [pathToFileURL(join(dir, "skill.mjs")).href],
    });
    let out = Buffer.alloc(0),
      err = "",
      done = false;
    const finish = (fn, v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      limits.signal?.removeEventListener("abort", abort);
      if (child.exitCode === null) child.kill("SIGKILL");
      fn(v);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`Skill exceeded its ${timeoutMs} ms time limit`)),
      timeoutMs,
    );
    const abort = () => finish(reject, new Error("Skill call cancelled"));
    limits.signal?.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (b) => {
      out = Buffer.concat([out, b]);
      if (out.length > outputBytes)
        finish(reject, new Error(`Skill output exceeded ${outputBytes} bytes`));
    });
    child.stderr.on("data", (b) => {
      if (err.length < 2000) err += b.toString().slice(0, 2000 - err.length);
    });
    child.on("error", (e) => finish(reject, e));
    child.on("close", (code) => {
      if (code !== 0) {
        // Name the cause, not Node's trailing version banner (e.g. ERR_ACCESS_DENIED).
        const lines = err
          .trim()
          .split("\n")
          .map((l) => l.trim());
        const cause =
          lines.find((l) => /\b(?:ERR_[A-Z_]+|[A-Za-z]*Error)\b/.test(l)) ?? lines.at(-1) ?? "";
        return finish(reject, new Error(`Skill failed (exit ${code}): ${cause.slice(0, 300)}`));
      }
      try {
        finish(resolve, JSON.parse(out.toString() || "null"));
      } catch {
        finish(reject, new Error("Skill returned non-JSON output"));
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(args ?? {}));
  });
}

/**
 * Tool descriptors for every approved skill whose files still match its approved digest.
 * They carry risk "execute": the profile tool table must name `skill_<name>` ("approval" or
 * "sandbox") before a run can call one; otherwise the policy hides it.
 * @param {string} root
 */
export function approvedSkillTools(root) {
  const base = join(skillsRoot(root), "active");
  if (!existsSync(base)) return [];
  const approvals = readApprovals(root);
  const tools = [];
  for (const name of readdirSync(base)
    .filter((n) => NAME.test(n))
    .sort()) {
    const dir = join(base, name);
    let skill;
    try {
      skill = readSkill(dir);
    } catch {
      continue;
    }
    if (!skill || approvals[name]?.digest !== skill.digest) continue; // changed since approval
    const run = (args, ctx) => runSkillSandbox(dir, args, { signal: ctx?.signal });
    tools.push({
      name: `skill_${name.replace(/-/g, "_")}`,
      description: `${skill.manifest.description} (approved skill; runs sandboxed)`.slice(0, 400),
      risk: "execute",
      idempotency: "unknown",
      timeoutMs: SKILL_LIMITS.timeoutMs + 2000,
      outputCapBytes: 20000,
      inputSchema: skill.manifest.inputSchema,
      validate(args) {
        if (Buffer.byteLength(JSON.stringify(args ?? {})) > 16 * 1024)
          throw new Error("Skill arguments are too large");
      },
      execute: run,
      executeSandbox: run,
    });
  }
  return tools;
}

// The caller supplies the trusted checkout and optional sharing scopes. A proposal can
// reference an observation, but cannot create an observation or choose another checkout.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installedHarnessPython } from "./harness_python.js";
import { outsideWorkspace } from "./private_paths.js";
import { symbolCandidates } from "./reuse_symbols.js";
import { hasSecret, redactSecrets } from "./secrets.js";
import { searchSources, sourceWorkspaceRoot } from "./sources.js";
import { userStateDir } from "./util.js";

const worker = fileURLToPath(new URL("./harness_memory.py", import.meta.url));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const repoScope = (root) => `repo-${digest(sourceWorkspaceRoot(root))}`;

function stateFile(root) {
  const physical = outsideWorkspace(
    sourceWorkspaceRoot(root),
    resolve(userStateDir(), "harness-memory"),
    "Harness memory requires a private FORGE_HOME outside the checkout",
  );
  mkdirSync(physical, { recursive: true, mode: 0o700 });
  const db = join(physical, "memory.sqlite");
  if (process.platform !== "win32") {
    const dir = lstatSync(physical);
    if (!dir.isDirectory() || dir.mode & 0o077 || dir.uid !== process.getuid())
      throw new Error("Harness memory requires a private user-owned state directory (0700)");
  }
  for (const file of [db, `${db}-journal`, `${db}-wal`, `${db}-shm`]) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (
      stat &&
      (!stat.isFile() ||
        stat.nlink !== 1 ||
        (process.platform !== "win32" && (stat.mode & 0o077 || stat.uid !== process.getuid())))
    )
      throw new Error("Harness memory requires private regular database files");
  }
  return db;
}

function storage(root, file, op, data) {
  const cmd = installedHarnessPython(root);
  const result = spawnSync(cmd, ["-I", "-B", worker, file], {
    input: JSON.stringify({ op, ...data }),
    encoding: "utf8",
    timeout: 12000,
    maxBuffer: 2 * 1024 * 1024,
    cwd: dirname(file),
  });
  if (result.status !== 0 || result.error)
    throw new Error(
      "Harness memory requires Python 3 with SQLite FTS5 and a writable private state directory",
    );
  const reply = JSON.parse(result.stdout);
  if (reply.error) throw new Error(reply.error);
  return reply.value;
}

function runKey(runId) {
  if (typeof runId !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(runId) || hasSecret(runId))
    throw new Error("Invalid harness memory run ID");
  return runId;
}

/** Only reads the current private source snapshots and validated code index. The
 * source reader rechecks local visibility, identity and expiry on every query. */
export function harnessRepoSlices(root, task) {
  const repo = sourceWorkspaceRoot(root);
  const symbols = symbolCandidates(repo, task);
  const working = symbols.map((s, i) => ({
    id: `code:${s.file}:${s.line}`,
    text: `${s.file}:${s.line} declares ${s.name}`,
    score: 1 / (1 + i),
  }));
  try {
    const result = searchSources(repo, task, { budget: 600 });
    for (const h of result.hits) {
      const citation = `${h.sourceId}:${h.path ?? h.itemId} (${h.locator})`;
      working.push({ id: citation, text: `${citation}\n${h.text}`, score: h.score });
    }
    return { working, warnings: result.warnings };
  } catch {
    return {
      working,
      warnings: ["Private source lookup unavailable. Check forge sources status."],
    };
  }
}

/** Optional personal and named team scopes must be enabled by the trusted operator. */
export function createHarnessMemory(root, { personal = false, team = "" } = {}) {
  if (team && !/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(team)) throw new Error("Invalid team scope");
  const scopes = {
    repo: repoScope(root),
    ...(personal ? { personal: "personal" } : {}),
    ...(team ? { team: `team-${digest(team)}` } : {}),
  };
  const db = stateFile(root);
  const send = (op, args = {}) => storage(root, db, op, { scopes, ...args });
  function proposal(raw, runId, evidenceId) {
    const text = raw?.text;
    const validText = typeof text === "string" && text.trim() && text.length <= 8192;
    if (!validText || hasSecret(text))
      return { refusal: validText ? "secret-shaped content" : "invalid claim", runId };
    // A model may propose only into this repo. Broader scopes need a separate
    // operator call on an explicitly configured store.
    return {
      text: text.trim(),
      level: raw.level,
      layer: raw.layer,
      evidenceId: raw.evidenceId ?? evidenceId,
      runId,
      scope: "repo",
    };
  }
  return {
    observe({ runId, command, output, success, kind = "check" }) {
      runKey(runId);
      if (
        !["check", "tool"].includes(kind) ||
        typeof command !== "string" ||
        !command ||
        command.length > 8192 ||
        typeof output !== "string" ||
        typeof success !== "boolean"
      )
        throw new Error("Invalid harness observation");
      const secret = hasSecret(command) || hasSecret(output);
      return send("observe", {
        runId,
        command: secret ? "[redacted observation]" : command,
        kind,
        digest: digest(output),
        success,
        usable: !secret,
        output: secret ? "" : output.slice(0, 65536),
        truncated: output.length > 65536,
      });
    },
    propose(raw, { runId }) {
      return send("propose", { proposal: proposal(raw, runKey(runId), undefined) });
    },
    finish({ runId, status, evidence = undefined, proposals = [], recallIds = [] }) {
      runKey(runId);
      if (typeof status !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(status))
        throw new Error("Invalid harness memory status");
      return send("finish", {
        runId,
        status,
        evidenceId: evidence?.id,
        proposals: proposals.slice(0, 16).map((p) => proposal(p, runId, evidence?.id)),
        recallIds: recallIds.slice(0, 64),
      });
    },
    recall(query, { limit = 10 } = {}) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        throw new Error("Recall limit must be 1–100");
      return send("recall", { query: redactSecrets(String(query).slice(0, 4096)), limit });
    },
    /** Apply a delta against a known revision. A null value removes a chunk.
     * Chunk keys never leave this process. SQLite stores their SHA-256 digests. */
    refreshSource(source, delta, expectedRevision) {
      if (
        typeof source !== "string" ||
        !/^[a-z][a-z0-9_.-]{0,79}$/i.test(source) ||
        !Number.isSafeInteger(expectedRevision) ||
        expectedRevision < 0 ||
        !delta ||
        typeof delta !== "object" ||
        Array.isArray(delta)
      )
        throw new Error("Supply a source ID, a chunk delta and the observed source revision");
      const leaves = Object.entries(delta);
      if (
        leaves.length > 4096 ||
        leaves.some(
          ([id, hash]) =>
            !id ||
            id.length > 512 ||
            (hash !== null && (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))),
        )
      )
        throw new Error("Use at most 4096 chunk IDs with SHA-256 or null values");
      return send("refresh", {
        source,
        delta: leaves.map(([id, h]) => [digest(id), h]),
        expectedRevision,
      });
    },
    sourceState(source) {
      if (typeof source !== "string" || !/^[a-z][a-z0-9_.-]{0,79}$/i.test(source))
        throw new Error("Invalid source ID");
      return send("source", { source });
    },
    history(id) {
      return send("history", { id });
    },
    graph(query, { depth = 1 } = {}) {
      if (![1, 2].includes(depth)) throw new Error("Choose a one-hop or two-hop walk");
      return send("graph", { query: String(query).slice(0, 1024), depth });
    },
    // This operation is for a reviewer or a harness-owned detector. The model
    // never receives a general memory mutation tool.
    contradict({ id, runId, evidenceId }) {
      return send("contradict", { id, runId: runKey(runId), evidenceId });
    },
    /** Operator-only correction. Keep this API outside the model's tool registry. */
    correct({ id, runId, text, reason, actor }) {
      if (
        ![text, reason, actor].every(
          (v) => typeof v === "string" && v.trim() && v.length <= 2048 && !hasSecret(v),
        )
      )
        throw new Error("Supply a non-secret corrected claim, reason and operator identity");
      return send("correct", { id, runId: runKey(runId), text: text.trim(), reason, actor });
    },
    share(id, scope) {
      return send("share", { id, target: scope });
    },
    receipt(id) {
      return send("receipt", { id });
    },
    review({ limit = 25 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
        throw new Error("Review limit must be 1–100");
      return send("review", { limit });
    },
    stats() {
      return send("stats");
    },
    candidates() {
      return send("candidates");
    },
  };
}

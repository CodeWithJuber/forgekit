// Enrollment, pending bytes and the acknowledged cursor belong to the local user.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  inspectRelay,
  manifestFiles,
  pendingRelayChange,
  queueRelayChange,
  RELAY_MANIFEST,
  relayChange,
  relayHistory,
  relayKeys,
  remoteRelayIndex,
} from "./cloud_relay.js";
import {
  cloudDeadline,
  cloudSnapshotPaths,
  ignoredWorkspacePaths,
  MAX_FILE,
  sha,
  workspaceId,
  workspaceSnapshot,
} from "./cloud_snapshot.js";
import { outsideWorkspace } from "./private_paths.js";
import { userStateDir } from "./util.js";

function directory(root, transport = "cloud") {
  if (transport !== "cloud" && transport !== "relay") throw new Error("Unknown cloud transport");
  const home = outsideWorkspace(
    root,
    join(userStateDir(), transport),
    "Cloud enrollment requires private state outside the workspace",
  );
  const dir = join(home, sha(realpathSync.native(root)));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const s = lstatSync(dir);
  if (
    realpathSync.native(dir) !== dir ||
    !s.isDirectory() ||
    (process.platform !== "win32" && (s.mode & 0o077 || s.uid !== process.getuid()))
  )
    throw new Error("Private cloud state is unsafe");
  return dir;
}
function get(path) {
  try {
    if (!lstatSync(path).isFile()) throw new Error("Invalid local cloud state");
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
/** Revisions this device has pushed or read without a pin, oldest first (bounded). */
const SEEN_LIMIT = 1024;
function seenRevisions(dir) {
  const v = get(join(dir, "seen.json"));
  return Array.isArray(v?.revisions) ? v.revisions.filter((r) => typeof r === "string") : [];
}
function recordSeen(dir, ...revisions) {
  const seen = seenRevisions(dir);
  let changed = false;
  for (const r of revisions) {
    if (!r || seen.at(-1) === r) continue;
    seen.push(r);
    changed = true;
  }
  if (changed) save(join(dir, "seen.json"), { revisions: seen.slice(-SEEN_LIMIT) });
}
/** Refuse a served revision this device knows to be older (see relayHistory). */
function checkSeen(dir, revision, parent) {
  const h = relayHistory(seenRevisions(dir), revision, parent);
  if (h.state === "older" || h.state === "fork" || h.state === "missing")
    throw Object.assign(new Error(`Relay history check failed: ${h.reason}`), {
      code: "relay_rollback",
    });
  return h;
}

function save(path, value) {
  const tmp = `${path}.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
async function locked(dir, fn) {
  const path = join(dir, "lock"),
    temp = `${path}.${randomUUID()}`;
  writeFileSync(temp, String(process.pid), { mode: 0o600, flag: "wx" });
  try {
    try {
      linkSync(temp, path);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      // Serialize stale-owner recovery. Re-read the owner inside the recovery section.
      const gate = `${path}.recovery`;
      try {
        mkdirSync(gate, { mode: 0o700 });
      } catch {
        throw new Error("Cloud operation in progress");
      }
      try {
        if (existsSync(path)) {
          const pid = Number(readFileSync(path, "utf8"));
          if (!Number.isSafeInteger(pid) || pid < 1)
            throw new Error("Invalid cloud operation lock");
          try {
            process.kill(pid, 0);
            throw new Error("Cloud operation in progress");
          } catch (error) {
            if (error.code !== "ESRCH") throw error;
          }
          rmSync(path);
        }
        linkSync(temp, path);
      } finally {
        rmSync(gate, { recursive: true });
      }
    }
    try {
      return await fn();
    } finally {
      rmSync(path, { force: true });
    }
  } finally {
    rmSync(temp, { force: true });
  }
}
export function endpoint(value) {
  const u = new URL(value);
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    u.pathname !== "/" ||
    !(
      u.protocol === "https:" ||
      (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
    )
  )
    throw new Error("Use a private HTTPS endpoint origin or loopback HTTP origin");
  return u.origin;
}
function publicConfig(config) {
  return {
    endpoint: config.endpoint,
    workspace: config.workspace,
    tokenEnv: config.tokenEnv,
    scope: "full-workspace",
    includeIgnored: config.includeIgnored === true,
    ...(config.transport === "relay"
      ? { transport: "relay", tenant: config.tenant, keyEnv: config.keyEnv }
      : {}),
  };
}
export async function configureCloud(
  root,
  {
    url,
    workspace,
    tokenEnv,
    fullWorkspace,
    includeIgnored = false,
    tenant = undefined,
    keyEnv = undefined,
  },
  transport = "cloud",
) {
  if (!fullWorkspace)
    throw new Error(
      "Full workspace content includes source, prompts, memory and recorded artifacts. Configure with --full-workspace to enroll.",
    );
  if (
    !workspaceId(workspace) ||
    typeof tokenEnv !== "string" ||
    !/^[A-Z_][A-Z0-9_]*$/.test(tokenEnv)
  )
    throw new Error("Provide a workspace ID and credential environment-variable name");
  if (
    transport === "relay" &&
    (!workspaceId(tenant) || !/^[A-Z_][A-Z0-9_]*$/.test(keyEnv || "") || keyEnv === tokenEnv)
  )
    throw new Error(
      "Relay enrollment requires a tenant and a distinct key environment-variable name",
    );
  cloudSnapshotPaths(root);
  const dir = directory(root, transport);
  return locked(dir, () => {
    const path = join(dir, "config.json");
    if (existsSync(path))
      throw new Error("Workspace already enrolled. Use logout before changing enrollment.");
    const config = {
      endpoint: endpoint(url),
      includeIgnored: includeIgnored === true,
      workspace,
      tokenEnv,
      ...(transport === "relay" ? { transport, tenant, keyEnv } : {}),
    };
    if (transport === "relay") Object.assign(config, { keyBinding: relayKeys(config).binding });
    save(path, config);
    return publicConfig(config);
  });
}
function configured(dir, transport = "cloud") {
  const config = get(join(dir, "config.json"));
  if (!config) throw new Error("Workspace has no " + transport + " enrollment");
  if ((config.transport ?? "cloud") !== transport) throw new Error("Enrollment transport mismatch");
  return config;
}
function authorization(config) {
  const token = process.env[config.tokenEnv];
  if (!token || token.length < 32)
    throw new Error("A scoped cloud credential of at least 32 characters is required");
  return token;
}
/**
 * How many times a request is sent again after its connection was reset or closed before any
 * response (hand-set). fetch keeps idle keep-alive connections. When synchronous work (a
 * snapshot) holds the event loop past the server's idle limit, the server can close the pooled
 * connection just as a request is written to it, before reading it.
 */
export const CLOUD_RESEND_LIMIT = 1;
// What fetch reports when a connection it reused is reset or closed under a written request.
// Connect failures (ECONNREFUSED, ENOTFOUND, TLS) and timeouts are not among them.
const CLOSED_BEFORE_RESPONSE = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
/**
 * fetch, sent again on a closed connection only when `resendable`. One `init` (one deadline
 * signal, one string body) serves every attempt.
 * @param {string} url
 * @param {RequestInit} init
 * @param {boolean} resendable
 */
async function fetchResending(url, init, resendable) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      const err = /** @type {Error & {cause?: {code?: string}}} */ (e);
      if (
        !resendable ||
        attempt >= CLOUD_RESEND_LIMIT ||
        err.name === "TimeoutError" ||
        !CLOSED_BEFORE_RESPONSE.has(err.cause?.code ?? "")
      )
        throw e;
    }
  }
}
async function request(config, method, sub = "", body = undefined) {
  const relay = config.transport === "relay";
  if (relay) relayKeys(config);
  const prefix = relay ? "/v1/relay/" + config.tenant + "/" : "/v1/workspaces/";
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  // Only idempotent requests are resent (RFC 9110 §9.2.2, read 2026-11-30:
  // https://www.rfc-editor.org/rfc/rfc9110#section-9.2.2). GET is safe. POST /sync carries the
  // change id, and the store answers an already-journaled id with the same digest as a replay
  // instead of applying it again (cloud_store.py). DELETE mints a new tombstone, so it is not.
  const idempotent = method === "GET" || (method === "POST" && sub === "/sync");
  let r;
  try {
    r = await fetchResending(
      `${config.endpoint}${prefix}${config.workspace}${sub}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${authorization(config)}`,
          "Content-Type": "application/json",
        },
        body: encoded,
        redirect: "error",
        signal: AbortSignal.timeout(cloudDeadline(encoded ? Buffer.byteLength(encoded) : 0)),
      },
      idempotent,
    );
  } catch (e) {
    // fetch reports every network failure as "fetch failed"; the cause says which one
    // (ECONNREFUSED, ENOTFOUND, a TLS error, a timeout). Keep it, never the credentials.
    const err = /** @type {Error & {cause?: {code?: string, message?: string}}} */ (e);
    const cause =
      err.name === "TimeoutError"
        ? "timed out"
        : (err.cause?.code ?? err.cause?.message ?? err.message ?? "network error");
    throw Object.assign(
      new Error(`Cloud request to ${config.endpoint} failed: ${cause}. Any pending upload is kept`),
      { code: "cloud_unreachable", cause: err },
    );
  }
  if (!r.ok) {
    await r.body?.cancel();
    throw Object.assign(
      new Error(
        "Cloud request failed (HTTP " +
          r.status +
          ")" +
          (r.status === 409
            ? ". Remote revision changed. Compare this checkout with the remote manifest."
            : ""),
      ),
      { status: r.status },
    );
  }
  if (!relay) return r.json();
  // Enforce the bound on decompressed bytes even when a remote omits Content-Length.
  const reader = r.body?.getReader();
  if (!reader) throw new Error("Missing relay response");
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > Math.ceil((MAX_FILE * 4) / 3) + 65536) {
      await reader.cancel();
      throw new Error("Relay response exceeds capacity");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function previewCloud(root, transport = "cloud", { includeIgnored = false } = {}) {
  const dir = directory(root, transport),
    config = get(join(dir, "config.json"));
  const token = config ? process.env[config.tokenEnv] : undefined;
  const secrets = token ? [token] : [];
  if (config?.transport === "relay") {
    relayKeys(config);
    secrets.push(process.env[config.keyEnv]);
  }
  const snapshot = workspaceSnapshot(root, secrets, {
    includeIgnored: includeIgnored || config?.includeIgnored === true,
  });
  return {
    bytes: snapshot.bytes,
    skipped: snapshot.skipped,
    ignoredPaths: snapshot.ignoredPaths,
    files: snapshot.files.map(({ content, ...meta }) => meta),
  };
}
export async function cloudStatus(root, remote = false, transport = "cloud") {
  const dir = directory(root, transport),
    config = get(join(dir, "config.json"));
  if (!config) return { enrolled: false };
  const state = get(join(dir, "cursor.json"));
  let remoteState;
  if (remote) {
    if (transport === "relay") {
      const index = await remoteRelayIndex(
        relayKeys(config),
        (sub) => request(config, "GET", sub),
        undefined,
      );
      // Status reports the history check instead of failing on it.
      const history = relayHistory(seenRevisions(dir), index.revision, index.parent);
      remoteState = {
        revision: index.revision,
        authenticated: Boolean(index.manifest),
        files: index.files.length,
        history: history.state,
        ...(history.reason ? { warning: history.reason } : {}),
      };
    } else remoteState = await request(config, "GET");
  }
  return {
    enrolled: true,
    ...publicConfig(config),
    revision: state?.revision ?? null,
    pending: existsSync(join(dir, "pending.json")),
    ...(remote ? { remote: remoteState } : {}),
  };
}
function checkPendingScope(root, config, paths) {
  if (config.includeIgnored === true) return;
  const names = paths.filter((name) => !name.startsWith(".forge-cloud-export/"));
  if (ignoredWorkspacePaths(root, names).size)
    throw new Error(
      `Pending upload includes files now ignored by Git. Run forge ${config.transport ?? "cloud"} preview, then push --replace-remote --confirm to rebuild the batch.`,
    );
}
export async function pushCloud(
  root,
  { replaceRemote = false, confirmed = false } = {},
  transport = "cloud",
) {
  if (replaceRemote && !confirmed)
    throw new Error("Replacing the remote baseline requires --confirm");
  cloudSnapshotPaths(root);
  const dir = directory(root, transport);
  return locked(dir, async () => {
    const config = configured(dir, transport),
      token = authorization(config);
    const queued = join(dir, "pending.json"),
      cursor = join(dir, "cursor.json");
    if (transport === "relay") {
      const keys = relayKeys(config);
      const base = replaceRemote
        ? await remoteRelayIndex(keys, (sub) => request(config, "GET", sub), undefined)
        : (get(cursor) ?? { revision: null, manifest: null });
      // Rebuilding on what the relay serves must not rebuild on a state it rolled back to.
      if (replaceRemote) checkSeen(dir, base.revision, base.parent);
      if (replaceRemote) {
        save(cursor, { revision: base.revision, manifest: base.manifest });
        rmSync(queued, { force: true });
      }
      const stored = get(queued);
      let change = stored && pendingRelayChange(keys, stored);
      if (change) {
        const manifest = change.files.find((file) => file.path === RELAY_MANIFEST);
        const names = manifestFiles(keys, { revision: change.id, manifest }).map(
          (file) => file.path,
        );
        checkPendingScope(root, config, names);
      }
      if (change && change.id !== base.revision && change.parent !== base.revision)
        throw new Error("Pending relay upload has a different parent revision");
      let skipped = {};
      if (!change) {
        const snapshot = workspaceSnapshot(root, [token, process.env[config.keyEnv]], {
          includeIgnored: config.includeIgnored === true,
        });
        skipped = snapshot.skipped;
        change = relayChange(keys, base, snapshot);
        if (!change) return { revision: base.revision, modified: 0, removed: 0, skipped };
        save(queued, queueRelayChange(keys, change));
      }
      const answer = await request(config, "POST", "/sync", change);
      if (answer.revision !== change.id)
        throw new Error("Invalid relay acknowledgement; snapshot is pending");
      const manifest = change.files.find((f) => f.path === RELAY_MANIFEST);
      save(cursor, { revision: change.id, manifest });
      rmSync(queued);
      recordSeen(dir, change.parent, change.id);
      return {
        revision: change.id,
        modified: change.files.length - 1,
        removed: change.removed.length,
        skipped,
      };
    }
    if (replaceRemote) {
      const remote = await request(config, "GET");
      const files = Object.fromEntries(
        remote.files.map((f) => [f.path, `${f.sha256}:${f.kind}:${f.redacted}`]),
      );
      save(cursor, { revision: remote.revision, files });
      rmSync(queued, { force: true });
    }
    let change = get(queued);
    if (change)
      checkPendingScope(
        root,
        config,
        change.files.map((file) => file.path),
      );
    const prior = get(cursor) ?? { revision: null, files: {} };
    let skipped = {};
    if (!change) {
      const snapshot = workspaceSnapshot(root, [token], {
        includeIgnored: config.includeIgnored === true,
      });
      skipped = snapshot.skipped;
      const old = new Map(Object.entries(prior.files));
      const files = [];
      for (const file of snapshot.files) {
        const fingerprint = `${file.sha256}:${file.kind}:${file.redacted}`;
        if (old.get(file.path) !== fingerprint) files.push(file);
        old.delete(file.path);
      }
      const removed = [...old.keys()];
      if (prior.revision && files.length === 0 && removed.length === 0)
        return { revision: prior.revision, modified: 0, removed: 0, skipped };
      change = { id: randomUUID(), parent: prior.revision, files, removed };
      save(queued, change);
    }
    const answer = await request(config, "POST", "/sync", change);
    if (answer.revision !== change.id)
      throw new Error("Invalid acknowledgement; snapshot is pending");
    const next = new Map(Object.entries(prior.files));
    for (const f of change.files) next.set(f.path, `${f.sha256}:${f.kind}:${f.redacted}`);
    for (const path of change.removed) next.delete(path);
    save(cursor, { revision: answer.revision, files: Object.fromEntries(next) });
    rmSync(queued);
    return {
      revision: answer.revision,
      modified: change.files.length,
      removed: change.removed.length,
      skipped,
    };
  });
}
export async function readRelay(root, path = undefined, revision = undefined) {
  const dir = directory(root, "relay");
  const config = configured(dir, "relay");
  const result = await inspectRelay(
    relayKeys(config),
    (sub) => request(config, "GET", sub),
    path,
    revision,
  );
  // A revision the caller pinned was checked against that pin; otherwise the served one is
  // checked against this device's history, and on success becomes part of it. A refused
  // read returns no content.
  if (revision === undefined) {
    checkSeen(dir, result.revision, result.parent);
    recordSeen(dir, result.revision);
  }
  return result;
}
export async function removeCloud(root, remote = false, confirmed = false, transport = "cloud") {
  if (remote && !confirmed)
    throw new Error("Cloud delete requires --confirm and an admin credential");
  const dir = directory(root, transport);
  return locked(dir, async () => {
    if (remote) await request(configured(dir, transport), "DELETE");
    for (const name of ["config.json", "pending.json", "cursor.json", "seen.json"])
      rmSync(join(dir, name), { force: true });
    return { enrolled: false, remoteDeleted: remote };
  });
}

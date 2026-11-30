// forge integrations — opt-in third-party MCP servers. These are NOT installed by default
// (P0-06): `forge init` only wires forge's own server. Each entry here is added explicitly
// via `forge integrations add <name>`, which first shows the package, its network behaviour,
// and the files it will touch, then requires confirmation (--yes) before writing anything.
//
// Installed integrations are RECORDED in `.forge/forge.config.json` under `mcp.integrations`
// (RA-03): every emit — sync or add — computes the same full managed set (registry ∪
// recorded integrations), so one command can no longer delete another's servers. Ownership
// (what forge may OVERWRITE when a same-name entry already exists) is recorded PER TARGET in
// `mcp.adopted` as `{server, target}` pairs (ME-08): adopting a same-name entry for one
// tool's config never authorises overwriting another tool's same-name entry. Legacy bare
// names (`adopted: ["context7"]`) are still honoured — treated as "adopted for every
// target" — and migrated to per-target pairs on the next write. A fresh add that forge
// itself creates owns exactly the targets where it wrote (auto-adopt), which are only the
// recorded tool set's targets; a tool that joins the set later has the copies sync wrote
// for it claimed by claimEmittedIntegrations under the same rule. A pre-existing
// DIVERGENT same-name entry needs an explicit --adopt for THAT target. Registry names carry
// no implicit ownership (ME-09): a divergent user entry named e.g. `forge-cortex` is
// preserved and reported like any other collision. Add/remove are ordered so disk and the
// record never drift silently (ME-10): add emits first and records only on success; remove
// cleans disk first and drops the record only when every target cleanup succeeded.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import {
  continueFileFor,
  emitMcp,
  foreignTargets,
  MCP_TARGET_FILES,
  mcpTargetFilesFor,
  removeMcp,
  targetDefinition,
  validateServerName,
} from "./emit/mcp.js";
import {
  bindingDigest,
  forgetBinding,
  readBinding,
  remoteDefinition,
  saveBinding,
  validBinding,
} from "./remote_endpoints.js";
import { readForgeConfig, recordedTools, writeForgeConfig } from "./repo_config.js";

/** The catalog of known optional integrations. Keep each entry honest about what running it
 *  actually does (network, third-party code execution). */
export const INTEGRATIONS = {
  context7: {
    server: { command: "npx", args: ["-y", "@upstash/context7-mcp@3.2.2"] },
    pkg: "@upstash/context7-mcp@3.2.2",
    network: "yes — `npx -y` downloads and executes the package on every session start",
    why: "live library-documentation lookup",
  },
  playwright: {
    server: { command: "npx", args: ["-y", "@playwright/mcp@0.0.85", "--isolated"] },
    pkg: "@playwright/mcp@0.0.85",
    network: "downloads the package; controls a browser and visits pages chosen by the agent",
    why: "browser automation, accessibility snapshots and UI tests",
  },
  // Google's defaults send usage statistics and performance-trace URLs (CrUX) off the machine, so
  // both are switched off here; --isolated uses a temporary profile, never the person's own.
  devtools: {
    server: {
      command: "npx",
      args: [
        "-y",
        "chrome-devtools-mcp@1.14.0",
        "--no-usage-statistics",
        "--no-performance-crux",
        "--isolated",
      ],
    },
    pkg: "chrome-devtools-mcp@1.14.0",
    network:
      "downloads the package; launches Chrome and visits pages chosen by the agent; with these flags no usage statistics are sent and no CrUX lookups are made, but the server still checks the npm registry for updates now and then (set CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS to stop that)",
    why: "performance traces, network requests, console errors with source-mapped stacks and screenshots",
  },
};

export function listIntegrations() {
  return Object.entries(INTEGRATIONS).map(([name, m]) => ({
    name,
    pkg: m.pkg,
    network: m.network,
    why: m.why,
  }));
}

/** Describe what `add <name>` would do, without writing anything. `writes` lists the files
 *  it would touch: those of the tool set `forge init` recorded (every tool when none is). */
export function planIntegration(name, { targetRoot = process.cwd() } = {}) {
  const m = Object.hasOwn(INTEGRATIONS, name) ? INTEGRATIONS[name] : null;
  if (!m) return { ok: false, reason: `unknown integration: ${name}` };
  const cfg = readForgeConfig(targetRoot);
  const tools = cfg.corrupt ? null : recordedTools(cfg);
  const writes = [
    ...mcpTargetFilesFor(tools),
    ...(tools === null || tools.includes("continue")
      ? [`.continue/mcpServers/${continueFileFor(name)}`]
      : []),
  ];
  return { ok: true, name, pkg: m.pkg, network: m.network, why: m.why, writes };
}

/**
 * The `mcp` record from the repo config, shape-validated. `adopted` is returned as a mixed
 * list of legacy bare names (strings) and per-target `{server, target}` pairs — both are
 * honoured by `adoptionOwns`; `expandAdopted` migrates them to pairs on write.
 */
function mcpRecord(cfg) {
  const raw = cfg.mcp && typeof cfg.mcp === "object" && !Array.isArray(cfg.mcp) ? cfg.mcp : {};
  const integrations = Array.isArray(raw.integrations)
    ? raw.integrations.filter((n) => typeof n === "string")
    : [];
  const adopted = Array.isArray(raw.adopted)
    ? raw.adopted.filter(
        (a) =>
          typeof a === "string" ||
          (a &&
            typeof a === "object" &&
            typeof a.server === "string" &&
            typeof a.target === "string"),
      )
    : [];
  const versions = Object.fromEntries(
    Object.entries(raw.versions ?? {}).filter(
      ([name, version]) =>
        /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) &&
        !(name in Object.prototype) &&
        name !== "forge-cortex" &&
        typeof version === "string" &&
        stableVersion(version),
    ),
  );
  const privateBindings = (records) =>
    Object.fromEntries(
      Object.entries(records ?? {}).filter(
        ([id, key]) =>
          /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) &&
          !(id in Object.prototype) &&
          id !== "forge-cortex" &&
          validBinding(key),
      ),
    );
  return {
    integrations,
    adopted,
    versions,
    remotes: privateBindings(raw.remotes),
    local: privateBindings(raw.local),
  };
}

/**
 * Build the per-target ownership predicate `owns(target, name)` from an adoption record.
 * A legacy bare name is a wildcard (adopted for every target); a `{server, target}` pair is
 * scoped to exactly that target — the crux of ME-08.
 */
function adoptionOwns(adopted) {
  const wildcard = new Set();
  const pairs = new Set();
  for (const a of adopted) {
    if (typeof a === "string") wildcard.add(a);
    else pairs.add(`${a.server}\t${a.target}`);
  }
  return (target, name) => wildcard.has(name) || pairs.has(`${name}\t${target}`);
}

/** Normalise an adoption record to deduped per-target pairs — migrating legacy bare names
 *  (expanded across every ownable target) to `{server, target}` on write (ME-08). */
function expandAdopted(adopted) {
  const out = [];
  const seen = new Set();
  const push = (server, target) => {
    const k = `${server}\t${target}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ server, target });
    }
  };
  for (const a of adopted) {
    if (typeof a === "string") for (const t of MCP_TARGET_FILES) push(a, t);
    else push(a.server, a.target);
  }
  return out;
}

/** The built-in server registry (source/mcp.json) — implicitly managed, always emitted. */
function registryServers() {
  const p = join(BRAND.root, "source", "mcp.json");
  if (!existsSync(p)) return {};
  return JSON.parse(readFileSync(p, "utf8"));
}

// Only a known server ID and an exact numeric release can reach a managed stdio command.
// Arbitrary commands/paths read from a project's config are never execution authority.
export const stableVersion = (v) =>
  typeof v === "string" && /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/.test(v);

function integrationServer(name, rec, targetRoot) {
  if (Object.hasOwn(rec.local, name))
    return { command: BRAND.cli, args: ["integrations", "serve-local", name] };
  if (Object.hasOwn(rec.remotes, name)) return readBinding(targetRoot, name, rec.remotes[name]);
  const version = Object.hasOwn(rec.versions, name) && rec.versions[name];
  return version
    ? { command: BRAND.cli, args: ["integrations", "run", name, version] }
    : INTEGRATIONS[name].server;
}

/** Registry ∪ recorded integrations (that exist in the catalog) — the full managed set. */
function managedServers(rec, targetRoot, unbound = []) {
  const servers = { ...registryServers() };
  for (const name of rec.integrations) {
    if (
      !Object.hasOwn(INTEGRATIONS, name) &&
      !Object.hasOwn(rec.versions, name) &&
      !Object.hasOwn(rec.remotes, name) &&
      !Object.hasOwn(rec.local, name)
    )
      continue;
    const definition = integrationServer(name, rec, targetRoot);
    if (definition) servers[name] = definition;
    else unbound.push(name);
  }
  return servers;
}

/**
 * The full managed MCP state for a repo — the ONE computation both `sync` and
 * `integrations add` share, so they can never oscillate (RA-03):
 *   servers = registry ∪ (recorded integrations that exist in the catalog)
 *   owns    = adoptionOwns(recorded adopted) — PER TARGET (ME-08); registry names carry NO
 *             implicit ownership (ME-09), so a divergent same-name entry is preserved.
 * A corrupt repo config is NEVER treated as "no integrations installed": the result falls
 * back to registry-only, owns nothing implicitly, and says so, so nothing gets clobbered.
 * @param {string} targetRoot
 * @returns {{servers:Record<string, any>, owns:(target:string,name:string)=>boolean,
 *   corrupt:boolean, warning?:string}}
 */
export function managedMcpState(targetRoot) {
  const cfg = readForgeConfig(targetRoot);
  if (cfg.corrupt) {
    return {
      servers: { ...registryServers() },
      owns: () => false,
      corrupt: true,
      warning: `${cfg.path} is not valid JSON — MCP emitted registry-only; recorded integrations left untouched (fix or delete it)`,
    };
  }
  const rec = mcpRecord(cfg);
  const unbound = [];
  const servers = managedServers(rec, targetRoot, unbound);
  return {
    servers,
    ...(unbound.length
      ? { warning: `Connect the following HTTP endpoints in this workspace: ${unbound.join(", ")}` }
      : {}),
    owns: adoptionOwns(rec.adopted),
    corrupt: false,
  };
}

/**
 * Install an integration. ME-10 order: emit the FULL managed set into every target FIRST,
 * then record the install in `.forge/forge.config.json` ONLY if every target emitted without
 * error — a partial write never leaves a fully-installed record behind. Ownership is decided
 * PER TARGET (ME-08): forge auto-adopts exactly the targets where it wrote a fresh/identical
 * entry; a pre-existing DIVERGENT same-name entry on a target is preserved and reported
 * unless `adopt: true` (--adopt) claims it. `res.adopted` reports whether pre-existing
 * divergent entries were claimed.
 */
export function addIntegration(
  name,
  {
    targetRoot = process.cwd(),
    adopt = false,
    version = undefined,
    remote = undefined,
    localBinding = undefined,
  } = {},
) {
  const m = Object.hasOwn(INTEGRATIONS, name) ? INTEGRATIONS[name] : null;
  if (!m && !version && !remote && !localBinding)
    return { ok: false, reason: `unknown integration: ${name}` };
  try {
    validateServerName(name);
  } catch (err) {
    return { ok: false, reason: err.message };
  }
  const cfg = readForgeConfig(targetRoot);
  // Corrupt config: refuse rather than emit an unrecorded (and therefore un-removable,
  // oscillation-prone) server. The config module already warned on stderr.
  if (cfg.corrupt)
    return {
      ok: false,
      reason: `${cfg.path} is not valid JSON — cannot update the managed-set record (fix or delete it)`,
    };
  const rec = mcpRecord(cfg);
  if (localBinding || Object.hasOwn(rec.local, name)) {
    if (
      !validBinding(localBinding) ||
      name in Object.prototype ||
      Object.hasOwn(registryServers(), name) ||
      m ||
      version ||
      remote ||
      Object.hasOwn(rec.remotes, name) ||
      Object.hasOwn(rec.versions, name)
    )
      return {
        ok: false,
        reason:
          "Name is reserved or bound to another integration; remove the old binding before changing transport",
      };
    if (rec.local[name] && rec.local[name] !== localBinding)
      return { ok: false, reason: "Remove this integration before changing its installed program" };
    rec.local[name] = localBinding;
  }
  if (
    remote &&
    (m || version || Object.hasOwn(rec.versions, name) || Object.hasOwn(registryServers(), name))
  )
    return { ok: false, reason: "Name is already used by a package or built-in integration" };
  if (!remote && Object.hasOwn(rec.remotes, name))
    return {
      ok: false,
      reason: "Remove the HTTP integration before using this name for a package",
    };
  if (remote) {
    const definition = remoteDefinition(name, remote.url, remote.tokenEnv);
    const selection = recordedTools(cfg);
    const supported =
      mcpTargetFilesFor(selection).some((target) => targetDefinition(target, definition)) ||
      ((selection === null || selection.includes("continue")) &&
        targetDefinition("continue", definition));
    if (!supported)
      return {
        ok: false,
        reason:
          "The selected clients do not support this HTTP transport and authentication combination",
      };
    if (Object.hasOwn(rec.remotes, name) && rec.remotes[name] !== bindingDigest(definition)) {
      return {
        ok: false,
        reason: "Remove this endpoint before changing its address or authentication",
      };
    }
    rec.remotes[name] = saveBinding(targetRoot, name, definition);
  }
  if (version !== undefined && !stableVersion(version))
    return { ok: false, reason: "Invalid integration version" };
  if (version) rec.versions[name] = version;
  const server = integrationServer(name, rec, targetRoot);
  const servers = { ...managedServers(rec, targetRoot), [name]: server };
  // Only the tools `forge init` recorded for this repo (every tool when none are), the same
  // set `forge sync` emits for, so adding a server never creates an unused tool's config.
  const tools = recordedTools(cfg);
  // Per-target ownership: forge owns the targets where it writes fresh (or byte-identical);
  // a pre-existing divergent entry is owned only with --adopt. A target outside the tool set
  // gets nothing written, so it is never claimed: a same-name entry a person adds there later
  // stays theirs, even once that tool joins the set (ME-08).
  const targets = mcpTargetFilesFor(tools);
  const foreign = foreignTargets(targetRoot, name, server);
  const anyForeign = targets.some((t) => foreign.has(t));
  const newAdoptions = [];
  for (const t of targets)
    if (targetDefinition(t, server) && (!foreign.has(t) || adopt))
      newAdoptions.push({ server: name, target: t });
  const owns = adoptionOwns([...rec.adopted, ...newAdoptions]);
  // Emit FIRST (ME-10). A per-target write failure surfaces as an `error` row.
  const rows = emitMcp({ targetRoot, servers, owns, tools });
  const failed = rows.filter((r) => r.action === "error");
  if (failed.length)
    return {
      ok: false,
      incomplete: true,
      name,
      rows,
      reason: `incomplete: MCP emission failed for ${failed.map((r) => r.target).join(", ")} — install NOT recorded; fix and re-run \`${BRAND.cli} integrations add ${name} --yes\``,
    };
  // Record only after a fully successful emit.
  const w = writeForgeConfig(targetRoot, (c) => {
    const cur = mcpRecord(c);
    const integrations = cur.integrations.includes(name)
      ? cur.integrations
      : [...cur.integrations, name];
    const adopted = expandAdopted([...cur.adopted, ...newAdoptions]);
    c.mcp = {
      ...(typeof c.mcp === "object" && c.mcp ? c.mcp : {}),
      integrations,
      adopted,
      ...(version ? { versions: { ...cur.versions, [name]: version } } : {}),
      ...(localBinding ? { local: { ...cur.local, [name]: localBinding } } : {}),
      ...(remote ? { remotes: { ...cur.remotes, [name]: rec.remotes[name] } } : {}),
    };
    return c;
  });
  if (w.ok === false) return { ok: false, reason: w.reason };
  return { ok: true, name, adopted: anyForeign ? adopt : true, rows };
}

/**
 * After the tool set grows (`forge init --tools …`, `forge tools <name>`) and sync has emitted
 * the recorded integrations into the new tools' configs, claim those copies by the rule `add`
 * applies at install time: an entry that is absent or byte-identical to forge's spec is
 * forge's, a divergent one stays the person's (ME-08). Later spec updates then refresh those
 * copies and `remove` deletes them. Writes the config only when something new is claimed
 * (every write leaves a backup), so re-running it is free. Never throws.
 * @param {string} [targetRoot]
 * @returns {{claimed: {server:string, target:string}[]}}
 */
export function claimEmittedIntegrations(targetRoot = process.cwd()) {
  const cfg = readForgeConfig(targetRoot);
  if (cfg.corrupt) return { claimed: [] };
  const rec = mcpRecord(cfg);
  const owns = adoptionOwns(rec.adopted);
  const targets = mcpTargetFilesFor(recordedTools(cfg));
  const claimed = [];
  for (const name of rec.integrations) {
    const m = Object.hasOwn(INTEGRATIONS, name) ? INTEGRATIONS[name] : null;
    if (
      !m &&
      !Object.hasOwn(rec.versions, name) &&
      !Object.hasOwn(rec.remotes, name) &&
      !Object.hasOwn(rec.local, name)
    )
      continue;
    let foreign;
    try {
      const def = integrationServer(name, rec, targetRoot);
      if (!def) continue;
      foreign = foreignTargets(targetRoot, name, def);
    } catch {
      continue; // an unreadable target: claim nothing for this server
    }
    for (const target of targets)
      if (!owns(target, name) && !foreign.has(target)) claimed.push({ server: name, target });
  }
  if (!claimed.length) return { claimed };
  const w = writeForgeConfig(targetRoot, (c) => {
    const cur = mcpRecord(c);
    c.mcp = {
      ...(typeof c.mcp === "object" && c.mcp ? c.mcp : {}),
      integrations: cur.integrations,
      adopted: expandAdopted([...cur.adopted, ...claimed]),
    };
    return c;
  });
  return w.ok === false ? { claimed: [] } : { claimed };
}

/**
 * Reverse `add <name>`. ME-10 order: clean every target FIRST (per-server Continue file,
 * forge-marked Codex block, and JSON entries adopted for that target or byte-identical to
 * forge's spec), then drop it from the persistent record ONLY if every target cleanup
 * succeeded. If any target cleanup fails the record is KEPT and an incomplete transaction is
 * reported, so a later remove/sync can finish. A user's own divergent entry is left in place
 * and reported. Second remove is a no-op.
 */
export function removeIntegration(name, { targetRoot = process.cwd() } = {}) {
  const m = Object.hasOwn(INTEGRATIONS, name) ? INTEGRATIONS[name] : null;
  const cfg = readForgeConfig(targetRoot);
  if (cfg.corrupt)
    return {
      ok: false,
      reason: `${cfg.path} is not valid JSON — cannot update the managed-set record (fix or delete it)`,
    };
  const before = mcpRecord(cfg);
  if (
    !m &&
    !Object.hasOwn(before.versions, name) &&
    !Object.hasOwn(before.remotes, name) &&
    !Object.hasOwn(before.local, name)
  )
    return { ok: false, reason: `unknown integration: ${name}` };
  const adoptedName = (a) => (typeof a === "string" ? a : a.server);
  const wasRecorded =
    before.integrations.includes(name) || before.adopted.some((a) => adoptedName(a) === name);
  if (!wasRecorded) return { ok: true, name, removed: false, rows: [] };
  const owns = adoptionOwns(before.adopted);
  // Clean disk FIRST (ME-10). A per-target cleanup failure surfaces as an `error` row.
  const def = integrationServer(name, before, targetRoot);
  const rows = removeMcp({
    targetRoot,
    name,
    removeJsonEntry: (target, current) =>
      owns(target, name) ||
      (def && JSON.stringify(current) === JSON.stringify(targetDefinition(target, def))),
  });
  const failed = rows.filter((r) => r.action === "error");
  if (failed.length)
    return {
      ok: false,
      incomplete: true,
      name,
      removed: false,
      rows,
      reason: `incomplete: cleanup failed for ${failed.map((r) => r.target).join(", ")} — kept in the managed set; fix and re-run \`${BRAND.cli} integrations remove ${name}\` to finish`,
    };
  // Drop from the record only after a fully successful cleanup.
  const w = writeForgeConfig(targetRoot, (c) => {
    const cur = mcpRecord(c);
    const integrations = cur.integrations.filter((n) => n !== name);
    const adopted = expandAdopted(cur.adopted).filter((a) => a.server !== name);
    delete cur.versions[name];
    delete cur.remotes[name];
    delete cur.local[name];
    c.mcp = {
      ...(typeof c.mcp === "object" && c.mcp ? c.mcp : {}),
      integrations,
      adopted,
      ...(c.mcp?.versions ? { versions: cur.versions } : {}),
      ...(c.mcp?.remotes ? { remotes: cur.remotes } : {}),
      ...(c.mcp?.local ? { local: cur.local } : {}),
    };
    return c;
  });
  if (w.ok === false) return { ok: false, reason: w.reason };
  if (Object.hasOwn(before.local, name)) forgetBinding(targetRoot, name, before.local[name]);
  if (Object.hasOwn(before.remotes, name)) forgetBinding(targetRoot, name, before.remotes[name]);
  return { ok: true, name, removed: true, rows };
}

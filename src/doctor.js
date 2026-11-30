// forge doctor — turn silent misconfiguration into an actionable pass/fail list
// (chezmoi-doctor pattern). Exits non-zero only on hard failures, not warnings.
import { execFileSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { NO_BASH_HINT, resolveBash } from "../global/guards/run.mjs";
import { resolveAdvisor } from "./advisor.js";
import { isStale, load as loadAtlas } from "./atlas.js";
import { BRAND } from "./brand.js";
import { summary as cortexSummary } from "./cortex.js";
import { docsCheck } from "./docs_check.js";
import { extractHash, hashContent } from "./emit/_shared.js";
import { gatewayBase, gatewayModelMap } from "./gateway_model_map.js";
import {
  ensureLedgerGitattributes,
  forgePluginEnabled,
  guardKey,
  isStaleManagedHook,
  mergeSettings,
  repoInitTools,
} from "./init.js";
import { verify as ledgerVerify, repoLedger } from "./ledger_store.js";
import { PRICING_VERIFIED } from "./model_tiers.js";
import { paramsReport } from "./params.js";
import { activeProvider, envModelOverride } from "./providers.js";
import { readForgeConfig } from "./repo_config.js";
import { scannerStatus } from "./scanners.js";
import { agentsMdStatus, canonicalParts, strandedAgentsBackup, sync } from "./sync.js";
import { updateStatus } from "./update.js";

const ok = (label, note = "") => ({ status: "ok", label, note });
const warn = (label, note = "") => ({ status: "warn", label, note });
const fail = (label, note = "") => ({ status: "fail", label, note });
// Not applicable / not built: a subsystem that simply is not there. Neither healthy nor
// failing — it must not render as ACTIVE (RA-19) and never counts toward failed totals.
const na = (label, note = "") => ({ status: "na", label, note });

import { adversarialProbes } from "./doctor_adversarial.js";
import { SANDBOX_INSTALL, SANDBOX_INSTALL_NOTE } from "./sandbox.js";
import { hasBin } from "./util.js";

/**
 * The adversarial suite is a separate mode: real attack payloads against the
 * real guard binaries. Results use the same {status,label,note} vocabulary so
 * the CLI renders them unchanged.
 * @param {{forgeHome?: string, guardsDir?: string}} probes
 */
function adversarialResults({ guardsDir }) {
  return adversarialProbes({ guardsDir });
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const readJsonSafe = (p) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// The REQUIRED Forge hook guard identities, derived from the settings template — the SAME
// keys `mergeSettings` installs. `guardKey` reduces every hook — exec form (`command`+`args`,
// ME-23) or legacy shell string — down to `basename.sh args`, so the template's exec-form
// `{command:"bash", args:["~/.forge/guards/cortex.sh","prompt"]}` and an INSTALLED, path-resolved
// hook (exec form OR a pre-ME-23 `bash '/x/global/guards/cortex.sh' prompt`) both reduce to
// `cortex.sh prompt` — the raw template compares cleanly against a resolved install without
// re-running resolveManagedPaths. A failed template load returns [] (fail-open).
function templateGuardKeys() {
  try {
    const tpl = readJson(join(BRAND.root, "global", "settings.template.json"));
    const keys = new Set();
    for (const entries of Object.values(tpl.hooks || {})) {
      for (const entry of Array.isArray(entries) ? entries : []) {
        for (const h of entry?.hooks || [])
          if (h?.command || Array.isArray(h?.args)) keys.add(guardKey(h));
      }
    }
    return [...keys];
  } catch {
    return [];
  }
}

// Every hook entry actually wired into a settings file's hook tree (either form).
function installedHooks(hooks) {
  const out = [];
  if (hooks && typeof hooks === "object") {
    for (const entries of Object.values(hooks)) {
      for (const entry of Array.isArray(entries) ? entries : []) {
        for (const h of entry?.hooks || [])
          if (typeof h?.command === "string" || Array.isArray(h?.args)) out.push(h);
      }
    }
  }
  return out;
}

// Every guard identity actually wired into a settings file's hook tree (quote-normalized).
function installedGuardKeys(hooks) {
  return new Set(installedHooks(hooks).map((h) => guardKey(h)));
}

// The user's ~/.claude/settings.json must carry Forge's hooks + permissions or none of the
// session-start rehydrate / advisory hooks fire — the silent-onboarding failure. A truthy
// `_forge` marker alone is FALSE-GREEN (ME-15): a file with the marker and one unrelated hook
// would pass. So verify the ACTUAL wiring — that every REQUIRED Forge guard identity from the
// template is present AND permissions are installed — not just that the marker exists. Fixable
// by re-running the same idempotent merge init uses (`mergeSettings`), marker-guarded so it
// never clobbers hand-written entries.
function checkSettings(out, settingsPath, targetRoot) {
  const path = settingsPath || join(homedir(), ".claude", "settings.json");
  const data = readJsonSafe(path);
  const plugin = forgePluginEnabled({ settingsPath, targetRoot });
  if (plugin.enabled) {
    checkPluginSettings(out, data, plugin.source, settingsPath);
    return;
  }
  const fix = {
    id: "settings",
    label: "merge forge hooks + permissions into settings.json",
    run: () => mergeSettings({ settingsPath }),
  };
  if (!data) {
    out.push({
      ...warn("settings", "missing — run `forge doctor --fix` or `forge init`"),
      fix,
    });
    return;
  }
  const required = templateGuardKeys();
  const installed = installedGuardKeys(data.hooks);
  const missing = required.filter((k) => !installed.has(k));
  const perms = data.permissions;
  const hasPerms = !!(perms && (perms.allow?.length || perms.deny?.length || perms.ask?.length));
  // ACTIVE only when EVERY required guard identity is wired AND permissions are present —
  // a stale/partial install (marker set, guards missing) reports DEGRADED, not green.
  if (required.length && missing.length === 0 && hasPerms) {
    // Wired but in an OLDER spelling — the pre-launcher `bash …` exec form fails on Windows when
    // bash is not on PATH — is DEGRADED, not green. The idempotent merge heals owned entries;
    // unowned, hand-written entries remain untouched and need a manual update.
    const stale = installedHooks(data.hooks).filter((h) => isStaleManagedHook(h));
    if (stale.length) {
      out.push({
        ...warn(
          "settings",
          `${stale.length} hook(s) predate the portable launcher (guards/run.mjs) — they fail on Windows when bash is not on PATH; \`forge doctor --fix\` / \`forge init\` heals Forge-owned entries, while hand-written entries must be updated manually`,
        ),
        fix,
      });
      return;
    }
    out.push(
      ok("settings", `forge-managed — ${required.length} hook guard(s) + permissions wired`),
    );
    return;
  }
  const note = missing.length
    ? `forge hooks missing/stale (${missing.length}/${required.length} guard(s) absent) — run \`forge doctor --fix\` or \`forge init\``
    : !hasPerms
      ? "forge permissions missing — run `forge doctor --fix` or `forge init`"
      : "not forge-managed — run `forge doctor --fix` or `forge init`";
  out.push({ ...warn("settings", note), fix });
}

// Forge enabled as a Claude Code PLUGIN: its hooks/hooks.json already wires every guard, so
// settings.json must NOT carry them too — each guard (the Stop gate included) would run twice.
// The settings row therefore never asks for hooks here; its repair merges permissions only, and
// guards found in BOTH places are reported for manual cleanup rather than "fixed" by adding more.
function checkPluginSettings(out, data, source, settingsPath) {
  const via = `guards via the ${BRAND.pkg} plugin (enabled in ${source})`;
  const installed = installedGuardKeys(data?.hooks);
  const doubled = templateGuardKeys().filter((k) => installed.has(k));
  if (doubled.length) {
    out.push(
      warn(
        "settings",
        `${via}, AND ${doubled.length} of the same guard(s) are wired in settings.json — each runs twice. Remove the settings copy (\`${BRAND.cli} init --remove-settings\`, then \`${BRAND.cli} doctor --fix\` restores permissions only) or disable the plugin`,
      ),
    );
    return;
  }
  const perms = data?.permissions;
  if (perms && (perms.allow?.length || perms.deny?.length || perms.ask?.length)) {
    out.push(ok("settings", `${via}; permissions wired — hooks not duplicated in settings.json`));
    return;
  }
  out.push({
    ...warn(
      "settings",
      `${via}; ${BRAND.cli} permissions missing — run \`${BRAND.cli} doctor --fix\` (permissions only; the plugin supplies the hooks)`,
    ),
    fix: {
      id: "settings",
      label: "merge forge permissions into settings.json (hooks come from the plugin)",
      run: () => mergeSettings({ settingsPath, hooks: false }),
    },
  });
}

// External tools the guards/commands depend on. Every guard reads its hook payload through
// node (guards/hookfield.mjs), so node is the security-critical dependency and jq is not
// needed at all — the grep fallback that used to stand in for it silently mis-parsed
// commands containing an escaped quote, which is why it is gone.
/**
 * The sandbox-runtime row. Without it `forge imagine --run` runs the selected tests unconfined.
 * @param {boolean} found
 */
export function sandboxRow(found) {
  return found
    ? ok("sandbox runtime", "srt found — `forge imagine --run` can confine test runs")
    : warn(
        "sandbox runtime",
        `srt not found — \`forge imagine --run\` runs tests UNCONFINED (your network, credentials and files); install: ${SANDBOX_INSTALL} (${SANDBOX_INSTALL_NOTE}), then use --sandbox required`,
      );
}

function checkTooling(out) {
  // node powers secret redaction — its absence means tool output is NOT scanned for secrets.
  out.push(
    hasBin("node")
      ? ok("node", "found — secret-redact scans tool output")
      : fail(
          "node",
          "not found — secret-redact CANNOT run; tool output is NOT scanned for secrets",
        ),
  );
  // bash runs every guard, spawned by guards/run.mjs from an exec-form hook. A default Git for
  // Windows install has git on PATH but NOT bash — resolve it exactly the way the launcher does.
  const shell = resolveBash();
  const bashOk = shell.path && (shell.path === "bash" ? hasBin("bash") : existsSync(shell.path));
  out.push(
    bashOk
      ? ok("bash", `found via ${shell.via} — hook guards run through guards/run.mjs`)
      : fail(
          "bash",
          `not found — the bash hook guards CANNOT run (protect-paths runs on node and still blocks); ${NO_BASH_HINT}`,
        ),
  );
  out.push(
    hasBin("jq")
      ? ok("jq", "found — optional; the guards read hook JSON with node")
      : na("jq", "not needed — the guards parse hook JSON with node"),
  );
  out.push(
    hasBin("git") ? ok("git", "found") : warn("git", "not found — churn/impact/anchor need it"),
  );
  out.push(sandboxRow(hasBin("srt")));
  out.push(
    hasBin("claude")
      ? ok("claude CLI", "found — LLM proposer uses it (FORGE_LLM=1)")
      : warn(
          "claude CLI",
          "not found — LLM proposer falls back to direct HTTP (needs ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, OPENAI_API_KEY, OPENROUTER_API_KEY, or GEMINI_API_KEY)",
        ),
  );
}

// Optional security scanners: none is required, so their absence is "na", but a known-bad
// install (Trivy's compromised builds, the malicious PyPI skillspector) is a warning.
function checkScanners(out) {
  const status = scannerStatus();
  const found = status.filter((s) => s.path && !s.warning);
  const missing = status.filter((s) => !s.path).map((s) => s.bin);
  out.push(
    found.length
      ? ok(
          "security scanners",
          `${found.map((s) => `${s.bin} ${s.version ?? "?"}`).join(", ")}${missing.length ? `; not installed: ${missing.join(", ")}` : ""}`,
        )
      : na(
          "security scanners",
          `none installed — optional: ${missing.join(", ")} (the change-safety skill says what each is for)`,
        ),
  );
  for (const s of status) if (s.warning) out.push(warn(s.bin, s.warning));
}

// Every guard the manifests reference must exist and be executable, or a hook silently no-ops.
function checkGuardsExecutable(out) {
  const dir = join(BRAND.root, "global", "guards");
  if (!existsSync(dir)) return; // absence is already reported by checkLayers
  const scripts = readdirSync(dir).filter((f) => f.endsWith(".sh"));
  const notExec = scripts.filter((f) => {
    try {
      accessSync(join(dir, f), constants.X_OK);
      return false;
    } catch {
      return true;
    }
  });
  if (notExec.length) {
    out.push({
      ...warn(
        "guards exec",
        `${notExec.length} not executable (chmod +x): ${notExec.slice(0, 3).join(", ")}`,
      ),
      fix: {
        id: "guards",
        label: `chmod +x ${notExec.length} guard(s)`,
        run: () => {
          for (const f of notExec) {
            const p = join(dir, f);
            chmodSync(p, statSync(p).mode | 0o111);
          }
          return { chmodded: notExec.length };
        },
      },
    });
  } else {
    out.push(ok("guards exec", `${scripts.length} guard(s) executable`));
  }
}

// Model prices drift; a stale table quietly misinforms the cost/route commands.
function checkPricing(out) {
  const days = Math.floor((Date.now() - Date.parse(`${PRICING_VERIFIED}T00:00:00Z`)) / 86400000);
  out.push(
    Number.isFinite(days) && days > 90
      ? warn(
          "model pricing",
          `verified ${PRICING_VERIFIED} (${days}d ago) — re-verify via dev-radar`,
        )
      : ok("model pricing", `verified ${PRICING_VERIFIED}`),
  );
}

// The atlas backs impact/verify. A missing or STALE graph gives wrong blast-radius / hallucination
// results silently — surface it so the user rebuilds.
function checkAtlas(out, targetRoot) {
  const atlas = loadAtlas(targetRoot);
  if (!atlas) {
    // "na", not "ok": a missing atlas means impact/verify are UNAVAILABLE, and reporting
    // it green would surface as an ACTIVE subsystem in the health line (RA-19).
    out.push(na("atlas", "not built — run `forge atlas build` for impact/verify"));
    return;
  }
  out.push(
    isStale(targetRoot, atlas)
      ? warn("atlas", "stale (files changed since build) — run `forge atlas build`")
      : ok("atlas", `${atlas.symbols?.length ?? 0} symbols, fresh`),
  );
}

// Reconciled with package.json `engines` (>=22): >=22 ok; 20–21 warn (end-of-life and no longer
// tested, but nothing refuses to run there yet); <20 hard fail. No auto-fix — the runtime can't
// upgrade itself.
/** The doctor row for a Node runtime version such as "22.3.0". */
export function nodeRow(version) {
  const major = Number(version.split(".")[0]);
  return major >= 22
    ? ok("node", `v${version}`)
    : major >= 20
      ? warn(
          "node",
          `v${version} — Forge targets Node >=22 (package.json engines); 20–21 are end-of-life and untested, upgrade`,
        )
      : fail("node", `v${version} < 20`);
}

function checkNode(out) {
  out.push(nodeRow(process.versions.node));
}

function checkBrandConsistency(out) {
  try {
    const plugin = readJson(join(BRAND.root, ".claude-plugin/plugin.json"));
    out.push(
      plugin.name === BRAND.pkg
        ? ok("brand↔plugin", `${plugin.name} v${plugin.version}`)
        : warn("brand↔plugin", `plugin.json name "${plugin.name}" != brand pkg "${BRAND.pkg}"`),
    );
  } catch {
    out.push(warn("brand↔plugin", "plugin.json missing or invalid"));
  }
}

function checkLayers(out) {
  for (const layer of ["tools", "crew", "guards"]) {
    const dir = join(BRAND.root, "global", layer);
    if (!existsSync(dir)) {
      out.push(fail(layer, "missing"));
      continue;
    }
    out.push(ok(layer, `${readdirSync(dir).length} item(s)`));
  }
}

// The guard script a plugin hook references, relative to CLAUDE_PLUGIN_ROOT. Reads BOTH forms:
// an exec-form hook (path in an `args[]` element, ME-23) and a legacy shell-string `command`.
// Quotes are stripped first so `"${CLAUDE_PLUGIN_ROOT}"/…` and the unquoted `${CLAUDE_PLUGIN_ROOT}/…`
// both resolve.
function commandScriptFromPluginRoot(hook) {
  // Concatenated so biome's noTemplateCurlyInString doesn't flag this literal search string.
  const marker = "$" + "{CLAUDE_PLUGIN_ROOT}/";
  const candidates = [];
  if (hook && Array.isArray(hook.args)) for (const a of hook.args) candidates.push(String(a));
  const cmd = typeof hook === "string" ? hook : hook?.command;
  if (typeof cmd === "string") candidates.push(cmd);
  for (const raw of candidates) {
    const c = raw.replace(/["']/g, "");
    const i = c.indexOf(marker);
    if (i === -1) continue;
    const rest = c.slice(i + marker.length);
    const script = rest.split(/\s+/)[0];
    if (script) return script;
  }
  return null;
}

// Plugin/hook compatibility: Forge should be additive and self-contained. Claude Code
// composes plugin hook arrays, so the main risk is a stale manifest path or a hook command
// that references a missing/non-executable guard and silently degrades beside other plugins.
function checkPluginCompatibility(out) {
  try {
    const plugin = readJson(join(BRAND.root, ".claude-plugin", "plugin.json"));
    // Claude Code auto-loads the standard hooks/hooks.json from the plugin root;
    // manifest.hooks exists only for ADDITIONAL hook files. Re-declaring the standard
    // path registers it twice and the loader rejects the WHOLE plugin.
    const standardRel = "hooks/hooks.json";
    const hookRel = plugin.hooks ?? standardRel;
    const hookPath = join(BRAND.root, hookRel);
    if (plugin.hooks && hookPath === join(BRAND.root, standardRel)) {
      out.push(
        warn(
          "Claude plugin hooks",
          "manifest re-declares the auto-loaded hooks/hooks.json — Claude Code rejects the whole plugin (duplicate hooks file)",
        ),
      );
    } else if (!existsSync(hookPath)) {
      out.push(warn("Claude plugin hooks", "manifest hooks path missing or invalid"));
    } else {
      const manifest = readJson(hookPath);
      const hooks = manifest.hooks && typeof manifest.hooks === "object" ? manifest.hooks : {};
      const commands = Object.values(hooks)
        .flatMap((entries) => (Array.isArray(entries) ? entries : []))
        .flatMap((entry) => (Array.isArray(entry.hooks) ? entry.hooks : []))
        .filter(Boolean);
      const missing = [];
      const notExec = [];
      for (const hook of commands) {
        const rel = commandScriptFromPluginRoot(hook);
        if (!rel) continue;
        const abs = join(BRAND.root, rel);
        if (!existsSync(abs)) {
          missing.push(rel);
          continue;
        }
        try {
          accessSync(abs, constants.X_OK);
        } catch {
          notExec.push(rel);
        }
      }
      if (missing.length || notExec.length) {
        out.push(
          warn(
            "Claude plugin hooks",
            `${missing.length} missing, ${notExec.length} not executable — other plugins may still load but Forge hooks degrade`,
          ),
        );
      } else {
        out.push(
          ok(
            "Claude plugin hooks",
            `${commands.length} additive hook command(s), all local/executable`,
          ),
        );
      }
    }
  } catch {
    out.push(warn("Claude plugin hooks", "plugin or hooks manifest missing/invalid"));
  }

  try {
    const codex = readJson(join(BRAND.root, ".codex-plugin", "plugin.json"));
    const skillsPath = codex.skills ? join(BRAND.root, codex.skills) : "";
    const mcpPath = codex.mcpServers ? join(BRAND.root, codex.mcpServers) : "";
    const issues = [];
    if (!codex.name) issues.push("missing name");
    if (!skillsPath || !existsSync(skillsPath)) issues.push("skills path missing");
    if (!mcpPath || !existsSync(mcpPath)) issues.push("mcpServers path missing");
    out.push(
      issues.length
        ? warn(
            "Codex plugin",
            `${issues.join("; ")} — plugin may not install cleanly beside others`,
          )
        : ok("Codex plugin", "manifest paths resolve; no repo-level hook takeover"),
    );
  } catch {
    out.push(warn("Codex plugin", "plugin manifest missing/invalid"));
  }
}

// The guard assets install.sh symlinks `~/.forge` at MUST resolve, or every hook that shells
// `~/.forge/guards/*.sh` silently no-ops. Existence alone is false-green (ME-16): a plain file
// named `~/.forge`, or a dangling symlink left by a moved/removed checkout, both "exist". So
// verify it is a symlink (or the expected install dir) whose contents include the required
// guard files, that they are readable and (for the `.sh` launchers) executable.
const REQUIRED_INSTALL_ASSETS = [
  join("guards", "run.mjs"),
  join("guards", "protect-paths.sh"),
  join("guards", "protect-paths.mjs"),
  join("guards", "secret-redact.sh"),
  join("guards", "secret-redact.mjs"),
];

function checkInstall(out, forgeHomeOverride) {
  const forgeHome = forgeHomeOverride || join(homedir(), ".forge");
  let lst;
  try {
    lst = lstatSync(forgeHome);
  } catch {
    // Genuinely absent — UNAVAILABLE, not a failure (an uninstalled Forge is not broken).
    out.push(na("~/.forge", "not installed — run install.sh or the plugin"));
    return;
  }
  if (lst.isSymbolicLink()) {
    // A symlink that lstat sees but realpath can't resolve is dangling (moved/removed checkout).
    try {
      realpathSync(forgeHome);
    } catch {
      out.push(fail("~/.forge", "dangling symlink — target is gone; re-run install.sh"));
      return;
    }
  } else if (!lst.isDirectory()) {
    out.push(
      fail(
        "~/.forge",
        "present but not a symlink or directory — a stray file shadows the install; re-run install.sh",
      ),
    );
    return;
  }
  const missing = [];
  const unreadable = [];
  const notExec = [];
  for (const rel of REQUIRED_INSTALL_ASSETS) {
    const abs = join(forgeHome, rel);
    if (!existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    try {
      accessSync(abs, constants.R_OK);
    } catch {
      unreadable.push(rel);
    }
    // The `.sh` launchers are run as `bash …` from hooks but must be executable when invoked
    // directly; the `.mjs` is run via `node file` so only needs to be readable.
    if (rel.endsWith(".sh")) {
      try {
        accessSync(abs, constants.X_OK);
      } catch {
        notExec.push(rel);
      }
    }
  }
  if (missing.length || unreadable.length || notExec.length) {
    const parts = [];
    if (missing.length) parts.push(`${missing.length} missing (${missing.join(", ")})`);
    if (unreadable.length) parts.push(`${unreadable.length} unreadable`);
    if (notExec.length) parts.push(`${notExec.length} not executable`);
    out.push(fail("~/.forge", `install incomplete — ${parts.join("; ")}; re-run install.sh`));
    return;
  }
  out.push(
    ok(
      "~/.forge",
      lst.isSymbolicLink() ? "linked — guard assets resolve" : "installed — guard assets resolve",
    ),
  );
}

// Node presence does NOT prove the redactor works (ME-17): the PostToolUse secret-redact guard
// can be missing, or produce the wrong shape, and still leave `node` reporting green. Run a
// SAFE, side-effect-free self-test — feed a clearly-FAKE, runtime-assembled credential (never a
// literal in source, so nothing secret-shaped is committed or trips push-protection) through the
// REAL `secret-redact.mjs` and assert it both redacts the secret and preserves the output shape.
// ACTIVE only when the round-trip passes; DEGRADED (warn) when node is absent, the redactor is
// missing, or the output is wrong — never silently ACTIVE.
function checkRedaction(out, guardsDirOverride) {
  const guardsDir = guardsDirOverride || join(BRAND.root, "global", "guards");
  const mjs = join(guardsDir, "secret-redact.mjs");
  if (!existsSync(mjs)) {
    out.push(
      warn("secret-redact", "redactor script missing — tool output is NOT scanned for secrets"),
    );
    return;
  }
  if (!hasBin("node")) {
    out.push(warn("secret-redact", "node not found — secret-redact CANNOT run; output unscanned"));
    return;
  }
  // Assembled at runtime (same approach as test/_fixtures.js) — the canonical Anthropic key
  // shape the redactor is proven to mask, with no secret-format literal left in this source.
  const fake = ["sk", "ant", "api03", "AAAABBBBCCCCDDDDEEEE"].join("-");
  const payload = JSON.stringify({ tool_response: `token ${fake} end` });
  try {
    const stdout = execFileSync(process.execPath, [mjs], {
      input: payload,
      encoding: "utf8",
      timeout: 5000,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const red = JSON.parse(stdout)?.hookSpecificOutput?.updatedToolOutput;
    // Shape preserved (a string stays a string, surrounding text intact) AND the secret gone.
    const passed =
      typeof red === "string" &&
      red.includes("[REDACTED]") &&
      !red.includes(fake) &&
      red.startsWith("token ") &&
      red.endsWith(" end");
    out.push(
      passed
        ? ok("secret-redact", "self-test passed — fake secret redacted, output shape preserved")
        : warn(
            "secret-redact",
            "self-test FAILED — redactor ran but did not redact/reshape; tool output may leak secrets",
          ),
    );
  } catch (err) {
    out.push(
      warn("secret-redact", `self-test could not run (${err?.message ?? err}); output unscanned`),
    );
  }
}

function checkDrift(out, targetRoot, tools) {
  const syncFix = {
    id: "agents",
    label: "emit/refresh AGENTS.md (forge sync)",
    run: () => sync({ targetRoot, tools: tools ?? "all" }),
  };
  // The same classifier sync and the Stop-hook auto-sync use, so doctor can never advise a
  // write they would refuse. Forge owns only its marked block: the block is compared byte
  // for byte (an edited block with an intact marker still counts as drift, P0-08), and text
  // outside it is the person's, never "stale". Every fix below is sync, which only touches
  // the block (a pre-block file edited inside its generated text is backed up first).
  const canon = canonicalParts(targetRoot);
  const status = agentsMdStatus(targetRoot, canon);
  const fixable = (note) => ({ ...warn("AGENTS.md", note), fix: syncFix });
  const rows = {
    missing: () => fixable("not emitted here — run `forge sync`"),
    "hand-written": () =>
      fixable(
        "hand-written AGENTS.md (no Forge block) — `forge sync` appends the Forge section and leaves your text as is",
      ),
    "in-sync": () => ok("AGENTS.md", "in sync (Forge block)"),
    drifted: () =>
      fixable(
        "Forge block stale or edited inside its markers — run `forge sync` (text outside the block is kept)",
      ),
    legacy: () =>
      // A pre-block file's header hashes the whole body it was written with.
      extractHash(status.text) === hashContent(canon.body)
        ? ok("AGENTS.md", "in sync (pre-block format — the next sync converts it to a Forge block)")
        : fixable(
            "stale, pre-block format — `forge sync` converts it to a Forge block and keeps any text you added around it",
          ),
    "legacy-edited": () =>
      fixable(
        "pre-block format edited inside the generated text — `forge sync` converts it to a Forge block and saves the old file as AGENTS.md.forge-bak-<time>",
      ),
    damaged: () =>
      warn(
        "AGENTS.md",
        "damaged Forge markers (forge:begin without forge:end, or the reverse) — fix them by hand",
      ),
  };
  out.push(rows[status.state]());
  // Rules an older forge moved aside when it replaced a hand-written AGENTS.md. The Stop hook
  // often converts AGENTS.md first and its result is never shown, so doctor keeps saying it.
  // No automatic fix: only a person can tell which of those rules still apply.
  const stranded = strandedAgentsBackup(targetRoot);
  if (stranded) out.push(warn("AGENTS.md.forge-bak", stranded));
}

// MCP hygiene: past ~6 servers, tool-selection accuracy drops and the context bloats.
function checkMcp(out, targetRoot) {
  const path = join(targetRoot, ".mcp.json");
  if (!existsSync(path)) return;
  let servers = {};
  try {
    servers = JSON.parse(readFileSync(path, "utf8")).mcpServers || {};
  } catch {
    return;
  }
  const n = Object.keys(servers).length;
  out.push(
    n > 6
      ? warn(
          "MCP servers",
          `${n} in .mcp.json — over ~6; tool-selection accuracy drops, trim or defer`,
        )
      : ok("MCP servers", `${n} in .mcp.json`),
  );
}

// Cortex: report the self-correcting memory's state for this repo (always informational).
function checkCortex(out, targetRoot) {
  const s = cortexSummary(targetRoot, Math.floor(Date.now() / 86400000));
  const portable =
    s.total === 0 &&
    existsSync(join(targetRoot, ".forge", "lessons")) &&
    readForgeConfig(targetRoot).portableMemory === true;
  out.push(
    s.total === 0
      ? ok(
          "cortex",
          portable
            ? "no locally indexed lessons — run `forge ledger stats` to recover committed lessons"
            : "no lessons yet — learns from corrections as you work",
        )
      : ok(
          "cortex",
          `${s.active} active · ${s.candidate} candidate · ${s.quarantined} quarantined · ${s.retired} retired`,
        ),
  );
}

// PCM ledger: a populated ledger with no union-merge driver WILL conflict the first
// time two teammates append to the same evidence log — the exact failure the ledger's
// design promises away. Also surface normal-form issues (forged/corrupt records).
function checkLedger(out, targetRoot) {
  const dir = repoLedger(targetRoot);
  if (!existsSync(join(dir, "claims"))) {
    const journal = existsSync(join(targetRoot, ".forge", "decisions.md"));
    out.push(
      ok(
        "ledger",
        journal
          ? "empty local ledger — run `forge ledger stats` to recover the committed decision journal"
          : "empty — claims appear as cortex/recall learn (`forge ledger`)",
      ),
    );
    return;
  }
  const attrs = join(targetRoot, ".gitattributes");
  const hasRule = existsSync(attrs) && readFileSync(attrs, "utf8").includes(".forge/ledger/");
  out.push(
    hasRule
      ? ok("ledger merge", "union-merge driver present in .gitattributes")
      : {
          ...warn(
            "ledger merge",
            "no union-merge rule — run `forge init` or teammate merges will conflict",
          ),
          fix: {
            id: "gitattributes",
            label: "add ledger union-merge rule to .gitattributes",
            run: () => ensureLedgerGitattributes(targetRoot),
          },
        },
  );
  const v = ledgerVerify(dir);
  out.push(
    v.ok
      ? ok("ledger", `${v.claims} claim(s), ${v.outcomes} outcome(s) — normal form`)
      : warn("ledger", `${v.issues.length} issue(s) — run \`forge ledger verify\` to list them`),
  );
}

function checkProvider(out, targetRoot) {
  const prov = activeProvider(targetRoot);
  if (prov._autoDetected) {
    out.push(ok("provider", `${prov.name} (auto-detected from ${prov._source})`));
  } else if (prov.envKey && !process.env[prov.envKey]) {
    out.push(warn("provider", `${prov.name} — ${prov.envKey} is NOT set`));
  } else {
    out.push(ok("provider", `${prov.name} (configured)`));
  }
  const override = envModelOverride();
  if (override) {
    out.push(ok("model override", `${override} (all tiers resolve to this model)`));
  }
}

// Claude Code's advisor tool (src/advisor.js): say which model advises which, from the repo's
// config and Claude Code's own settings, and whether the pairing or an environment variable
// stops it from ever being attached — the two silent ways a configured advisor does nothing.
// Report-only: a pairing is the user's choice, never auto-repaired.
function checkAdvisor(out, targetRoot, settingsPath) {
  let s;
  try {
    s = resolveAdvisor(targetRoot, { settingsPath });
  } catch {
    return;
  }
  if (!s.model) {
    out.push(
      na(
        "advisor",
        s.forgeConfigured
          ? `off (${s.source} config)`
          : `not configured — \`${BRAND.cli} advisor set opus\` pairs a stronger model for decision points`,
      ),
    );
    return;
  }
  const where = `${s.model} (${s.source})`;
  if (s.disabled) {
    out.push(warn("advisor", `${where} — ${s.disabled.reason}`));
    return;
  }
  const p = s.pairing;
  if (!p) return;
  if (p.ok === true) out.push(ok("advisor", `${where} — ${p.reason}`));
  else if (p.ok === false)
    out.push(warn("advisor", `${where} — ${p.reason}; see \`${BRAND.cli} advisor pairings\``));
  else out.push(ok("advisor", `${where} — ${p.reason}`));
}

// Custom-gateway model mapping: stock Anthropic ids can 404 on a self-hosted gateway that
// serves its own names. Surface the tier→gateway-model remap so the user can VERIFY it (and
// pin explicit ids if a family scored wrong). Only speaks for a non-default gateway base URL —
// direct api.anthropic.com sessions never probe, so this stays silent and network-free there.
function checkGateway(out) {
  const base = gatewayBase();
  if (!base) return; // direct Anthropic or no gateway configured — nothing to remap
  let m;
  try {
    m = gatewayModelMap({ base });
  } catch {
    m = null;
  }
  if (!m || m.reachable === false) {
    out.push(
      warn(
        "gateway models",
        `${base} — /v1/models unreachable; using stock IDs (may 404 if this gateway renames models)`,
      ),
    );
    return;
  }
  const entries = Object.entries(m.models);
  if (!entries.length) {
    out.push(
      warn(
        "gateway models",
        `${base} serves ${m.catalog.length} model(s) but none matched a tier family — set explicit IDs via \`${BRAND.cli} config provider add\``,
      ),
    );
    return;
  }
  const summary = entries.map(([tier, v]) => `${tier}→${v.id}`).join(", ");
  out.push(ok("gateway models", `${base}: ${summary}`));
}

// Docs↔code drift — a self-check of the forge package's own docs, so it only runs
// when doctor is pointed at the forge repo itself (contributors + CI), never at a
// host project whose README rightly says nothing about forge commands.
function checkDocs(out, targetRoot) {
  try {
    if (readJson(join(targetRoot, "package.json")).name !== BRAND.pkg) return;
    const r = docsCheck({ root: targetRoot });
    out.push(
      r.ok
        ? ok("docs↔code", `${r.checked.join(", ")} all agree`)
        : warn("docs↔code", `${r.issues.length} drift issue(s) — run \`${BRAND.cli} docs check\``),
    );
  } catch {}
}

// Best-effort freshness notice — never a hard failure, only speaks when genuinely behind.
// Cached fetch (updateStatus) keeps it cheap; FORGE_NO_UPDATE_CHECK=1 silences it entirely.
function checkUpdate(out) {
  if (process.env.FORGE_NO_UPDATE_CHECK === "1") return;
  try {
    // fetch:false — doctor never initiates network; it reports on the LAST cached fetch
    // (a prior `forge update`/`update --check`). Keeps the health check fast and offline-safe.
    const s = updateStatus({ fetch: false });
    if (s.behind > 0)
      out.push(warn("update", `${s.behind} commit(s) behind — run \`${BRAND.cli} update\``));
    else if (!s.unknown) out.push(ok("update", `up to date (v${s.current})`));
  } catch {}
}

// The important subsystems and the check label each derives its health from.
const HEALTH_SUBSYSTEMS = {
  // Functional self-test row (ME-17), not the generic node check — node presence alone never
  // proves the redactor actually masks a secret. ACTIVE only when the round-trip passes.
  "secret-redaction": "secret-redact",
  guards: "guards exec",
  atlas: "atlas",
  "managed-config": "AGENTS.md",
  pricing: "model pricing",
};

/**
 * Standard subsystem-health vocabulary (P1-06): ACTIVE | DEGRADED | UNAVAILABLE | FAILED,
 * derived from the SAME checks the report uses (no parallel source), so a degraded security
 * or verification control is never invisible behind a green overall status.
 * @param {Array<{status:string,label:string}>} results
 */
export function subsystemHealth(results) {
  const state = (label) => {
    const r = results.find((x) => x.label === label);
    if (!r) return "UNAVAILABLE";
    if (r.status === "fail") return "FAILED";
    if (r.status === "warn") return "DEGRADED";
    if (r.status === "na") return "UNAVAILABLE"; // not built/applicable ≠ ACTIVE (RA-19)
    return "ACTIVE";
  };
  const health = {};
  for (const [subsystem, label] of Object.entries(HEALTH_SUBSYSTEMS)) {
    health[subsystem] = state(label);
  }
  return health;
}

/**
 * @param {string} targetRoot
 * @param {string|undefined} settingsPath
 * @param {{forgeHome?: string, guardsDir?: string}} [probes] test seams for the install-dir
 *   and guards-dir probes (default to the real `~/.forge` and the packaged guards).
 */
function runChecks(targetRoot, settingsPath, { forgeHome, guardsDir } = {}) {
  const results = [];
  const { tools } = repoInitTools(targetRoot);
  const usesClaude = tools === null || tools.includes("claude");
  checkNode(results);
  if (usesClaude) checkSettings(results, settingsPath, targetRoot);
  checkProvider(results, targetRoot);
  checkGateway(results);
  if (usesClaude) checkAdvisor(results, targetRoot, settingsPath);
  checkBrandConsistency(results);
  checkLayers(results);
  checkGuardsExecutable(results);
  checkPluginCompatibility(results);
  checkTooling(results);
  checkScanners(results);
  checkRedaction(results, guardsDir);
  checkInstall(results, forgeHome);
  checkDrift(results, targetRoot, tools);
  checkDocs(results, targetRoot);
  checkAtlas(results, targetRoot);
  checkPricing(results);
  checkMcp(results, targetRoot);
  checkCortex(results, targetRoot);
  checkLedger(results, targetRoot);
  checkUpdate(results);
  return results;
}

// A repair whose top-level result — or ANY nested emitter/report row — reports failure must
// NOT be recorded as ok (ME-18, building on RA-20). `mergeSettings` fails via a returned
// `{action:"error", reason}`; `writeForgeConfig`-style helpers via `{ok:false, reason}`; and a
// partial `sync` succeeds overall while individual `report` rows carry `action:"error"` (a
// per-tool emit threw). Returns a reason string when the repair failed, else null.
export function repairFailure(detail) {
  if (!detail || typeof detail !== "object") return null;
  if (detail.action === "error") return detail.reason || detail.note || "repair reported an error";
  if (detail.ok === false) return detail.reason || "repair returned ok:false";
  const rows = [];
  const collect = (v) => {
    if (Array.isArray(v)) for (const x of v) collect(x);
    else if (v && typeof v === "object") rows.push(v);
  };
  for (const key of ["report", "results", "rows", "emitted", "reports"]) collect(detail[key]);
  const errored = rows.filter((r) => r && (r.action === "error" || r.ok === false));
  if (!errored.length) return null;
  const reasons = errored
    .slice(0, 3)
    .map(
      (r) =>
        `${r.tool || r.name || r.target || "step"}: ${r.note || r.reason || r.error || "error"}`,
    );
  return `${errored.length} sub-step(s) failed — ${reasons.join("; ")}`;
}

/**
 * `forge doctor --params`: every registry parameter (src/params.js) with its effective value,
 * the config layer it came from, its scope and provenance, plus how many are not calibrated.
 * Read-only; plain doctor() never runs it.
 * @param {string} [targetRoot]
 * @param {import("./params.js").ParamLayers} [layers] test seam for the two config layers
 */
export function doctorParams(targetRoot = process.cwd(), layers) {
  const params = paramsReport(targetRoot, layers);
  const uncalibrated = params.filter((p) => p.provenance.status !== "calibrated").length;
  return { params, total: params.length, uncalibrated };
}

/** @param {import("./params.js").ParamProvenance} p */
const provenanceText = (p) =>
  p.status === "calibrated"
    ? `calibrated ${p.date} on ${p.dataset} (${p.metric})`
    : `uncalibrated, ${p.by}`;

/**
 * The text form of doctorParams(): one row per parameter, its warnings under it, and the
 * uncalibrated count last.
 * @param {ReturnType<typeof doctorParams>} result
 */
export function renderDoctorParams({ params, total, uncalibrated }) {
  const shown = params.map((p) =>
    typeof p.value === "object" ? JSON.stringify(p.value) : String(p.value),
  );
  const idWidth = Math.max(0, ...params.map((p) => p.id.length));
  const valueWidth = Math.max(0, ...shown.map((s) => s.length));
  const lines = [];
  params.forEach((p, i) => {
    lines.push(
      `  ${p.id.padEnd(idWidth)}  ${shown[i].padEnd(valueWidth)}  ${p.layer.padEnd(7)}  scope ${p.scope.padEnd(4)}  ${provenanceText(p.provenance)}`,
    );
    for (const w of p.warnings) lines.push(`    ! ${w}`);
  });
  lines.push("", `  ${uncalibrated} of ${total} parameters uncalibrated`);
  return lines.join("\n");
}

/**
 * Health-check this repo + the user's config. With `fix:true`, each warn/fail result carrying
 * a `{id,label,run}` descriptor has its idempotent repair run (mergeSettings / ensureLedger-
 * gitattributes / sync / chmod — all safe, no-op if already applied), then every check re-runs
 * so the returned `results` reflect the repaired state. Unsafe findings (provider keys, MCP,
 * pricing, gateway) carry no descriptor and stay report-only.
 * With `adversarial:true`, the normal health checks are replaced by the attack suite from
 * doctor_adversarial.js — real payloads fired at the real guard binaries. Read-only by
 * nature: adversarial findings carry no repair descriptors.
 * @param {{targetRoot?: string, fix?: boolean, adversarial?: boolean, settingsPath?: string, forgeHome?: string, guardsDir?: string}} [opts]
 */
export function doctor({
  targetRoot = process.cwd(),
  fix = false,
  adversarial = false,
  settingsPath,
  forgeHome,
  guardsDir,
} = {}) {
  const probes = { forgeHome, guardsDir };
  let results = adversarial
    ? adversarialResults(probes)
    : runChecks(targetRoot, settingsPath, probes);
  const repairs = [];
  if (fix) {
    for (const r of results) {
      if ((r.status === "warn" || r.status === "fail") && r.fix) {
        try {
          const detail = r.fix.run();
          // A repair fails not only when it throws or returns {action:"error"} (RA-20), but also
          // when a NESTED report row reports an error (a partial sync) — repairFailure catches
          // both, so a partially-errored repair is never recorded as success (ME-18).
          const failure = repairFailure(detail);
          repairs.push({
            id: r.fix.id,
            label: r.fix.label,
            ok: !failure,
            error: failure || undefined,
            detail: failure ? undefined : detail,
          });
        } catch (err) {
          repairs.push({
            id: r.fix.id,
            label: r.fix.label,
            ok: false,
            error: err.message,
          });
        }
      }
    }
    results = runChecks(targetRoot, settingsPath, probes);
  }
  return {
    results,
    failed: results.filter((r) => r.status === "fail").length,
    warned: results.filter((r) => r.status === "warn").length,
    repairs,
    health: subsystemHealth(results),
  };
}

// forge sync — compile the one canonical source (source/rules.json, plus an
// optional per-repo .forge/rules.json) into every tool's native config target.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { advisorSection } from "./advisor.js";
import { brainBlock } from "./brain.js";
import { BRAND } from "./brand.js";
import { cortexBlock } from "./cortex.js";
import * as shared from "./emit/_shared.js";
import aider from "./emit/aider.js";
import claude from "./emit/claude.js";
import claudeSettings from "./emit/claude_settings.js";
import claudeSteward from "./emit/claude_steward.js";
import codex from "./emit/codex.js";
import continueTool from "./emit/continue.js";
import copilot from "./emit/copilot.js";
import cursor from "./emit/cursor.js";
import gemini from "./emit/gemini.js";
import hermes from "./emit/hermes.js";
import { emitProjectHooks } from "./emit/hooks.js";
import kimi from "./emit/kimi.js";
import { emitMcp } from "./emit/mcp.js";
import openclaw from "./emit/openclaw.js";
import opencode from "./emit/opencode.js";
import pi from "./emit/pi.js";
import windsurf from "./emit/windsurf.js";
import zed from "./emit/zed.js";
import { guidesSection } from "./guides.js";
import { managedMcpState } from "./integrations.js";
import { methodSection, orchestrationSection } from "./orchestration.js";
import {
  hasProjectConfig,
  KNOWN_TOOLS,
  LEGACY_PROFILES,
  parseTools,
  readForgeConfig,
  readUserConfig,
  rowToolKey,
} from "./repo_config.js";
import { epochDay } from "./util.js";

const MODULES = [
  codex,
  cursor,
  copilot,
  windsurf,
  zed,
  claude,
  claudeSettings,
  claudeSteward,
  gemini,
  aider,
  continueTool,
  openclaw,
  kimi,
  opencode,
  hermes,
  pi,
];

/** The tools that get a native config file, one name each (Claude Code has three emitters). */
export const NATIVE_CONFIG_TOOLS = Object.freeze([...new Set(MODULES.map((m) => m.tool))]);

// Soft budget: Codex hard-truncates at 32 KiB, Windsurf caps ~12k chars. Warn early.
const SIZE_BUDGET_BYTES = 12 * 1024;

/** Turn the rules object into the canonical AGENTS.md markdown body. */
export function assemble(rules) {
  const out = [`# AGENTS.md — ${rules.title || "engineering rules"}`, ""];
  if (rules.intro) out.push(rules.intro, "");
  for (const section of rules.sections || []) {
    out.push(`## ${section.title}`);
    for (const rule of section.rules || []) out.push(`- ${rule}`);
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

// The `minimal` profile: only the five non-negotiable safety rules, for repos that don't
// want forge's full engineering-philosophy pack imposed on an existing architecture (P1-02).
const MINIMAL_SECTION = {
  id: "core-safety",
  title: "Core safety",
  rules: [
    "Never expose or write secrets, tokens, or keys into code, commits, or output.",
    "Inspect the surrounding code before editing; match the existing conventions.",
    "Verify before claiming completion — run tests/build/lint and show the command + output.",
    "Respect the repository's existing architecture and conventions over any default.",
    "Ask before destructive or irreversible actions (rm -rf, history rewrite, prod changes).",
  ],
};

/** Read the optional per-repo config — the unified `.forge/forge.config.json`, with
 *  legacy `.forge/config.json` keys folded in (repo_config.js is the single config
 *  module, RA-15). Rule loading stays fail-open so a typo can't break `forge sync`,
 *  but corrupt JSON is no longer silent: readForgeConfig warns once on stderr and
 *  marks the result (`corrupt`/`path`) so sync() can surface a warning row. */
export function loadConfig(targetRoot) {
  return readForgeConfig(targetRoot);
}

// Warn once per process when a stored legacy profile name is read (RA-14) — loadRules
// runs on every sync/drift check and the hooks would otherwise repeat the warning.
let warnedLegacyProfile = false;
// Same one-warning-per-process discipline for a corrupt legacy `.forge/rules.json` (ME-20).
let warnedCorruptRules = false;

/**
 * Read the optional legacy `.forge/rules.json` through a guarded parser (ME-20). The
 * unified config is already fail-safe (loadConfig), but this override used to be parsed
 * with a bare `JSON.parse`, so a single typo threw and ABORTED the whole `forge sync`.
 * Now invalid JSON warns once on stderr and falls back to no override — never throws,
 * and the file's bytes are left exactly as the user wrote them (nothing is rewritten).
 * @param {string} targetRoot
 * @returns {{sections:any[], corrupt:boolean, path:string}}
 */
function readLegacyRules(targetRoot) {
  const path = join(targetRoot, ".forge/rules.json");
  if (!existsSync(path)) return { sections: [], corrupt: false, path };
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { sections: [], corrupt: true, path };
  }
  try {
    const extra = JSON.parse(text);
    return {
      sections: Array.isArray(extra?.sections) ? extra.sections : [],
      corrupt: false,
      path,
    };
  } catch {
    if (!warnedCorruptRules) {
      warnedCorruptRules = true;
      process.stderr.write(
        `${BRAND.cli}: ${path} is not valid JSON — ignoring it (fix or delete it); using default rules\n`,
      );
    }
    return { sections: [], corrupt: true, path };
  }
}

/** Section names from earlier releases → the section id that holds those rules now. The
 *  Testing section was folded into the Workflow one, which is now titled "Workflow: build and
 *  verify", so a `disableSections` entry written for either old name keeps working. */
const LEGACY_SECTION_NAMES = Object.freeze({
  testing: "workflow",
  Testing: "workflow",
  Workflow: "workflow",
});

/**
 * Resolve the rule set for a repo with explicit, deterministic override semantics (P1-03):
 *   1. profile — `minimal` replaces the pack with the core-safety section; anything else
 *      (including the deprecated legacy names web-app/backend-service/library/regulated,
 *      which warn once per process) behaves as `standard`, the full source pack (RA-14).
 *   2. disableSections — drop sections by id or title.
 *   3. orchestration — the agent-orchestration pack, rule by rule as configured (orchestration.js),
 *      then the working-method pack (source/method.json) the same way.
 *   4. advisor — the "Advisor" section, only when Forge's config names an advisor (advisor.js).
 *   5. appends — legacy `.forge/rules.json` sections, then `config.rules` sections.
 * "Earned guides" (guides.js) is not a rule section here: it changes on every admitted GUARD
 * round, so canonicalParts places it after these, with the other learned text.
 */
function loadRules(targetRoot) {
  const cfg = loadConfig(targetRoot);
  const base = JSON.parse(readFileSync(join(BRAND.root, "source/rules.json"), "utf8"));
  if (
    typeof cfg.profile === "string" &&
    Object.hasOwn(LEGACY_PROFILES, cfg.profile) &&
    !warnedLegacyProfile
  ) {
    warnedLegacyProfile = true;
    process.stderr.write(
      `${BRAND.cli}: profile "${cfg.profile}" is deprecated — treated as "standard"\n`,
    );
  }
  if (cfg.profile === "minimal") {
    base.sections = [MINIMAL_SECTION];
  } else if (Array.isArray(cfg.disableSections) && cfg.disableSections.length) {
    const drop = new Set(cfg.disableSections);
    // Names a section used to have still find it (see LEGACY_SECTION_NAMES).
    for (const name of cfg.disableSections)
      if (Object.hasOwn(LEGACY_SECTION_NAMES, name)) drop.add(LEGACY_SECTION_NAMES[name]);
    base.sections = (base.sections || []).filter((s) => !drop.has(s.id) && !drop.has(s.title));
  }
  // The orchestration pack (source/orchestration.json): appended after the profile/disable
  // step, with each rule's on/off resolved from the user-level and repo configs. The minimal
  // profile leaves it out unless a config turns it on; `disableSections` drops it like any
  // other section.
  const orch = orchestrationSection(targetRoot, { global: readUserConfig(), project: cfg });
  const dropped =
    Array.isArray(cfg.disableSections) &&
    (cfg.disableSections.includes(orch?.id) || cfg.disableSections.includes(orch?.title));
  if (orch && !dropped) base.sections = [...(base.sections || []), orch];
  // The working-method pack (source/method.json): same layering, same escape hatches.
  const meth = methodSection(targetRoot, { global: readUserConfig(), project: cfg });
  const methDropped =
    Array.isArray(cfg.disableSections) &&
    (cfg.disableSections.includes(meth?.id) || cfg.disableSections.includes(meth?.title));
  if (meth && !methDropped) base.sections = [...(base.sections || []), meth];
  // The advisor section (source/advisor.json): present only when a Forge config layer names an
  // advisor model, so a personal `/advisor` pick never reaches the shared file. Same
  // `disableSections` escape hatch as every other section.
  const adv = advisorSection(targetRoot, { global: readUserConfig(), project: cfg });
  const advDropped =
    Array.isArray(cfg.disableSections) &&
    (cfg.disableSections.includes(adv?.id) || cfg.disableSections.includes(adv?.title));
  if (adv && !advDropped) base.sections = [...(base.sections || []), adv];
  const legacy = readLegacyRules(targetRoot);
  if (legacy.sections.length) base.sections = [...(base.sections || []), ...legacy.sections];
  if (Array.isArray(cfg.rules) && cfg.rules.length) {
    base.sections = [...(base.sections || []), ...cfg.rules];
  }
  return base;
}

/** The earned-guides section (.forge/guides/playbook.json: the rules a GUARD round admitted
 *  from failures), rendered as assemble renders a section; "" when there is none or the
 *  config's `disableSections` drops it. */
function earnedGuidesText(targetRoot) {
  const earned = guidesSection(targetRoot);
  if (!earned) return "";
  const drop = loadConfig(targetRoot).disableSections;
  if (Array.isArray(drop) && (drop.includes(earned.id) || drop.includes(earned.title))) return "";
  return `${`## ${earned.title}\n${earned.rules.map((r) => `- ${r}`).join("\n")}`.trimEnd()}\n`;
}

/**
 * The canonical body in the order a prompt cache needs: the stable rules first, then the
 * text the repo learns as it works, least to most volatile.
 *   stable   the rule pack, orchestration, method, advisor, legacy and config rules. It changes
 *            when a person edits rules or config, or forge is upgraded.
 *   learned  "Earned guides" (an admitted GUARD round), "Project memory" (`forge remember`),
 *            then "Lessons learned" (a correction, and confidence that decays with the clock).
 *            The Stop hook writes these mid-session.
 * A provider cache reuses only an unchanged prefix, so text that changes often goes last.
 * `hash`, the `forge:sync:<hash>` marker in each generated header, covers the stable part
 * only: a learned lesson then changes the tail of the file, not its first lines.
 * @param {string} [targetRoot]
 * @param {{nowDay?: number}} [opts] the day the lessons are ranked on (default today)
 * @returns {{body: string, stable: string, hash: string,
 *   learned: {id: "guides"|"brain"|"lessons", text: string}[]}}
 */
export function canonicalParts(targetRoot = process.cwd(), { nowDay = epochDay() } = {}) {
  const stable = assemble(loadRules(targetRoot));
  /** @type {{id: "guides"|"brain"|"lessons", text: string}[]} */
  const learned = [];
  const guides = earnedGuidesText(targetRoot);
  if (guides) learned.push({ id: "guides", text: guides });
  const brain = brainBlock(targetRoot); // durable facts (forge brain)
  if (brain) learned.push({ id: "brain", text: brain });
  const lessons = cortexBlock(targetRoot, nowDay); // learned corrections (forge cortex)
  if (lessons) learned.push({ id: "lessons", text: lessons });
  const body = stable + learned.map((p) => `\n${p.text}`).join("");
  return { body, stable, hash: shared.hashContent(stable), learned };
}

/** Filesystem-safe timestamp for backup names (same convention as init / repo_config). */
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

/**
 * Where AGENTS.md stands against the block sync would write. The ONE reader shared by sync,
 * the Stop-hook auto-sync and doctor, so they can never disagree about which text is forge's:
 *   missing        no AGENTS.md
 *   hand-written   a person's file with no forge block (sync appends one, never rewrites it)
 *   in-sync        the block matches the canonical source byte for byte
 *   drifted        the block differs (stale source, or an edit inside the markers)
 *   legacy         the pre-block, fully generated format, hash-verified: it converts to a block
 *                  keeping any text a person added above or below forge's region
 *   legacy-edited  pre-block format whose generated region was itself edited; converting it
 *                  needs a backup, so only an explicit `forge sync` does it
 *   damaged        one marker without the other; forge will not guess where its text ends
 * @param {string} [targetRoot]
 * @param {{body: string, hash: string}} [canon] the canonical body and its header hash, as
 *   canonicalParts returns them (built from the repo when omitted)
 * @returns {{state:"missing"|"hand-written"|"in-sync"|"drifted"|"legacy"|"legacy-edited"|"damaged",
 *   path:string, text:string|null, block:string,
 *   found?:{start:number, end:number}, legacy?:{lossless:boolean, before:string, after:string}}}
 */
export function agentsMdStatus(targetRoot = process.cwd(), canon = canonicalParts(targetRoot)) {
  const path = join(targetRoot, "AGENTS.md");
  const text = shared.readIfExists(path);
  const block = shared.managedBlock(shared.mdHeader(canon.hash), canon.body);
  if (text === null) return { state: "missing", path, text, block };
  const found = shared.findManagedBlock(text);
  if (found?.damaged === true) return { state: "damaged", path, text, block };
  if (found?.damaged === false) {
    const current = text.slice(found.start, found.end);
    return { state: current === block ? "in-sync" : "drifted", path, text, block, found };
  }
  const legacy = shared.splitLegacyManaged(text);
  if (legacy)
    return { state: legacy.lossless ? "legacy" : "legacy-edited", path, text, block, legacy };
  return { state: "hand-written", path, text, block };
}

/**
 * What bringing AGENTS.md to the canonical block would write, without writing: the file is
 * `before + status.block + after`, where `before` and `after` are the text outside forge's
 * markers. A person's file gets the block APPENDED; a legacy fully generated file is
 * converted, keeping every byte a person added around forge's region. `legacy-edited` needs
 * a full rewrite, so it is planned only with `allowBackup` (and `backup: true`); a damaged
 * file is never planned. Pure: writeAgentsBlock writes this plan, and `forge cache prefix`
 * reads it to see the bytes every agent will load.
 * @param {ReturnType<typeof agentsMdStatus>} status
 * @param {{allowBackup:boolean}} opts
 * @returns {{action:"unchanged"|"written"|"skipped", note:string, before?:string,
 *   after?:string, backup?:boolean, warning?:string}}
 */
export function planAgentsBlock(status, { allowBackup }) {
  const { state } = status;
  const text = status.text ?? "";
  if ((state === "in-sync" || state === "drifted") && status.found) {
    const { start, end } = status.found;
    const around = { before: text.slice(0, start), after: text.slice(end) };
    return state === "in-sync"
      ? { action: "unchanged", note: "Forge block current", ...around }
      : { action: "written", note: "Forge block refreshed; text outside it untouched", ...around };
  }
  if (state === "missing")
    return { action: "written", note: "new file (Forge block)", before: "", after: "" };
  if (state === "hand-written") {
    const sep = !text.trim()
      ? ""
      : text.endsWith("\n\n")
        ? ""
        : text.endsWith("\n")
          ? "\n"
          : "\n\n";
    return {
      action: "written",
      note: "Forge block appended; your text untouched",
      before: `${text.trim() ? text : ""}${sep}`,
      after: "",
    };
  }
  if (state === "legacy" && status.legacy) {
    const { before, after } = status.legacy;
    return {
      action: "written",
      note: "converted to a Forge block (lossless)",
      before,
      after: after ? `\n${after}` : "",
    };
  }
  if (state === "legacy-edited" && status.legacy) {
    if (!allowBackup)
      return { action: "skipped", note: "generated text was hand-edited — run `forge sync`" };
    return {
      action: "written",
      note: "converted to a Forge block",
      before: status.legacy.before,
      after: "",
      backup: true,
    };
  }
  return {
    action: "skipped",
    note: "damaged Forge markers",
    warning:
      "AGENTS.md has a forge:begin marker without forge:end (or the reverse) — nothing written; fix or remove the marker lines by hand",
  };
}

/**
 * Bring AGENTS.md to the canonical block, touching nothing outside the markers (the plan is
 * planAgentsBlock's). Only `legacy-edited` needs a full rewrite, and only when `allowBackup`
 * is set: the whole old file is first copied to a timestamped `AGENTS.md.forge-bak-<time>`
 * (never one fixed name that a later run would overwrite).
 * @param {ReturnType<typeof agentsMdStatus>} status
 * @param {{allowBackup:boolean}} opts
 * @returns {{action:string, note:string, backup?:string, warning?:string}}
 */
function writeAgentsBlock(status, { allowBackup }) {
  const plan = planAgentsBlock(status, { allowBackup });
  if (plan.action !== "written") {
    const { action, note, warning } = plan;
    return warning ? { action, note, warning } : { action, note };
  }
  const { path, block } = status;
  if (!plan.backup) {
    writeFileSync(path, `${plan.before}${block}${plan.after}`);
    return { action: "written", note: plan.note };
  }
  const backup = `${path}.forge-bak-${stamp()}`;
  writeFileSync(backup, status.text ?? "");
  const name = `AGENTS.md${backup.slice(path.length)}`;
  writeFileSync(path, `${plan.before}${block}${plan.after}`);
  return {
    action: "written",
    note: plan.note,
    backup,
    warning: [
      `AGENTS.md was fully generated but edited inside the generated text — converted to a Forge block; the previous file is saved as ${name}.`,
      "Copy your edits back OUTSIDE the <!-- forge:begin --> / <!-- forge:end --> markers, where sync never touches them.",
    ].join(" "),
  };
}

/**
 * The hand-written AGENTS.md an older forge replaced is parked in `AGENTS.md.forge-bak`, a file
 * no agent reads. Whichever path converts AGENTS.md to a block (often the Stop hook, whose
 * result nobody sees), those rules stay invisible until a person moves them back, so sync and
 * doctor keep saying so for as long as the backup holds text that AGENTS.md does not.
 * Pure read. Returns the warning, or null when there is nothing stranded.
 * @param {string} [targetRoot]
 * @returns {string|null}
 */
export function strandedAgentsBackup(targetRoot = process.cwd()) {
  const saved = shared.readIfExists(join(targetRoot, "AGENTS.md.forge-bak"))?.trim();
  if (!saved) return null;
  const agents = shared.readIfExists(join(targetRoot, "AGENTS.md")) ?? "";
  if (agents.includes(saved)) return null;
  return "AGENTS.md.forge-bak holds the hand-written AGENTS.md an older forge replaced, and no agent reads it — move its text back into AGENTS.md outside the Forge block (sync never touches it there), then delete the backup";
}

/**
 * Which tools sync emits for: an explicit list (init passes one) wins, then the repo config's
 * `tools` key (recorded by `forge init`), else every tool — a repo that never chose keeps the
 * emit-everything behaviour it always had. `tools: null` means every tool.
 * @param {unknown} explicit
 * @param {Record<string, any>} cfg
 * @returns {{tools: string[]|null, unknown: string[]}}
 */
function resolveTools(explicit, cfg) {
  if (explicit !== undefined && explicit !== null) return parseTools(explicit);
  if (typeof cfg.tools === "string" || Array.isArray(cfg.tools)) return parseTools(cfg.tools);
  return { tools: null, unknown: [] };
}

/**
 * Compile the canonical source into AGENTS.md (forge's marked block only) and each selected
 * tool's native config.
 * @param {{targetRoot?: string, tools?: string|string[]|null}} [opts] `tools`: KNOWN_TOOLS keys
 *   or "all"; omitted = the repo config's `tools`, else every tool.
 */
export function sync({ targetRoot = process.cwd(), tools } = {}) {
  // Inline portable memory + learned lessons so every AGENTS.md-reading tool shares them.
  const canon = canonicalParts(targetRoot);
  const canonical = canon.body;
  const hash = canon.hash;
  const bytes = Buffer.byteLength(canonical);
  const cfg = loadConfig(targetRoot);
  const selection = resolveTools(tools, cfg);
  const emits = (key) => selection.tools === null || selection.tools.includes(key);

  // The shared AGENTS.md — read directly by Codex, Cursor, Copilot, Windsurf, Zed, OpenClaw,
  // Kimi Code, OpenCode, Hermes Agent and Pi.
  // Forge owns only its marked block in it: a hand-written file keeps every line (the old
  // behaviour replaced the whole file and parked the original in AGENTS.md.forge-bak).
  const agentsPath = join(targetRoot, "AGENTS.md");
  const agents = writeAgentsBlock(agentsMdStatus(targetRoot, canon), { allowBackup: true });
  // Tools read the whole file, not just forge's block, and a person's text now shares it.
  // Size checks (Codex's 32 KiB truncation, Windsurf's ~12k-char cap) measure what is on disk.
  const agentsText = shared.readIfExists(agentsPath) ?? canonical;
  const agentsBytes = Buffer.byteLength(agentsText);

  const ctx = {
    targetRoot,
    config: cfg,
    canonical,
    hash,
    bytes: agentsBytes,
    chars: agentsText.length,
    agentsPath,
    shared,
    join,
  };
  const report = [
    {
      tool: "shared source",
      target: "AGENTS.md",
      action: agents.action,
      note: `${bytes} B · ${agents.note}`,
    },
  ];
  for (const mod of MODULES) {
    if (!emits(rowToolKey(mod.tool))) continue;
    try {
      // An emitter with nothing to say for this repo returns null (no row), not a no-op row.
      const row = mod.emit(ctx);
      if (row) report.push(row);
    } catch (err) {
      report.push({
        tool: mod.tool,
        target: "-",
        action: "error",
        note: err.message,
      });
    }
  }

  // Project-level hooks — only for a repository that turned them on (`forge hooks on`); then
  // every sync keeps each agent's hook file in step with this forge version.
  try {
    for (const row of emitProjectHooks({ targetRoot, config: cfg, emits })) report.push(row);
  } catch (err) {
    report.push({ tool: "hooks", target: "-", action: "error", note: err.message });
  }

  // MCP servers — emit the FULL managed set (registry ∪ recorded integrations) into each
  // selected tool's MCP config (real formats). Sharing managedMcpState with `integrations add`
  // means sync can never drop a server that add installed, and vice versa (RA-03). A
  // corrupt repo config falls back to registry-only with a warning — never treated as
  // "no integrations installed, overwrite everything".
  const warnings = [];
  const mcpFile = join(BRAND.root, "source", "mcp.json");
  if (existsSync(mcpFile)) {
    try {
      const { servers, owns, warning } = managedMcpState(targetRoot);
      if (warning) warnings.push(warning);
      for (const row of emitMcp({ targetRoot, servers, owns, tools: selection.tools }))
        report.push(row);
    } catch (err) {
      report.push({
        tool: "MCP",
        target: "-",
        action: "error",
        note: err.message,
      });
    }
  }
  // Corrupt repo config: rules were built from defaults (fail-open), but say so in the
  // report instead of only on stderr — a typo'd config must not vanish silently (RA-15).
  if (cfg.corrupt)
    warnings.push(
      `${cfg.path} is not valid JSON — config ignored, default rules used (fix or delete it)`,
    );
  // Legacy `.forge/rules.json`: corrupt JSON is ignored (fail-safe, ME-20) — say so in the
  // report instead of only on stderr, mirroring the corrupt-config warning above.
  const legacyRules = readLegacyRules(targetRoot);
  if (legacyRules.corrupt)
    warnings.push(
      `${legacyRules.path} is not valid JSON — ignored, default rules used (fix or delete it)`,
    );
  if (agents.warning) warnings.push(agents.warning);
  const stranded = strandedAgentsBackup(targetRoot);
  if (stranded) warnings.push(stranded);
  if (selection.unknown.length)
    warnings.push(
      `unknown tool(s) in the tool selection ignored: ${selection.unknown.join(", ")} (known: ${KNOWN_TOOLS.join(", ")})`,
    );
  if (bytes > SIZE_BUDGET_BYTES)
    warnings.push(
      `canonical is ${bytes} B (> ${SIZE_BUDGET_BYTES} B budget) — trim source/rules.json`,
    );
  else if (agentsBytes > SIZE_BUDGET_BYTES)
    warnings.push(
      `AGENTS.md is ${agentsBytes} B (> ${SIZE_BUDGET_BYTES} B budget; Forge's rules are ${bytes} B of it) — Codex stops reading at 32 KiB and Windsurf at ~12k chars, so the end of the file is lost first: shorten the hand-written text, or move the Forge block nearer the top (sync keeps it where it sits)`,
    );
  // Aggregate status (ME-19): sync writes AGENTS.md, then per-tool files, then MCP files
  // and is NOT transactional — a mid-way failure is recorded as an `action:"error"` row but
  // used to be reported per-target only, so a caller (init/CLI) could still imply every
  // tool is ready. Surface an explicit aggregate: if ANY target errored, the whole result
  // is PARTIAL. Callers must reflect PARTIAL rather than claim unconditional success.
  const partial = report.some((r) => r.action === "error");
  return {
    hash,
    bytes,
    report,
    warnings,
    // A backup is written only when a legacy file edited inside its generated text had to be
    // rewritten in full; a hand-written AGENTS.md is never moved aside any more.
    backedUp: Boolean(agents.backup),
    backup: agents.backup ?? null,
    tools: selection.tools,
    partial,
    status: partial ? "PARTIAL" : "OK",
  };
}

/** The assembled canonical body for a repo — same builder sync writes, so drift-check matches. */
export function canonical(targetRoot = process.cwd()) {
  return canonicalParts(targetRoot).body;
}

/**
 * Refresh ONLY forge's block in AGENTS.md when it no longer matches the canonical source.
 * The Stop hook calls this, so lessons/facts learned in a session reach every
 * AGENTS.md-reading tool immediately — not whenever someone remembers `forge sync`.
 * It never adopts a repo (no block → no write), never touches text outside the markers,
 * and requires a readable project config before repairing drift. It never runs the full per-tool emit. The one other file it refreshes is Continue's
 * rules copy of the same body, and only when that forge-owned file already exists.
 * A legacy fully generated AGENTS.md is converted in place only when the conversion is
 * provably lossless; one edited inside its generated text is left for `forge sync`.
 * Kill switch: FORGE_AUTOSYNC=0.
 * @returns {{synced: boolean, reason: string}}
 */
export function autoSyncIfDrifted(targetRoot = process.cwd()) {
  if (process.env.FORGE_AUTOSYNC === "0") return { synced: false, reason: "disabled" };
  const canon = canonicalParts(targetRoot);
  const status = agentsMdStatus(targetRoot, canon);
  switch (status.state) {
    case "in-sync":
      return { synced: false, reason: "in sync" };
    case "missing":
    case "hand-written":
      return { synced: false, reason: "no managed AGENTS.md here" };
    case "legacy-edited":
      return {
        synced: false,
        reason:
          "legacy AGENTS.md edited inside its generated text — run `forge sync` to convert it",
      };
    case "damaged":
      return { synced: false, reason: "damaged Forge markers in AGENTS.md — fix them by hand" };
  }
  // A managed block can arrive through Git while its ignored configuration does not.
  // Only explicit sync may choose fallback rules in that checkout.
  if (
    !hasProjectConfig(targetRoot) ||
    readForgeConfig(targetRoot).corrupt ||
    readLegacyRules(targetRoot).corrupt
  )
    return {
      synced: false,
      reason: "project config missing or unreadable; keeping the existing Forge block",
    };
  writeAgentsBlock(status, { allowBackup: false });
  const continueRules = join(targetRoot, ".continue", "rules", "00-forge.md");
  if (shared.isManaged(shared.readIfExists(continueRules)))
    shared.writeManaged(continueRules, shared.mdHeader(canon.hash), canon.body);
  return {
    synced: true,
    reason: status.state === "legacy" ? "converted to a Forge block" : "drifted — block refreshed",
  };
}

// Claude Code's Code Mode (experimental, v2.1.323+): Claude writes one JavaScript script that
// makes several tool calls through the `REPL` tool. It is switched on only by
// CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1 in the shell or in the USER settings file — Claude Code
// ignores the variable in a project's settings, so a cloned repo can't turn it on. This module
// reports whether it would start here and flips the user-level switch. The blockers mirror the
// "Code Mode doesn't start" table in Claude Code's docs (code.claude.com/docs/en/code-mode).
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { readClaudeSettings, saveClaudeSettings } from "./advisor.js";

export const CODE_MODE_ENV = "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE";
export const CODE_MODE_MIN_VERSION = "2.1.323";
/** Full model ids Code Mode accepts. Aliases can select older models on some providers. */
export const CODE_MODE_MODELS = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
];

export const userSettingsPath = (home = homedir()) => join(home, ".claude", "settings.json");

/** -1, 0 or 1, comparing dotted numeric versions. */
export function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The installed Claude Code version, or null when `claude` is not on PATH. */
export function claudeVersion(
  run = () =>
    execFileSync("claude", ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
) {
  try {
    return /(\d+\.\d+\.\d+)/.exec(String(run()))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Would Code Mode start for a `claude` launched from this shell?
 * @param {{env?: Record<string, string|undefined>, settingsPath?: string, version?: string|null}} [opts]
 */
export function codeModeStatus({
  env = process.env,
  settingsPath = userSettingsPath(),
  version,
} = {}) {
  const read = readClaudeSettings(settingsPath);
  const settings = "reason" in read ? {} : read.data;
  const fromSettings =
    settings.env && typeof settings.env === "object" ? settings.env[CODE_MODE_ENV] : undefined;
  const fromShell = env[CODE_MODE_ENV];
  const values = [fromShell, fromSettings].filter((v) => v !== undefined).map(String);
  // Claude Code's rule: a 0 anywhere keeps Code Mode off, even with a 1 elsewhere.
  const enabled = values.length > 0 && !values.includes("0") && values.includes("1");
  const v = version === undefined ? claudeVersion() : version;
  const blockers = [];
  if (v === null) blockers.push("`claude` is not on PATH, so the version can't be checked");
  else if (compareVersions(v, CODE_MODE_MIN_VERSION) < 0)
    blockers.push(`Claude Code ${v} is older than ${CODE_MODE_MIN_VERSION}; run \`claude update\``);
  const base = env.ANTHROPIC_BASE_URL;
  if (base && !/^https:\/\/api\.anthropic\.com\/?$/.test(base))
    blockers.push(
      "ANTHROPIC_BASE_URL points at a gateway or proxy, which Code Mode doesn't support yet",
    );
  if (env.ANTHROPIC_AUTH_TOKEN || settings.apiKeyHelper)
    blockers.push(
      "an API key helper (apiKeyHelper or ANTHROPIC_AUTH_TOKEN) is set; sign in or use ANTHROPIC_API_KEY instead",
    );
  const model = env.ANTHROPIC_MODEL || (typeof settings.model === "string" ? settings.model : "");
  if (model && !CODE_MODE_MODELS.includes(model))
    blockers.push(
      `model "${model}" — Code Mode needs one of ${CODE_MODE_MODELS.join(", ")} by full name`,
    );
  if (env.CLAUDE_CODE_ENABLE_TELEMETRY || env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA)
    blockers.push("OpenTelemetry is on; Code Mode needs v2.1.329+ for events and tracing kept off");
  return {
    enabled,
    shell: fromShell ?? null,
    settings: fromSettings ?? null,
    settingsPath,
    settingsError: "reason" in read ? read.reason : null,
    version: v,
    blockers,
  };
}

/**
 * Turn Code Mode on or off in the user settings file. Off removes the variable rather than
 * writing 0, so a later `on` from the shell still works; a timestamped backup is kept.
 * @returns {{action: "written"|"created"|"unchanged", path: string}|{action: "error", path: string, reason: string}}
 */
export function setCodeMode(on, { settingsPath = userSettingsPath() } = {}) {
  const read = readClaudeSettings(settingsPath);
  if ("reason" in read) return { action: "error", path: settingsPath, reason: read.reason };
  const { raw, data } = read;
  const env = data.env && typeof data.env === "object" ? { ...data.env } : {};
  if (on) {
    if (env[CODE_MODE_ENV] === "1") return { action: "unchanged", path: settingsPath };
    env[CODE_MODE_ENV] = "1";
  } else {
    if (!(CODE_MODE_ENV in env)) return { action: "unchanged", path: settingsPath };
    delete env[CODE_MODE_ENV];
  }
  if (Object.keys(env).length) data.env = env;
  else delete data.env;
  saveClaudeSettings(settingsPath, data, raw);
  return { action: raw === null ? "created" : "written", path: settingsPath };
}

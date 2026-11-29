// Vendor coding-agent CLIs as plain data. A new vendor needs a row here and a parser in
// ./parsers.js, nothing else. Every value cites the page it came from (`docs`); a value no page
// confirms is flagged with `docs.unverified`.

import { PARSERS } from "./parsers.js";

/** @typedef {"subscription-cli"|"api-key"} AuthMode */
/** @typedef {"tokens"|"costUsd"|"turns"|"model"} Observable */
/**
 * @typedef {object} DriverRow
 * @property {string} id
 * @property {string} bin executable name, resolved on PATH (never a path)
 * @property {string[]} versionArgv
 * @property {AuthMode[]} auth login modes the row allows
 * @property {string[]} scrub key variables removed from the child env in subscription mode
 * @property {(prompt: string, opts?: object) => string[]} argv
 * @property {string} parser a key of PARSERS
 * @property {Record<string, boolean|string[]>} extraFlags the ONLY flags a caller may add:
 *   `true` takes one free value, `false` takes none, a list names the permitted values
 * @property {string[]} forbiddenFlags permission-bypass flags (or bypass values) never passed;
 *   a second check over the final argument list, behind the `extraFlags` allow-list
 * @property {Observable[]} observes what the output stream reports
 * @property {{url: string, read: string, unverified?: boolean, note?: string}} docs
 * @property {string} [refuse] when set, the row is not launchable and this is the reason
 */

export const AUTH_MODES = Object.freeze(["subscription-cli", "api-key"]);
export const OBSERVABLES = Object.freeze(["tokens", "costUsd", "turns", "model"]);
export const REQUIRED_FIELDS = Object.freeze([
  "id",
  "bin",
  "versionArgv",
  "auth",
  "scrub",
  "argv",
  "parser",
  "extraFlags",
  "forbiddenFlags",
  "observes",
  "docs",
]);

const READ = "2026-11-29";

/** @type {readonly DriverRow[]} */
export const DRIVERS = Object.freeze([
  {
    id: "claude-code",
    bin: "claude",
    versionArgv: ["--version"],
    auth: ["subscription-cli", "api-key"],
    // With ANTHROPIC_API_KEY set, `claude -p` uses the key instead of the subscription login.
    scrub: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
    argv: (prompt) => ["-p", prompt, "--output-format", "stream-json", "--verbose"],
    parser: "claude-code",
    extraFlags: { "--model": true, "--max-turns": true },
    // --bare never reads OAuth credentials, so it cannot use the subscription login.
    forbiddenFlags: [
      "--bare",
      "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions",
      "--permission-mode=bypassPermissions",
    ],
    observes: ["tokens", "costUsd", "turns", "model"],
    docs: { url: "https://code.claude.com/docs/en/headless.md", read: READ },
  },
  {
    id: "codex",
    bin: "codex",
    versionArgv: ["--version"],
    auth: ["subscription-cli", "api-key"],
    scrub: ["CODEX_API_KEY", "OPENAI_API_KEY"],
    argv: (prompt) => ["exec", "--json", prompt],
    parser: "codex",
    extraFlags: { "--model": true, "--sandbox": ["read-only", "workspace-write"] },
    // A bare value matches inside any argument, so `--sandbox=…` and `-c sandbox_mode=…` count.
    // `--yolo` is the CLI reference's alias of the approvals-and-sandbox bypass.
    forbiddenFlags: [
      "danger-full-access",
      "--dangerously-bypass-approvals-and-sandbox",
      "--yolo",
      "--dangerously-bypass-hook-trust",
    ],
    observes: ["tokens"],
    docs: {
      url: "https://developers.openai.com/codex/noninteractive.md",
      read: READ,
      unverified: true,
      note: "flags also from https://developers.openai.com/codex/cli/reference (rendered flag table); versionArgv is on neither page",
    },
  },
  {
    id: "gemini",
    bin: "gemini",
    versionArgv: ["--version"],
    // A headless Google-account login is unconfirmed, so this wave allows the API key only.
    auth: ["api-key"],
    scrub: [],
    argv: (prompt) => ["-p", prompt, "--output-format", "stream-json"],
    parser: "gemini",
    extraFlags: { "--model": true },
    forbiddenFlags: ["--yolo", "-y", "--approval-mode=yolo"],
    observes: ["tokens", "model"],
    docs: {
      url: "https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md",
      read: READ,
    },
  },
  {
    id: "kimi",
    bin: "kimi",
    versionArgv: ["--version"],
    auth: ["subscription-cli"],
    // Kimi Code reads provider keys from config.toml, not the shell; KIMI_MODEL_API_KEY is the
    // one shell variable that defines a model and so overrides the OAuth login.
    scrub: ["KIMI_MODEL_API_KEY"],
    argv: (prompt) => ["--prompt", prompt, "--output-format", "text"],
    parser: "kimi",
    extraFlags: {},
    forbiddenFlags: ["--yolo", "-y", "--yes", "--auto-approve"],
    observes: [],
    refuse:
      "Kimi print mode (`--prompt`) auto-approves regular tool calls and offers no way to turn that off, which is a permission bypass by default.",
    docs: {
      url: "https://raw.githubusercontent.com/MoonshotAI/kimi-code/main/docs/en/reference/kimi-command.md",
      read: READ,
      unverified: true,
      note: "launch shape from src/portable_team.js; the text-mode line format is undocumented, and `-p` auto-approves regular tool calls",
    },
  },
]);

const isStrings = (x) => Array.isArray(x) && x.every((s) => typeof s === "string" && s.length > 0);

/**
 * Problems with a row; an empty list means the row is valid.
 * @param {any} row
 * @returns {string[]}
 */
export function validateRow(row) {
  if (!row || typeof row !== "object") return ["row is not an object"];
  const problems = REQUIRED_FIELDS.filter((f) => row[f] === undefined || row[f] === null).map(
    (f) => `missing required field: ${f}`,
  );
  const has = (f) => row[f] !== undefined && row[f] !== null;
  if (has("id") && (typeof row.id !== "string" || !row.id)) problems.push("id must be a string");
  if (has("bin") && (typeof row.bin !== "string" || !/^[A-Za-z0-9._-]+$/.test(row.bin)))
    problems.push("bin must be a bare executable name, not a path");
  if (has("versionArgv") && !isStrings(row.versionArgv))
    problems.push("versionArgv must be a list of strings");
  if (
    has("auth") &&
    (!isStrings(row.auth) || !row.auth.length || row.auth.some((a) => !AUTH_MODES.includes(a)))
  )
    problems.push(`auth must be a non-empty list of: ${AUTH_MODES.join(", ")}`);
  if (has("scrub")) {
    if (!Array.isArray(row.scrub) || !isStrings(row.scrub))
      problems.push("scrub must be a list of variable names");
    else if (Array.isArray(row.auth) && row.auth.includes("subscription-cli") && !row.scrub.length)
      problems.push("a subscription-cli row must scrub at least one key variable");
  }
  if (has("argv") && typeof row.argv !== "function") problems.push("argv must be a function");
  if (has("parser") && !Object.hasOwn(PARSERS, row.parser))
    problems.push(`parser must be one of: ${Object.keys(PARSERS).join(", ")}`);
  if (has("extraFlags")) {
    const x = row.extraFlags;
    const ok =
      typeof x === "object" &&
      !Array.isArray(x) &&
      Object.entries(x).every(
        ([flag, rule]) =>
          /^--?[A-Za-z0-9][A-Za-z0-9-]*$/.test(flag) &&
          (typeof rule === "boolean" || (isStrings(rule) && rule.length > 0)),
      );
    if (!ok) problems.push("extraFlags must map flags to true, false or a list of values");
  }
  if (row.refuse !== undefined && (typeof row.refuse !== "string" || !row.refuse.trim()))
    problems.push("refuse must be a reason string");
  if (has("forbiddenFlags") && (!isStrings(row.forbiddenFlags) || !row.forbiddenFlags.length))
    problems.push("forbiddenFlags must be a non-empty list of strings");
  if (
    has("observes") &&
    (!Array.isArray(row.observes) || row.observes.some((o) => !OBSERVABLES.includes(o)))
  )
    problems.push(`observes must be a list of: ${OBSERVABLES.join(", ")}`);
  if (has("docs")) {
    const d = row.docs;
    if (typeof d !== "object" || !/^https:\/\//.test(String(d.url ?? "")))
      problems.push("docs.url must be an https URL");
    if (typeof d !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.read ?? "")))
      problems.push("docs.read must be a YYYY-MM-DD date");
  }
  return problems;
}

/**
 * The row for a driver id.
 * @param {string} id
 * @returns {DriverRow}
 */
export function driver(id) {
  const row = DRIVERS.find((r) => r.id === id);
  if (!row)
    throw new Error(`Unknown driver "${id}". Known: ${DRIVERS.map((r) => r.id).join(", ")}`);
  return row;
}

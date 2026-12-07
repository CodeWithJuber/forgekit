// Per-model harness profiles and the effort level for each step kind. The loop reads them
// for every run and the config loader validates them, so they live apart from the config
// files and the activation binding: a run needs the profile rules, not the trust store.
import { HARNESS_EFFORT_LEVELS } from "./harness_router.js";
import { harnessDigest } from "./harness_trace.js";
import { hasSecret } from "./secrets.js";

/**
 * Per-model harness profiles, keyed by model-id pattern (`*` matches any run of characters,
 * case is ignored). The loop takes the first whose `match` fits the run's model, so the last,
 * `default`, catches the rest. Each may set:
 * - `prompt`: an addendum to the run's rules;
 * - `tools`: `{allow?, deny?}` tool names, which can only narrow what the policy shows;
 * - `budgetWarnings`: the 50/75/90% step and time budget notes (default true);
 * - `sandwich`: planning, checkpoint and verify steps one effort level above the base
 *   (default true);
 * - `levels`: explicit levels for `plan`, `code` (the base), `checkpoint` and `verify`.
 * `policy.modelProfiles` in harness/policy.yaml overrides them: an entry with a built-in name
 * replaces that profile's fields, a new one is checked before the built-ins.
 */
export const HARNESS_MODEL_PROFILES = Object.freeze([
  {
    name: "claude",
    match: ["claude-*", "*/claude-*", "anthropic.claude-*"],
    // Parallel tool use is documented Claude behaviour; asking for it saves round trips.
    prompt:
      "When tool calls do not depend on each other, send them together in one reply. Before the final answer, run the check that proves each acceptance criterion and cite its result.",
  },
  { name: "openai", match: ["gpt-*", "o1*", "o3*", "o4*", "*/gpt-*", "*/o3*", "*/o4*"] },
  { name: "default", match: ["*"] },
]);
/** The step kinds an effort level is chosen for. */
export const HARNESS_EFFORT_STEPS = Object.freeze(["plan", "code", "checkpoint", "verify"]);
const PROFILE_KEYS = new Set([
  "name",
  "match",
  "prompt",
  "tools",
  "budgetWarnings",
  "sandwich",
  "levels",
]);
const PROFILE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const MODEL_PATTERN = /^[a-zA-Z0-9_./:@*-]{1,200}$/;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const plainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** The `effort` key of harness/policy.yaml: the run's base level, or null when unset. */
export function harnessPolicyEffort(policy) {
  if (policy?.effort === undefined) return null;
  if (!HARNESS_EFFORT_LEVELS.includes(policy.effort))
    throw new Error(
      `Invalid harness policy effort: expected one of ${HARNESS_EFFORT_LEVELS.join(", ")}`,
    );
  return policy.effort;
}

function checkProfile(raw, builtin) {
  const name = typeof raw?.name === "string" ? raw.name : "";
  const fail = (what) => {
    throw new Error(
      `Invalid harness policy modelProfiles: ${name ? `profile ${JSON.stringify(name.slice(0, 64))}: ` : ""}${what}`,
    );
  };
  if (!plainObject(raw)) fail("each profile must be an object");
  const unknown = Object.keys(raw).find((k) => !PROFILE_KEYS.has(k));
  if (unknown !== undefined) fail(`unknown key ${JSON.stringify(unknown.slice(0, 40))}`);
  if (!PROFILE_NAME.test(name)) fail("name must be 1-64 letters, digits, dots, dashes or _");
  const merged = { ...builtin, ...raw };
  if (merged.match === undefined) fail(`"${name}" needs match (a model-id pattern or a list)`);
  const match = typeof merged.match === "string" ? [merged.match] : merged.match;
  if (
    !Array.isArray(match) ||
    !match.length ||
    match.length > 16 ||
    match.some((m) => typeof m !== "string" || !MODEL_PATTERN.test(m))
  )
    fail("match must be a model-id pattern (letters, digits, _ . / : @ - and *) or 1-16 of them");
  if (name === "default" && (match.length !== 1 || match[0] !== "*"))
    fail('default must match "*": it catches every model no other profile matches');
  if (
    merged.prompt !== undefined &&
    (typeof merged.prompt !== "string" || merged.prompt.length > 4000 || hasSecret(merged.prompt))
  )
    fail("prompt must be text of at most 4000 characters, with nothing secret-shaped");
  for (const key of ["budgetWarnings", "sandwich"])
    if (merged[key] !== undefined && typeof merged[key] !== "boolean")
      fail(`${key} must be true or false`);
  if (merged.tools !== undefined) {
    if (!plainObject(merged.tools)) fail("tools must be {allow?, deny?}");
    const extra = Object.keys(merged.tools).find((k) => k !== "allow" && k !== "deny");
    if (extra !== undefined) fail(`tools: unknown key ${JSON.stringify(extra.slice(0, 40))}`);
    for (const key of ["allow", "deny"]) {
      const list = merged.tools[key];
      if (
        list !== undefined &&
        (!Array.isArray(list) ||
          list.length > 200 ||
          new Set(list).size !== list.length ||
          list.some((t) => typeof t !== "string" || !TOOL_NAME.test(t)))
      )
        fail(`tools.${key} must be a list of distinct tool names`);
    }
    // An empty allow list would hide every tool, which is never what a profile means.
    if (Array.isArray(merged.tools.allow) && merged.tools.allow.length === 0)
      fail("tools.allow must name at least one tool; leave it out to keep the policy's tools");
  }
  if (merged.levels !== undefined) {
    if (!plainObject(merged.levels)) fail(`levels must be {${HARNESS_EFFORT_STEPS.join(", ")}}`);
    for (const [step, level] of Object.entries(merged.levels)) {
      if (!HARNESS_EFFORT_STEPS.includes(step))
        fail(`levels: unknown key ${JSON.stringify(step.slice(0, 40))}`);
      if (!HARNESS_EFFORT_LEVELS.includes(level))
        fail(`levels.${step} must be one of ${HARNESS_EFFORT_LEVELS.join(", ")}`);
    }
  }
  return {
    name,
    match: [...match],
    ...(merged.prompt ? { prompt: merged.prompt } : {}),
    ...(merged.tools ? { tools: structuredClone(merged.tools) } : {}),
    budgetWarnings: merged.budgetWarnings !== false,
    sandwich: merged.sandwich !== false,
    ...(merged.levels ? { levels: { ...merged.levels } } : {}),
  };
}

/** The profiles a run chooses from, in match order: the policy's own entries first, then the
 * built-ins they did not replace, then `default`. Throws on an invalid entry, naming it. */
export function harnessModelProfiles(policy) {
  const raw = policy?.modelProfiles;
  if (raw !== undefined && (!Array.isArray(raw) || raw.length > 32))
    throw new Error("Invalid harness policy modelProfiles: expected a list of at most 32 profiles");
  const given = raw ?? [];
  const seen = new Set();
  const own = given.map((entry) => {
    const name = entry?.name;
    if (typeof name === "string" && seen.has(name))
      throw new Error(`Invalid harness policy modelProfiles: "${name}" is listed twice`);
    seen.add(name);
    return checkProfile(
      entry,
      HARNESS_MODEL_PROFILES.find((p) => p.name === name),
    );
  });
  const builtins = HARNESS_MODEL_PROFILES.filter((p) => !seen.has(p.name)).map((p) =>
    checkProfile(p, undefined),
  );
  const all = [...own, ...builtins];
  return [...all.filter((p) => p.name !== "default"), ...all.filter((p) => p.name === "default")];
}

/**
 * Does `id` match `pattern`, where `*` stands for any run of characters (case ignored, the
 * whole id must match)? No regex: the pieces between the stars are found left to right, the
 * first must start the id and the last must end it, so the time is polynomial in the lengths.
 * A regex built from `a*a*…*b` backtracks exponentially on a long id that does not match, and
 * patterns come from the project's policy file.
 * @param {string} pattern @param {string} id
 */
function globMatch(pattern, id) {
  const parts = pattern.toLowerCase().split("*");
  const text = id.toLowerCase();
  const first = parts[0] ?? "";
  if (parts.length === 1) return first === text;
  const last = parts[parts.length - 1] ?? "";
  if (text.length < first.length + last.length || !text.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    if (!part) continue;
    const found = text.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return text.length - last.length >= at && text.endsWith(last);
}

/** The run's profile: the first that matches the model id, with a digest of its content. */
export function harnessModelProfile(policy, modelId = "") {
  const id = typeof modelId === "string" ? modelId : "";
  const profiles = harnessModelProfiles(policy);
  const chosen = profiles.find((p) => p.match.some((m) => globMatch(m, id))) ?? profiles.at(-1);
  return { ...chosen, digest: harnessDigest(chosen) };
}

/**
 * The effort level for one step kind: `code` runs at the base (the profile's `levels.code`,
 * else the policy's `effort`); plan, checkpoint and verify one level higher while the
 * sandwich is on, unless the profile names their level. Null sends no effort.
 * @param {any} profile @param {string|null} base @param {string} step
 */
export function harnessStepEffort(profile, base, step) {
  const code = profile?.levels?.code ?? base ?? null;
  if (profile?.sandwich === false) return code;
  if (profile?.levels?.[step]) return profile.levels[step];
  if (step === "code" || !code) return code;
  const at = HARNESS_EFFORT_LEVELS.indexOf(code);
  return HARNESS_EFFORT_LEVELS[Math.min(at + 1, HARNESS_EFFORT_LEVELS.length - 1)];
}

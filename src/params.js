// forge params — one registry for the thresholds and weights that decide behaviour. Each value
// lives as data in source/params.json with its description, scope, check and provenance
// (`uncalibrated` + `hand-set`, or `calibrated` with date, dataset and metric). Layered like the
// routing policy in src/orchestration.js: the shipped default < the user-level config
// (`<userStateDir>/forge.config.json`) < the repo's `.forge/forge.config.json`, both under a
// `params` key: `"params": { "testSelect.blastRadiusEscalation": 20 }`.
//
// A layered value that fails its check is ignored and recorded, never trusted. A parameter with
// `scope: "user"` (one whose loosening would weaken a safety check) never reads the repo layer,
// so a cloned repository cannot loosen it; the attempt is recorded as a warning.
//
// On the hook path: this module imports only Node built-ins, brand.js and repo_config.js (where
// the layer readers live), and parses the registry once per process.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { readForgeConfig, readUserConfig } from "./repo_config.js";

/**
 * @typedef {{type:"integer"|"number", min?:number, max?:number}
 *   | {type:"enum", values:unknown[]}
 *   | {type:"ascending", keys:string[], min?:number, max?:number, minGap?:number}} ParamCheck
 * @typedef {{status:"uncalibrated", by:string}
 *   | {status:"calibrated", date:string, dataset:string, metric:string}} ParamProvenance
 * @typedef {{value:any, desc:string, scope:"repo"|"user", check:ParamCheck,
 *   provenance:ParamProvenance}} ParamDef
 * @typedef {{id:string, value:any, default:any, layer:"default"|"global"|"project",
 *   scope:"repo"|"user", desc:string, check:ParamCheck, provenance:ParamProvenance,
 *   ignored:{layer:"global"|"project", value:unknown, reason:string}[], warnings:string[]}} ParamState
 * @typedef {{global?: Record<string, any>, project?: Record<string, any>}} ParamLayers
 */

/** @type {Record<string, ParamDef>|null} */
let registryCache = null;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Freeze a parsed value all the way down, so no caller can change the cached registry. */
const freeze = (v) => {
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
};

/**
 * The shipped registry (source/params.json): id → definition, parsed once per process.
 * @returns {Record<string, ParamDef>}
 */
export function paramDefs() {
  if (!registryCache)
    registryCache = freeze(
      JSON.parse(readFileSync(join(BRAND.root, "source", "params.json"), "utf8")).params,
    );
  return /** @type {Record<string, ParamDef>} */ (registryCache);
}

/** @param {string} id */
function defOf(id) {
  const defs = paramDefs();
  if (!Object.hasOwn(defs, id))
    throw new Error(`unknown parameter: ${id} (known: ${Object.keys(defs).join(", ")})`);
  return defs[id];
}

/**
 * The shipped default of one parameter, without reading any config — for module-level
 * constants that name the default scale.
 * @param {string} id
 */
export function paramDefault(id) {
  return defOf(id).value;
}

/**
 * Why `value` fails `check`, or null when it passes.
 * @param {ParamCheck} check
 * @param {unknown} value
 * @returns {string|null}
 */
export function checkValue(check, value) {
  const c = /** @type {Record<string, any>} */ (check);
  const range = `[${c.min ?? "-∞"}, ${c.max ?? "∞"}]`;
  const inRange = (v) =>
    typeof v === "number" &&
    Number.isFinite(v) &&
    (c.min === undefined || v >= c.min) &&
    (c.max === undefined || v <= c.max);
  switch (c.type) {
    case "integer":
      return Number.isInteger(value) && inRange(value) ? null : `expects an integer in ${range}`;
    case "number":
      return inRange(value) ? null : `expects a number in ${range}`;
    case "enum":
      return c.values.includes(value) ? null : `expects one of ${c.values.join(", ")}`;
    case "ascending": {
      const keys = /** @type {string[]} */ (c.keys);
      const gap = c.minGap ?? 0;
      const why = `expects {${keys.join(", ")}}, each a number in ${range} and at least ${gap} above the one before`;
      if (!isObj(value)) return why;
      const v = /** @type {Record<string, unknown>} */ (value);
      if (Object.keys(v).length !== keys.length || !keys.every((k) => Object.hasOwn(v, k)))
        return why;
      for (let i = 0; i < keys.length; i++) {
        const cur = v[keys[i]];
        if (!inRange(cur)) return why;
        // 1e-9: a gap of exactly minGap passes despite float rounding (0.15 - 0.1 < 0.05).
        if (i > 0 && Number(cur) - Number(v[keys[i - 1]]) < gap - 1e-9) return why;
      }
      return null;
    }
    default:
      return `unknown check type: ${c.type}`;
  }
}

/**
 * Both config layers. Injectable for tests (`layers`), otherwise the real files — the same two
 * the routing policy reads.
 * @param {string} root
 * @param {ParamLayers} [layers]
 */
function readLayers(root, layers) {
  if (layers) return { global: layers.global ?? {}, project: layers.project ?? {} };
  return { global: readUserConfig(), project: readForgeConfig(root) };
}

/**
 * One parameter's effective value, the layer it came from, and every layered value that was
 * ignored (failed its check, or a repo value for a scope-user parameter) with the reason.
 * @param {string} id
 * @param {string} [root]
 * @param {ParamLayers} [layers]
 * @returns {ParamState}
 */
export function resolveParam(id, root = process.cwd(), layers) {
  const def = defOf(id);
  const { global, project } = readLayers(root, layers);
  let value = def.value;
  /** @type {ParamState["layer"]} */
  let layer = "default";
  /** @type {ParamState["ignored"]} */
  const ignored = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {[Record<string, any>, "global"|"project"][]} */
  const ordered = [
    [global, "global"],
    [project, "project"],
  ];
  for (const [cfg, name] of ordered) {
    const set = isObj(cfg.params) ? cfg.params : {};
    if (!Object.hasOwn(set, id)) continue;
    const v = set[id];
    const reason =
      name === "project" && def.scope === "user"
        ? "scope user — only the user-level config may set it, so a repository cannot loosen it"
        : checkValue(def.check, v);
    if (reason) {
      ignored.push({ layer: name, value: v, reason });
      warnings.push(`${id}: ${name} value ${JSON.stringify(v)} ignored — ${reason}`);
      continue;
    }
    value = v;
    layer = name;
  }
  return {
    id,
    value,
    default: def.value,
    layer,
    scope: def.scope,
    desc: def.desc,
    check: def.check,
    provenance: def.provenance,
    ignored,
    warnings,
  };
}

/**
 * The effective value of one parameter for a repository root. Throws on an unknown id.
 * @param {string} id
 * @param {string} [root]
 * @param {ParamLayers} [layers]
 */
export function getParam(id, root = process.cwd(), layers) {
  return resolveParam(id, root, layers).value;
}

/**
 * Every parameter, in registry order, resolved for one root (the config files are read once).
 * @param {string} [root]
 * @param {ParamLayers} [layers]
 * @returns {ParamState[]}
 */
export function paramsReport(root = process.cwd(), layers) {
  const read = readLayers(root, layers);
  return Object.keys(paramDefs()).map((id) => resolveParam(id, root, read));
}

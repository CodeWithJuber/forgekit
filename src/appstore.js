// appstore — pre-submission checks for the App Store and Google Play. Reads only what is
// on disk (Info.plist, PrivacyInfo.xcprivacy, AndroidManifest.xml, Gradle files, app.json,
// package.json, pubspec.yaml and app source) and reports findings against the rules in
// appstore_rules.js, each with its official source. No network, no build. A clean scan is not an
// approval. `--with` runs a checker you installed yourself (for example your own copy of a
// compliance toolkit) in the project folder and adds its result.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  ANDROID_RESTRICTED,
  ANDROID_SENSITIVE,
  APPLE_LOGIN,
  IAP_CONSUMABLE,
  IAP_RESTORABLE,
  IAP_USE,
  IOS_PERMISSIONS,
  PAYMENT_SDKS,
  PLAY_MIN_BY_DEVICE,
  PLAY_MIN_TARGET_SDK,
  REQUIRED_REASON,
  RESTORE_PATH,
  RULE,
  RULES,
  THIRD_PARTY_LOGIN,
} from "./appstore_rules.js";
import { cleanText } from "./clean_text.js";
import { toPosix } from "./posix_path.js";

export { RULES };

const SKIP_DIRS = new Set([
  "node_modules",
  "Pods",
  ".git",
  "build",
  "DerivedData",
  ".gradle",
  "dist",
  ".dart_tool",
  ".expo",
  "vendor",
  "Carthage",
  ".build",
  ".forge",
  "coverage",
  ".next",
  ".symlinks",
  "Flutter",
]);
const MAX_FILES = 20000;
const MAX_BYTES = 1024 * 1024;
const NATIVE_IOS = /\.(swift|m|mm|c|cc|cpp)$/;
const APP_SOURCE = /\.(swift|m|mm|kt|java|dart|js|jsx|ts|tsx|vue|svelte|html)$/;
// Folders of other platforms in Flutter, React Native and monorepo layouts: their native code is
// not iOS code. C and C++ count only under an ios/ folder or in a native iOS project.
const NON_IOS_DIR = /(^|[\\/])(android|macos|linux|windows|web)[\\/]/;
const IOS_DIR = /(^|[\\/])ios[\\/]/;
const TEST_PATH =
  /(^|[\\/])(tests?|__tests__|[^\\/]*Tests|[^\\/]*UITests|androidTest|test-fixtures?|e2e)([\\/]|$)/i;

/** Every file under `root`, skipping build output, dependencies and symlinks. */
function walk(root) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < MAX_FILES) {
    const dir = /** @type {string} */ (stack.pop());
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.endsWith(".xcassets")) stack.push(p);
      } else if (e.isFile()) out.push(p);
    }
  }
  return out;
}

function read(p) {
  try {
    if (statSync(p).size > MAX_BYTES) return "";
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** Comments blanked out with line numbers kept, so an API only named in a comment is not "used". */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
}

/** Info.plist keys set as build settings (Xcode's generated Info.plist): INFOPLIST_KEY_<key>. */
export function buildSettingKeys(text) {
  const out = new Map();
  for (const m of text.matchAll(/\bINFOPLIST_KEY_(\w+)\s*=\s*(?:"((?:[^"\\\n]|\\.)*)"|([^;\n]*))/g))
    if (!out.has(m[1])) out.set(m[1], (m[2] ?? m[3] ?? "").replace(/\\"/g, '"').trim());
  return out;
}

/** Keys of an XML property list with their string or boolean values (nested keys included). */
export function plistValues(xml) {
  const out = new Map();
  const re =
    /<key>([^<]+)<\/key>\s*(?:<string>([\s\S]*?)<\/string>|<string\/>|<(true|false)\/>|<(array|dict)\s*\/?>)/g;
  for (const m of xml.matchAll(re)) {
    const key = m[1].trim();
    if (out.has(key)) continue;
    if (m[3]) out.set(key, m[3] === "true");
    else if (m[4]) out.set(key, m[4]);
    else out.set(key, decodeXml(m[2] ?? ""));
  }
  return out;
}

const decodeXml = (s) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/**
 * The required-reason entries and tracking settings of a privacy manifest.
 * @returns {{types: Map<string, string[]>, tracking: boolean|null, trackingDomains: number}}
 */
export function parsePrivacyManifest(xml) {
  const types = new Map();
  // Each entry is an innermost <dict> holding the type and its reasons array.
  for (const m of xml.matchAll(/<dict>((?:(?!<dict>)[\s\S])*?)<\/dict>/g)) {
    const t = m[1].match(/<key>NSPrivacyAccessedAPIType<\/key>\s*<string>([^<]*)<\/string>/);
    if (!t) continue;
    const r = m[1].match(
      /<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/,
    );
    const reasons = r
      ? [...r[1].matchAll(/<string>([^<]*)<\/string>/g)].map((x) => x[1].trim())
      : [];
    types.set(t[1].trim(), reasons);
  }
  const tr = xml.match(/<key>NSPrivacyTracking<\/key>\s*<(true|false)\/>/);
  const domains = xml.match(/<key>NSPrivacyTrackingDomains<\/key>\s*<array>([\s\S]*?)<\/array>/);
  return {
    types,
    tracking: tr ? tr[1] === "true" : null,
    trackingDomains: domains ? [...domains[1].matchAll(/<string>[^<]+<\/string>/g)].length : 0,
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Dependency names from package.json and pubspec.yaml files (top-level dependency blocks). */
function dependencies(files, root) {
  const deps = new Set();
  for (const f of files) {
    const name = basename(f);
    if (name === "package.json" && relative(root, f).split(sep).length <= 2) {
      const j = parseJson(read(f));
      for (const k of ["dependencies", "devDependencies"])
        for (const d of Object.keys(j?.[k] ?? {})) deps.add(d);
    } else if (name === "pubspec.yaml") {
      let inDeps = false;
      for (const line of read(f).split("\n")) {
        if (/^(dependencies|dev_dependencies):\s*$/.test(line)) inDeps = true;
        else if (/^\S/.test(line)) inDeps = false;
        else if (inDeps) {
          const m = line.match(/^ {2}([a-z0-9_]+):/);
          if (m) deps.add(m[1]);
        }
      }
    }
  }
  return deps;
}

/** What kind of project this is and which store platforms it builds for. */
export function detect(root) {
  const files = walk(root);
  const rel = (f) => toPosix(relative(root, f));
  const names = files.map(rel);
  const deps = dependencies(files, root);
  const appJson = files.find((f) => /^app(\.config)?\.json$/.test(rel(f)));
  const expoConf = appJson ? parseJson(read(appJson)) : null;
  const expo = expoConf?.expo ? expoConf.expo : deps.has("expo") ? {} : null;
  const kinds = [];
  if (expo) kinds.push("expo");
  if (deps.has("react-native") && !expo) kinds.push("react-native");
  if (names.some((n) => n === "pubspec.yaml")) kinds.push("flutter");
  if (names.some((n) => /^capacitor\.config\.(json|ts|js)$/.test(n))) kinds.push("capacitor");
  const plists = files.filter((f) => basename(f) === "Info.plist" && !TEST_PATH.test(rel(f)));
  const xcode = names.some((n) => n.includes(".xcodeproj"));
  const manifests = files.filter((f) => basename(f) === "AndroidManifest.xml");
  const gradle = files.filter((f) => /^build\.gradle(\.kts)?$/.test(basename(f)));
  if (!kinds.length && (xcode || plists.length)) kinds.push("native-ios");
  if (!kinds.length && manifests.length) kinds.push("native-android");
  const ios = Boolean(expo) || xcode || plists.length > 0;
  const android =
    Boolean(expo) ||
    manifests.length > 0 ||
    gradle.some((g) => /com\.android\.application/.test(read(g)));
  return { files, deps, expo, kinds, plists, manifests, gradle, ios, android };
}

/** @typedef {{rule: string, level: string, platform: string, message: string, file?: string, line?: number, fix: string, source: string}} Finding */

/**
 * @param {string} id
 * @param {string} message
 * @param {{file?: string, line?: number}} [where]
 * @returns {Finding}
 */
function finding(id, message, where = {}) {
  const r = RULE[id];
  return {
    rule: id,
    level: r.level,
    platform: r.platform,
    message,
    ...where,
    fix: r.fix,
    source: r.source,
  };
}

/** First match of `re` across `files`: {file, line} or null. Code is matched without comments. */
function firstHit(files, re, root, code = false) {
  for (const f of files) {
    const text = code ? stripComments(read(f)) : read(f);
    const m = re.exec(text);
    if (m) return { file: toPosix(relative(root, f)), line: lineOf(text, m.index) };
  }
  return null;
}

function iosFindings(ctx, root) {
  const out = [];
  const { files, deps, expo, plists } = ctx;
  const rel = (f) => toPosix(relative(root, f));
  const appFiles = files.filter((f) => !TEST_PATH.test(rel(f)));
  const nativeIos = ctx.kinds.includes("native-ios");
  const native = appFiles.filter(
    (f) =>
      NATIVE_IOS.test(f) &&
      !NON_IOS_DIR.test(rel(f)) &&
      (/\.(swift|m|mm)$/.test(f) || nativeIos || IOS_DIR.test(rel(f))),
  );
  const hit = (re) => firstHit(native, re, root, true);
  const source = appFiles.filter((f) => APP_SOURCE.test(f));

  // Purpose strings: from every app Info.plist, plus Expo's ios.infoPlist.
  const keys = new Map();
  for (const p of plists)
    for (const [k, v] of plistValues(read(p))) if (!keys.has(k)) keys.set(k, { v, file: rel(p) });
  // Xcode 13+ projects keep them as INFOPLIST_KEY_* build settings instead of an Info.plist.
  const settings = appFiles.filter(
    (f) => basename(f) === "project.pbxproj" || f.endsWith(".xcconfig"),
  );
  for (const f of settings)
    for (const [k, v] of buildSettingKeys(read(f)))
      if (!keys.has(k)) keys.set(k, { v, file: rel(f) });
  for (const [k, v] of Object.entries(expo?.ios?.infoPlist ?? {}))
    if (!keys.has(k)) keys.set(k, { v: typeof v === "string" ? v : true, file: "app.json" });
  // Packages only count where a native iOS project is checked in: without one, Expo config
  // plugins write their own default strings at prebuild.
  const nativeProject = plists.length > 0 || settings.length > 0;
  for (const perm of IOS_PERMISSIONS) {
    if (perm.keys.some((k) => keys.has(k))) continue;
    const need = `no ${perm.keys.join(" or ")}`;
    const sure = hit(perm.code);
    if (sure) {
      out.push(
        finding(
          "ios.purpose-string",
          `${perm.what}: used in ${sure.file}:${sure.line}, but ${need}`,
          sure,
        ),
      );
      continue;
    }
    const maybe = perm.maybe ? hit(perm.maybe) : null;
    const dep = nativeProject ? perm.deps.find((d) => deps.has(d)) : undefined;
    if (maybe || dep)
      out.push(
        finding(
          "ios.purpose-string-likely",
          `${perm.what}: ${maybe ? `${maybe.file}:${maybe.line} may ask for it` : `the ${dep} package may ask for it`}, and there is ${need}`,
          maybe ?? {},
        ),
      );
  }
  for (const [k, { v, file }] of keys) {
    if (!/UsageDescription$/.test(k) || typeof v !== "string") continue;
    const s = v.trim();
    if (!s) out.push(finding("ios.purpose-string-empty", `${k} is empty`, { file }));
    else if (s.length < 12 || /\b(todo|tbd|lorem|placeholder|fixme)\b/i.test(s))
      out.push(finding("ios.purpose-string-vague", `${k} is "${s.slice(0, 60)}"`, { file }));
  }

  // Privacy manifest and required-reason APIs (native code only: SDKs ship their own manifests).
  const manifestFiles = appFiles.filter((f) => basename(f) === "PrivacyInfo.xcprivacy");
  const declared = new Map();
  let tracking = null;
  let trackingDomains = 0;
  for (const m of manifestFiles) {
    const pm = parsePrivacyManifest(read(m));
    for (const [t, r] of pm.types) declared.set(t, { reasons: r, file: rel(m) });
    if (pm.tracking !== null) tracking = pm.tracking;
    trackingDomains += pm.trackingDomains;
  }
  for (const e of expo?.ios?.privacyManifests?.NSPrivacyAccessedAPITypes ?? [])
    if (typeof e?.NSPrivacyAccessedAPIType === "string")
      declared.set(e.NSPrivacyAccessedAPIType, {
        reasons: Array.isArray(e.NSPrivacyAccessedAPITypeReasons)
          ? e.NSPrivacyAccessedAPITypeReasons
          : [],
        file: "app.json",
      });
  if (typeof expo?.ios?.privacyManifests?.NSPrivacyTracking === "boolean")
    tracking = expo.ios.privacyManifests.NSPrivacyTracking;
  const used = REQUIRED_REASON.map((c) => ({ c, hit: hit(c.code) })).filter((u) => u.hit);
  const hasManifest = manifestFiles.length > 0 || Boolean(expo?.ios?.privacyManifests);
  if (used.length && !hasManifest)
    out.push(
      finding(
        "ios.privacy-manifest",
        `required-reason APIs are used (${used.map((u) => u.c.name).join(", ")}) and there is no privacy manifest`,
        used[0].hit ?? {},
      ),
    );
  for (const { c, hit } of used)
    if (hasManifest && !declared.has(c.category))
      out.push(
        finding(
          "ios.required-reason",
          `${c.name} API used (${c.category} not declared)`,
          hit ?? {},
        ),
      );
  for (const c of REQUIRED_REASON) {
    const d = declared.get(c.category);
    if (!d) continue;
    const bad = d.reasons.filter((r) => !c.reasons.includes(r));
    if (!d.reasons.length || bad.length)
      out.push(
        finding(
          "ios.required-reason-code",
          d.reasons.length
            ? `${c.category}: ${bad.join(", ")} is not an approved reason (use ${c.reasons.join(", ")})`
            : `${c.category} has no reason`,
          { file: d.file },
        ),
      );
  }

  // Tracking: asking for permission, reading the advertising identifier, and the manifest.
  const att =
    hit(/\bATTrackingManager\b/) ??
    ([
      "expo-tracking-transparency",
      "react-native-tracking-transparency",
      "app_tracking_transparency",
    ].some((d) => deps.has(d))
      ? {}
      : null);
  const idfa = hit(/\badvertisingIdentifier\b/);
  if (idfa && !att)
    out.push(
      finding(
        "ios.tracking",
        "the advertising identifier is read without an App Tracking Transparency request",
        idfa,
      ),
    );
  if (att && hasManifest && tracking !== true)
    out.push(
      finding(
        "ios.tracking",
        "the app asks to track, but the privacy manifest does not set NSPrivacyTracking",
        att,
      ),
    );
  if (tracking === true && trackingDomains === 0 && manifestFiles.length)
    out.push(
      finding("ios.tracking", "NSPrivacyTracking is true but NSPrivacyTrackingDomains is empty"),
    );

  // Accounts, logins, payments, placeholders, privacy policy, ATS.
  const signup = firstHit(
    source,
    /\b(?:sign[ _-]?up|createUserWithEmailAndPassword|createUser|registerUser|register[ _-]?account|create[ _-]?(?:an[ _-])?account)\b/i,
    root,
  );
  if (
    signup &&
    !firstHit(
      source,
      /delete[ _-]?(?:my[ _-]?|your[ _-]?)?account|deleteAccount|deleteUser|account[ _-]?deletion|remove[ _-]?account/i,
      root,
    )
  )
    out.push(
      finding(
        "ios.account-deletion",
        `account creation at ${signup.file}:${signup.line}, no deletion found`,
        signup,
      ),
    );
  const thirdParty = hit(THIRD_PARTY_LOGIN.code) ?? THIRD_PARTY_LOGIN.deps.find((d) => deps.has(d));
  const apple =
    firstHit(
      appFiles.filter((f) => NATIVE_IOS.test(f) || /\.entitlements$/.test(f)),
      APPLE_LOGIN.code,
      root,
    ) ??
    APPLE_LOGIN.deps.find((d) => deps.has(d)) ??
    (expo?.ios?.usesAppleSignIn ? "usesAppleSignIn" : null);
  if (thirdParty && !apple)
    out.push(
      finding(
        "ios.login-services",
        `third-party login (${typeof thirdParty === "string" ? thirdParty : `${thirdParty.file}:${thirdParty.line}`}) and no equivalent login option found`,
        typeof thirdParty === "string" ? {} : thirdParty,
      ),
    );
  const pay = hit(PAYMENT_SDKS.code) ?? PAYMENT_SDKS.deps.find((d) => deps.has(d));
  if (pay)
    out.push(
      finding(
        "ios.external-purchase",
        `payment SDK: ${typeof pay === "string" ? pay : `${pay.file}:${pay.line}`}`,
        typeof pay === "string" ? {} : pay,
      ),
    );
  // Restorable In-App Purchases need a restore path (3.1.1). Android folders are not iOS code.
  const iosSource = source.filter((f) => !NON_IOS_DIR.test(rel(f)));
  const anyCode = (re) => firstHit(iosSource, re, root, true);
  const iapDep = IAP_USE.deps.find((d) => deps.has(d));
  const iap = /** @type {{file: string, line: number} | null} */ (
    hit(IAP_USE.native) ??
      firstHit(
        iosSource.filter((f) => /\.(js|jsx|ts|tsx|dart|vue|svelte|html)$/.test(f)),
        IAP_USE.cross,
        root,
        true,
      ) ??
      null
  );
  if ((iap || iapDep) && !anyCode(RESTORE_PATH)) {
    const consumablesOnly =
      anyCode(IAP_CONSUMABLE) &&
      !anyCode(IAP_RESTORABLE) &&
      !IAP_USE.deps.some((d) => deps.has(d) && IAP_RESTORABLE.test(d));
    if (!consumablesOnly) {
      const at = iap ? `${iap.file}:${iap.line}` : `the ${iapDep} package`;
      const sure = anyCode(IAP_RESTORABLE);
      out.push(
        finding(
          "ios.restore-purchases",
          sure
            ? `In-App Purchase at ${at} sells non-consumable or subscription products (${sure.file}:${sure.line}) and no restore call was found`
            : `In-App Purchase at ${at} and no restore call was found; confirm whether any product is restorable (non-consumable or subscription)`,
          iap ?? {},
        ),
      );
    }
  }
  const strings = appFiles.filter(
    (f) => APP_SOURCE.test(f) || /\.(strings|xcstrings|json|xml|plist)$/.test(f),
  );
  const lorem = firstHit(strings, /lorem ipsum/i, root);
  if (lorem)
    out.push(finding("ios.placeholder", `"lorem ipsum" in ${lorem.file}:${lorem.line}`, lorem));
  if (source.length && !firstHit(source, /privacy[ _-]?policy|\/privacy\b/i, root))
    out.push(finding("ios.privacy-policy", "no link to a privacy policy in the app's source"));
  for (const [k, { v, file }] of keys)
    if (k === "NSAllowsArbitraryLoads" && v === true)
      out.push(finding("ios.ats", "NSAllowsArbitraryLoads is true", { file }));
  return out;
}

const APP_MODULE = /com\.android\.application|plugins\.android\.application/;
const LIB_MODULE = /com\.android\.library|plugins\.android\.library/;
// Names in a targetSdk expression that are not the variable itself.
const NOT_A_NAME = new Set([
  "rootProject",
  "project",
  "ext",
  "extra",
  "libs",
  "versions",
  "findProperty",
  "property",
  "get",
  "toInt",
  "toInteger",
  "Integer",
  "parseInt",
  "as",
  "Int",
]);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The targetSdk of the app module: a literal, or a variable followed to where it is assigned
 * (the root Gradle file, gradle.properties, the version catalog). Library modules never count.
 * @returns {{value: number|"unknown", file?: string, line?: number}|null}
 */
function targetSdk(ctx, root) {
  const { gradle, files, expo } = ctx;
  for (const p of expo ? (expo.plugins ?? []) : []) {
    if (Array.isArray(p) && p[0] === "expo-build-properties") {
      const v = Number(p[1]?.android?.targetSdkVersion);
      if (Number.isFinite(v)) return { value: v, file: "app.json" };
    }
  }
  const code = (f) => stripComments(read(f));
  const app = gradle.filter((g) => APP_MODULE.test(code(g)));
  const at = (f, text, m, value) => ({
    value,
    file: toPosix(relative(root, f)),
    line: lineOf(text, m.index),
  });
  for (const g of app) {
    const text = code(g);
    const m = /\btargetSdk(?:Version)?\b\s*(?:=\s*)?([^\n]+)/.exec(text);
    if (!m) continue;
    const expr = m[1].trim();
    const num = /^\(?\s*(\d+)\b/.exec(expr);
    if (num) return at(g, text, m, Number(num[1]));
    if (/\bflutter\./.test(expr)) return { value: "unknown" };
    const name = (expr.match(/[A-Za-z_][\w-]*/g) ?? []).filter((n) => !NOT_A_NAME.has(n)).pop();
    if (!name) continue;
    const n = escapeRe(name);
    const places = [
      ...gradle
        .filter((f) => !app.includes(f) && !LIB_MODULE.test(code(f)))
        .map((f) => [f, new RegExp(`\\b${n}\\s*=\\s*(\\d+)`)]),
      ...files
        .filter((f) => basename(f) === "gradle.properties")
        .map((f) => [f, new RegExp(`(?:^|\\.)${n}\\s*=\\s*(\\d+)`, "m")]),
      ...files
        .filter((f) => basename(f) === "libs.versions.toml")
        .map((f) => [f, new RegExp(`^\\s*${n}\\s*=\\s*"?(\\d+)`, "m")]),
    ];
    for (const [f, re] of places) {
      const t = f.endsWith(".properties") || f.endsWith(".toml") ? read(f) : code(f);
      const v = re.exec(t);
      if (v) return at(f, t, v, Number(v[1]));
    }
  }
  return app.length || expo ? { value: "unknown" } : null;
}

function androidFindings(ctx, root) {
  const out = [];
  const rel = (f) => toPosix(relative(root, f));
  const sdk = targetSdk(ctx, root);
  // Wear OS, Automotive and TV apps have lower minimums; the manifest's uses-feature says which.
  const features = ctx.manifests.map((m) => read(m)).join("\n");
  const device = PLAY_MIN_BY_DEVICE.find((d) => features.includes(`"${d.feature}"`));
  const min = device?.min ?? PLAY_MIN_TARGET_SDK;
  if (sdk && typeof sdk.value === "number" && sdk.value < min)
    out.push(
      finding(
        "android.target-sdk",
        `targetSdk ${sdk.value}; Google Play needs ${min} for new ${device ? `${device.name} ` : ""}apps and updates`,
        {
          file: sdk.file,
          line: sdk.line,
        },
      ),
    );
  // Permissions from every main manifest and Expo's android.permissions.
  const perms = new Map();
  const mains = ctx.manifests.filter(
    (m) => !/[\\/]src[\\/](debug|androidTest|test)[\\/]/.test(rel(m)),
  );
  for (const m of mains) {
    const text = read(m);
    for (const x of text.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*android:name="([^"]+)"/g))
      if (!perms.has(x[1])) perms.set(x[1], { file: rel(m), line: lineOf(text, x.index ?? 0) });
    const dbg = /android:debuggable\s*=\s*"true"/.exec(text);
    if (dbg)
      out.push(
        finding("android.debuggable", 'android:debuggable="true"', {
          file: rel(m),
          line: lineOf(text, dbg.index),
        }),
      );
    const ct = /android:usesCleartextTraffic\s*=\s*"true"/.exec(text);
    if (ct)
      out.push(
        finding("android.cleartext", 'android:usesCleartextTraffic="true"', {
          file: rel(m),
          line: lineOf(text, ct.index),
        }),
      );
  }
  for (const f of ctx.files.filter((x) => /[\\/]res[\\/]xml[\\/][^\\/]+\.xml$/.test(x))) {
    const text = read(f);
    const m = /<base-config\b[^>]*cleartextTrafficPermitted\s*=\s*"true"/.exec(text);
    if (m)
      out.push(
        finding("android.cleartext", "the base network security config permits cleartext", {
          file: rel(f),
          line: lineOf(text, m.index),
        }),
      );
  }
  const blocked = new Set((ctx.expo?.android?.blockedPermissions ?? []).map(String));
  for (const p of ctx.expo?.android?.permissions ?? []) {
    const full = String(p).includes(".") ? String(p) : `android.permission.${p}`;
    if (!blocked.has(full) && !perms.has(full)) perms.set(full, { file: "app.json" });
  }
  for (const [rule, list] of Object.entries(ANDROID_RESTRICTED)) {
    const hit = list.filter((p) => perms.has(p));
    if (hit.length)
      out.push(
        finding(
          rule,
          hit.map((p) => p.replace("android.permission.", "")).join(", "),
          perms.get(hit[0]),
        ),
      );
  }
  const sensitive = ANDROID_SENSITIVE.filter((p) => perms.has(p));
  if (sensitive.length)
    out.push(
      finding(
        "android.data-safety",
        sensitive.map((p) => p.replace("android.permission.", "")).join(", "),
      ),
    );
  return out;
}

/**
 * Run a checker the user installed (for example their own compliance toolkit) in the project
 * folder. Its output is cleaned and capped; a non-zero exit is reported as its own finding.
 */
export function runExternal(command, root, { timeoutMs = 300000 } = {}) {
  // The platform shell (cmd.exe on Windows, /bin/sh elsewhere) runs the command as typed.
  const r = spawnSync(command, {
    shell: true,
    cwd: root,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  const clean = (s) => cleanText(stripVTControlCharacters(String(s ?? "")), 8000);
  return {
    command,
    exit: r.error ? null : r.status,
    error: r.error ? String(r.error.message) : null,
    output: clean(`${r.stdout ?? ""}${r.stderr ?? ""}`).trim(),
  };
}

/**
 * Scan a project folder.
 * @param {string} root
 * @param {{platform?: "ios"|"android"|"all", with?: string}} [o]
 */
export function scan(root, o = {}) {
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`not a folder: ${root}`);
  const platform = o.platform ?? "all";
  const ctx = detect(root);
  const findings = [];
  if (ctx.ios && platform !== "android") findings.push(...iosFindings(ctx, root));
  if (ctx.android && platform !== "ios") findings.push(...androidFindings(ctx, root));
  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level] || a.rule.localeCompare(b.rule));
  const external = o.with ? runExternal(o.with, root) : null;
  const count = (l) => findings.filter((f) => f.level === l).length;
  return {
    root,
    kinds: ctx.kinds,
    platforms: { ios: ctx.ios, android: ctx.android },
    files: ctx.files.length,
    truncated: ctx.files.length >= MAX_FILES,
    findings,
    summary: { error: count("error"), warn: count("warn"), info: count("info") },
    external,
    ok: count("error") === 0 && (!external || external.exit === 0),
  };
}

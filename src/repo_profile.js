// forge repo profile — what a "source file", "test file", "cosmetic file" and "high-risk
// file" look like in THIS repository. `forge test-select` and `forge develop` classify a
// change from these patterns, so they must come from the repo being changed, not from a
// layout assumed in advance. Derived from `detectStack` (languages, manifests) plus the
// optional `testSelect` block of the repo config; a stack that is not detected gets
// DEFAULT_PROFILE, whose direction is fail-safe (manifests, lockfiles and CI are high risk,
// every other non-doc file is source).
import { BRAND } from "./brand.js";
import { readForgeConfig } from "./repo_config.js";
import { detectStack } from "./stack.js";

/**
 * @typedef {{src: RegExp[], test: RegExp[], cosmetic: RegExp[], highRisk: RegExp[]}} RepoProfile
 */

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A file name at the repo root or inside any package folder (monorepo members). */
const named = (name) => new RegExp(`(^|/)${escapeRegex(name)}$`);

// Docs and assets: changing them cannot change behaviour.
const COSMETIC = [
  /\.md$/,
  /\.mdx$/,
  /\.txt$/,
  /\.rst$/,
  /^docs\//,
  /\.png$/,
  /\.jpe?g$/,
  /\.gif$/,
  /\.svg$/,
  /\.ico$/,
  /CITATION\.cff$/,
  /LICENSE$/,
];

// Changes that always call for the full suite, in any stack.
const CI = [
  /^\.github\/workflows\//,
  /^\.circleci\//,
  /^\.buildkite\//,
  /^\.gitlab-ci\.ya?ml$/,
  /^Jenkinsfile$/,
  /^azure-pipelines\.ya?ml$/,
];
const COMMON_MANIFESTS = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "Pipfile",
  "Pipfile.lock",
  "poetry.lock",
  "uv.lock",
  "go.mod",
  "go.sum",
  "Cargo.toml",
  "Cargo.lock",
  "Gemfile",
  "Gemfile.lock",
  "composer.json",
  "composer.lock",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "settings.gradle",
  "settings.gradle.kts",
].map(named);
const COMMON_HIGH_RISK = [...CI, ...COMMON_MANIFESTS, /(^|\/)requirements[^/]*\.txt$/];

// Generic test-file naming, used when no language is recognised.
const GENERIC_TEST = [/(^|\/)(test|tests|__tests__)\/.+/, /\.(test|spec)\.[^/]+$/, /_test\.[^/]+$/];

/** @type {RepoProfile} */
export const DEFAULT_PROFILE = Object.freeze({
  src: [/./],
  test: GENERIC_TEST,
  cosmetic: COSMETIC,
  highRisk: COMMON_HIGH_RISK,
});

// Per language: source extension, test naming, and the files that configure how tests run.
// Pure data — covering another language is adding a row. Keys are `detectStack` labels.
const JS = {
  src: [/\.(?:[cm]?[jt]sx?)$/],
  test: [/\.(?:test|spec)\.[cm]?[jt]sx?$/, /(^|\/)__tests__\/.+\.[cm]?[jt]sx?$/],
  highRisk: [
    /(^|\/)tsconfig[^/]*\.json$/,
    /(^|\/)biome\.jsonc?$/,
    /(^|\/)\.eslintrc[^/]*$/,
    /(^|\/)(?:eslint|vitest|jest|vite|webpack|rollup|babel)\.config\.[cm]?[jt]s$/,
    /(^|\/)test\/_?setup\.[cm]?[jt]s$/,
    /(^|\/)tests\/_?setup\.[cm]?[jt]s$/,
    /(^|\/)jest\.setup\.[cm]?[jt]s$/,
  ],
};
const LANGUAGES = {
  "JavaScript/TypeScript": JS,
  TypeScript: JS,
  Python: {
    src: [/\.py$/],
    test: [/(^|\/)test_[^/]*\.py$/, /_test\.py$/],
    highRisk: [/(^|\/)conftest\.py$/, /(^|\/)(?:pytest|tox)\.ini$/, /(^|\/)noxfile\.py$/],
  },
  Go: { src: [/\.go$/], test: [/_test\.go$/], highRisk: [] },
  Rust: { src: [/\.rs$/], test: [/(^|\/)tests\/.+\.rs$/], highRisk: [/(^|\/)build\.rs$/] },
};

/**
 * Patterns from the optional `testSelect` block of the repo config: arrays of regex
 * strings under `src`, `test`, `cosmetic` and `highRisk`, added to the derived ones. A bad
 * pattern is reported and skipped; a broken config never blocks a selection.
 * @param {string} root
 * @returns {Partial<RepoProfile>}
 */
function configPatterns(root) {
  const block = readForgeConfig(root).testSelect;
  /** @type {Partial<RepoProfile>} */
  const out = {};
  if (!block || typeof block !== "object") return out;
  for (const key of /** @type {const} */ (["src", "test", "cosmetic", "highRisk"])) {
    const list = Array.isArray(block[key]) ? block[key] : [];
    out[key] = [];
    for (const source of list) {
      try {
        out[key].push(new RegExp(source));
      } catch {
        console.error(
          `${BRAND.cli}: ignoring invalid testSelect.${key} pattern ${JSON.stringify(source)}`,
        );
      }
    }
  }
  return out;
}

/**
 * The classification profile for the repository at `root`.
 * @param {string} [root]
 * @returns {RepoProfile}
 */
export function profileOf(root = process.cwd()) {
  const stack = detectStack(root);
  const known = stack.languages.map((l) => LANGUAGES[l]).filter(Boolean);
  const extra = configPatterns(root);
  const manifests = stack.evidence.map(named);
  const pick = (key) => known.flatMap((l) => l[key]);
  return {
    // Unrecognised stack: everything that is not docs or a test is source (fail-safe).
    src: [...(known.length ? pick("src") : DEFAULT_PROFILE.src), ...(extra.src ?? [])],
    test: [...(known.length ? pick("test") : GENERIC_TEST), ...(extra.test ?? [])],
    cosmetic: [...COSMETIC, ...(extra.cosmetic ?? [])],
    highRisk: [...COMMON_HIGH_RISK, ...manifests, ...pick("highRisk"), ...(extra.highRisk ?? [])],
  };
}

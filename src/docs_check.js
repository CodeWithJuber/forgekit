// forge docs — docs↔code drift reconcilers. Every check compares a DOCUMENT CLAIM
// against the SOURCE OF TRUTH that already exists in code (the commands.js table, the
// cortex_mcp TOOLS registry, actual process.env reads, package.json + git history), so
// a feature can no longer ship without its docs and the gap silently accumulate — the
// exact failure that let a whole command family go undocumented. Self-check: it runs
// against the forge package root (BRAND.root), not the host repo.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize } from "node:path";
import { BRAND } from "./brand.js";
import { FRAGMENT_DIR, fragmentErrors, readFragments } from "./changelog_fragments.js";
import { COMMANDS, HIDDEN_COMMANDS } from "./commands.js";
import { MOVED } from "./commands_moved.js";
import { renderDocs } from "./docs_render.js";
import { TOOLS } from "./mcp_tools.js";
import { allPricePairs } from "./model_tiers.js";
import { KNOWN_TOOLS } from "./repo_config.js";
import { git } from "./util.js";

/** The user-facing prose docs every claim is reconciled against. */
// The prose docs every reconciler reads. docs/OVERVIEW.md and docs/EVIDENCE.md hold what the
// README carried before it was cut to a short first read, so their env vars, MCP tools, prices
// and benchmark figures stay checked.
const DOC_FILES = [
  "README.md",
  "docs/OVERVIEW.md",
  "docs/EVIDENCE.md",
  "docs/GUIDE.md",
  "ARCHITECTURE.md",
  "ROADMAP.md",
];

// Env vars read in src that are NOT user-facing contract: child-process plumbing and
// values injected by host tools rather than set by users.
const INTERNAL_ENV = new Set([
  "_FORGE_LLM_KEY",
  "_FORGE_JEV_KEY",
  "FORGE_EMBED_KEY",
  // Test-only override of the settings.json path `forge init` targets — plumbing for
  // exercising merge/remove/exit-code behavior without touching the real ~/.claude.
  "FORGE_SETTINGS_PATH",
  // Read by the test harness (test/_setup.js), not src: FORGE_NET_TESTS=1 opts the suite into
  // the few tests that reach a real network host. Contributors set it; CONTRIBUTING.md says how.
  "FORGE_NET_TESTS",
  "CLAUDE_PLUGIN_ROOT",
  // Standard XDG base-dir var forge honors for its state home — not forge's own surface.
  "XDG_STATE_HOME",
]);

// Prefixes that mark an env var as OURS to document. A doc may freely mention other
// tools' vars (GITHUB_TOKEN, PATH) — those aren't claims about forge's own surface.
const ENV_PREFIX_RE =
  /\b((?:FORGE|ANTHROPIC|LITELLM|OPENROUTER|ENABLE_CORTEX|TYPESAFE)_[A-Z0-9_]+)\b/g;

function readDoc(root, rel) {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
}

// Exported so docs_impact.js reuses the SAME src-file inventory (recursive, .js only)
// the env-var extractor scans — one definition of "what counts as a source file".
export function srcFiles(root) {
  const dir = join(root, "src");
  if (!existsSync(dir)) return [];
  // recursive: src/emit/*.js reads are part of the same env contract.
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".js"))
    .map((f) => join(dir, f));
}

/** Every env var name the package actually reads: process.env.X in src/*.js, $X / ${X...} in
 *  the shell guards, and (process.)env.X in the Node guards/launcher — one env contract. */
export function envVarsRead(root = BRAND.root) {
  const vars = new Set();
  for (const file of srcFiles(root)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/process\.env\.([A-Z_][A-Z0-9_]*)/g)) vars.add(m[1]);
    for (const m of text.matchAll(/process\.env\[["']([A-Z_][A-Z0-9_]*)["']\]/g)) vars.add(m[1]);
    // An injected environment (`env = process.env` parameters, as in model_catalog.js and
    // advisor.js) is the same contract — the same prefix rule as the guards below, so a
    // function's own `env.PATH` never counts as forge surface. `env?.X` is the same read.
    for (const m of text.matchAll(
      /\benv\??\.((?:FORGE|ANTHROPIC|LITELLM|OPENROUTER|ENABLE_CORTEX|TYPESAFE|CLAUDE)_[A-Z0-9_]*)/g,
    ))
      vars.add(m[1]);
  }
  const guards = join(root, "global", "guards");
  if (existsSync(guards)) {
    for (const f of readdirSync(guards).filter((f) => f.endsWith(".sh"))) {
      const text = readFileSync(join(guards, f), "utf8");
      // Only forge-contract prefixes: a guard's own ALL-CAPS locals ($INPUT, $DIR)
      // are shell internals, not env surface the docs owe anyone.
      for (const m of text.matchAll(
        /\$\{?((?:FORGE|ANTHROPIC|LITELLM|OPENROUTER|ENABLE_CORTEX|CLAUDE)_[A-Z0-9_]*)/g,
      ))
        vars.add(m[1]);
    }
    // The Node guards and the hook launcher (`*.mjs`) are the same contract: `process.env.X`, or
    // an injected `env.X` (run.mjs takes env as a parameter so its Windows logic is testable).
    for (const f of readdirSync(guards).filter((f) => f.endsWith(".mjs"))) {
      const text = readFileSync(join(guards, f), "utf8");
      for (const m of text.matchAll(
        /\b(?:process\.)?env\??\.((?:FORGE|ANTHROPIC|LITELLM|OPENROUTER|ENABLE_CORTEX|CLAUDE)_[A-Z0-9_]*)/g,
      ))
        vars.add(m[1]);
    }
  }
  return vars;
}

/** Generated doc surfaces vs the registries: a stale machine-owned block is not a
 *  judgement call — `forge docs render` IS the fix, so the error says exactly that.
 *  Registry-derived blocks (tables, counts) are errors; tree-derived output (repo map,
 *  mermaid theme) is a warning so moving a file never fails an unrelated PR. */
function checkRendered(root, issues) {
  let r;
  try {
    r = renderDocs(root, { write: false });
  } catch {
    return; // never let the renderer take the whole check down
  }
  for (const f of r.files) {
    if (!f.changed) continue;
    issues.push({
      check: "render",
      severity: f.strict ? "error" : "warn",
      detail: `${f.file}: generated ${f.why.join(" + ")} out of date — run \`${BRAND.cli} docs render\``,
    });
  }
}

/** The tool count a description claims ("one config for 12 tools") vs reality.
 *  Exported pure so the drift regression test doesn't need a mutated brand.json. */
export function descriptionToolCountDrift(description, toolCount) {
  const m = /(\d+)\s+tools?\b/.exec(String(description ?? ""));
  if (!m) return "names no tool count";
  return Number(m[1]) === toolCount ? null : `says "${m[1]} tools" but there are ${toolCount}`;
}

/** Description field vs reality (item 48): the GitHub description once said "10 tools"
 *  after Kimi made it 12 — count drift nobody noticed. brand.json `description` is the
 *  canonical copy; this pins the tool count it names to KNOWN_TOOLS and requires the
 *  package.json description to exist (the GitHub field itself is synced by hand/API). */
function checkDescription(root, issues) {
  const desc = BRAND.description;
  if (!desc || typeof desc !== "string" || !desc.trim()) {
    issues.push({
      check: "description",
      severity: "error",
      detail: "brand.json has no `description` — the canonical repo description is missing",
    });
    return;
  }
  const drift = descriptionToolCountDrift(desc, KNOWN_TOOLS.length);
  if (drift) {
    issues.push({
      check: "description",
      severity: "error",
      detail: `brand.json \`description\` ${drift} — update the count (and the GitHub description field to match)`,
    });
  }
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    pkg = null;
  }
  if (!pkg?.description?.trim()) {
    issues.push({
      check: "description",
      severity: "warn",
      detail: "package.json has no description",
    });
  }
}

/** Commands table vs README/GUIDE: every command documented, nothing phantom. */
function checkCommands(docs, issues, moved = MOVED) {
  for (const target of ["README.md", "docs/GUIDE.md"]) {
    const text = docs[target];
    if (!text) continue;
    for (const name of Object.keys(COMMANDS)) {
      // BRAND.cli, not a literal: after a rebrand the docs say `<newcli> <cmd>` and
      // this check must follow them or every command reports as undocumented.
      if (!new RegExp(`\\b${BRAND.cli} ${name}\\b`).test(text)) {
        issues.push({
          check: "commands",
          severity: "error",
          detail: `\`${BRAND.cli} ${name}\` is implemented but ${target} never mentions it`,
        });
      }
    }
  }
  for (const [file, text] of Object.entries(docs)) {
    for (const m of text.matchAll(new RegExp(`\`${BRAND.cli} ([a-z][a-z-]*)\\b`, "g"))) {
      const name = m[1];
      // A command deleted from forgekit stays nameable: its pointer and changelog mention it.
      const removed = Object.hasOwn(moved, name) && moved[name].removed;
      if (!(name in COMMANDS) && !HIDDEN_COMMANDS.includes(name) && !removed) {
        issues.push({
          check: "commands",
          severity: "error",
          detail: `${file} documents \`${BRAND.cli} ${name}\` but no such command exists`,
        });
      }
    }
  }
}

/** Env vars: everything src reads is documented; everything docs name is real. */
function checkEnvVars(root, docs, issues) {
  const read = envVarsRead(root);
  const prose = Object.values(docs).join("\n");
  for (const v of read) {
    if (INTERNAL_ENV.has(v)) continue;
    if (!prose.includes(v)) {
      issues.push({
        check: "env-vars",
        severity: "error",
        detail: `src reads ${v} but no prose doc (${DOC_FILES.join(", ")}) documents it`,
      });
    }
  }
  const documented = new Set();
  for (const [file, text] of Object.entries(docs)) {
    for (const m of text.matchAll(ENV_PREFIX_RE)) {
      if (!documented.has(`${file}:${m[1]}`) && !read.has(m[1]) && !INTERNAL_ENV.has(m[1])) {
        documented.add(`${file}:${m[1]}`);
        issues.push({
          check: "env-vars",
          severity: "error",
          detail: `${file} documents ${m[1]} but nothing in src reads it (phantom var)`,
        });
      }
    }
  }
}

/** MCP tools: documented counts match the registry; every tool name appears somewhere. */
function checkMcpTools(docs, issues) {
  const actual = TOOLS.length;
  for (const [file, text] of Object.entries(docs)) {
    for (const m of text.matchAll(/(\d+)\s+MCP tools\b/gi)) {
      if (Number(m[1]) !== actual) {
        issues.push({
          check: "mcp-tools",
          severity: "error",
          detail: `${file} claims ${m[1]} MCP tools; the registry serves ${actual}`,
        });
      }
    }
  }
  const prose = Object.values(docs).join("\n");
  for (const t of TOOLS) {
    if (!prose.includes(t.name)) {
      issues.push({
        check: "mcp-tools",
        severity: "error",
        detail: `MCP tool ${t.name} is served but never documented`,
      });
    }
  }
}

/** Every tracked Markdown file, so diagram checks cover the WHOLE doc set — not just the
 *  four prose docs. Falls back to a recursive walk when git is unavailable (tmp fixtures). */
function markdownFiles(root) {
  const tracked = git(root, ["ls-files", "*.md", "*.mdx"]);
  if (tracked) return tracked.split("\n").filter(Boolean);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true })
    .map(String)
    .filter(
      (f) =>
        (f.endsWith(".md") || f.endsWith(".mdx")) &&
        !f.includes("node_modules") &&
        !f.startsWith(".git/"),
    );
}

// The branded Mermaid theme every diagram shares (see README's `%%{init …}%%`). Without it
// GitHub renders Mermaid's default lavender, clashing with the ember/near-black identity.
const MERMAID_BLOCK_RE = /```mermaid\n([\s\S]*?)```/g;

/**
 * Diagram hygiene across ALL tracked Markdown: every ```mermaid block must (a) carry the
 * branded `%%{init` theme directive, and (b) use `<br/>` — never a literal `\n`, which
 * GitHub's renderer shows as garbage instead of a line break. This is the guard that keeps
 * "the diagrams look bad" from silently recurring; nothing else reconciled diagram quality.
 */
function checkDiagrams(root, issues) {
  // A repo that renders its diagrams with Archify (a docs/diagrams/diagrams.json manifest)
  // draws them from typed, validated sources: an embed must name a registered diagram, and
  // a hand-written Mermaid block is a diagram that skipped that pipeline. Machine-owned
  // blocks (`forge:render` markers) and opted-out examples stay allowed.
  let archify = null;
  try {
    const manifest = JSON.parse(readFileSync(join(root, "docs/diagrams/diagrams.json"), "utf8"));
    archify = new Set((manifest.diagrams ?? []).map((d) => d.id));
  } catch {}
  for (const rel of markdownFiles(root)) {
    let text;
    try {
      text = readFileSync(join(root, rel), "utf8");
    } catch {
      continue;
    }
    if (archify) {
      for (const m of text.matchAll(/diagrams\/([a-z0-9][a-z0-9-]*)\.(?:svg|html)\b/g)) {
        if (!archify.has(m[1]))
          issues.push({
            check: "diagrams",
            severity: "error",
            detail: `${rel}: embeds diagram "${m[1]}", which is not registered in docs/diagrams/diagrams.json`,
          });
      }
    }
    for (const m of text.matchAll(MERMAID_BLOCK_RE)) {
      // An intentional example block (e.g. docs showing what a BAD diagram looks like) opts
      // out with an HTML comment `<!-- docs-check-ignore -->` on the line before the fence.
      if (/docs-check-ignore/.test(text.slice(Math.max(0, m.index - 80), m.index))) continue;
      // Machine-owned: inside a `forge:render` block whose end marker has not been reached.
      const before = text.slice(0, m.index);
      const generated =
        before.lastIndexOf("forge:render:") !== -1 &&
        /forge:render:[a-z-]+:begin/.test(before.slice(before.lastIndexOf("forge:render:")));
      if (archify && !generated)
        issues.push({
          check: "diagrams",
          severity: "error",
          detail: `${rel}: a hand-written mermaid diagram — draw it as an Archify source in docs/diagrams/src and embed its SVG (see docs/diagrams/README.md)`,
        });
      const block = m[1];
      if (!block.includes("%%{init")) {
        issues.push({
          check: "diagrams",
          severity: "error",
          detail: `${rel}: a mermaid diagram has no branded \`%%{init\` theme — it renders in Mermaid's off-brand default`,
        });
      } else {
        // Presence of `%%{init` isn't enough — the theme must carry the actual brand
        // VALUES from the single color source (brand.json.colors.dark), or a diagram can
        // declare a theme and still render in off-brand colors. Require the load-bearing
        // identity hexes: the ember accent and the warm-black canvas.
        const dark = BRAND.colors?.dark ?? {};
        for (const [role, hex] of [
          ["ember accent (lineColor)", dark.brand],
          ["warm-black canvas (tertiaryColor)", dark.bg],
        ]) {
          if (hex && !block.toLowerCase().includes(hex.toLowerCase())) {
            issues.push({
              check: "diagrams",
              severity: "error",
              detail: `${rel}: a mermaid \`%%{init\` theme is missing the brand ${role} \`${hex}\` — it declares a theme but not the brand.json colors`,
            });
          }
        }
      }
      if (block.includes("\\n")) {
        issues.push({
          check: "diagrams",
          severity: "error",
          detail: `${rel}: a mermaid node uses a literal \`\\n\` (GitHub renders it as garbage) — use \`<br/>\``,
        });
      }
    }
  }
}

/** CHANGELOG: latest release header matches package.json; no empty release sections;
 *  [Unreleased] must not be empty while src has commits the changelog hasn't seen. */
function checkChangelog(root, issues) {
  const text = readDoc(root, "CHANGELOG.md");
  if (!text) return;
  const sections = [
    ...text.matchAll(/^## \[([^\]]+)\][^\n]*\n([\s\S]*?)(?=^## \[|\n*$(?![\s\S]))/gm),
  ];
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const released = sections.filter((s) => s[1].toLowerCase() !== "unreleased");
  if (released.length && released[0][1] !== version) {
    issues.push({
      check: "changelog",
      severity: "error",
      detail: `CHANGELOG's latest release is [${released[0][1]}] but package.json is ${version}`,
    });
  }
  for (const [, name, body] of released) {
    if (!body.trim()) {
      issues.push({
        check: "changelog",
        severity: "error",
        detail: `CHANGELOG section [${name}] is an empty header — released work is unrecorded`,
      });
    }
  }
  const unreleased = sections.find((s) => s[1].toLowerCase() === "unreleased");
  // changelog.d/: unreleased entries live in fragment files, one per change, so parallel
  // pull requests never edit the same CHANGELOG lines. [Unreleased] stays empty there.
  const fragments = readFragments(root);
  if (fragments) {
    for (const e of fragmentErrors(fragments))
      issues.push({ check: "changelog", severity: "error", detail: `${e.file}: ${e.detail}` });
    if (unreleased?.[2].trim())
      issues.push({
        check: "changelog",
        severity: "error",
        detail: `CHANGELOG.md [Unreleased] has entries, but this repository collects them in ${FRAGMENT_DIR}/ — move them to a file there (e.g. ${FRAGMENT_DIR}/<branch>.md) so open pull requests do not conflict`,
      });
  }
  if (unreleased && !unreleased[2].trim() && !fragments?.length) {
    const srcT = Number(git(root, ["log", "-1", "--format=%ct", "--", "src"]) || 0);
    const clT = Number(
      git(root, ["log", "-1", "--format=%ct", "--", "CHANGELOG.md", FRAGMENT_DIR]) || 0,
    );
    if (srcT && clT && srcT > clT) {
      issues.push({
        check: "changelog",
        severity: "error",
        detail: "src changed since CHANGELOG.md was last touched, but [Unreleased] is empty",
      });
    }
  }
}

/**
 * Model tiers: every `$in/$out per M tok` price in the docs must equal SOME model's price in
 * `src/model_tiers.json`. We deliberately do NOT attribute a price to a specific nearby model
 * — comparative prose ("Sonnet costs more than Haiku: $3/$15") makes proximity unreliable and
 * would false-positive — so a price is flagged only when it matches no current model at all
 * (the actual failure mode: a figure that went stale to a value the table no longer has).
 */
function checkModelTiers(docs, issues) {
  // Accept any price across flat + scheduled windows so a documented intro/standard rate
  // (effective-date pricing, P0-12) isn't mis-flagged as stale.
  const pairs = allPricePairs();
  const PRICE_RE = /\$(\d+)\/\$(\d+)\s*per\s*M\s*tok/gi;
  for (const [file, text] of Object.entries(docs)) {
    for (const m of text.matchAll(PRICE_RE)) {
      const inC = Number(m[1]);
      const outC = Number(m[2]);
      if (!pairs.some((p) => p.inCost === inC && p.outCost === outC)) {
        issues.push({
          check: "model-tiers",
          severity: "error",
          detail: `${file}: price $${inC}/$${outC} per M tok matches no model in src/model_tiers.json (stale price?)`,
        });
      }
    }
  }
}

/** Every timing value measured in reports/benchmarks.md's table (median + p95 cells). */
function measuredTimings(root) {
  const set = new Set();
  for (const line of readDoc(root, "reports/benchmarks.md").split("\n")) {
    if (!line.startsWith("|")) continue; // table rows only — not the prose above it
    for (const m of line.matchAll(/(\d+(?:\.\d+)?)\s*(ms|µs|s)\b/g)) set.add(`${m[1]} ${m[2]}`);
  }
  return set;
}

/**
 * Benchmarks: every `N ms` value inside a **single bold run** in the README must be a number
 * reports/benchmarks.md actually measured (the same file the status page reads). Stops
 * "**118 ms**"-style figures from drifting away from the measured table — the "outdated
 * numbers" complaint. Matching one bold run at a time (`[^*]+`, never across a `**` boundary)
 * avoids the sandwich bug where a closing `**` pairs with the next opening `**` and captures
 * the plain prose between them. Only runs when a benchmark table exists.
 */
function checkBenchmarks(root, docs, issues) {
  const measured = measuredTimings(root);
  if (!measured.size) return;
  for (const file of ["README.md", "docs/OVERVIEW.md", "docs/EVIDENCE.md"]) {
    checkBoldTimings(file, docs[file] || "", measured, issues);
  }
}

/** One doc's bold `N ms` runs against the measured set. */
function checkBoldTimings(file, text, measured, issues) {
  for (const bold of text.matchAll(/\*\*([^*]+)\*\*/g)) {
    const run = bold[1];
    for (const m of run.matchAll(/(\d+(?:\.\d+)?)\s*ms\b/g)) {
      const num = `${m[1]} ms`;
      if (measured.has(num)) continue;
      issues.push({
        check: "benchmarks",
        severity: "error",
        detail: `${file} claims "${run.trim()}" but no row in reports/benchmarks.md measures ${num}`,
      });
    }
  }
}

// GitHub-style heading→anchor slug: lowercase, drop backticks, strip punctuation (keep word
// chars/spaces/hyphens), spaces→hyphens. Close enough to GitHub's own algorithm for the intra-repo
// links these docs use; we only ever FLAG a miss, so a rare slug mismatch degrades to a false
// alarm we'd see immediately, never a silent wrong link.
function headingSlug(text) {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/`/g, "")
      // Drop punctuation but KEEP any Unicode letter/number (so "Café" → "café", matching GitHub,
      // rather than ASCII-only `\w` which would strip the accent and false-flag a valid link).
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-")
  ); // each space → one hyphen; GitHub does NOT collapse (an em-dash between
  // two words becomes "--", not "-"), so consecutive spaces must map 1:1.
}

// Every anchor a Markdown file EXPOSES: heading slugs plus explicit ids authors add
// (`<a id=…>`, `name=…`, or a `{#custom-id}` suffix).
function anchorsFor(text) {
  const set = new Set();
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) set.add(headingSlug(m[1]));
  for (const m of text.matchAll(/\b(?:id|name)=["']([\w-]+)["']/g)) set.add(m[1].toLowerCase());
  for (const m of text.matchAll(/\{#([\w-]+)\}/g)) set.add(m[1].toLowerCase());
  return set;
}

// The README ships on npm, where repo-relative links break, so it links to this repository by
// absolute URL. These are the URL shapes that point back into the working tree; every other
// host or repository is left alone. The branch is the repository default (checked 2026-11-30).
const SELF_BRANCH = "master";
const SELF_LINK_RE = new RegExp(
  `^https://(?:github\\.com/CodeWithJuber/forgekit/(?:blob|tree)|raw\\.githubusercontent\\.com/CodeWithJuber/forgekit)/${SELF_BRANCH}/([^?#]*)(?:\\?[^#]*)?(?:#(.*))?$`,
  "i",
);

/**
 * Map an absolute link into this repository back to a repo path.
 * @param {string} href
 * @returns {{path: string, anchor: string}|null} null when the link points elsewhere.
 */
export function selfLinkTarget(href) {
  const m = SELF_LINK_RE.exec(href);
  if (!m) return null;
  let path;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    path = m[1];
  }
  return { path: path.replace(/\/+$/, ""), anchor: (m[2] || "").toLowerCase() };
}

/** One absolute self-link: the target must exist, and a Markdown `#anchor` must resolve. */
function checkSelfLink(root, rel, href, { path, anchor }, anchorsOf, issues) {
  const target = normalize(path);
  if (!path || target.startsWith("..") || isAbsolute(target)) {
    issues.push({
      check: "links",
      severity: "error",
      detail: `${rel}: link \`${href}\` points to ${path || "(empty path)"}, which is outside the repository`,
    });
    return;
  }
  if (!existsSync(join(root, target))) {
    issues.push({
      check: "links",
      severity: "error",
      detail: `${rel}: link \`${href}\` points to ${target}, which does not exist in the repository`,
    });
    return;
  }
  if (!anchor || !target.endsWith(".md")) return;
  const anchors = anchorsOf(target);
  if (anchors != null && !anchors.has(anchor)) {
    issues.push({
      check: "links",
      severity: "error",
      detail: `${rel}: link \`${href}\` points to #${anchor}, which is not a heading in ${target}`,
    });
  }
}

/**
 * Intra-repo link hygiene: every Markdown link with an `#anchor` (same-file `#x` or a
 * `path.md#x` cross-reference) must resolve to a heading/anchor that actually exists in the
 * target. This is the guard that kills the "[README → Install](#install)" class of silent dead
 * links — a heading gets renamed, the anchor rots, and nothing noticed until now. External URLs
 * and non-Markdown targets (.html/.pdf/code) are skipped; a missing target file is left to other
 * checks. Only a genuine unresolved anchor is flagged.
 */
function checkLinks(root, issues) {
  const cache = new Map();
  const anchorsOf = (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    let a = null;
    try {
      a = anchorsFor(readFileSync(join(root, rel), "utf8"));
    } catch {
      a = null;
    }
    cache.set(rel, a);
    return a;
  };
  for (const rel of markdownFiles(root)) {
    let text;
    try {
      text = readFileSync(join(root, rel), "utf8");
    } catch {
      continue;
    }
    // Strip fenced code blocks so link SYNTAX shown in an example (```md … [x](#y) …```) isn't
    // scanned as a live link — that would false-positive on documentation about links.
    const prose = text.replace(/```[\s\S]*?```/g, "");
    // Absolute links back into this repository: Markdown targets and HTML attributes
    // (`<source srcset>`, `<img src>`, `<a href>`), so a `<picture>` is checked too.
    const absolute = [
      ...[...prose.matchAll(/\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1]),
      ...[...prose.matchAll(/\b(?:href|src|srcset)=["']([^"'\s]+)/g)].map((m) => m[1]),
    ];
    for (const href of new Set(absolute)) {
      const self = selfLinkTarget(href);
      if (self) checkSelfLink(root, rel, href, self, anchorsOf, issues);
    }
    for (const m of prose.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = m[1].trim();
      if (/^https?:/i.test(href)) continue; // external (self-links were handled above)
      const hash = href.indexOf("#");
      if (hash < 0) continue; // no anchor to resolve
      const path = href.slice(0, hash);
      const anchor = href.slice(hash + 1).toLowerCase();
      if (!anchor) continue;
      let targetRel;
      if (!path)
        targetRel = rel; // same-file anchor
      else if (path.endsWith(".md")) targetRel = normalize(join(dirname(rel), path));
      else continue; // .html/.pdf/code target — can't resolve headings, skip
      const anchors = anchorsOf(targetRel);
      if (anchors == null) continue; // unreadable/missing target — file existence is another matter
      if (!anchors.has(anchor)) {
        issues.push({
          check: "links",
          severity: "error",
          detail: `${rel}: link \`${href}\` points to #${anchor}, which is not a heading in ${targetRel}`,
        });
      }
    }
  }
}

/**
 * ROADMAP freshness: the "## Now" marker must not name a version behind package.json. A roadmap
 * that still says "Now (v0.8.1+)" two releases after 0.10.0 shipped is the "docs are outdated"
 * complaint in miniature — this makes it a CI failure the moment a release laps the roadmap.
 */
function checkRoadmap(root, issues) {
  const text = readDoc(root, "ROADMAP.md");
  if (!text) return;
  const now = text.match(/##\s+Now\b[^\n]*/i);
  if (!now) return;
  const vm = now[0].match(/v(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!vm) return;
  const road = [Number(vm[1]), Number(vm[2]), Number(vm[3] || 0)];
  let pkg;
  try {
    // Parse leading integers per component so a prerelease tag ("1.2.3-beta.1") still yields
    // [1,2,3], not NaN; guard the read so a missing/corrupt manifest can't abort the whole check.
    const raw = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version || "";
    const pv = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
    if (!pv) return;
    pkg = [Number(pv[1]), Number(pv[2]), Number(pv[3] || 0)];
  } catch {
    return;
  }
  const behind =
    road[0] < pkg[0] ||
    (road[0] === pkg[0] && (road[1] < pkg[1] || (road[1] === pkg[1] && road[2] < pkg[2])));
  if (behind) {
    issues.push({
      check: "roadmap",
      severity: "error",
      detail: `ROADMAP's "Now" marker says v${road.join(".")} but package.json is ${pkg.join(".")} — the roadmap trails the shipped release`,
    });
  }
}

/**
 * Research crosswalk bindings: every `.js`/`.sh` file token the formal-synthesis
 * crosswalk claims as a forgekit binding must name a file that actually exists in
 * `src/`, `global/guards/`, or `hooks/`. This is the drift that let the paper keep
 * citing `docs-guard.sh` / `session-context.sh` / `intent-router.sh` long after the
 * hook system became `cortex.sh` + `cortex_hook_main.js`. Names that belong to the
 * claude-e2e-kit binding (a different repo) opt out with a `kit:` prefix on their
 * clause; a missing crosswalk.json (npm installs without research/) is a no-op.
 */
function checkCrosswalk(root, issues) {
  const rel = join("research", "formal-synthesis", "crosswalk.json");
  const p = join(root, rel);
  if (!existsSync(p)) return;
  let rows;
  try {
    rows = JSON.parse(readFileSync(p, "utf8")).rows ?? [];
  } catch {
    issues.push({
      check: "crosswalk",
      severity: "error",
      detail: `${rel} is not valid JSON`,
    });
    return;
  }
  const known = new Set(srcFiles(root).map((f) => String(f).split(/[\\/]/).pop()));
  for (const dir of [join("global", "guards"), "hooks"]) {
    const d = join(root, dir);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) known.add(String(f));
  }
  for (const row of rows) {
    // A `kit:` clause covers everything to the next `;` or `)` — those names live in
    // the kit repo, not this one, so they are the kit's docs problem, not ours.
    const ours = String(row.forgekit ?? "").replace(/kit:[^;)]*/g, " ");
    for (const m of ours.matchAll(/\b([\w./-]+\.(?:js|sh))\b/g)) {
      const name = m[1].split("/").pop() ?? m[1];
      if (!known.has(name)) {
        issues.push({
          check: "crosswalk",
          severity: "error",
          detail: `${rel}: row "${row.concept}" binds ${m[1]}, which exists nowhere in src/, global/guards/, or hooks/ (stale binding — or prefix its clause with kit: if it names the kit, not this repo)`,
        });
      }
    }
  }
}

/**
 * Mintlify site (`mintlify/`) reconcile — the site is hand-maintained MDX OUTSIDE the
 * reconciled Markdown docs, so it drifted unchecked (env vars, command surface). This
 * closes the loop for the ENGLISH/default locale: (a) every real command must be
 * documented on the site as `forge <name>`, and (b) every env var the site NAMES must be
 * one the code actually reads (no phantom vars). It is deliberately NOT a full env-parity
 * check — the site is a curated quickstart; the exhaustive env surface is GUIDE's job
 * (checkEnvVars already reconciles it). No-ops when `mintlify/` is absent; translated
 * locales aren't scanned (identifiers are literal, so English coverage is the real guard).
 * The changelog page is history rendered from CHANGELOG.md, so (b) skips it as it skips
 * CHANGELOG.md: it rightly names variables since removed, and placeholders like FORGE_X.
 */
function checkMintlify(root, issues) {
  const base = join(root, "mintlify");
  if (!existsSync(base)) return;
  const dirs = ["", "cli", "concepts", "guides", "changelog"];
  let text = "";
  let current = "";
  for (const d of dirs) {
    const dir = d ? join(base, d) : base;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".mdx") && !f.endsWith(".md")) continue;
      try {
        const page = `${readFileSync(join(dir, f), "utf8")}\n`;
        text += page;
        if (d !== "changelog") current += page;
      } catch {}
    }
  }
  if (!text) return;
  for (const name of Object.keys(COMMANDS)) {
    if (HIDDEN_COMMANDS.includes(name)) continue;
    if (!new RegExp(`\\b${BRAND.cli} ${name}\\b`).test(text)) {
      issues.push({
        check: "mintlify",
        severity: "error",
        detail: `\`${BRAND.cli} ${name}\` is implemented but the Mintlify site (mintlify/) never documents it`,
      });
    }
  }
  const read = envVarsRead(root);
  const named = new Set();
  for (const m of current.matchAll(ENV_PREFIX_RE)) named.add(m[1]);
  for (const v of named) {
    if (INTERNAL_ENV.has(v) || read.has(v)) continue;
    issues.push({
      check: "mintlify",
      severity: "error",
      detail: `the Mintlify site names ${v} but nothing in src reads it (phantom var)`,
    });
  }
}

/**
 * Run every reconciler against the forge package tree.
 * @param {{root?: string, moved?: Record<string, import("./commands_moved.js").MovedEntry>}} [opts]
 * @returns {{ok: boolean, issues: {check:string, severity:string, detail:string}[], checked: string[]}}
 */
export function docsCheck({ root = BRAND.root, moved = MOVED } = {}) {
  const docs = Object.fromEntries(DOC_FILES.map((f) => [f, readDoc(root, f)]));
  const issues = [];
  checkCommands(docs, issues, moved);
  checkRendered(root, issues);
  checkDescription(root, issues);
  checkEnvVars(root, docs, issues);
  checkMcpTools(docs, issues);
  checkChangelog(root, issues);
  checkDiagrams(root, issues);
  checkModelTiers(docs, issues);
  checkBenchmarks(root, docs, issues);
  checkLinks(root, issues);
  checkRoadmap(root, issues);
  checkCrosswalk(root, issues);
  checkMintlify(root, issues);
  return {
    ok: !issues.some((i) => i.severity === "error"),
    issues,
    checked: [
      "commands",
      "render",
      "description",
      "env-vars",
      "mcp-tools",
      "changelog",
      "diagrams",
      "model-tiers",
      "benchmarks",
      "links",
      "roadmap",
      "crosswalk",
      "mintlify",
    ],
  };
}

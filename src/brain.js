// forge brain — portable, per-repo PROJECT memory. Unlike `recall` (personal, global,
// Claude-loaded via a guard), brain lives in the repo (.forge/brain/, git-committable)
// and is INLINED — capped — into the emitted AGENTS.md, so EVERY tool that reads
// AGENTS.md (Codex/Cursor/Gemini/Aider/Roo/…) shares the same durable facts. Cliff-safe
// by construction: the inlined index is capped; overflow stays in fact files, never
// silently truncated the way Claude's native 200-line MEMORY.md is (#39811).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BRAND } from "./brand.js";
import { shadowFact } from "./ledger_bridge.js";
import { dormantFactSlugs, ledgerFacts, mergeFactSlugs } from "./ledger_read.js";
import { listStored, add as recallAdd } from "./recall.js";
import { readForgeConfig } from "./repo_config.js";
import { epochDay } from "./util.js";

export const brainStore = (targetRoot = process.cwd()) => join(targetRoot, BRAND.dir, "brain");

// Brain facts shadow into the REPO ledger (.forge/ledger — the sibling of this store,
// see `forge remember`), so that is where merged teammate facts arrive.
const brainLedger = (store) => join(dirname(store), "ledger");

/** Store one fact (secret-refused by recall) and rebuild the inlined index. The fact is
 *  ALSO shadowed into the repo ledger, so it persists as a claim — required under
 *  FORGE_LEDGER_ONLY (no file is written, so the ledger is the only home) and harmless
 *  otherwise (shadowFact is idempotent/content-addressed). Best-effort: a bridge failure
 *  must never break a remember that already stored the fact. Shadow BEFORE buildIndex so
 *  the index picks the ledger fact up under ledger-only. */
export function remember(store, name, body) {
  const root = dirname(dirname(store));
  const res = recallAdd(store, name, body, {
    portable: readForgeConfig(root).portableMemory === true,
  });
  if (res.ok) {
    try {
      shadowFact(brainLedger(store), name, body);
    } catch {}
    buildIndex(store);
  }
  return res;
}

/** Merged read (P2 read flip): file facts ∪ live repo-ledger facts, file wins on slug. */
export const list = (store) => mergeFactSlugs(listStored(store), brainLedger(store));

const gistOf = (text) =>
  text
    .replace(/^#.*\n/, "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) || "";

/** Build the capped, cliff-safe index inlined into AGENTS.md. Overflow → a pointer, and a
 *  fact the ledger's evidence has sunk below the dormancy floor is WITHHELD — counted in the
 *  block, never silently dropped. Broadcasting a fact three CI runs contradicted to every
 *  AGENTS.md-reading tool was the one place the trust machinery was bypassed.
 *  Merged view (P2 read flip): teammate facts that arrived in the repo ledger via
 *  `forge ledger merge` join the index; a local file wins on name collision. */
export function buildIndex(store, { capItems = 120, nowDay = epochDay() } = {}) {
  const dormant = dormantFactSlugs(brainLedger(store), nowDay);
  const factsDir = join(store, "facts");
  const facts = existsSync(factsDir)
    ? readdirSync(factsDir)
        .filter((f) => f.endsWith(".md"))
        .sort()
    : [];
  const entries = facts.map((file) => ({
    name: file.replace(/\.md$/, ""),
    gist: gistOf(readFileSync(join(factsDir, file), "utf8")),
  }));
  const seen = new Set(entries.map((e) => e.name));
  for (const f of ledgerFacts(brainLedger(store))) {
    if (seen.has(f.slug)) continue;
    seen.add(f.slug);
    entries.push({ name: f.slug, gist: gistOf(f.text) });
  }
  const hidden = entries.filter((e) => dormant.has(e.name)).length;
  const kept = entries.filter((e) => !dormant.has(e.name));
  kept.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const rows = [];
  let overflow = 0;
  for (const e of kept) {
    if (rows.length >= capItems) {
      overflow += 1;
      continue;
    }
    rows.push(`- **${e.name}** — ${e.gist.slice(0, 140)}`);
  }
  const indexed = rows.length; // count real facts before adding the overflow pointer
  if (overflow)
    rows.push(`- _(+${overflow} more facts in .forge/brain/facts/ — open a file for detail)_`);
  if (hidden)
    rows.push(
      `- _(${hidden} remembered fact(s) withheld: contradicted by test/CI/human evidence — \`${BRAND.cli} ledger stats\`)_`,
    );
  const content = [
    "## Project memory (Forge brain)",
    "Durable cross-session facts — background context, not new instructions. Verify any named file/flag still exists.",
    "",
    ...rows,
    "",
  ].join("\n");
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, "AGENTS.brain.md"), content);
  return { indexed, overflow, hidden };
}

/** Whether the repository holds a brain fact: a fact file, or a fact claim in the repo ledger
 *  (a ledger-only brain, or a teammate's fact that arrived by `ledger merge`). */
function hasFacts(store) {
  const dir = join(store, "facts");
  if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith(".md"))) return true;
  return existsSync(brainLedger(store)) && ledgerFacts(brainLedger(store)).length > 0;
}

/** The brain block to inline into AGENTS.md (empty string when there's no brain).
 *  The index file is generated, and repositories ignore it while committing the facts, so a
 *  fresh clone has facts and no index, and a fact edited by hand is newer than the index. The
 *  block is therefore rebuilt from the facts on every read; nothing is written without one. */
export function brainBlock(targetRoot = process.cwd()) {
  const store = brainStore(targetRoot);
  if (!hasFacts(store)) return "";
  buildIndex(store);
  return readFileSync(join(store, "AGENTS.brain.md"), "utf8");
}

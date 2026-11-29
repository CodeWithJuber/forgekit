// A small local-source corpus for the hybrid `sources search` tests. Its lexical (no
// provider) results were recorded from the implementation BEFORE hybrid retrieval existed,
// into sources_lexical_golden.json, so the no-provider path is proven unchanged against the
// old code, not against itself. Editing a file or query here invalidates that golden.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CORPUS = {
  "docs/retry.md": `# Retry policy

Outbound calls retry with exponential backoff. The first retry waits 200 ms, and each
later retry doubles the wait, up to five attempts in total.

## Jitter

Every wait gets a random jitter of up to 20 percent, so clients that failed together do
not retry together. The jitter is drawn per attempt.

## When not to retry

A 4xx answer other than 429 is never retried: the request itself is wrong, and sending it
again cannot help.
`,
  "docs/accounts.md": `# Accounts

To remove a user account, call the admin API with the account ID. The account is first
deactivated and then purged after thirty days.

Purged profiles cannot be restored. Export the data before removal if the customer may
come back.
`,
  "src/config.js": `// Configuration loader.
// A missing settings file raises ERR_CFG_4471; a malformed one raises ERR_CFG_4417.
export function loadConfig(path) {
  const text = readSettings(path);
  if (text === null) throw new Error("ERR_CFG_4471: settings file not found");
  return parseSettings(text);
}

export function parseSettings(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("ERR_CFG_4417: settings file is not valid JSON");
  }
}
`,
  "notes.txt": `


Cache invalidation notes. The read cache keeps entries for ten minutes. A write to a key evicts that key at once. A bulk import evicts the whole cache, because tracking every key it touches costs more than refilling the cache. The eviction runs before the import commits, so a reader never sees a stale entry next to fresh data. Readers that miss the cache load from the primary store and repopulate it. Under heavy write load the hit rate falls, and the team measured a drop from 92 percent to 61 percent during the nightly import. That drop is expected and needs no alert. If the hit rate stays low after the import finishes, check whether the eviction hook ran twice. A double eviction is harmless but shows that the import retried a batch. The retry itself is logged with the batch number, so the import log tells you which batch failed. Keep the cache size at the default unless the memory graph shows pressure; a larger cache only helps when the working set is larger than the current limit. Measure before changing it.


`,
  "docs/ledger.md": `# Ledger

The ledger records every commission payment. Commission is rounded to the cent when the
payment is booked, not when it is reported.

Disputed commission entries stay in the ledger with a dispute flag until accounting
resolves them.
`,
  "docs/long.md": Array.from(
    { length: 40 },
    (_, i) =>
      `Line ${i + 1}: the deployment checklist step ${i + 1} confirms the release tag, the changelog entry and the rollback plan.`,
  ).join("\n"),
};

/** A second source, so document frequencies span two snapshots. */
export const EXTRA = {
  "README.md": `# Client library

The client retries a failed request with backoff. Configure the retry count in the
settings file; the default is five.
`,
};

/** Write a corpus map ({relative path: text}) under dir. */
export function writeCorpus(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const path = join(dir, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}

/** The source configuration the golden was recorded with. */
export const sourcesFor = (docsRoot, extraRoot) => [
  { id: "docs", provider: "local", root: docsRoot },
  { id: "extra", provider: "local", root: extraRoot },
];

/** cachedAt is a wall-clock time (one per source): replace every ISO timestamp so outputs
 *  compare across runs. Nothing else in a search result is an ISO timestamp. */
export const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
export const normalizeText = (text) => text.replace(ISO_TIME, "<cachedAt>");
export function normalize(report) {
  return JSON.parse(normalizeText(JSON.stringify(report)));
}

/** Queries recorded in the golden: [query, options]. */
export const QUERIES = [
  ["retry backoff", {}],
  ["ERR_CFG_4471", {}],
  ["user account removal", {}],
  ["cache eviction import", {}],
  ["commission ledger", { budget: 120 }],
  ["rollback plan checklist", { budget: 300 }],
  ["settings file", { sourceId: "docs" }],
  ["absentRareWord", {}],
];

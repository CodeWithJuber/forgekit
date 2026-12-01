// forge CLI — the trusted collector behind `forge certify ci-attention --collect`, a port of the
// research kit's collect_attempt.py and attestation.collect (MIT, (c) 2026 Juber Shaikh). It
// reads one GitHub Actions attempt and EVERY jobs page from the REST API, refuses an attempt
// that changes while it is read (total_count must match on every page, and the attempt object
// read after the last page must equal the one read first), and signs the receipt with
// src/certify/receipts.js.
//
// Transport: http_cache.js httpGet, the repository's synchronous GET (a child process; headers
// travel on stdin). FORGE_NO_CATALOG_FETCH=1 turns it off, so the collector then reports that
// GitHub could not be reached. No GitHub token is read: nothing else in this repository uses
// one, so the requests are anonymous and work for public repositories within GitHub's
// anonymous rate limit. Tests pass their own `get`, so nothing here needs the network to test.
import { BRAND } from "../brand.js";
import { canonicalJson } from "../certify/core.js";
import { normalizeScope, PAGE_SIZE, ReceiptError, signReceipt } from "../certify/receipts.js";
import { httpGet } from "../http_cache.js";

/** GitHub REST API version the requests pin (the kit's collector sends the same). */
export const GITHUB_API_VERSION = "2022-11-28";
/** Per-request timeout. Hand-set: a jobs page is small, and the collector reads them in turn. */
const TIMEOUT_MS = 20_000;
/** Most jobs pages one attempt may have (10,000 jobs); GitHub caps a workflow run far lower. */
const MAX_PAGES = 100;

/**
 * @typedef {(req: {url: string, headers: Record<string, string>, timeoutMs: number}) =>
 *   ({status: number, body: string} | null)} Get
 */

/** One GET, parsed. Every failure is a ReceiptError: no receipt is signed on a partial read. */
function getJson(get, url) {
  const res = get({
    url,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": `${BRAND.pkg}-certify-collector`,
    },
    timeoutMs: TIMEOUT_MS,
  });
  if (!res) throw new ReceiptError("GitHub could not be reached");
  if (res.status !== 200) throw new ReceiptError(`GitHub answered HTTP ${res.status} for ${url}`);
  try {
    return JSON.parse(res.body);
  } catch {
    throw new ReceiptError(`GitHub sent a body that is not JSON for ${url}`);
  }
}

/**
 * Reads the attempt, every jobs page, then the attempt again, and signs the receipt. Throws
 * ReceiptError on any refusal: GitHub unreachable or not 200, the attempt differing from the
 * scope or not finished, a short page, the total_count changing between pages, the attempt
 * object differing between its first and last read, a job of another attempt, or a
 * nonterminal job.
 * @param {{scope: unknown, privateKey: string, get?: Get, now?: () => number}} options
 *   scope: {repository, workflow, run_id, attempt, head_sha}, from the operator;
 *   privateKey: the collector's Ed25519 private key, PEM text;
 *   now: the capture clock in whole seconds (default the system clock)
 * @returns {import("../certify/receipts.js").Receipt}
 */
export function collectReceipt({
  scope,
  privateKey,
  get = httpGet,
  now = () => Math.floor(Date.now() / 1000),
}) {
  const s = normalizeScope(scope);
  const [owner, repo] = s.repository.split("/");
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${s.run_id}/attempts/${s.attempt}`;
  const meta = getJson(get, endpoint);
  /** @type {object[]} */
  const jobs = [];
  /** @type {number[]} */
  const pages = [];
  /** @type {number | null} */
  let total = null;
  while (total === null || jobs.length < total) {
    if (pages.length >= MAX_PAGES)
      throw new ReceiptError(`More than ${MAX_PAGES} jobs pages: refusing an attempt this large`);
    const page = getJson(get, `${endpoint}/jobs?per_page=${PAGE_SIZE}&page=${pages.length + 1}`);
    const count = page?.total_count;
    if (!Number.isSafeInteger(count) || count < 1)
      throw new ReceiptError("Attempt returned zero jobs or an invalid count");
    if (total === null) total = count;
    if (count !== total)
      throw new ReceiptError(
        `Job count changed during pagination (${total}, then ${count}): the attempt changed while it was read`,
      );
    const rows = page.jobs;
    if (!Array.isArray(rows) || rows.length !== Math.min(PAGE_SIZE, total - jobs.length))
      throw new ReceiptError("Incomplete job page");
    jobs.push(...rows);
    pages.push(rows.length);
  }
  // The attempt is read again after the last jobs page: any field that changed means the jobs
  // were read from an attempt in motion, so no receipt is signed.
  const after = getJson(get, endpoint);
  if (canonicalJson(after) !== canonicalJson(meta))
    throw new ReceiptError(
      "The attempt changed while it was read: its object differs before and after the jobs pages",
    );
  return signReceipt(
    { scope: s, capturedAt: now(), pages, jobs, totalCount: /** @type {number} */ (total), meta },
    privateKey,
  );
}

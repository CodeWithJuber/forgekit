// discover-audit near-duplicates: pages whose main text is nearly the same. Programmatic SEO
// builds many pages from one template with a few words swapped (a city, a product). Google
// "clusters together" pages whose primary content is very similar and shows one of them, and
// its spam policies name scaled content abuse and doorway pages aimed at regions or cities.
//
// Method, after Leskovec, Rajaraman and Ullman, "Mining of Massive Datasets", ch. 3:
//   1. Each page's visible body text, block by block (one scan() walk, as discover_page does).
//      Blocks found on most pages (navigation, footer) are dropped at the page's edges and in
//      nav/header/footer/aside landmarks; shared text between two of the page's own blocks is
//      template text and stays.
//   2. Word shingles (ledger.js shingles()), cut to a cap per page.
//   3. MinHash signatures with seeded lanes (mulberry32), so a seed fixes the result.
//   4. LSH banding: pages that agree on every lane of a band share a bucket; only pairs within
//      a bucket are candidates. Bands and rows bound the miss chance at the threshold.
//   5. Each candidate pair is checked with exact Jaccard similarity; pairs at or above the
//      threshold are joined with union-find. The full set of page pairs is never built.
// A pair where one page's rel=canonical names the other (or both name one original) is not
// reported: that is the documented fix. Pure: no network, no file system.
import { decodeEntities } from "./crawl.js";
import { attrs, scan } from "./discover_audit.js";
import { shingles } from "./ledger.js";
import { mulberry32 } from "./mathcore/sample.js";

/** The date each source below was read. */
export const CHECKED = "2026-11-30";

const SRC = {
  // "If Google finds multiple pages that seem to be the same or the primary content very
  // similar, it clusters them together"; "Some duplicate content on a site is normal and it's
  // not a violation of Google's spam policies."
  canonicalization: "https://developers.google.com/search/docs/crawling-indexing/canonicalization",
  // Scaled content abuse: "many pages are generated for the primary purpose of manipulating
  // search rankings and not helping users". Doorway abuse, on the same page: "pages targeted at
  // specific regions or cities that funnel users to one page" and "substantially similar pages
  // that are closer to search results than a clearly defined, browseable hierarchy".
  spam: "https://developers.google.com/search/docs/essentials/spam-policies#scaled-content",
  // rel="canonical": "A strong signal that the specified URL should become canonical".
  consolidate:
    "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls",
  // §3.4.2–3.4.3: candidate chance 1 − (1 − s^r)^b, threshold ≈ (1/b)^(1/r), and "select b and
  // r to produce a threshold lower than t" when false negatives matter. Read in the
  // Rajaraman–Ullman draft of the book; see the spec for why not the current edition's PDF.
  method:
    'Leskovec, Rajaraman and Ullman, "Mining of Massive Datasets", ch. 3 (MinHash and LSH banding)',
};

/**
 * Hand-set: two pages whose word-shingle Jaccard similarity is at least this are
 * near-duplicates. A 300-word template page with a one-word city swapped 5 times scores about
 * 0.87, a 500-word one with a two-word city swapped 10 times about 0.82 (spec, "Why 0.8").
 */
export const SIMILARITY = 0.8;
/** Hand-set: words per shingle; the default of ledger.js shingles(). */
export const SHINGLE_WORDS = 4;
/** Hand-set: a block on at least this share of the pages with text is shared site-wide. */
export const BOILERPLATE_SHARE = 0.8;
/** Hand-set: and on at least this many pages; with fewer pages nothing counts as shared. */
export const BOILERPLATE_MIN_PAGES = 3;
/** Hand-set: the MinHash signature budget; bands × rows is at most this. */
export const LSH_LANES = 128;
/** Hand-set: the largest chance that a pair exactly at the threshold never becomes a candidate. */
export const LSH_MAX_MISS = 0.001;
/** Hand-set: the default seed of the MinHash lanes. */
export const DEFAULT_SEED = 20261130;
/** Hand-set: pages compared per run; later pages are not read. */
export const MAX_PAGES = 2000;
/** Hand-set: characters of visible text read per page. */
export const MAX_TEXT_CHARS = 50_000;
/** Hand-set: shingles kept per page, the first in reading order. */
export const MAX_SHINGLES = 2000;
/** Hand-set: exact similarity checks per run. */
export const MAX_CHECKS = 50_000;
/** Hand-set: pages listed in a finding's `where`; pillarReport() prints 8. */
export const LIST_MAX = 8;

// ── Page text ───────────────────────────────────────────────────────────────

/** Tags that end a block of text; inline tags (a, span, b…) do not. */
const BREAK = new Set(
  "address article aside blockquote body br button caption center dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html label legend li main menu nav ol optgroup option p pre section select summary table tbody td textarea tfoot th thead tr ul".split(
    " ",
  ),
);
/** Elements whose text is not page text: code, fallbacks, templates, icons and the head title. */
const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "title"]);
/** Landmarks that hold a site's frame rather than a page's content. */
const LANDMARK_TAGS = new Set(["nav", "header", "footer", "aside"]);
const LANDMARK_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search"]);
/** Elements with no closing tag, so they never nest. */
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
// scan() skips comments but leaves them in the text between two tags; an unclosed one runs to
// the end. A declaration such as <!doctype html> is not a tag to scan() either. One pass each.
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const DECL = /<![^>]*>?/g;
const WORDISH = /[\p{L}\p{N}]/u;

/** A block's text as compared across pages: NFKC, lowercased (whitespace is already single). */
const blockKey = (text) => text.normalize("NFKC").toLowerCase();

/**
 * A page's visible body text as blocks in source order, each marked `chrome` when any of its
 * text sits in a nav/header/footer/aside element or an element with a landmark role; its first
 * rel=canonical href; and whether the text cap cut the page.
 * @param {string|null|undefined} html
 * @param {{maxChars?: number}} [o]
 * @returns {{blocks: {text: string, key: string, chrome: boolean}[], canonical: string|null, cut: boolean}}
 */
export function pageBlocks(html, { maxChars = MAX_TEXT_CHARS } = {}) {
  const s = String(html ?? "");
  const { tags } = scan(s);
  /** @type {{text: string, key: string, chrome: boolean}[]} */
  const blocks = [];
  /** @type {string|null} */
  let canonical = null;
  // Without a <body> tag (a fragment), the whole page is the body.
  let inBody = !tags.some((t) => t.name === "body" && !t.close);
  let hidden = 0;
  let chars = 0;
  let cut = false;
  let buf = "";
  let bufChrome = false;
  /** Open elements per tag name, so a landmark ends with its own closing tag. */
  /** @type {Map<string, number>} */
  const open = new Map();
  /** @type {{name: string, level: number}[]} */
  const landmarks = [];

  const flush = () => {
    const text = buf.replace(/\s+/g, " ").trim();
    const chrome = bufChrome;
    buf = "";
    bufChrome = false;
    if (cut || !WORDISH.test(text)) return;
    const room = maxChars - chars;
    const kept = text.length > room ? text.slice(0, room) : text;
    if (kept.length < text.length) cut = true;
    chars += kept.length;
    if (WORDISH.test(kept)) blocks.push({ text: kept, key: blockKey(kept), chrome });
  };
  const take = (from, to) => {
    if (cut || !inBody || hidden > 0 || to <= from) return;
    const run = decodeEntities(s.slice(from, to).replace(COMMENT, " ").replace(DECL, " "));
    buf += run;
    if (landmarks.length && WORDISH.test(run)) bufChrome = true;
  };

  let prev = 0;
  for (const t of tags) {
    take(prev, t.start);
    prev = t.end;
    const name = t.name;
    const selfClosing = t.inside.trimEnd().endsWith("/");
    if (name === "link" && !t.close && canonical === null) {
      const a = attrs(t.inside);
      if ((a.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"))
        canonical = (a.href ?? "").trim();
    }
    if (name === "body") {
      flush();
      inBody = !t.close;
      continue;
    }
    if (HIDDEN.has(name)) {
      if (!selfClosing) hidden = t.close ? Math.max(0, hidden - 1) : hidden + 1;
      continue;
    }
    if (BREAK.has(name)) flush();
    if (VOID.has(name) || (selfClosing && !t.close)) continue;
    if (t.close) {
      const left = Math.max(0, (open.get(name) ?? 0) - 1);
      open.set(name, left);
      while (landmarks.length && landmarks[landmarks.length - 1].name === name) {
        if (landmarks[landmarks.length - 1].level <= left) break;
        landmarks.pop();
      }
      continue;
    }
    const level = (open.get(name) ?? 0) + 1;
    open.set(name, level);
    const role = /\brole\s*=/i.test(t.inside)
      ? (attrs(t.inside).role ?? "").trim().toLowerCase().split(/\s+/)[0]
      : "";
    if (LANDMARK_TAGS.has(name) || LANDMARK_ROLES.has(role)) landmarks.push({ name, level });
  }
  take(prev, s.length);
  flush();
  return { blocks, canonical: canonical || null, cut };
}

/**
 * Each page's own text. A block on at least max(minPages, ⌈share × n⌉) of the n pages with
 * text is shared. A shared block is dropped when it sits in a landmark, before the page's first
 * own block or after its last; a shared block between two own blocks is template text and stays.
 * A page with no own block keeps its shared blocks outside landmarks.
 * @param {{text: string, key: string, chrome: boolean}[][]} lists one block list per page
 * @param {{share?: number, minPages?: number}} [o]
 */
export function removeBoilerplate(
  lists,
  { share = BOILERPLATE_SHARE, minPages = BOILERPLATE_MIN_PAGES } = {},
) {
  const withText = lists.filter((l) => l.length).length;
  // The small epsilon keeps a product such as 0.8 × 15 from rounding up past a whole number.
  const sharedMin = Math.max(minPages, Math.ceil(share * withText - 1e-9));
  /** @type {Map<string, number>} */
  const pagesWith = new Map();
  for (const blocks of lists)
    for (const key of new Set(blocks.map((b) => b.key)))
      pagesWith.set(key, (pagesWith.get(key) ?? 0) + 1);
  let sharedBlocks = 0;
  for (const n of pagesWith.values()) if (n >= sharedMin) sharedBlocks++;
  const texts = lists.map((blocks) => {
    const own = blocks.map((b) => (pagesWith.get(b.key) ?? 0) < sharedMin);
    const first = own.indexOf(true);
    const last = own.lastIndexOf(true);
    return blocks
      .filter((b, i) => own[i] || (!b.chrome && (first < 0 || (i > first && i < last))))
      .map((b) => b.text)
      .join("\n");
  });
  return { texts, sharedBlocks, sharedMin };
}

// ── Shingles, exact similarity, MinHash ─────────────────────────────────────

/**
 * A text's word shingles (ledger.js shingles(): NFKC, lowercased, Unicode words), cut to the
 * first `max` in reading order.
 * @param {string} text
 * @param {{words?: number, max?: number}} [o]
 * @returns {{set: Set<string>, cut: boolean}}
 */
export function shingleSet(text, { words = SHINGLE_WORDS, max = MAX_SHINGLES } = {}) {
  const all = shingles(text, words);
  if (all.size <= max) return { set: all, cut: false };
  /** @type {Set<string>} */
  const set = new Set();
  for (const sh of all) {
    if (set.size >= max) break;
    set.add(sh);
  }
  return { set, cut: true };
}

/**
 * Exact Jaccard similarity |A ∩ B| / |A ∪ B| of two shingle sets; 0 when either is empty.
 * (ledger.js jaccard() compares two MinHash sketches, an estimate, so it is not used here.)
 * @param {Set<string>} a
 * @param {Set<string>} b
 */
export function exactJaccard(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (big.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** 32-bit FNV-1a over UTF-16 code units. */
const fnv1a = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};
/** A 32-bit avalanche mix (constants as in crawl.js): xor-shifts and odd multiplies, a bijection. */
const mix32 = (x) => {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

/**
 * One 32-bit seed per MinHash lane, drawn from mulberry32(seed).
 * @param {number} seed
 * @param {number} lanes
 */
export function laneSeeds(seed, lanes) {
  const rand = mulberry32(seed);
  const out = new Uint32Array(lanes);
  for (let i = 0; i < lanes; i++) out[i] = Math.floor(rand() * 4294967296) >>> 0;
  return out;
}

/**
 * The MinHash signature of a shingle set: lane i is the least mix(hash(shingle) XOR seed_i).
 * Each lane is a permutation of the 32-bit hash space, so two sets agree on a lane with chance
 * equal to their Jaccard similarity (MMDS §3.3.3).
 * @param {Set<string>} set
 * @param {Uint32Array} seeds
 */
export function signature(set, seeds) {
  const sig = new Uint32Array(seeds.length).fill(0xffffffff);
  for (const sh of set) {
    const h = mix32(fnv1a(sh));
    for (let i = 0; i < seeds.length; i++) {
      const v = mix32(h ^ seeds[i]);
      if (v < sig[i]) sig[i] = v;
    }
  }
  return sig;
}

// ── LSH banding ─────────────────────────────────────────────────────────────

/**
 * The chance that two pages of Jaccard similarity s become a candidate pair with b bands of r
 * rows: 1 − (1 − s^r)^b (MMDS §3.4.2).
 * @param {number} s
 * @param {number} b
 * @param {number} r
 */
export const candidateProbability = (s, b, r) => 1 - (1 - s ** r) ** b;

/**
 * Bands and rows for a threshold t: among r = 1…lanes with b = ⌊lanes / r⌋, those whose miss
 * chance at t, (1 − t^r)^b, is at most maxMiss; of them the one with the highest S-curve
 * threshold (1/b)^(1/r), ties to the larger r. With none under maxMiss, the smallest miss.
 * @param {number} threshold
 * @param {{lanes?: number, maxMiss?: number}} [o]
 * @returns {{bands: number, rows: number, curve: number, miss: number}}
 */
export function lshParams(threshold, { lanes = LSH_LANES, maxMiss = LSH_MAX_MISS } = {}) {
  if (typeof threshold !== "number" || !(threshold > 0 && threshold <= 1))
    throw new RangeError(
      `threshold must be a number above 0 and at most 1, got ${String(threshold)}`,
    );
  if (!Number.isInteger(lanes) || lanes < 1)
    throw new RangeError(`lanes must be a whole number of at least 1, got ${String(lanes)}`);
  /** @type {{bands: number, rows: number, curve: number, miss: number, ok: boolean}|null} */
  let best = null;
  for (let r = 1; r <= lanes; r++) {
    const b = Math.floor(lanes / r);
    const miss = 1 - candidateProbability(threshold, b, r);
    const curve = (1 / b) ** (1 / r);
    const ok = miss <= maxMiss;
    const better =
      !best ||
      (ok && !best.ok) ||
      (ok === best.ok && (ok ? curve >= best.curve : miss < best.miss));
    if (better) best = { bands: b, rows: r, curve, miss, ok };
  }
  const { bands, rows, curve, miss } = /** @type {NonNullable<typeof best>} */ (best);
  return { bands, rows, curve, miss };
}

/**
 * LSH buckets: per band, the pages whose lanes in that band are all equal. Returns every bucket
 * of two or more pages (indices into `signatures`, ascending), band by band.
 * @param {Uint32Array[]} signatures
 * @param {{bands: number, rows: number}} p
 * @returns {number[][]}
 */
export function lshBuckets(signatures, { bands, rows }) {
  const out = [];
  for (let j = 0; j < bands; j++) {
    /** @type {Map<string, number[]>} */
    const byBand = new Map();
    signatures.forEach((sig, i) => {
      const key = sig.subarray(j * rows, j * rows + rows).join(",");
      const list = byBand.get(key);
      if (list) list.push(i);
      else byBand.set(key, [i]);
    });
    for (const list of byBand.values()) if (list.length > 1) out.push(list);
  }
  return out;
}

// ── Canonicals ──────────────────────────────────────────────────────────────

const BASE = "http://site.invalid/";

/** Percent-decode; a malformed escape keeps the text as written. */
const decodePath = (s) => {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    if (e instanceof URIError) return s;
    throw e;
  }
};

/** A URL object for `href` against `base`, or null when it does not parse. */
const parseUrl = (href, base) => {
  try {
    return new URL(href, base);
  } catch (e) {
    if (e instanceof TypeError) return null;
    throw e;
  }
};

/**
 * A path in loose form, for matching a canonical to a page: no query or fragment,
 * percent-decoded, `/index.html`, `.html` and trailing slashes folded. `/a/`, `/a`,
 * `/a.html` and `/a/index.html` are all `/a`.
 * @param {string} path
 */
export function pathKey(path) {
  let p = String(path);
  const q = p.search(/[?#]/);
  if (q >= 0) p = p.slice(0, q);
  p = decodePath(p);
  const lower = p.toLowerCase();
  if (lower.endsWith("/index.html")) p = p.slice(0, -10);
  else if (lower.endsWith("/index.htm")) p = p.slice(0, -9);
  else if (lower.endsWith(".html")) p = p.slice(0, -5);
  else if (lower.endsWith(".htm")) p = p.slice(0, -4);
  let end = p.length;
  while (end > 1 && p[end - 1] === "/") end--;
  p = p.slice(0, end);
  return p.startsWith("/") ? p : `/${p}`;
}

/**
 * What each page's canonical names: `#j` for page j (its own index when it has none or names
 * itself), or `ext:<path>` for an address outside the pages read. Matched by exact path first,
 * then by pathKey(); hosts are not compared.
 * @param {{where: string}[]} pages
 * @param {(string|null)[]} hrefs
 */
function canonicalTargets(pages, hrefs) {
  /** @type {Map<string, number>} */
  const exact = new Map();
  /** @type {Map<string, number>} */
  const loose = new Map();
  const own = pages.map((p, i) => {
    const url = parseUrl(p.where, BASE);
    const path = url ? url.pathname : p.where;
    const key = pathKey(path);
    if (!exact.has(path)) exact.set(path, i);
    if (!loose.has(key)) loose.set(key, i);
    return { url, path, key };
  });
  return hrefs.map((href, i) => {
    if (!href) return `#${i}`;
    const url = parseUrl(href, own[i].url ?? BASE);
    if (!url) return `#${i}`;
    if (url.pathname === own[i].path) return `#${i}`;
    const j = exact.get(url.pathname);
    if (j !== undefined) return `#${j}`;
    const key = pathKey(url.pathname);
    if (key === own[i].key) return `#${i}`;
    const k = loose.get(key);
    return k !== undefined ? `#${k}` : `ext:${key}`;
  });
}

// ── The check ───────────────────────────────────────────────────────────────

/** A whole number in [min, ∞), or the default; anything else throws naming the option. */
function whole(o, name, fallback, min) {
  const v = o[name] ?? fallback;
  if (!Number.isInteger(v) || v < min)
    throw new RangeError(`${name} must be a whole number of at least ${min}, got ${String(v)}`);
  return v;
}

/** The options of dupeFindings(), checked. */
function options(opts) {
  const o = opts ?? {};
  const threshold = o.threshold ?? SIMILARITY;
  if (typeof threshold !== "number" || !(threshold > 0 && threshold <= 1))
    throw new RangeError(
      `threshold must be a number above 0 and at most 1, got ${String(threshold)}`,
    );
  const seed = o.seed ?? DEFAULT_SEED;
  if (typeof seed !== "number" || !Number.isFinite(seed))
    throw new TypeError(`seed must be a finite number, got ${String(seed)}`);
  const share = o.share ?? BOILERPLATE_SHARE;
  if (typeof share !== "number" || !(share > 0 && share <= 1))
    throw new RangeError(`share must be a number above 0 and at most 1, got ${String(share)}`);
  return {
    threshold,
    seed,
    share,
    minPages: whole(o, "minPages", BOILERPLATE_MIN_PAGES, 2),
    maxPages: whole(o, "maxPages", MAX_PAGES, 1),
    maxTextChars: whole(o, "maxTextChars", MAX_TEXT_CHARS, 1),
    maxShingles: whole(o, "maxShingles", MAX_SHINGLES, 1),
    maxChecks: whole(o, "maxChecks", MAX_CHECKS, 1),
  };
}

/** A similarity shown with two decimals, never rounded up past what was measured. */
const show = (j) => (Math.floor(j * 100 + 1e-9) / 100).toFixed(2);

/**
 * Near-duplicate findings for a site read by readFolder() or readUrl(), as an extra check for
 * audit(site, { extra }).
 * @param {{pages?: {where: string, html: string|null}[], totalPages?: number}} site
 * @param {{threshold?: number, seed?: number, share?: number, minPages?: number, maxPages?: number, maxTextChars?: number, maxShingles?: number, maxChecks?: number}|null} [opts]
 */
export function dupeFindings(site, opts = {}) {
  const o = options(opts);
  /** @type {{level: "error"|"warn"|"info", check: string, message: string, source: string, where?: string[], pillar: "seo"}[]} */
  const findings = [];
  const add = (level, message, source, where) =>
    findings.push({
      level,
      check: "near-duplicates",
      message,
      source,
      ...(where?.length ? { where } : {}),
      pillar: "seo",
    });

  // Each address once, then the page cap.
  const given = Array.isArray(site?.pages) ? site.pages : [];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {{where: string, html: any}[]} */
  const pages = [];
  let repeated = 0;
  for (const p of given) {
    const where = String(p?.where ?? "");
    if (seen.has(where)) {
      repeated++;
      continue;
    }
    seen.add(where);
    pages.push({ where, html: p?.html });
  }
  const read = pages.slice(0, o.maxPages);

  // Text, boilerplate, shingles.
  const parsed = read.map((p) => pageBlocks(p.html, { maxChars: o.maxTextChars }));
  const { texts, sharedBlocks, sharedMin } = removeBoilerplate(
    parsed.map((x) => x.blocks),
    o,
  );
  const sets = texts.map((t) => shingleSet(t, { words: SHINGLE_WORDS, max: o.maxShingles }));
  /** Page index of each compared page; the work below runs on positions in this list. */
  const compared = [];
  sets.forEach((s, i) => {
    if (s.set.size) compared.push(i);
  });
  const canon = canonicalTargets(
    read,
    parsed.map((x) => x.canonical),
  );
  const canonicalized = canon.filter((c, i) => c !== `#${i}`).length;

  // Candidates by LSH, checked exactly, joined with union-find.
  const { bands, rows } = lshParams(o.threshold);
  const seeds = laneSeeds(o.seed, bands * rows);
  const buckets = lshBuckets(
    compared.map((i) => signature(sets[i].set, seeds)),
    { bands, rows },
  );
  const n = compared.length;
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const size = new Int32Array(n).fill(1);
  const find = (x) => {
    let r = x;
    while (parent[r] !== r) {
      parent[r] = parent[parent[r]];
      r = parent[r];
    }
    return r;
  };
  const union = (a, b) => {
    let ra = find(a);
    let rb = find(b);
    if (ra === rb) return;
    if (size[ra] < size[rb]) [ra, rb] = [rb, ra];
    parent[rb] = ra;
    size[ra] += size[rb];
  };
  const canonOf = (x) => canon[compared[x]];
  const exempt = (a, b) =>
    canonOf(a) === canonOf(b) ||
    canonOf(a) === `#${compared[b]}` ||
    canonOf(b) === `#${compared[a]}`;
  /** Pairs checked and found below the threshold, as lo * n + hi. */
  /** @type {Set<number>} */
  const below = new Set();
  /** @type {{a: number, b: number, j: number}[]} */
  const edges = [];
  let checks = 0;
  let capHit = false;
  walk: for (const bucket of buckets) {
    // Pages whose canonicals name the same page are exempt from each other, so only pairs
    // across these groups are walked: a thousand copies naming one original cost nothing.
    /** @type {Map<string, number[]>} */
    const byCanon = new Map();
    for (const x of bucket) {
      const list = byCanon.get(canonOf(x));
      if (list) list.push(x);
      else byCanon.set(canonOf(x), [x]);
    }
    if (byCanon.size < 2) continue;
    let roots = new Set(bucket.map(find)).size;
    if (roots < 2) continue;
    const groups = [...byCanon.values()];
    pairs: for (let g = 0; g < groups.length; g++)
      for (let h = g + 1; h < groups.length; h++)
        for (const a of groups[g])
          for (const b of groups[h]) {
            if (find(a) === find(b) || exempt(a, b)) continue;
            const lo = Math.min(a, b);
            const hi = Math.max(a, b);
            const key = lo * n + hi;
            if (below.has(key)) continue;
            if (checks >= o.maxChecks) {
              capHit = true;
              break walk;
            }
            checks++;
            const j = exactJaccard(sets[compared[lo]].set, sets[compared[hi]].set);
            if (j < o.threshold) {
              below.add(key);
              continue;
            }
            union(lo, hi);
            edges.push({ a: lo, b: hi, j });
            if (--roots < 2) break pairs;
          }
  }

  // Groups of two or more pages, largest first, then by first page.
  /** @type {Map<number, {members: number[], min: number, max: number}>} */
  const byRoot = new Map();
  for (let x = 0; x < n; x++) {
    const r = find(x);
    const g = byRoot.get(r) ?? { members: [], min: 1, max: 0 };
    g.members.push(x);
    byRoot.set(r, g);
  }
  for (const e of edges) {
    const g = /** @type {{members: number[], min: number, max: number}} */ (byRoot.get(find(e.a)));
    g.min = Math.min(g.min, e.j);
    g.max = Math.max(g.max, e.j);
  }
  const groups = [...byRoot.values()]
    .filter((g) => g.members.length > 1)
    .sort((a, b) => b.members.length - a.members.length || a.members[0] - b.members[0])
    .map((g) => ({
      pages: g.members.map((x) => read[compared[x]].where),
      min: g.min,
      max: g.max,
    }));

  for (const g of groups) {
    const range = show(g.min) === show(g.max) ? show(g.min) : `${show(g.min)}–${show(g.max)}`;
    const more = g.pages.length > LIST_MAX ? ` The first ${LIST_MAX} are listed.` : "";
    add(
      "warn",
      `${g.pages.length} pages have nearly the same main text: word ${SHINGLE_WORDS}-shingle Jaccard similarity ${range} between the pairs that link them (threshold ${o.threshold}), after removing the text most pages share.${more} Google clusters pages whose primary content is very similar and shows one of them. Duplicate content alone is not a spam-policy violation, but Google's spam policies name many pages made mainly to rank with little value to users (scaled content abuse) and substantially similar pages aimed at regions or cities (doorway abuse). Merge them, give each page content of its own, or point a rel="canonical" at the original.`,
      SRC.canonicalization,
      g.pages.slice(0, LIST_MAX),
    );
  }

  const empty = read.length - n;
  if (pages.length) {
    const total = typeof site?.totalPages === "number" ? site.totalPages : given.length;
    add(
      "info",
      `compared ${n} of ${pages.length} page(s) for near-duplicates: word ${SHINGLE_WORDS}-shingle Jaccard similarity of at least ${o.threshold}, candidates from MinHash with ${bands} bands of ${rows} rows (seed ${o.seed}), ${checks} pair(s) checked exactly.${
        sharedBlocks
          ? ` ${sharedBlocks} text block(s) found on at least ${sharedMin} pages (navigation, footer and the like) were left out.`
          : ""
      }${empty ? ` ${empty} page(s) had no text to compare.` : ""}${
        canonicalized
          ? ` ${canonicalized} page(s) name another page as canonical; pairs a canonical settles are not reported. Canonicals are matched by path only, ignoring the host, so a canonical on another domain with the same path counts as settled.`
          : ""
      }${total > given.length ? ` Only ${given.length} of ${total} pages of the site were read.` : ""}`,
      SRC.method,
    );
  }

  const capped = {
    pages: pages.length - read.length,
    text: parsed.filter((x) => x.cut).length,
    shingles: sets.filter((x) => x.cut).length,
    checks: capHit,
  };
  const cuts = [
    capped.pages && `only the first ${read.length} of ${pages.length} pages were compared`,
    capped.text && `text was cut at ${o.maxTextChars} characters on ${capped.text} page(s)`,
    capped.shingles &&
      `only the first ${o.maxShingles} shingles were used on ${capped.shingles} page(s)`,
    capped.checks && `exact checks stopped at ${o.maxChecks}`,
  ].filter(Boolean);
  // A cut page is compared by its start alone: two long pages that share their first
  // maxShingles shingles score 1.0 however different the rest is, so a group can be wrong.
  const startOnly = capped.text || capped.shingles;
  if (cuts.length)
    add(
      "info",
      `the near-duplicate check was cut short, so groups may be missing or incomplete${
        startOnly ? ", or wrongly reported" : ""
      }: ${cuts.join("; ")}.${
        startOnly
          ? " A cut page is compared by its start only, so two long pages that begin with the same text are reported as near-duplicates even when the rest differs."
          : ""
      }`,
      SRC.method,
    );

  return {
    findings,
    summary: {
      pages: pages.length,
      repeated,
      compared: n,
      empty,
      sharedBlocks,
      sharedMin,
      canonicalized,
      threshold: o.threshold,
      shingleWords: SHINGLE_WORDS,
      bands,
      rows,
      seed: o.seed,
      checks,
      pairs: edges.length,
      groups,
      capped,
    },
  };
}

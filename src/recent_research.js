// research recent — what happened on a topic in the last N days, with every claim weighed
// by evidence rather than by noise. Popular "last 30 days" skills rank by hand-tuned engagement
// and keep undated items; this one treats each item as a REPORT and asks how well-supported the
// story behind it is. The rules, each a formula below:
//   1. Verify before relaying — a story backed by a single chain is labelled unverified and
//      listed for checking, never stated as fact.
//   2. Provenance chains — copies of one origin (near-duplicate text, or the same domain and
//      author) are ONE chain. A hundred reposts of one post are one report, not a hundred.
//   3. Independent corroboration — support = 1 − Π(1 − p·r) over independent chains (noisy-OR),
//      p the origin's reliability, r its recency weight.
//   4. Reliability is earned — each domain carries a Beta(α, β) posterior updated by recorded
//      verification outcomes (`recordOutcome`), starting from a modest per-kind prior.
//   5. Popularity is not evidence — engagement only orders discovery between equally supported
//      stories; it never adds support.
//   6. No knowledge, no claim — an undated item cannot be placed in the window and is excluded
//      (counted, not silently kept).
//   7. The later word supersedes — a correction, retraction or update in a story supersedes the
//      reports before it; the brief says so.
//   8. A fair hearing — a story whose reports disagree is shown as contested with both sides,
//      and no single origin may dominate the brief (MMR diversity, per-origin cap).
// Pure apart from the reliability file (in the project's state folder, BRAND.dir) and the optional
// keyless Hacker News fetch.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "./brand.js";
import { jaccard, sketch } from "./minhash.js";

export const RESEARCH_DEFAULTS = Object.freeze({
  days: 30,
  halfLifeDays: 7, // recency weight 2^(-age/halfLife)
  sameStory: 0.35, // MinHash Jaccard at or above which two reports tell the same story
  copy: 0.7, // at or above which a report is a copy of another (same chain)
  corroborated: 0.75, // support needed, with ≥ 2 independent chains, to call a story corroborated
  mmrLambda: 0.75,
  perOriginCap: 2,
  top: 12,
});

/** Prior reliability per kind of source: Beta(α, β), mean α/(α+β). A modest start; outcomes move it. */
export const KIND_PRIORS = Object.freeze({
  paper: [8, 2],
  official: [8, 2],
  news: [6, 3],
  forum: [4, 4],
  web: [4, 4],
  social: [3, 5],
});

const CORRECTION =
  /\b(correction|corrected|retract(?:ed|ion)|update[ds]?:|clarif(?:y|ied|ication)|errat(?:um|a))\b/i;
const DISPUTE =
  /\b(false|debunk(?:ed)?|denied|denies|not true|fake|hoax|misleading|disputed?|refuted?)\b/i;

const domainOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "unknown";
  }
};
const tokens = (s) =>
  String(s ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 2);

// ── reliability (rule 4) ──────────────────────────────────────────────────────────────

const relFile = (root) => join(root, BRAND.dir, "research", "reliability.json");
export function readReliability(root) {
  return root && existsSync(relFile(root)) ? JSON.parse(readFileSync(relFile(root), "utf8")) : {};
}
/** Record that a domain's report was confirmed (true) or contradicted (false) by later checking. */
export function recordOutcome(root, domain, confirmed) {
  const all = readReliability(root);
  const d = String(domain)
    .toLowerCase()
    .replace(/^www\./, "");
  const e = (all[d] ??= { confirmed: 0, contradicted: 0 });
  if (confirmed) e.confirmed++;
  else e.contradicted++;
  mkdirSync(join(relFile(root), ".."), { recursive: true });
  writeFileSync(`${relFile(root)}.tmp`, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(`${relFile(root)}.tmp`, relFile(root));
  return { domain: d, ...e, reliability: reliabilityOf(d, "web", all) };
}
/** Posterior mean reliability of a domain: (α + confirmed) / (α + β + confirmed + contradicted). */
export function reliabilityOf(domain, kind, table = {}) {
  const [a, b] = KIND_PRIORS[kind] ?? KIND_PRIORS.web;
  const e = table[domain] ?? { confirmed: 0, contradicted: 0 };
  return (a + e.confirmed) / (a + b + e.confirmed + e.contradicted);
}

// ── the pipeline ──────────────────────────────────────────────────────────────────────

/**
 * Normalise items and apply the dated window (rule 6). An item is
 * {url, title, text?, author?, kind?, publishedAt, engagement?}.
 */
export function windowItems(items, { days, now }) {
  const kept = [];
  let undated = 0,
    outside = 0;
  for (const it of items ?? []) {
    const at = Date.parse(it?.publishedAt ?? "");
    if (!Number.isFinite(at)) {
      undated++;
      continue;
    }
    const age = (now - at) / 86400000;
    if (age < 0 || age > days) {
      outside++;
      continue;
    }
    const text = `${it.title ?? ""}\n${it.text ?? ""}`.slice(0, 4000);
    kept.push({
      url: String(it.url ?? ""),
      title: String(it.title ?? "").slice(0, 300),
      text,
      author: String(it.author ?? "").toLowerCase(),
      kind: KIND_PRIORS[it.kind] ? it.kind : "web",
      domain: domainOf(it.url),
      at,
      ageDays: age,
      engagement: Math.max(0, Number(it.engagement) || 0),
      sketch: sketch(text),
      correction: CORRECTION.test(text),
      dispute: DISPUTE.test(text),
    });
  }
  return { kept, undated, outside };
}

/** Group reports into stories (single-link on MinHash similarity), newest first inside. */
export function groupStories(reports, sameStory = RESEARCH_DEFAULTS.sameStory) {
  const parent = reports.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < reports.length; i++)
    for (let j = i + 1; j < reports.length; j++)
      if (jaccard(reports[i].sketch, reports[j].sketch) >= sameStory) parent[find(i)] = find(j);
  const groups = new Map();
  reports.forEach((r, i) => {
    const k = find(i);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  });
  return [...groups.values()].map((g) => g.sort((a, b) => b.at - a.at));
}

/**
 * Rule 2: the independent chains of a story — copies and same-origin reports collapse.
 * @param {any[]} story
 * @param {number} [copy]
 */
export function chainsOf(story, copy = RESEARCH_DEFAULTS.copy) {
  const chains = [];
  for (const r of [...story].sort((a, b) => a.at - b.at)) {
    const origin = `${r.domain}|${r.author}`;
    const same = chains.find(
      (c) => c.origins.has(origin) || c.reports.some((x) => jaccard(x.sketch, r.sketch) >= copy),
    );
    if (same) {
      same.reports.push(r);
      same.origins.add(origin);
    } else chains.push({ reports: [r], origins: new Set([origin]) });
  }
  return chains;
}

/**
 * Weigh one story: support by noisy-OR over independent chains (rule 3), status (rules 1, 7, 8).
 * @param {any[]} story
 * @param {{halfLifeDays: number, corroborated: number, copy: number, reliability: Record<string, any>}} o
 */
export function weighStory(story, o) {
  const chains = chainsOf(story, o.copy).map((c) => {
    const first = c.reports[0];
    const p = Math.max(...c.reports.map((r) => reliabilityOf(r.domain, r.kind, o.reliability)));
    const r = Math.max(...c.reports.map((x) => 2 ** (-x.ageDays / o.halfLifeDays)));
    return {
      origin: `${first.domain}${first.author ? ` (${first.author})` : ""}`,
      first: first.url,
      at: new Date(first.at).toISOString(),
      copies: c.reports.length,
      p,
      r,
      dispute: c.reports.some((x) => x.dispute),
    };
  });
  const support = 1 - chains.reduce((acc, c) => acc * (1 - c.p * c.r), 1);
  const disputing = chains.filter((c) => c.dispute);
  const latest = story[0];
  const status =
    disputing.length && disputing.length < chains.length
      ? "contested"
      : latest.correction && story.length > 1
        ? "superseded"
        : chains.length >= 2 && support >= o.corroborated
          ? "corroborated"
          : chains.length === 1
            ? "unverified"
            : "weak";
  return {
    title: latest.title || story.find((x) => x.title)?.title || "(untitled)",
    status,
    support: Math.round(support * 1000) / 1000,
    chains,
    reports: story.length,
    latest: new Date(latest.at).toISOString(),
    superseding: status === "superseded" ? latest.url : null,
    sides:
      status === "contested"
        ? {
            disputing: disputing.map((c) => c.origin),
            affirming: chains.filter((c) => !c.dispute).map((c) => c.origin),
          }
        : null,
    engagement: story.reduce((a, x) => a + x.engagement, 0),
    terms: new Set(story.flatMap((x) => tokens(x.text))),
  };
}

function relevance(topicTerms, story) {
  if (!topicTerms.length) return 1;
  return topicTerms.filter((t) => story.terms.has(t)).length / topicTerms.length;
}
const overlap = (a, b) => {
  let n = 0;
  for (const t of a.terms) if (b.terms.has(t)) n++;
  return n / Math.max(1, Math.min(a.terms.size, b.terms.size));
};

/**
 * The brief: stories ranked by relevance × support × freshness (popularity only breaks ties,
 * rule 5), diversified by MMR with a per-origin cap (rule 8).
 * @param {string} topic
 * @param {any[]} items
 * @param {Record<string, any>} [opts] RESEARCH_DEFAULTS overrides, plus now and reliability
 * @returns {any}
 */
export function researchRecent(topic, items, opts = {}) {
  const o = { ...RESEARCH_DEFAULTS, now: Date.now(), reliability: {}, ...opts };
  const { kept, undated, outside } = windowItems(items, o);
  const topicTerms = [...new Set(tokens(topic))];
  const stories = groupStories(kept, o.sameStory)
    .map((s) => weighStory(s, o))
    .map((s) => /** @type {any} */ ({ ...s, relevance: relevance(topicTerms, s), score: 0 }))
    .filter((s) => s.relevance > 0);
  const fresh = (s) => 2 ** (-((o.now - Date.parse(s.latest)) / 86400000) / o.halfLifeDays);
  for (const s of stories) s.score = s.relevance * s.support * (0.5 + 0.5 * fresh(s));
  const pool = [...stories].sort((a, b) => b.score - a.score || b.engagement - a.engagement);
  const chosen = [];
  const perOrigin = new Map();
  while (pool.length && chosen.length < o.top) {
    let best = -1,
      bestVal = -Infinity;
    pool.forEach((s, i) => {
      const capped = s.chains.every((c) => (perOrigin.get(c.origin) ?? 0) >= o.perOriginCap);
      if (capped) return;
      const sim = chosen.length ? Math.max(...chosen.map((c) => overlap(s, c))) : 0;
      const val = o.mmrLambda * s.score - (1 - o.mmrLambda) * sim;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    });
    if (best < 0) break;
    const [s] = pool.splice(best, 1);
    chosen.push(s);
    for (const c of s.chains) perOrigin.set(c.origin, (perOrigin.get(c.origin) ?? 0) + 1);
  }
  /** @type {(s: any) => any} */
  const strip = ({ terms: _t, ...s }) => ({
    ...s,
    chains: s.chains.map((c) => ({
      ...c,
      p: Math.round(c.p * 100) / 100,
      r: Math.round(c.r * 100) / 100,
    })),
  });
  const brief = chosen.map(strip);
  return {
    topic,
    window: {
      days: o.days,
      from: new Date(o.now - o.days * 86400000).toISOString(),
      to: new Date(o.now).toISOString(),
    },
    counted: {
      items: (items ?? []).length,
      inWindow: kept.length,
      undated,
      outside,
      stories: stories.length,
    },
    brief,
    verifyFirst: brief
      .filter((s) => s.status === "unverified" || s.status === "weak")
      .map((s) => ({ title: s.title, check: s.chains.map((c) => c.first) })),
  };
}

/**
 * Keyless source: Hacker News stories and comments via the public Algolia API.
 * @param {string} topic
 * @param {{days?: number, now?: number, fetchImpl?: typeof fetch, hits?: number}} [opts]
 */
export async function fetchHackerNews(
  topic,
  { days = 30, now = Date.now(), fetchImpl = fetch, hits = 50 } = {},
) {
  const since = Math.floor((now - days * 86400000) / 1000);
  const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(topic)}&tags=story&numericFilters=created_at_i>${since}&hitsPerPage=${Math.min(100, hits)}`;
  const res = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Hacker News search failed (${res.status})`);
  const body = await res.json();
  return (body.hits ?? []).map((h) => ({
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    title: h.title ?? "",
    text: h.story_text ?? "",
    author: h.url ? "" : (h.author ?? ""),
    kind: "forum",
    publishedAt: h.created_at,
    engagement: (h.points ?? 0) + (h.num_comments ?? 0),
  }));
}

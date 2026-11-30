// forge discover-audit — can search engines and AI answer engines find, read and cite a site?
// It reads a site's own files (a folder, or a loopback URL; --remote for a public one) and
// checks robots.txt for each crawler by its vendor-documented token, the sitemap, llms.txt
// (a proposal), each page's title, description, canonical, Open Graph and noindex, its
// structured data (Organization/LocalBusiness, Article with author and dates, FAQPage), name,
// phone and address consistency, and answer-ready content. Every finding cites its source and
// belongs to one of five pillars (PILLARS); other modules add checks through audit()'s `extra`.
// `track` keeps a dated log of where the brand appeared for a query, entered by a person or
// an agent; forgekit sends no queries to any search engine or AI itself.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

/** The date each crawler token and rule below was checked against its vendor's page. */
export const CHECKED = "2026-11-29";

const SRC = {
  google: "https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers",
  bing: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0",
  openai: "https://developers.openai.com/api/docs/bots",
  anthropic:
    "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler",
  perplexity: "https://docs.perplexity.ai/guides/bots",
  apple: "https://support.apple.com/en-us/119829",
  ccbot: "https://commoncrawl.org/ccbot",
  robots: "https://www.rfc-editor.org/rfc/rfc9309",
  sitemap: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap",
  llms: "https://llmstxt.org/",
  title: "https://developers.google.com/search/docs/appearance/title-link",
  snippet: "https://developers.google.com/search/docs/appearance/snippet",
  canonical:
    "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls",
  noindex: "https://developers.google.com/search/docs/crawling-indexing/block-indexing",
  structured:
    "https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data",
  organization: "https://developers.google.com/search/docs/appearance/structured-data/organization",
  local: "https://developers.google.com/search/docs/appearance/structured-data/local-business",
  article: "https://developers.google.com/search/docs/appearance/structured-data/article",
  ogp: "https://ogp.me/",
  lang: "https://developers.google.com/search/docs/specialty/international/localized-versions",
  helpful: "https://developers.google.com/search/docs/fundamentals/creating-helpful-content",
  // Checked 2026-11-30: Google Search ignores AI text files such as llms.txt, and structured
  // data is not required for its generative AI features.
  aiGuide: "https://developers.google.com/search/docs/fundamentals/ai-optimization-guide",
  // Checked 2026-11-30: FAQ rich results are no longer shown in Google Search (from 2026-05-07).
  faq: "https://developers.google.com/search/docs/appearance/structured-data/faqpage",
};

/**
 * Crawlers by the robots.txt token each vendor documents. `search` puts pages in a search
 * engine; `ai-search` lets an AI answer engine show and cite them; `training` (or a control
 * token) governs model training only; `user` fetches a page a person asked about.
 */
export const CRAWLERS = [
  {
    token: "Googlebot",
    owner: "Google",
    kind: "search",
    what: "Google Search",
    source: SRC.google,
  },
  { token: "Bingbot", owner: "Microsoft", kind: "search", what: "Bing search", source: SRC.bing },
  {
    token: "Applebot",
    owner: "Apple",
    kind: "search",
    what: "Spotlight, Siri and Safari suggestions",
    source: SRC.apple,
  },
  {
    token: "OAI-SearchBot",
    owner: "OpenAI",
    kind: "ai-search",
    what: "ChatGPT search results",
    source: SRC.openai,
  },
  {
    token: "Claude-SearchBot",
    owner: "Anthropic",
    kind: "ai-search",
    what: "search results in Claude",
    source: SRC.anthropic,
  },
  {
    token: "PerplexityBot",
    owner: "Perplexity",
    kind: "ai-search",
    what: "Perplexity search results",
    source: SRC.perplexity,
  },
  {
    token: "GPTBot",
    owner: "OpenAI",
    kind: "training",
    what: "training OpenAI's models",
    source: SRC.openai,
  },
  {
    token: "ClaudeBot",
    owner: "Anthropic",
    kind: "training",
    what: "content that may train Anthropic's models",
    source: SRC.anthropic,
  },
  {
    token: "Google-Extended",
    owner: "Google",
    kind: "training",
    what: "Gemini training and grounding (a control token: it does not crawl and does not affect Search)",
    source: SRC.google,
  },
  {
    token: "Applebot-Extended",
    owner: "Apple",
    kind: "training",
    what: "training Apple's models (a control token: it does not crawl)",
    source: SRC.apple,
  },
  {
    token: "CCBot",
    owner: "Common Crawl",
    kind: "training",
    what: "Common Crawl's open web dataset",
    source: SRC.ccbot,
  },
  {
    token: "ChatGPT-User",
    owner: "OpenAI",
    kind: "user",
    what: "pages a ChatGPT user asks for (OpenAI: robots.txt rules may not apply)",
    source: SRC.openai,
  },
  {
    token: "Claude-User",
    owner: "Anthropic",
    kind: "user",
    what: "pages a Claude user asks for",
    source: SRC.anthropic,
  },
  {
    token: "Perplexity-User",
    owner: "Perplexity",
    kind: "user",
    what: "pages a Perplexity user asks for (Perplexity: it generally ignores robots.txt)",
    source: SRC.perplexity,
  },
];

// ── robots.txt (RFC 9309) ───────────────────────────────────────────────────

/** Groups of user agents with their allow/disallow rules, and the Sitemap lines. */
export function parseRobots(text) {
  /** @type {{agents: string[], rules: {allow: boolean, path: string}[]}[]} */
  const groups = [];
  const sitemaps = [];
  let cur = null;
  let agentLine = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !agentLine) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      agentLine = true;
    } else if (key === "allow" || key === "disallow") {
      if (cur && val) cur.rules.push({ allow: key === "allow", path: val });
      agentLine = false;
    } else if (key === "sitemap") {
      if (val) sitemaps.push(val);
    } else agentLine = false;
  }
  return { groups, sitemaps };
}

const pattern = (p) =>
  new RegExp(
    `^${p
      .replace(/[.+?^{}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\\?\$$/, "$")}`,
  );

/**
 * Whether `token` may fetch `path`: its own groups (matched case-insensitively), else `*`;
 * the longest matching rule wins and Allow wins a tie.
 * @returns {{allowed: boolean, group: "own"|"*"|"none", rule: string|null, someBlocked: boolean}}
 */
export function robotsAllows(robots, token, path = "/") {
  const t = token.toLowerCase();
  let groups = robots.groups.filter((g) => g.agents.includes(t));
  let group = /** @type {"own"|"*"|"none"} */ ("own");
  if (!groups.length) {
    groups = robots.groups.filter((g) => g.agents.includes("*"));
    group = groups.length ? "*" : "none";
  }
  const rules = groups.flatMap((g) => g.rules);
  let best = null;
  for (const r of rules) {
    if (!pattern(r.path).test(path)) continue;
    if (
      !best ||
      r.path.length > best.path.length ||
      (r.path.length === best.path.length && r.allow)
    )
      best = r;
  }
  return {
    allowed: !best || best.allow,
    group,
    rule: best ? `${best.allow ? "Allow" : "Disallow"}: ${best.path}` : null,
    someBlocked: rules.some((r) => !r.allow),
  };
}

// ── HTML, read in one linear pass (no parser dependency) ────────────────────

/** Decode the common entities; a numeric one outside Unicode is left as written. */
const decode = (s) =>
  String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(x[0-9a-f]{1,8}|\d{1,10});/gi, (all, n) => {
      const c = n[0].toLowerCase() === "x" ? Number.parseInt(n.slice(1), 16) : Number(n);
      return Number.isInteger(c) && c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : all;
    })
    .replace(/&amp;/g, "&");

/** Text without tags, in one pass: each `<` jumps to the next `>`; an unclosed one ends it. */
const text = (html) => {
  const s = String(html);
  let out = "";
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += `${s.slice(i, lt)} `;
    const gt = s.indexOf(">", lt + 1);
    if (gt < 0) break;
    i = gt + 1;
  }
  return decode(out).replace(/\s+/g, " ").trim();
};

/** Attributes of one tag's inside, names lowercased. */
export function attrs(s) {
  /** @type {Record<string, string>} */
  const out = {};
  const inside = String(s).slice(0, 4096);
  for (const m of inside.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

/**
 * One pass over a page: its tags in order (name, closing or not, the text inside the tag,
 * offsets), with comments skipped and the raw text of script and style kept. Every search
 * starts where the last one ended, and an unclosed comment, tag or script ends the scan, so a
 * hostile page costs time in proportion to its size.
 * @returns {{tags: {name: string, close: boolean, inside: string, start: number, end: number, raw?: string}[], visible: string}}
 */
export function scan(html) {
  const s = String(html);
  const tags = [];
  const keep = [];
  let i = 0;
  let gt = -1;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;
    if (s.startsWith("<!--", lt)) {
      const e = s.indexOf("-->", lt + 4);
      keep.push(s.slice(i, lt));
      if (e < 0) {
        i = s.length;
        break;
      }
      i = e + 3;
      continue;
    }
    if (gt <= lt) gt = s.indexOf(">", lt + 1);
    if (gt < 0) break;
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9-]{0,30})/.exec(s.slice(lt, Math.min(gt, lt + 40)));
    if (!m) {
      keep.push(s.slice(i, lt + 1));
      i = lt + 1;
      continue;
    }
    const name = m[2].toLowerCase();
    const tag = {
      name,
      close: m[1] === "/",
      inside: s.slice(lt + m[0].length, gt),
      start: lt,
      end: gt + 1,
    };
    tags.push(tag);
    keep.push(s.slice(i, gt + 1));
    i = gt + 1;
    if (!tag.close && (name === "script" || name === "style")) {
      const re = name === "script" ? /<\/script/gi : /<\/style/gi;
      re.lastIndex = i;
      const e = re.exec(s);
      if (!e) {
        tag.raw = s.slice(i);
        i = s.length;
        break;
      }
      tag.raw = s.slice(i, e.index);
      keep.push(" ");
      i = e.index;
    }
  }
  if (i < s.length) keep.push(s.slice(i));
  return { tags, visible: keep.join("") };
}

/** What a page says about itself, for search engines and answer engines. */
export function readPage(html) {
  const s = String(html);
  const { tags, visible } = scan(s);
  const opens = (name) => tags.filter((t) => t.name === name && !t.close);
  const ld = opens("script")
    .filter((t) => /application\/ld\+json/i.test(attrs(t.inside).type ?? ""))
    .map((t) => t.raw ?? "");
  const metas = opens("meta").map((t) => attrs(t.inside));
  const meta = (key) => {
    const m = metas.find((a) => (a.name ?? a.property ?? "").toLowerCase() === key);
    return m ? (m.content ?? "").trim() : null;
  };
  const canonical = opens("link")
    .map((t) => attrs(t.inside))
    .find((a) => (a.rel ?? "").toLowerCase().split(/\s+/).includes("canonical"));
  // Elements by their open and close tags, in one walk: title, h1-h6 and p.
  const spans = { title: [], h: [], p: [] };
  const openAt = {};
  for (const t of tags) {
    const key =
      t.name === "title" ? "title" : /^h[1-6]$/.test(t.name) ? t.name : t.name === "p" ? "p" : null;
    if (!key) continue;
    if (!t.close) openAt[key] = t;
    else if (openAt[key]) {
      const o = openAt[key];
      const span = { name: key, start: o.start, from: o.end, to: t.start, end: t.end };
      if (key === "title") spans.title.push(span);
      else if (key === "p") spans.p.push(span);
      else spans.h.push(span);
      openAt[key] = null;
    }
  }
  const headings = spans.h.map((h) => ({
    level: Number(h.name[1]),
    text: text(s.slice(h.from, h.to)),
    start: h.start,
    end: h.end,
  }));
  // A question heading is answered directly when the next paragraph (before the next heading)
  // starts with a sentence of at most 40 words.
  let pi = 0;
  const questions = [];
  headings.forEach((h, n) => {
    while (pi < spans.p.length && spans.p[pi].start < h.end) pi++;
    if (h.level < 2 || !/\?\s*$/.test(h.text)) return;
    const next = headings[n + 1];
    const p = spans.p[pi] && (!next || spans.p[pi].start < next.start) ? spans.p[pi] : null;
    const first = p ? (text(s.slice(p.from, p.to)).split(/(?<=[.!?])\s/)[0] ?? "") : "";
    questions.push({ q: h.text, answered: Boolean(first) && first.split(/\s+/).length <= 40 });
  });
  const tel = opens("a")
    .map((t) => attrs(t.inside).href ?? "")
    .filter((h) => /^tel:/i.test(h))
    .map((h) => h.slice(4));
  const html0 = opens("html")[0];
  return {
    lang: html0 ? (attrs(html0.inside).lang ?? "") : "",
    title: spans.title[0] ? text(s.slice(spans.title[0].from, spans.title[0].to)) : "",
    description: meta("description"),
    robots: [meta("robots"), meta("googlebot")].filter(Boolean).join(",").toLowerCase(),
    canonical: canonical ? (canonical.href ?? "") : null,
    og: {
      title: meta("og:title"),
      description: meta("og:description"),
      image: meta("og:image"),
      siteName: meta("og:site_name"),
    },
    h1: headings.filter((h) => h.level === 1).length,
    questions,
    dated:
      opens("time").length > 0 ||
      /\b(?:last\s+)?(?:updated|modified|published)\b/i.test(text(visible)),
    isArticle: opens("article").length > 0,
    tel,
    ld,
  };
}

const ORG = new Set(
  "Organization Corporation NGO OnlineBusiness OnlineStore LocalBusiness ProfessionalService Store Restaurant MedicalBusiness LegalService FinancialService HomeAndConstructionBusiness AutomotiveBusiness EducationalOrganization GovernmentOrganization NewsMediaOrganization SportsOrganization Person".split(
    " ",
  ),
);
const LOCAL = new Set(
  "LocalBusiness ProfessionalService Store Restaurant MedicalBusiness LegalService FinancialService HomeAndConstructionBusiness AutomotiveBusiness".split(
    " ",
  ),
);
const ARTICLE = new Set(["Article", "BlogPosting", "NewsArticle", "TechArticle", "Report"]);

/** Every typed object in the JSON-LD blocks, and how many blocks do not parse. */
export function ldNodes(blocks) {
  const nodes = [];
  let invalid = 0;
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (v["@type"]) nodes.push(v);
      if (v["@graph"]) walk(v["@graph"]);
    }
  };
  for (const b of blocks)
    try {
      walk(JSON.parse(b));
    } catch {
      invalid++;
    }
  const types = (n) => (Array.isArray(n["@type"]) ? n["@type"] : [n["@type"]]).map(String);
  return { nodes, invalid, types };
}

// ── Reading a site: a folder, or a URL ──────────────────────────────────────

const MAX_BYTES = 2_000_000;

function walkHtml(dir, out = [], depth = 0) {
  if (depth > 8 || out.length >= 500) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walkHtml(p, out, depth + 1);
    else if (/\.html?$/i.test(e.name)) out.push(p);
  }
  return out;
}

/** A site folder: its robots.txt, sitemap(s), llms.txt and HTML pages, home first. */
export function readFolder(dir, { pages = 50 } = {}) {
  const read = (rel) => {
    const p = join(dir, rel);
    return existsSync(p) && statSync(p).isFile()
      ? readFileSync(p, "utf8").slice(0, MAX_BYTES)
      : null;
  };
  const files = walkHtml(dir)
    .map((p) => relative(dir, p).split(sep).join("/"))
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
  const robots = read("robots.txt");
  const named = robots
    ? parseRobots(robots).sitemaps.map((u) => u.replace(/^https?:\/\/[^/]+\//, ""))
    : [];
  const sitemaps = [...new Set([...named, "sitemap.xml", "sitemap_index.xml"])]
    .map((rel) => ({ where: rel, body: read(rel) }))
    .filter((s) => s.body != null);
  return {
    mode: "folder",
    robots,
    sitemaps,
    llms: read("llms.txt"),
    pages: files.slice(0, pages).map((rel) => ({
      where: `/${rel.replace(/(^|\/)index\.html?$/i, "$1")}`,
      html: /** @type {string} */ (read(rel)),
    })),
    totalPages: files.length,
  };
}

/** A response body read up to MAX_BYTES; the rest is never downloaded. */
async function capped(res) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > MAX_BYTES) {
      chunks.push(value.subarray(0, MAX_BYTES - total));
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Four IPv4 bytes from a dotted quad, or null. */
function v4Bytes(s) {
  const m = String(s).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** Sixteen IPv6 bytes (with `::` and a dotted IPv4 tail expanded), or null. */
function v6Bytes(s) {
  let t = String(s).split("%")[0];
  const tail = t.match(/:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const q = v4Bytes(tail[1]);
    if (!q) return null;
    t = `${t.slice(0, -tail[1].length)}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const part = (h) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => {
    const n = Number.parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

/** IPv4 space that is not the public internet. */
/** @param {number[]} q */
const privateV4 = ([a, b]) =>
  a === 0 || // this network
  a === 10 ||
  a === 127 ||
  (a === 100 && b >= 64 && b <= 127) || // shared (carrier-grade NAT)
  (a === 169 && b === 254) || // link-local, cloud metadata
  (a === 172 && b >= 16 && b <= 31) ||
  (a === 192 && b === 168) ||
  (a === 192 && b === 0) || // IETF protocol assignments and TEST-NET-1
  (a === 198 && (b === 18 || b === 19)) || // benchmarking
  a >= 224; // multicast, reserved, broadcast

/**
 * True for loopback, private, link-local, shared, multicast and reserved addresses, IPv4 or
 * IPv6, including an IPv4 address carried inside IPv6 (mapped, compatible, NAT64, 6to4), so
 * `[::ffff:a9fe:a9fe]` is caught as 169.254.169.254.
 */
export function isPrivateAddress(ip) {
  const a = String(ip)
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  const v4 = v4Bytes(a);
  if (v4) return privateV4(v4);
  const b = v6Bytes(a);
  if (!b) return true; // not an address we can read: never treat it as public
  const zeros = (n) => b.slice(0, n).every((x) => x === 0);
  const tail = b.slice(12);
  if (zeros(10) && b[10] === 0xff && b[11] === 0xff) return privateV4(tail); // ::ffff:0:0/96
  if (zeros(12)) return privateV4(tail); // ::/96 compatible, also :: and ::1
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (zeros(0) && b.slice(4, 12).every((x) => x === 0)) return privateV4(tail); // 64:ff9b::/96
    return true; // 64:ff9b:1::/48, local-use NAT64
  }
  if (b[0] === 0x20 && b[1] === 0x02) return privateV4(b.slice(2, 6)); // 2002::/16, 6to4
  return (
    (b[0] & 0xfe) === 0xfc || // fc00::/7 unique local
    (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) || // fe80::/10 link-local
    (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) || // fec0::/10 site-local (deprecated)
    b[0] === 0xff // multicast
  );
}

/** Whether a host name resolves to (or is) a private address. */
export async function isPrivateHost(host) {
  const h = String(host).replace(/^\[|\]$/g, "");
  const { isIP } = await import("node:net");
  if (isIP(h)) return isPrivateAddress(h);
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  const { lookup } = await import("node:dns/promises");
  try {
    return (await lookup(h, { all: true })).some((r) => isPrivateAddress(r.address));
  } catch {
    return false;
  }
}

/** Fetch one URL: GET, 10 s timeout, 2 MB cap, redirects followed only to an allowed host. */
async function get(url, allowHost) {
  let u = url;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(u, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "forge-discover-audit (site owner's check)" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      const next = new URL(/** @type {string} */ (res.headers.get("location")), u).href;
      if (!(await allowHost(new URL(next).hostname)))
        return { status: res.status, body: null, url: u, blocked: next };
      u = next;
      continue;
    }
    if (!res.ok) return { status: res.status, body: null, url: u };
    return { status: res.status, body: await capped(res), url: u };
  }
  return { status: 310, body: null, url: u };
}

/** A site by URL: the home page, robots.txt, the sitemap and llms.txt, then pages from the sitemap. */
export async function readUrl(home, { pages = 20, allowHost }) {
  const origin = new URL(home).origin;
  const sameOrigin = (u) => {
    try {
      return new URL(u).origin === origin;
    } catch {
      return false;
    }
  };
  const robotsR = await get(`${origin}/robots.txt`, allowHost);
  const robots = robotsR.body;
  const listed = robots ? parseRobots(robots).sitemaps.filter(sameOrigin) : [];
  const sitemaps = [];
  for (const s of [...new Set([...listed, `${origin}/sitemap.xml`])].slice(0, 3)) {
    const r = await get(s, allowHost);
    if (r.body != null) sitemaps.push({ where: s, body: r.body });
  }
  // A sitemap index: read up to three of its child sitemaps.
  for (const s of [...sitemaps])
    if (/<sitemapindex\b/i.test(s.body))
      for (const loc of locs(s.body).filter(sameOrigin).slice(0, 3)) {
        const r = await get(loc, allowHost);
        if (r.body != null) sitemaps.push({ where: loc, body: r.body });
      }
  const llms = (await get(`${origin}/llms.txt`, allowHost)).body;
  const urls = [home, ...sitemaps.flatMap((s) => (/<urlset\b/i.test(s.body) ? locs(s.body) : []))]
    .filter(sameOrigin)
    .filter((u, i, all) => all.indexOf(u) === i)
    .slice(0, pages);
  const out = [];
  for (const u of urls) {
    const r = await get(u, allowHost);
    if (r.body != null) out.push({ where: new URL(u).pathname, html: r.body });
    else if (u === home)
      throw new Error(
        `${home} answered ${r.status}${r.blocked ? ` (redirect to ${r.blocked} refused)` : ""}`,
      );
  }
  return { mode: "url", robots, sitemaps, llms, pages: out, totalPages: urls.length };
}

const locs = (xml) =>
  [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decode(m[1]));

// ── Pillars ─────────────────────────────────────────────────────────────────

/** @typedef {"seo"|"aeo"|"geo"|"aio"|"sxo"} Pillar */
/** @typedef {{level: "error"|"warn"|"info", check: string, pillar: Pillar, message: string, source: string, where?: string[]}} Finding */
/** @typedef {{mode: string, robots: string|null, sitemaps: {where: string, body: string}[], llms: string|null, pages: {where: string, html: string}[], totalPages: number}} Site */
/** @typedef {{name: string, run: (site: Site) => {findings: Finding[], summary?: object}}} ExtraCheck */

/** The five kinds of visibility a finding affects, in report order. */
export const PILLARS = /** @type {const} */ ([
  { id: "seo", name: "SEO", means: "found in search engines" },
  { id: "aeo", name: "AEO", means: "be the answer" },
  { id: "geo", name: "GEO", means: "cited or recommended by AI and by people" },
  { id: "aio", name: "AIO", means: "machine-readable for AI systems" },
  { id: "sxo", name: "SXO", means: "search experience (mobile, speed, conversions)" },
]);
const PILLAR_IDS = PILLARS.map((p) => p.id);

/**
 * The pillar of each check audit() runs, one each. A check missing here makes pillarOf() throw,
 * so a new check is placed on purpose, never by a default.
 * @type {Readonly<Record<string, Pillar>>}
 */
export const PILLAR_OF = Object.freeze({
  // AI search crawlers are reported here too: each vendor documents its token as the search
  // crawler of its product, and the check keeps its one name in the output.
  robots: "seo",
  sitemap: "seo",
  title: "seo",
  description: "seo",
  canonical: "seo",
  noindex: "seo",
  lang: "seo",
  headings: "seo",
  answers: "aeo",
  freshness: "geo",
  NAP: "geo",
  "open graph": "geo",
  "llms.txt": "aio",
  "structured data": "aio",
});

/**
 * The pillar of a check name; an unknown name throws.
 * @param {string} check
 * @returns {Pillar}
 */
export function pillarOf(check) {
  if (!Object.hasOwn(PILLAR_OF, check))
    throw new Error(`unknown check "${check}": add it to PILLAR_OF in discover_audit.js`);
  return PILLAR_OF[check];
}

const LEVELS = ["error", "warn", "info"];
const FINDING_KEYS = new Set(["level", "check", "pillar", "message", "source", "where"]);

/** What is wrong with a finding from an extra check, or null when it has the contract's shape. */
function findingError(f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return "is not an object";
  const unknown = Object.keys(f).filter((k) => !FINDING_KEYS.has(k));
  if (unknown.length) return `has unknown field(s): ${unknown.join(", ")}`;
  if (!LEVELS.includes(f.level)) return `level must be one of ${LEVELS.join(", ")}`;
  for (const k of ["check", "message", "source"])
    if (typeof f[k] !== "string" || !f[k].trim()) return `${k} must be a non-empty string`;
  if (!PILLAR_IDS.includes(f.pillar)) return `pillar must be one of ${PILLAR_IDS.join(", ")}`;
  if (
    f.where !== undefined &&
    (!Array.isArray(f.where) || !f.where.every((w) => typeof w === "string"))
  )
    return "where must be an array of strings";
  return null;
}

/**
 * Run the extra checks other modules pass to audit(), add their findings to `findings`, and
 * return each one's summary by name (null when it gave none). Anything off the contract throws,
 * naming the check: a dropped finding would hide a broken check.
 * @param {Site} site
 * @param {ExtraCheck[]} extra
 * @param {Finding[]} findings
 */
function runExtras(site, extra, findings) {
  if (!Array.isArray(extra)) throw new TypeError("extra must be an array of {name, run}");
  // A Map, turned into an object at the end: Object.fromEntries defines each name as an own
  // property, so a name such as "__proto__" cannot reach the object's prototype.
  /** @type {Map<string, object|null>} */
  const summaries = new Map();
  extra.forEach((e, i) => {
    const name = e && typeof e.name === "string" && e.name.trim() ? e.name : "";
    if (!name) throw new TypeError(`extra[${i}] needs a non-empty string name`);
    if (summaries.has(name)) throw new Error(`extra check "${name}" is given twice`);
    if (typeof e.run !== "function")
      throw new TypeError(`extra check "${name}": run must be a function`);
    // Another module's return value: checked field by field below, so typed as anything.
    /** @type {any} */
    let out;
    try {
      out = e.run(site);
    } catch (err) {
      throw new Error(`extra check "${name}" failed: ${err?.message ?? err}`, { cause: err });
    }
    if (out && typeof out.then === "function")
      throw new TypeError(`extra check "${name}": run must return synchronously, not a Promise`);
    if (!out || typeof out !== "object" || !Array.isArray(out.findings))
      throw new TypeError(`extra check "${name}": run must return {findings: [...], summary?}`);
    if (out.summary != null && (typeof out.summary !== "object" || Array.isArray(out.summary)))
      throw new TypeError(`extra check "${name}": summary must be an object`);
    out.findings.forEach((f, n) => {
      const why = findingError(f);
      if (why) throw new TypeError(`extra check "${name}": finding ${n} ${why}`);
    });
    for (const f of out.findings)
      findings.push({
        level: f.level,
        check: f.check,
        pillar: f.pillar,
        message: f.message,
        source: f.source,
        ...(f.where?.length ? { where: [...f.where] } : {}),
      });
    summaries.set(name, out.summary ?? null);
  });
  return Object.fromEntries(summaries);
}

/** Findings per level. */
const tally = (list) => ({
  error: list.filter((f) => f.level === "error").length,
  warn: list.filter((f) => f.level === "warn").length,
  info: list.filter((f) => f.level === "info").length,
});

// ── The audit ───────────────────────────────────────────────────────────────

/**
 * Audit a site read by readFolder or readUrl. `extra` checks from other modules run after the
 * built-in ones; their findings are merged and their summaries kept under `extra[name]`.
 * @param {Site} site
 * @param {{extra?: ExtraCheck[]}} [options]
 */
export function audit(site, { extra = [] } = {}) {
  /** @type {Finding[]} */
  const findings = [];
  const add = (level, check, message, source, where) =>
    findings.push({
      level,
      check,
      pillar: pillarOf(check),
      message,
      source,
      ...(where?.length ? { where } : {}),
    });

  // Crawlers.
  const robots = site.robots == null ? null : parseRobots(site.robots);
  const crawlers = CRAWLERS.map((c) => {
    if (!robots) return { ...c, status: "allowed", rule: null, group: "none" };
    const r = robotsAllows(robots, c.token, "/");
    const status = !r.allowed
      ? "blocked"
      : r.someBlocked
        ? "allowed, some paths blocked"
        : "allowed";
    return { ...c, status, rule: r.rule, group: r.group };
  });
  if (!robots)
    add(
      "info",
      "robots",
      "no robots.txt: every crawler may read every page. Add one to state your choices (and your sitemap) on purpose.",
      SRC.robots,
    );
  for (const c of crawlers.filter((x) => x.status === "blocked")) {
    const why = c.rule
      ? ` (${c.rule}, ${c.group === "own" ? `in its own group` : "in the * group"})`
      : "";
    if (c.kind === "search")
      add(
        c.token === "Applebot" ? "warn" : "error",
        "robots",
        `${c.token} is blocked from the whole site${why}: ${c.what} cannot list your pages.`,
        c.source,
      );
    else if (c.kind === "ai-search")
      add(
        "warn",
        "robots",
        `${c.token} is blocked${why}: your pages cannot appear in ${c.what}.`,
        c.source,
      );
    else if (c.kind === "training")
      add(
        "info",
        "robots",
        `${c.token} is blocked${why}: a choice about ${c.what}. It does not remove you from search or AI-search answers, which use other tokens.`,
        c.source,
      );
  }

  // Sitemap.
  const sitemapUrls = site.sitemaps.flatMap((s) => (/<urlset\b/i.test(s.body) ? locs(s.body) : []));
  if (!site.sitemaps.length)
    add(
      "warn",
      "sitemap",
      "no sitemap found (sitemap.xml, or a Sitemap: line in robots.txt): crawlers find new pages more slowly.",
      SRC.sitemap,
    );
  else {
    if (robots && !robots.sitemaps.length)
      add(
        "info",
        "sitemap",
        "robots.txt does not name the sitemap; a Sitemap: line helps every crawler find it.",
        SRC.sitemap,
      );
    const bad = site.sitemaps.filter((s) => !/<(?:urlset|sitemapindex)\b/i.test(s.body));
    if (bad.length)
      add(
        "error",
        "sitemap",
        "a sitemap is not a <urlset> or <sitemapindex> XML file.",
        SRC.sitemap,
        bad.map((s) => s.where),
      );
    const lastmod = site.sitemaps.reduce(
      (n, s) => n + (s.body.match(/<lastmod>/gi)?.length ?? 0),
      0,
    );
    if (sitemapUrls.length && lastmod < sitemapUrls.length)
      add(
        "info",
        "sitemap",
        `${sitemapUrls.length - lastmod} of ${sitemapUrls.length} sitemap URLs have no <lastmod>; accurate dates tell crawlers what changed.`,
        SRC.sitemap,
      );
  }

  // llms.txt: a proposal, labelled as one, with what Google says about it.
  if (site.llms == null)
    add(
      "info",
      "llms.txt",
      "no llms.txt. It is a proposal (llmstxt.org), not a standard. Google's AI optimization guide says such files are not needed: Google Search ignores llms.txt and other AI text files. Whether other AI engines read it is unverified.",
      SRC.aiGuide,
    );
  else if (!/^\s*#\s+\S/.test(site.llms))
    add(
      "warn",
      "llms.txt",
      'llms.txt does not start with an H1 ("# Name"), which the proposal requires.',
      SRC.llms,
    );

  // Pages.
  const pages = site.pages.map((p) => ({ where: p.where, ...readPage(p.html) }));
  const home = pages[0];
  const missing = (pick) => pages.filter((p) => !pick(p)).map((p) => p.where);
  const noTitle = missing((p) => p.title);
  if (noTitle.length) add("error", "title", "pages without a <title>.", SRC.title, noTitle);
  const long = pages.filter((p) => p.title.length > 70).map((p) => p.where);
  if (long.length)
    add(
      "info",
      "title",
      "titles over 70 characters; Google truncates long title links and advises against verbose titles.",
      SRC.title,
      long,
    );
  const dupTitle = dupes(pages, (p) => p.title);
  if (dupTitle.length)
    add(
      "warn",
      "title",
      "the same <title> on several pages; Google advises against repeated or boilerplate titles.",
      SRC.title,
      dupTitle,
    );
  const noDesc = missing((p) => p.description);
  if (noDesc.length)
    add(
      "warn",
      "description",
      "pages without a meta description, which search engines may use for the snippet.",
      SRC.snippet,
      noDesc,
    );
  const dupDesc = dupes(pages, (p) => p.description ?? "");
  if (dupDesc.length)
    add(
      "info",
      "description",
      "the same meta description on several pages; Google advises a unique one per page.",
      SRC.snippet,
      dupDesc,
    );
  const noCanon = missing((p) => p.canonical);
  if (noCanon.length)
    add(
      "info",
      "canonical",
      "pages without a canonical link, so duplicates (www, http, query strings) are left to the crawler to sort out.",
      SRC.canonical,
      noCanon,
    );
  const relCanon = pages
    .filter((p) => p.canonical && !/^https?:\/\//i.test(p.canonical))
    .map((p) => p.where);
  if (relCanon.length)
    add(
      "warn",
      "canonical",
      "canonical links that are not absolute URLs.",
      SRC.canonical,
      relCanon,
    );
  const noindex = pages.filter((p) => /\bnoindex\b/.test(p.robots));
  if (noindex.length)
    add(
      home && noindex.includes(home) ? "error" : "warn",
      "noindex",
      "pages marked noindex: search engines drop them, and answer engines that rely on those indexes do too.",
      SRC.noindex,
      noindex.map((p) => p.where),
    );
  const noOg = missing((p) => p.og.title && p.og.image);
  if (noOg.length)
    add(
      "info",
      "open graph",
      "pages without og:title and og:image, so shared links show no preview card.",
      SRC.ogp,
      noOg,
    );
  const noLang = missing((p) => p.lang);
  if (noLang.length) add("info", "lang", "pages without <html lang>.", SRC.lang, noLang);
  const h1 = pages.filter((p) => p.h1 !== 1).map((p) => `${p.where} (${p.h1})`);
  if (h1.length)
    add(
      "info",
      "headings",
      "pages without exactly one <h1>, the page's own statement of its topic.",
      SRC.helpful,
      h1,
    );

  // Structured data.
  const entities = [];
  let anyOrg = false;
  for (const p of pages) {
    const { nodes, invalid, types } = ldNodes(p.ld);
    if (invalid)
      add(
        "error",
        "structured data",
        `${invalid} JSON-LD block(s) do not parse, so none of their data is read.`,
        SRC.structured,
        [p.where],
      );
    for (const n of nodes) {
      const t = types(n);
      if (t.some((x) => ORG.has(x))) {
        anyOrg = true;
        entities.push({ where: p.where, node: n, local: t.some((x) => LOCAL.has(x)) });
      }
      if (t.some((x) => ARTICLE.has(x))) {
        const gaps = ["headline", "author", "datePublished", "dateModified"].filter((k) => !n[k]);
        if (gaps.length)
          add(
            "warn",
            "structured data",
            `${t.join("/")} without ${gaps.join(", ")}: Google recommends these properties to show better title text and date information. Structured data is not required for Google's AI features.`,
            SRC.article,
            [p.where],
          );
      }
      if (t.includes("FAQPage")) {
        const qs = [].concat(n.mainEntity ?? []);
        const bad = qs.filter((q) => !q?.name || !(q?.acceptedAnswer?.text ?? "").trim()).length;
        if (!qs.length || bad)
          add(
            "warn",
            "structured data",
            `FAQPage with ${qs.length ? `${bad} question(s) missing a name or acceptedAnswer.text` : "no mainEntity questions"}. Google no longer shows FAQ rich results (from May 7, 2026); other engines may read the markup (unverified), so fix it or remove it.`,
            SRC.faq,
            [p.where],
          );
      }
    }
    if (p.isArticle && !p.dated)
      add(
        "info",
        "freshness",
        "an <article> with no visible date (<time>, or Updated/Published text).",
        SRC.helpful,
        [p.where],
      );
  }
  if (pages.length && !anyOrg)
    add(
      "warn",
      "structured data",
      "no Organization, LocalBusiness or Person in JSON-LD: nothing states who is behind the site, its logo or its profiles.",
      SRC.organization,
    );
  for (const e of entities) {
    const n = e.node;
    const gaps = ["name", "url", ...(e.local ? ["address", "telephone"] : ["logo"])].filter(
      (k) => !n[k],
    );
    if (gaps.length)
      add(
        "warn",
        "structured data",
        `${[].concat(n["@type"]).join("/")} without ${gaps.join(", ")}.`,
        e.local ? SRC.local : SRC.organization,
        [e.where],
      );
    if (!n.sameAs)
      add(
        "info",
        "structured data",
        `${[].concat(n["@type"]).join("/")} without sameAs links to your profiles (LinkedIn, Google Business Profile, YouTube…), which tie the site to the brand elsewhere.`,
        SRC.organization,
        [e.where],
      );
  }

  // Name, address and phone: the same everywhere they appear.
  const phones = new Map();
  const addresses = new Map();
  const names = new Map();
  const note = (map, key, shown, where) => {
    if (!key) return;
    const v = map.get(key) ?? { shown, where: new Set() };
    v.where.add(where);
    map.set(key, v);
  };
  const digits = (s) => String(s).replace(/\D/g, "").slice(-9);
  for (const p of pages) for (const t of p.tel) note(phones, digits(t), t, p.where);
  for (const e of entities) {
    const n = e.node;
    if (n.telephone) note(phones, digits(n.telephone), String(n.telephone), e.where);
    if (n.name)
      note(
        names,
        String(n.name)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ""),
        String(n.name),
        e.where,
      );
    const a = n.address;
    if (a && typeof a === "object") {
      const shown = [a.streetAddress, a.addressLocality, a.postalCode].filter(Boolean).join(", ");
      note(addresses, shown.toLowerCase().replace(/[^a-z0-9]+/g, ""), shown, e.where);
    }
  }
  const nap = (map, label, level) => {
    if (map.size > 1)
      add(
        level,
        "NAP",
        `${map.size} different ${label}: ${[...map.values()].map((v) => `"${v.shown}" (${[...v.where].join(", ")})`).join("; ")}. Use one, everywhere, matching your business profiles.`,
        SRC.local,
      );
  };
  nap(phones, "phone numbers", "warn");
  nap(addresses, "addresses", "warn");
  nap(names, "business names in structured data", "info");

  // Answer-ready content.
  const qs = pages.flatMap((p) => p.questions.map((q) => ({ ...q, where: p.where })));
  const slow = qs.filter((q) => !q.answered);
  if (slow.length)
    add(
      "info",
      "answers",
      `${slow.length} of ${qs.length} question headings are not followed by a short direct answer (a first sentence of 40 words or fewer).`,
      SRC.helpful,
      [...new Set(slow.map((q) => q.where))],
    );

  const summaries = runExtras(site, extra, findings);
  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  return {
    mode: site.mode,
    checked: CHECKED,
    pages: pages.length,
    totalPages: site.totalPages,
    sitemapUrls: sitemapUrls.length,
    crawlers: crawlers.map(({ token, owner, kind, what, status, rule, source }) => ({
      token,
      owner,
      kind,
      what,
      status,
      rule,
      source,
    })),
    findings,
    counts: tally(findings),
    pillars: Object.fromEntries(
      PILLARS.map((p) => [p.id, tally(findings.filter((f) => f.pillar === p.id))]),
    ),
    extra: summaries,
  };
}

/**
 * An audit() result's findings as printed lines: one heading per pillar in PILLARS order with
 * its counts, then its findings. All five headings appear every time, so an empty pillar shows
 * as empty rather than missing.
 * @param {{findings: Finding[], pillars: Record<string, {error: number, warn: number, info: number}>}} r
 * @param {(text: string, role: string) => string} [paint] colours a span; plain text by default
 * @returns {string[]}
 */
export function pillarReport(r, paint = (text) => text) {
  const icon = { error: paint("✗", "err"), warn: paint("!", "warn"), info: paint("·", "dim") };
  const covered = new Set(Object.values(PILLAR_OF));
  const lines = [];
  for (const p of PILLARS) {
    const n = r.pillars[p.id];
    lines.push("", `  ${p.name} — ${p.means}: ${n.error} error, ${n.warn} warning, ${n.info} note`);
    const mine = r.findings.filter((f) => f.pillar === p.id);
    // Zero counts on a pillar no built-in check reaches are not a pass, so it says so.
    if (!mine.length && !covered.has(p.id))
      lines.push(paint("    no built-in check covers this pillar", "dim"));
    for (const f of mine) {
      lines.push(`    ${icon[f.level]} ${f.check}: ${f.message}`);
      if (f.where)
        lines.push(
          paint(
            `        ${f.where.slice(0, 8).join(", ")}${f.where.length > 8 ? ` and ${f.where.length - 8} more` : ""}`,
            "dim",
          ),
        );
      lines.push(paint(`        ${f.source}`, "dim"));
    }
  }
  return lines;
}

/** The pages that share a non-empty value with another page. */
function dupes(pages, key) {
  const by = new Map();
  for (const p of pages) {
    const k = key(p);
    if (k) by.set(k, [...(by.get(k) ?? []), p.where]);
  }
  return [...by.values()].filter((w) => w.length > 1).flat();
}

// ── The visibility log ──────────────────────────────────────────────────────

const LOG = [".forge", "discovery.jsonl"];
export const SURFACES = [
  "google",
  "bing",
  "chatgpt",
  "claude",
  "perplexity",
  "gemini",
  "copilot",
  "reddit",
  "stackoverflow",
  "youtube",
  "google-play",
  "app-store",
  "meta",
  "linkedin",
  "x",
  "tiktok",
];

/**
 * Record one check: did the brand appear on `surface` for `query`, and where.
 * @param {string} root
 * @param {{surface?: string, query?: string, found?: string|boolean, where?: string, note?: string, date?: string}} e
 */
export function trackAdd(root, e) {
  const surface = String(e.surface ?? "")
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(surface))
    throw new Error("--surface is a short name such as google, chatgpt, reddit");
  const query = String(e.query ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!query || query.length > 300)
    throw new Error("--query is the search or question, up to 300 characters");
  const f = String(e.found ?? "").toLowerCase();
  if (!["yes", "no", "true", "false"].includes(f)) throw new Error("--found is yes or no");
  const date = e.date ?? new Date().toISOString().slice(0, 10);
  const t = Date.parse(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(t) ||
    new Date(t).toISOString().slice(0, 10) !== date
  )
    throw new Error("--date is a real date, YYYY-MM-DD");
  const row = {
    date,
    surface,
    query,
    found: f === "yes" || f === "true",
    ...(e.where ? { where: String(e.where).slice(0, 200) } : {}),
    ...(e.note ? { note: String(e.note).slice(0, 500) } : {}),
  };
  mkdirSync(join(root, LOG[0]), { recursive: true });
  appendFileSync(join(root, ...LOG), `${JSON.stringify(row)}\n`);
  return { row, known: SURFACES.includes(surface) };
}

/** The Monday that starts the ISO week of a YYYY-MM-DD date. */
export function weekOf(date) {
  const t = Date.parse(`${date}T00:00:00Z`);
  const d = new Date(t);
  return new Date(t - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
}

/**
 * Share of checks where the brand appeared, per surface and week, over the last `weeks` weeks.
 * @param {string} root
 * @param {{weeks?: number, today?: string}} [o]
 */
export function trackReport(
  root,
  { weeks = 8, today = new Date().toISOString().slice(0, 10) } = {},
) {
  const file = join(root, ...LOG);
  const rows = [];
  let skipped = 0;
  if (existsSync(file))
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (
          r &&
          typeof r.surface === "string" &&
          typeof r.date === "string" &&
          typeof r.found === "boolean"
        )
          rows.push(r);
        else skipped++;
      } catch {
        skipped++;
      }
    }
  const last = weekOf(today);
  const from = new Date(Date.parse(`${last}T00:00:00Z`) - (weeks - 1) * 7 * 86400000)
    .toISOString()
    .slice(0, 10);
  const recent = rows.filter((r) => r.date >= from && r.date <= today);
  const surfaces = [...new Set(recent.map((r) => r.surface))].sort().map((s) => {
    const mine = recent.filter((r) => r.surface === s);
    const byWeek = new Map();
    for (const r of mine) {
      const w = weekOf(r.date);
      const v = byWeek.get(w) ?? { week: w, checks: 0, found: 0 };
      v.checks++;
      if (r.found) v.found++;
      byWeek.set(w, v);
    }
    const series = [...byWeek.values()]
      .sort((a, b) => a.week.localeCompare(b.week))
      .map((v) => ({ ...v, share: Math.round((v.found / v.checks) * 100) }));
    // The trend compares this week with the week before, and only those: an older figure is
    // not last week's, and a surface with nothing checked this week has no current trend.
    const prevWeek = new Date(Date.parse(`${last}T00:00:00Z`) - 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    const cur = series.find((v) => v.week === last);
    const prev = series.find((v) => v.week === prevWeek);
    const trend = !cur
      ? "stale"
      : !prev
        ? "new"
        : cur.share > prev.share
          ? "up"
          : cur.share < prev.share
            ? "down"
            : "flat";
    const everFound = new Set(mine.filter((r) => r.found).map((r) => r.query));
    return {
      surface: s,
      checks: mine.length,
      share: Math.round((mine.filter((r) => r.found).length / mine.length) * 100),
      weeks: series,
      trend,
      neverFound: [...new Set(mine.map((r) => r.query))].filter((q) => !everFound.has(q)),
    };
  });
  return { from, to: today, rows: recent.length, skipped, surfaces };
}

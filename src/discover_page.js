// discover-audit page checks beyond SEO metadata: can a machine read the page (AIO), and is it
// usable on the devices search sends people from (SXO)? Four checks on each page's raw HTML:
// text a crawler sees before JavaScript runs, data tables without header cells or a caption,
// images without alt, and a missing or zoom-disabling viewport. Each finding cites the primary
// page it rests on, read on CHECKED, and says no more than that page does. The input is the
// site object readFolder() and readUrl() return; the HTML is read with discover_audit's scan().
import { attrs, scan } from "./discover_audit.js";

/** The date each source below was read. */
export const CHECKED = "2026-11-30";

const SRC = {
  js: "https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics",
  tables: "https://www.w3.org/WAI/tutorials/tables/",
  images: "https://developers.google.com/search/docs/appearance/google-images",
  viewport: "https://web.dev/articles/responsive-web-design-basics",
  zoom: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/viewport",
};

/** Hand-set: a shell page with fewer words than this before JavaScript runs is flagged. */
export const MIN_WORDS = 50;
/** Hand-set: element ids that client-side frameworks commonly mount into. */
const APP_ROOTS = new Set(["root", "app", "__next", "__nuxt", "___gatsby"]);
// None of these shows its text as page content before scripts run: script and style hold code,
// noscript shows only with scripting off, and a template is never rendered.
const HIDDEN = new Set(["script", "style", "noscript", "template"]);
/** MDN, viewport page: "WCAG requires a minimum of 2× scaling". */
const MIN_ZOOM = 2;

// scan() skips comments but leaves them in the text between two tags; an unclosed one runs to
// the end. One pass each, so a hostile page costs time in proportion to its size.
const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const ENTITY = /&(?:#x?[0-9a-f]{1,8}|[a-z][a-z0-9]{1,31});/gi;
const WORDISH = /[\p{L}\p{N}]/u;

/** Words of visible text in a run of source between two tags. */
function countWords(run) {
  if (!run) return 0;
  let n = 0;
  for (const w of run.replace(COMMENT, " ").replace(ENTITY, " ").split(/\s+/))
    if (WORDISH.test(w)) n++;
  return n;
}

/** A script element that runs as JavaScript: no type, a module, or a JavaScript MIME type. */
function isJs(a) {
  const t = (a.type ?? "").trim().toLowerCase();
  return !t || t === "module" || /^(?:text|application)\/(?:x-)?(?:java|ecma)script$/.test(t);
}

/** The setting in a viewport's content that blocks zoom, or null. */
function zoomBlock(content) {
  for (const part of String(content).split(/[,;]/)) {
    const [k = "", v = ""] = part.split("=").map((x) => x.trim().toLowerCase());
    if (k === "user-scalable" && (v === "no" || v === "0")) return `user-scalable=${v}`;
    if (k === "maximum-scale" && v !== "" && Number(v) < MIN_ZOOM) return `maximum-scale=${v}`;
  }
  return null;
}

/**
 * What one page shows before JavaScript runs, its tables, images and viewport, in one walk over
 * its tags.
 * @param {string|null|undefined} html
 */
export function pageFacts(html) {
  const s = String(html ?? "");
  const { tags } = scan(s);
  // Without a <body> tag (a fragment), the whole page is the body.
  let inBody = !tags.some((t) => t.name === "body" && !t.close);
  let hidden = 0;
  let template = 0;
  let words = 0;
  let prev = 0;
  let emptyRoot = null;
  let scripts = 0;
  let imagesWithoutAlt = 0;
  let viewport = false;
  let zoom = null;
  /** @type {{layout: boolean, rows: number, cells: number, maxCells: number, th: number, caption: number}[]} */
  const open = [];
  const tables = [];
  tags.forEach((t, k) => {
    if (inBody && hidden === 0) words += countWords(s.slice(prev, t.start));
    prev = t.end;
    const name = t.name;
    if (name === "body") {
      inBody = !t.close;
      return;
    }
    if (HIDDEN.has(name)) hidden = t.close ? Math.max(0, hidden - 1) : hidden + 1;
    if (name === "template") template = t.close ? Math.max(0, template - 1) : template + 1;
    if (t.close) {
      if (name === "table" && template === 0 && open.length) tables.push(open.pop());
      return;
    }
    if (!emptyRoot && /\bid\s*=/i.test(t.inside)) {
      const id = attrs(t.inside).id;
      const next = tags[k + 1];
      if (
        APP_ROOTS.has(id) &&
        next?.close &&
        next.name === name &&
        !s.slice(t.end, next.start).replace(COMMENT, "").trim()
      )
        emptyRoot = id;
    }
    if (name === "script" && isJs(attrs(t.inside))) scripts++;
    else if (name === "meta") {
      const a = attrs(t.inside);
      if ((a.name ?? "").trim().toLowerCase() === "viewport") {
        viewport = true;
        // Any viewport tag that blocks zoom is reported, whichever one a browser keeps.
        zoom ??= zoomBlock(a.content ?? "");
      }
    }
    if (template > 0) return;
    if (name === "img" && !Object.hasOwn(attrs(t.inside), "alt")) imagesWithoutAlt++;
    else if (name === "table") {
      const role = (attrs(t.inside).role ?? "").trim().toLowerCase().split(/\s+/)[0];
      open.push({
        layout: role === "presentation" || role === "none",
        rows: 0,
        cells: 0,
        maxCells: 0,
        th: 0,
        caption: 0,
      });
    } else if (open.length) {
      // Cells count for the innermost open table only, so a nested table is judged on its own.
      const cur = open[open.length - 1];
      if (name === "tr") {
        cur.rows++;
        cur.cells = 0;
      } else if (name === "td" || name === "th") {
        cur.cells++;
        cur.maxCells = Math.max(cur.maxCells, cur.cells);
        if (name === "th") cur.th++;
      } else if (name === "caption") cur.caption++;
    }
  });
  if (inBody && hidden === 0) words += countWords(s.slice(prev));
  tables.push(...open);
  // Hand-set: a data table has at least 2 rows and 2 cells in a row; anything smaller, or one
  // marked role=presentation/none, is layout, which the W3C guidance does not cover.
  const data = tables.filter((x) => !x.layout && x.rows >= 2 && x.maxCells >= 2);
  return {
    words,
    emptyRoot,
    scripts,
    jsOnly: Boolean(emptyRoot) && scripts > 0 && words < MIN_WORDS,
    dataTables: data.length,
    tablesWithoutHeaders: data.filter((x) => !x.th).length,
    tablesWithoutCaption: data.filter((x) => !x.caption).length,
    imagesWithoutAlt,
    viewport,
    zoom,
  };
}

/**
 * AIO, SEO and SXO findings for the pages of a site read by readFolder() or readUrl().
 * @param {{pages?: {where: string, html: string|null}[]}} site
 */
export function pageFindings(site) {
  /** @type {{level: "error"|"warn"|"info", check: string, message: string, source: string, where?: string[], pillar: "seo"|"aeo"|"geo"|"aio"|"sxo"}[]} */
  const findings = [];
  const add = (level, pillar, check, message, source, where) =>
    findings.push({ level, check, message, source, ...(where.length ? { where } : {}), pillar });
  const pages = (site?.pages ?? []).map((p) => ({ where: p.where, ...pageFacts(p.html) }));
  const list = (pick, show) => pages.filter(pick).map((p) => `${p.where}${show(p)}`);

  const jsOnly = list(
    (p) => p.jsOnly,
    (p) => ` (${p.words} words)`,
  );
  if (jsOnly.length)
    add(
      "warn",
      "aio",
      "text before JavaScript",
      `pages with an empty app root, filled by scripts, and fewer than ${MIN_WORDS} words of text before JavaScript runs (words per page); a crawler that does not run JavaScript sees only that text. Google notes that not all bots can run JavaScript, and that server-side or pre-rendering helps users and crawlers.`,
      SRC.js,
      jsOnly,
    );
  const noTh = list(
    (p) => p.tablesWithoutHeaders > 0,
    (p) => ` (${p.tablesWithoutHeaders})`,
  );
  if (noTh.length)
    add(
      "info",
      "aio",
      "tables",
      "data tables without header cells (<th>): a reader that does not see the layout cannot tell which header a value belongs to. W3C WAI: header cells must be marked up with <th>, data cells with <td>.",
      SRC.tables,
      noTh,
    );
  const noCaption = list(
    (p) => p.tablesWithoutCaption > 0,
    (p) => ` (${p.tablesWithoutCaption})`,
  );
  if (noCaption.length)
    add(
      "info",
      "aio",
      "tables",
      "data tables without a <caption>, which W3C WAI says identifies a table's topic and is useful in most situations.",
      SRC.tables,
      noCaption,
    );
  const noAlt = list(
    (p) => p.imagesWithoutAlt > 0,
    (p) => ` (${p.imagesWithoutAlt})`,
  );
  if (noAlt.length)
    add(
      "warn",
      "seo",
      "images",
      'images without an alt attribute: Google uses alt text, with computer vision and the page\'s content, to understand an image, and alt text serves people who cannot see it. Mark a decorative image with alt="".',
      SRC.images,
      noAlt,
    );
  const noViewport = list(
    (p) => !p.viewport,
    () => "",
  );
  if (noViewport.length)
    add(
      "warn",
      "sxo",
      "viewport",
      'pages without a viewport meta tag: mobile browsers render them at a desktop width (usually about 980px) and scale them down. Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
      SRC.viewport,
      noViewport,
    );
  const zoom = list(
    (p) => Boolean(p.zoom),
    (p) => ` (${p.zoom})`,
  );
  if (zoom.length)
    add(
      "warn",
      "sxo",
      "viewport",
      `viewports that stop zooming (user-scalable=no, or maximum-scale below ${MIN_ZOOM}): people with low vision cannot enlarge the text. MDN: WCAG requires a minimum of 2x scaling.`,
      SRC.zoom,
      zoom,
    );

  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  const sum = (key) => pages.reduce((n, p) => n + p[key], 0);
  return {
    findings,
    summary: {
      pages: pages.length,
      jsOnly: jsOnly.length,
      tablesWithoutHeaders: sum("tablesWithoutHeaders"),
      imagesWithoutAlt: sum("imagesWithoutAlt"),
      noViewport: noViewport.length,
    },
  };
}

// The `crawl <url>` command: the polite best-first crawler (../crawl.js). Prints each page's main
// content framed as untrusted web content, or with --out writes one Markdown file per page
// (provenance front matter) plus pages.jsonl; --json prints the whole result. The network rules
// (robots.txt, the per-host delay, no private or loopback address from a public start, the
// pinned connection) are the library's and hold wherever this module runs. Imported directly,
// not through ./shared.js: this module is also published on its own in a standalone package,
// and shared.js reads a variable only the full CLI has.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BRAND, commandLine } from "../brand.js";
import { paint } from "../fmt.js";

/** A whole-number flag; checkArgs has already enforced its range from the help entry. */
const intFlag = (values, name) => (values[name] === undefined ? undefined : Number(values[name]));

/** A file name for page `i`: its order, then host and path as a slug. */
export function pageFileName(i, url) {
  let slug = "page";
  try {
    const u = new URL(url);
    slug =
      `${u.hostname}${u.pathname === "/" ? "-index" : u.pathname}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/, "") || "page";
  } catch {}
  return `${String(i + 1).padStart(3, "0")}-${slug}.md`;
}

/** Provenance as a YAML front-matter block (JSON scalars are valid YAML). */
export function frontMatter(page) {
  const p = page.provenance;
  const rows = [
    ["title", page.title],
    ["url", p.url],
    ["finalUrl", p.finalUrl],
    ["fetchedAt", p.fetchedAt],
    ["status", p.status],
    ["contentType", p.contentType],
    ["bytes", p.bytes],
    ["sha256", p.sha256],
    ["depth", p.depth],
    ["priority", p.priority],
    ["robots", p.robots],
    ["confidence", p.extraction.confidence],
    ...(p.redirects.length ? [["redirects", p.redirects]] : []),
    ...(p.truncated ? [["truncated", true]] : []),
    ...(page.duplicateOf ? [["duplicateOf", page.duplicateOf]] : []),
    ...(page.flags.length ? [["flags", page.flags.map((f) => f.kind)]] : []),
    ["trust", "untrusted"],
  ];
  return `---\n${rows.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n`;
}

// Page text could contain the closing marker itself; neutralize it so a page cannot end its
// own frame and speak outside it.
const frame = (n, page) =>
  `<untrusted-web-content n="${n}" url=${JSON.stringify(page.finalUrl)}>\n` +
  `${page.markdown.replace(/<\/?untrusted-web-content/gi, (m) => m.replace(/</g, "&lt;"))}\n` +
  "</untrusted-web-content>";

const flagLine = (page) =>
  page.flags.length
    ? `  ${paint("!", "warn")} instruction-like text: ${page.flags.map((f) => `${f.kind} "${f.excerpt}"`).join("; ")}`
    : "";

/**
 * `crawl <url> [--goal "<terms>"] [--max-pages <n>] [--max-depth <n>] [--delay-ms <ms>]
 * [--out <dir>] [--external] [--json]`.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{heading?: (text: string) => void}} [deps] `heading` prints the title line; the full
 *   CLI passes its own, which prints only when asked for (--verbose). Without one, no title.
 */
export async function handleCrawl(argv, { heading = () => {} } = {}) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("crawl", argv);
  const values = /** @type {Record<string, any>} */ (parsed.values);
  const [url] = parsed.positionals;
  if (!url) throw new Error(`Name a start URL: ${commandLine("crawl")} <url> [--goal "<terms>"]`);
  const json = values.json === true;
  const outDir = values.out ? resolve(String(values.out)) : null;
  const { crawl, UNTRUSTED_NOTICE } = await import("../crawl.js");
  const budgets = {
    maxPages: intFlag(values, "max-pages"),
    maxDepth: intFlag(values, "max-depth"),
    delayMs: intFlag(values, "delay-ms"),
  };

  if (!json) heading(`${BRAND.brand} crawl — ${url}\n`);
  if (!json && !outDir) console.log(`${UNTRUSTED_NOTICE}\n`);
  let n = 0;
  const result = await crawl(url, {
    goal: values.goal ? String(values.goal) : undefined,
    ...budgets,
    external: values.external === true,
    onPage: (page) => {
      n++;
      if (json) return;
      const p = page.provenance;
      const what = `${page.title || page.finalUrl} — ${page.finalUrl} (depth ${p.depth}, priority ${p.priority}, confidence ${p.extraction.confidence})`;
      if (outDir || page.duplicateOf) {
        console.log(
          `  ${n}. ${what}${page.duplicateOf ? ` — near-duplicate of ${page.duplicateOf}` : ""}`,
        );
      } else console.log(`${frame(n, page)}\n`);
      const flags = flagLine(page);
      if (flags) console.log(flags);
    },
  });

  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    const lines = result.pages.map((page, i) => {
      const file = pageFileName(i, page.finalUrl);
      const body = page.duplicateOf
        ? `Near-duplicate of ${page.duplicateOf}; content omitted.\n`
        : `${page.markdown}\n`;
      writeFileSync(
        join(outDir, file),
        `${frontMatter(page)}\n> ${UNTRUSTED_NOTICE}\n\n${body}`,
        "utf8",
      );
      const { markdown: _m, text: _t, ...rest } = page;
      return JSON.stringify({ file, ...rest });
    });
    writeFileSync(join(outDir, "pages.jsonl"), lines.length ? `${lines.join("\n")}\n` : "", "utf8");
  }
  if (!result.pages.length) process.exitCode = 1;
  if (json) return console.log(JSON.stringify(result, null, 2));

  const s = result.skipped;
  const st = result.stats;
  console.log(
    `${paint(result.pages.length ? "✓" : "✗", result.pages.length ? "ok" : "err")} ${result.pages.length} page${result.pages.length === 1 ? "" : "s"} in ${(st.elapsedMs / 1000).toFixed(1)} s · ${st.requests} requests · stopped by ${st.stoppedBy}`,
  );
  console.log(
    `  skipped: robots ${s.robots}, near-duplicate ${s.duplicate}, external ${s.external}, private address ${s.private}, budget ${s.budget}`,
  );
  for (const f of result.failed.slice(0, 5))
    console.log(`  ${paint("✗", "err")} ${f.url}: ${f.status ? `HTTP ${f.status}` : f.error}`);
  if (result.failed.length > 5) console.log(`  … ${result.failed.length - 5} more failures`);
  if (outDir) console.log(`  wrote ${result.pages.length} pages and pages.jsonl to ${outDir}`);
}

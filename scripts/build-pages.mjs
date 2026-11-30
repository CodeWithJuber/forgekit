#!/usr/bin/env node
// Build the repository status and public documentation, or assemble the deployed Pages site with --site.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BRAND, rootTokensCss } from "../src/brand.js";
import { buildSite as buildDiagramSite, readManifest } from "./diagrams.mjs";
import { writeGuides } from "./pages/guides.mjs";
import { escapeHtml as esc, pageHead } from "./pages/head.mjs";

// The deployed site base (no trailing slash), from the single brand.json source.
// Absolute URLs are required for og:image/canonical and must resolve on the Pages
// project site (/forgekit/...), so both public surfaces derive them from here.
const SITE = (BRAND.site?.url ?? "").replace(/\/+$/, "");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cacheFile = join(root, ".cache", "pages", "github-repo.json");
const api = "https://api.github.com/repos/CodeWithJuber/forgekit";

const read = (p) => readFileSync(join(root, p), "utf8");
const pkg = JSON.parse(read("package.json"));
const changelog = read("CHANGELOG.md");
const benchmarks = read("reports/benchmarks.md");
const routingStudy = read("research/empirical-refutation/README.md");

// Read the measured values from the original reports, so a README edit cannot change
// the evidence shown on the status page. A missing measurement must fail the build.
function measurement(report, pattern, label) {
  const value = report.match(pattern)?.[1]?.trim();
  if (!value) throw new Error(`build-pages: could not find ${label} in its source report`);
  return value;
}
function latestChanges() {
  // Walk version sections in order and use the first one that actually has bullets —
  // an empty "## [Unreleased]" (the normal state right after a release) must not win
  // over the dated section below it that has the real content.
  const sections = changelog.matchAll(/## \[[^\]]+\][\s\S]*?(?=\n## \[|\n\[Unreleased\]:|$)/g);
  let section = "";
  for (const m of sections) {
    if (/^- /m.test(m[0])) {
      section = m[0];
      break;
    }
  }
  // Bullets wrap across several lines in the CHANGELOG; join each "- …" with its indented
  // continuation lines so the status page shows the whole item, not a truncated fragment.
  const items = [];
  let cur = null;
  // Split on \r?\n: a Windows checkout (autocrlf) leaves a trailing \r that a `.`-based
  // `/^- (.*)$/` won't cross (JS `.` and `$` treat \r as a line terminator), which silently
  // emptied the changes list. Tolerating CRLF here keeps the parse identical on both OSes.
  for (const line of section.split(/\r?\n/)) {
    const m = /^- (.*)$/.exec(line);
    if (m) {
      if (cur !== null) items.push(cur);
      cur = m[1];
    } else if (cur !== null) {
      // A blank line or heading ends the bullet; anything else — indented OR a column-0
      // "lazy continuation" (valid CommonMark, and how the formatter reflows wrapped
      // bullets) — is still part of the current item.
      if (line.trim() === "" || /^#{1,6}\s/.test(line)) {
        items.push(cur);
        cur = null;
      } else {
        cur += ` ${line.trim()}`;
      }
    }
  }
  if (cur !== null) items.push(cur);
  // Strip inline markdown (bold/code) — these bullets render as plain HTML text.
  return items.slice(0, 4).map((s) =>
    s
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1"),
  );
}
function git(args, fallback = "unknown") {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim() || fallback;
  } catch {
    return fallback;
  }
}
async function fetchJsonWithRetry(url, { timeoutMs = 5000, attempts = 3 } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const headers = {
        accept: "application/vnd.github+json",
        "user-agent": "forgekit-pages-build",
      };
      try {
        const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
        if (cached.etag) headers["if-none-match"] = cached.etag;
        if (cached.lastModified) headers["if-modified-since"] = cached.lastModified;
      } catch {}
      const res = await fetch(url, { headers, signal: ac.signal });
      if (res.status === 304) return JSON.parse(readFileSync(cacheFile, "utf8")).data;
      if (res.status === 403 || res.status === 429) throw new Error(`rate limited (${res.status})`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      mkdirSync(dirname(cacheFile), { recursive: true });
      writeFileSync(
        cacheFile,
        JSON.stringify(
          {
            etag: res.headers.get("etag"),
            lastModified: res.headers.get("last-modified"),
            data,
          },
          null,
          2,
        ),
      );
      return data;
    } catch (e) {
      last = e;
      await new Promise((r) =>
        setTimeout(r, Math.min(1000, 100 * 2 ** i) + Math.floor(Math.random() * 50)),
      );
    } finally {
      clearTimeout(timer);
    }
  }
  throw last;
}
export async function collect({ live = process.env.BUILD_PAGES_LIVE === "1" } = {}) {
  let github = null;
  if (live) {
    try {
      const data = await fetchJsonWithRetry(api);
      github = {
        stars: Number.isFinite(data?.stargazers_count) ? data.stargazers_count : null,
        forks: Number.isFinite(data?.forks_count) ? data.forks_count : null,
        issues: Number.isFinite(data?.open_issues_count) ? data.open_issues_count : null,
      };
    } catch (e) {
      console.warn(`GitHub live data unavailable: ${e.message}`);
    }
  }
  return {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    node: pkg.engines?.node ?? "",
    license: pkg.license,
    deps: Object.keys(pkg.dependencies ?? {}).length,
    commit: git(["rev-parse", "--short", "HEAD"]),
    branch: git(["branch", "--show-current"]),
    generated: new Date().toISOString(),
    github,
    speed: measurement(
      benchmarks,
      /^\|\s*substrate\s*\| substrateCheck[^|]+\|\s*([^|]+)\|/m,
      "substrate median",
    ),
    impact: measurement(
      benchmarks,
      /^\|\s*atlas\s*\| impact\("[^"]+"\) \(warm adjacency\)\s*\|\s*([^|]+)\|/m,
      "warm impact median",
    ),
    routingOverhead: `${measurement(routingStudy, /routed pipeline spent [^\n]+?\*\*([\d.]+)% more\*\*/, "held-out routing cost")}%`,
    benchUpdated: measurement(benchmarks, /"date":\s*"(\d{4}-\d{2}-\d{2})T/, "benchmark date"),
    latest: latestChanges(),
  };
}
// The status page shares the landing page's palette and font stack: the same warm
// ember/near-black color tokens, one accent, a system font stack. test/pages.test.js
// enforces that color + font parity across both public surfaces, plus a non-empty changes
// list and no phantom webfont — so the two can't silently drift into two different
// "school-project" looks again. The fluid type/space scale is enforced on this page only;
// the landing intentionally uses a separate editorial scale while sharing the brand source.
export function render(d) {
  const live = d.github
    ? `<span class="chip">${esc(d.github.stars)} stars</span><span class="chip">${esc(d.github.forks)} forks</span><span class="chip">${esc(d.github.issues)} open issues</span>`
    : "";
  const title = "ForgeKit project status, benchmarks and recent changes";
  const description =
    "Read the project version, measured change-impact and pre-edit check times, routing evaluation and latest release changes from the ForgeKit repository.";
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    url: `${SITE}/status/`,
    description,
    about: { "@type": "SoftwareApplication", name: "ForgeKit", softwareVersion: d.version },
  });
  return `<!doctype html><html lang="en"><head>${pageHead({ path: "status/", title, description })}<script type="application/ld+json">${jsonLd}</script><style>
${rootTokensCss()}
:root{--r-s:6px;--r-m:12px;--r-pill:999px}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(960px 400px at 85% -10%,rgba(242,100,48,.16),transparent 70%),var(--bg);color:var(--text);font:var(--fs-0)/1.65 var(--sans);-webkit-font-smoothing:antialiased}
::selection{background:var(--brand);color:var(--bg)}
p{margin:var(--sp-4) 0}
a{color:inherit}
a:focus-visible,button:focus-visible{outline:2px solid var(--brand);outline-offset:var(--sp-1);border-radius:var(--r-s)}
.wrap{width:min(1080px,calc(100% - 48px));margin:0 auto}
.skip{position:absolute;left:1rem;top:0;background:var(--panel);padding:var(--sp-2);transform:translateY(-150%)}.skip:focus{transform:none}
.nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--sp-4);padding:var(--sp-4) 0;border-bottom:1px solid var(--line)}
.brand{font:600 var(--fs-0) var(--mono);text-decoration:none}
.brand em{font-style:normal;color:var(--brand)}
.links{display:flex;gap:var(--sp-6);flex-wrap:wrap;font-size:var(--fs-n1)}
.links a{color:var(--muted);text-decoration:none}
.links a:hover{color:var(--text)}
.hero{padding:var(--sp-16) 0 var(--sp-12)}
.eyebrow{font:500 var(--fs-n1) var(--mono);color:var(--brand);letter-spacing:.12em;text-transform:uppercase;margin:0 0 var(--sp-4)}
h1{font-size:var(--fs-6);line-height:1.05;letter-spacing:-.02em;margin:0 0 var(--sp-4);max-width:800px;font-weight:700}
.lead{font-size:var(--fs-1);color:var(--muted);max-width:680px;margin:0 0 var(--sp-8)}
.btn{display:inline-block;text-decoration:none;font:600 var(--fs-n1) var(--sans);border-radius:var(--r-pill);padding:var(--sp-3) var(--sp-7);border:1px solid var(--line)}
.btn.primary{background:var(--brand);border-color:var(--brand);color:var(--bg)}
.btn.primary:hover{background:var(--text);border-color:var(--text)}
.btn:not(.primary):hover{border-color:var(--faint)}
.meta{display:flex;gap:var(--sp-3);flex-wrap:wrap;margin-top:var(--sp-8)}
.chip{font:500 var(--fs-n1) var(--mono);color:var(--muted);border:1px solid var(--line);border-radius:var(--r-pill);padding:var(--sp-2) var(--sp-4)}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:var(--sp-4);margin:var(--sp-12) 0}
.cell{background:var(--panel);border:1px solid var(--line);border-radius:var(--r-m);padding:var(--sp-8) var(--sp-6)}
.metric{font:600 var(--fs-4) var(--mono);letter-spacing:-.02em}
.metric em{font-style:normal;color:var(--brand)}
.cell strong{display:block;margin-top:var(--sp-2);font-size:var(--fs-n1)}
.muted{color:var(--muted);font-size:var(--fs-n1)}
.src{font:400 var(--fs-n2) var(--mono);color:var(--faint);margin-top:var(--sp-3)}
section{padding:var(--sp-12) 0;border-bottom:1px solid var(--line)}
h2{font-size:var(--fs-2);letter-spacing:-.01em;margin:0 0 var(--sp-4)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--r-m);padding:var(--sp-8)}
.terminal{font:400 var(--fs-n1)/1.7 var(--mono);overflow-x:auto;white-space:pre;background:var(--panel-2);color:var(--text);border-radius:var(--r-m);padding:var(--sp-6);border:1px solid var(--line);box-shadow:var(--shadow)}
.list{display:grid;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere;gap:var(--sp-3);padding:0;list-style:none;margin:0}
.list li{border-left:2px solid var(--brand);padding-left:var(--sp-4);color:var(--muted);font-size:var(--fs-n1)}
code{font:500 var(--fs-n1) var(--mono);background:var(--panel-2);border:1px solid var(--line);border-radius:var(--r-s);padding:0 var(--sp-2)}
footer{padding:var(--sp-8) 0;color:var(--faint);font-size:var(--fs-n1)}
@media(max-width:800px){.grid{grid-template-columns:1fr}}
</style></head><body>
<a class="skip" href="#top">Skip to content</a>
<div class="wrap">
<header class="nav">
  <a class="brand" href="../">forge<em>kit</em></a>
  <nav class="links" aria-label="Primary">
    <a href="../">Home</a><a href="../docs/">Docs</a><a href="../diagrams/">Diagrams</a>
    <a href="#changes">Recent changes</a><a href="#sources">Data sources</a><a href="${BRAND.site.repo}">GitHub</a>
  </nav>
</header>
<main id="top">
  <section class="hero" style="border-bottom:0;padding-bottom:0">
    <p class="eyebrow">${esc(d.name)} · v${esc(d.version)} · Node ${esc(d.node)}</p>
    <h1>ForgeKit project status</h1>
    <p class="lead">Release details, measured benchmarks and changes in the checkout used to build this page.</p>
    <p><a class="btn primary" href="../docs/quickstart/">Try the CLI</a> <a class="btn" href="../docs/">Browse documentation</a></p>
    <div class="meta">
      <span class="chip">${esc(d.license)} license</span><span class="chip">${esc(d.deps)} runtime dependencies</span>
      <span class="chip">Commit ${esc(d.commit)}</span>${live}
    </div>
  </section>
  <div class="grid" aria-label="Measured outcomes">
    <article class="cell"><div class="metric"><em>${esc(d.impact)}</em></div><strong>blast-radius lookup</strong>
      <p class="muted">Median lookup time with the code graph’s adjacency index already warm.</p>
      <p class="src"><a href="${BRAND.site.repo}/blob/HEAD/reports/benchmarks.md">Benchmark report</a></p></article>
    <article class="cell"><div class="metric"><em>${esc(d.speed)}</em></div><strong>pre-action gate</strong>
      <p class="muted">Median time for the combined pre-edit checks on the benchmark repository with model calls disabled.</p>
      <p class="src"><a href="${BRAND.site.repo}/blob/HEAD/reports/benchmarks.md">Benchmark report</a></p></article>
    <article class="cell"><div class="metric"><em>${esc(d.routingOverhead)}</em></div><strong>more cost than always-premium</strong>
      <p class="muted">Reported spend across 64 non-halted tasks in the 80-task held-out routing evaluation.</p>
      <p class="src"><a href="${BRAND.site.repo}/tree/HEAD/research/empirical-refutation">Held-out evaluation</a></p></article>
  </div>
  <section id="quickstart"><h2>Quickstart</h2>
    <div class="terminal">npm install -g ${esc(d.name)}
forge demo</div>
    <p><a href="../docs/quickstart/">Set up ForgeKit in your repository</a></p>
  </section>
  <section id="changes"><h2>Latest repo changes</h2>
    <div class="card"><ul class="list">${d.latest.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <p><a href="${BRAND.site.repo}/blob/HEAD/CHANGELOG.md">Read the changelog</a></p></div>
  </section>
  <section id="sources"><h2>Data Sources</h2>
    <div class="card"><p class="muted">Built <time datetime="${esc(d.generated)}">${esc(d.generated.slice(0, 10))}</time> from commit <code>${esc(d.commit)}</code>. The benchmark report records a run on <time datetime="${esc(d.benchUpdated)}">${esc(d.benchUpdated)}</time>.</p>
    <ul class="list">
      <li><a href="${BRAND.site.repo}/blob/HEAD/package.json">Package manifest</a></li>
      <li><a href="${BRAND.site.repo}/tree/HEAD/research/empirical-refutation">Routing evaluation and methodology</a></li>
      <li><a href="${BRAND.site.repo}/blob/HEAD/CHANGELOG.md">Release notes</a></li>
      <li><a href="${BRAND.site.repo}/blob/HEAD/reports/benchmarks.md">Benchmark environment and measured results</a></li>
      ${d.github ? `<li><a href="${api}">GitHub repository counters at build time</a></li>` : ""}
    </ul></div>
  </section>
</main>
<footer><a href="../docs/">Documentation</a> · <a href="../docs/contributing/">Contributing</a> · <a href="../sitemap.xml">Sitemap</a></footer>
</div></body></html>`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--site" || !args[1])) {
    throw new Error("Usage: node scripts/build-pages.mjs [--site output-directory]");
  }
  const full = args.length > 0;
  const destination = full ? resolve(args[1]) : join(root, "public");
  const status = join(destination, full ? "status/index.html" : "index.html");
  mkdirSync(dirname(status), { recursive: true });
  writeFileSync(status, render(await collect()));
  writeGuides(destination, pkg, readManifest(root).diagrams);
  if (full) {
    for (const file of ["index.html", "app.js", "404.html"]) {
      copyFileSync(join(root, "landing", file), join(destination, file));
    }
    cpSync(join(root, "landing/media"), join(destination, "media"), { recursive: true });
    for (const file of ["og.jpg", "favicon.svg", "apple-touch-icon.png"]) {
      copyFileSync(join(root, "docs/assets", file), join(destination, file));
    }
    await buildDiagramSite(root, join(destination, "diagrams"));
  }
  console.log(`Built ${full ? "the Pages site" : "status and documentation"} in ${destination}`);
}

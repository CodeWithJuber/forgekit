// Presentation for Pages. The interactive Archify export stays byte-for-byte intact.
import { escapeHtml as esc, pageHead } from "./pages/head.mjs";

const galleryDescription =
  "Explore ForgeKit’s project setup, coding-agent hooks, verification, shared memory and routing through interactive diagrams and text equivalents.";
const styles = `
* { box-sizing: border-box }
body { margin: 0; background: var(--bg); color: var(--text); font: 1rem/1.55 var(--sans, system-ui) }
a { color: var(--brand); text-underline-offset: .18em }
a:hover { text-decoration-thickness: .13em }
:focus-visible { outline: 3px solid var(--brand); outline-offset: 4px }
.skip { position: absolute; transform: translateY(-170%); background: var(--panel); padding: .5rem 1rem }
.skip:focus { transform: none }
nav, main, footer { max-width: 76rem; margin: auto; padding-inline: clamp(1rem, 4vw, 3rem) }
nav { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem 1.3rem; padding-block: 1.15rem; border-bottom: 1px solid var(--line) }
nav a, .wordmark { color: var(--text) }
.wordmark { font-weight: 800; text-decoration: none; margin-inline-end: auto; font-size: 1.15rem }
main { padding-block: clamp(2rem, 5vw, 4rem) }
h1, h2 { line-height: 1.14; letter-spacing: -.035em; text-wrap: balance }
h1 { font-size: clamp(2rem, 4.3vw, 3.65rem); margin: 0; max-width: 27ch }
h2 { font-size: clamp(1.45rem, 2.3vw, 2rem); margin: 2.5rem 0 .9rem }
.intro { max-width: 67ch; color: var(--muted); font-size: 1.12rem }
.cards { list-style: none; padding: 0; margin: 0; display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)) }
.cards li { min-width: 0 }
.cards a { height: 100%; display: block; padding: .75rem 1rem 1rem; border: 1px solid var(--line); border-radius: .8rem; background: var(--panel); color: var(--text); text-decoration: none }
.cards a:hover { border-color: var(--brand) }
.cards img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 9; object-fit: contain; border-radius: .35rem; background: var(--bg-2) }
.cards strong, .cards small { display: block; margin-top: .6rem }
.cards small, dd, footer { color: var(--muted) }
.viewer-links { display: flex; flex-wrap: wrap; gap: .5rem 1.4rem }
.chart { position: relative; display: grid; min-height: 22rem; height: min(70vh, 43rem); margin: 1rem 0; border: 1px solid var(--line); border-radius: .65rem; overflow: hidden; background: var(--panel) }
.chart img, .chart iframe { width: 100%; height: 100%; min-width: 0; min-height: 0 }
.chart img { object-fit: contain }
.chart iframe { position: absolute; inset: 0; border: 0; visibility: hidden }
.chart.ready img { visibility: hidden }
.chart.ready iframe { visibility: visible }
details { padding: 1rem; border: 1px solid var(--line); border-radius: .65rem; overflow-wrap: anywhere }
summary { cursor: pointer; font-weight: 650 }
dl { display: grid; gap: .3rem 1rem; grid-template-columns: minmax(7rem, 1fr) 3fr }
dt { font-weight: 650 }
dd { margin: 0 }
.links li + li { margin-top: .35rem }
.sr { position: absolute; width: 1px; height: 1px; margin: -1px; clip-path: inset(50%); overflow: hidden }
footer { border-top: 1px solid var(--line); padding-block: 1.2rem; display: flex; flex-wrap: wrap; gap: .6rem 1.3rem }
@media (max-width: 36rem) {
  .chart { min-height: 20rem; height: 67vh }
  dl { display: block } dd { margin: 0 0 .6rem }
}
`;

function page({ site, title, description, route, tokensCss, body, footer }) {
  const base = esc(site);
  const head = pageHead({
    path: route,
    title,
    description,
    site,
    article: route.endsWith(".html"),
  });
  return `<!doctype html>
<html lang="en"><head>${head}
<style>${tokensCss}${styles}</style></head><body>
<a class="skip" href="#content">Skip to content</a>
<header><nav aria-label="Primary"><a class="wordmark" href="${base}/">ForgeKit</a><a href="${base}/docs/">Documentation</a><a href="${base}/diagrams/">Diagrams</a></nav></header>
<main id="content">${body}</main><footer>${footer}<a href="${base}/status/">Project status</a></footer>
</body></html>
`;
}

/** Link text and summaries identify the gallery thumbnails for screen readers. */
export function galleryHtml(manifest, { site = "", repo = "", tokensCss = "" } = {}) {
  const sections = new Map();
  for (const entry of manifest.diagrams) {
    const name = entry.section ?? "Diagrams";
    if (!sections.has(name)) sections.set(name, []);
    const id = esc(entry.id);
    sections
      .get(name)
      .push(
        `<li><a href="${id}.html"><img src="${id}.svg" alt="" width="540" height="304" loading="lazy"><strong>${esc(entry.title)}</strong><small>${esc(entry.description)}</small></a></li>`,
      );
  }
  const groups = Array.from(
    sections,
    ([name, cards]) =>
      `<section><h2>${esc(name)}</h2><ul class="cards">${cards.join("")}</ul></section>`,
  ).join("");
  return page({
    site,
    tokensCss,
    title: "ForgeKit diagrams | Workflows and architecture for AI coding agents",
    description: galleryDescription,
    route: "/diagrams/",
    body: `<h1>ForgeKit diagrams</h1><p class="intro">Trace a code change from setup to test results, or explore how ForgeKit shares rules and memory across coding agents. Each diagram has an interactive viewer, an SVG and a text version.</p>${groups}`,
    footer: `<a href="${esc(repo)}/tree/HEAD/docs/diagrams">Diagram sources on GitHub</a><a href="https://github.com/tt-a1i/archify">Archify renderer</a>`,
  });
}

/** A reading order derived from the same typed source as the graphic, including branches. */
function textEquivalent(source) {
  const nodes = source.nodes ?? source.components ?? source.participants ?? source.states;
  const edges =
    source.edges ?? source.connections ?? source.messages ?? source.transitions ?? source.flows;
  const labels = new Map(nodes.map((n) => [n.id, n.label]));
  const notes = nodes
    .filter((n) => n.sublabel || n.tag)
    .map(
      (n) =>
        `<dt>${esc(n.label)}</dt><dd>${[n.sublabel, n.tag].filter(Boolean).map(esc).join(" · ")}</dd>`,
    );
  const relations = edges.map(
    (e) =>
      `<li>${esc(labels.get(e.from))}<span aria-hidden="true"> → </span><span class="sr"> to </span>${esc(labels.get(e.to))}${e.label ? ` (${esc(e.label)})` : ""}</li>`,
  );
  const cards = (source.cards ?? []).map(
    (card) =>
      `<dt>${esc(card.title)}</dt><dd><ul>${card.items.map((text) => `<li>${esc(text)}</li>`).join("")}</ul></dd>`,
  );
  const headings = source.diagram_type === "sequence" ? "Messages in order" : "Connections";
  return `<details><summary>Read the diagram as text</summary><div id="diagram-text">
${notes.length ? `<h3>Diagram labels</h3><dl>${notes.join("")}</dl>` : ""}
<h3>${headings}</h3><ol class="links">${relations.join("")}</ol>
${cards.length ? `<h3>Notes</h3><dl>${cards.join("")}</dl>` : ""}</div></details>`;
}

// The fallback SVG and text exist before JavaScript executes. Preserve Archify's
// share links (node, route, theme, etc.) and full-viewport embed/presentation mode.
const enhanceViewer = `<script>
(() => {
  const link = document.getElementById("open-viewer");
  const target = new URL(link.href);
  target.search = location.search;
  if (!document.getElementById(location.hash.slice(1))) target.hash = location.hash;
  link.href = target.href;
  if (target.searchParams.get("embed") === "1" || target.searchParams.get("present") === "1") {
    location.replace(target.href);
    return;
  }
  const frame = document.querySelector(".chart iframe");
  frame.addEventListener("load", () => {
    if (frame.contentDocument?.getElementById("btn-export")) frame.parentElement.classList.add("ready");
  });
  frame.src = target.href;
})();
</script>`;

export function diagramHtml(entry, source, { site, repo, tokensCss }) {
  const id = esc(entry.id);
  const description = entry.description || entry.title;
  const guide = entry.usedIn?.find((file) => file.endsWith(".md"));
  const guideLink = guide
    ? `<a href="${esc(repo)}/blob/HEAD/${esc(guide)}">Read the guide on GitHub</a>`
    : "";
  return page({
    site,
    tokensCss,
    title: `${entry.title} | ForgeKit diagrams`,
    description,
    route: `/diagrams/${entry.id}.html`,
    body: `<h1>${esc(entry.title)}</h1><p class="intro">${esc(description)}</p>
<p class="viewer-links"><a id="open-viewer" href="viewers/${id}.html">Open full-screen viewer</a><a href="${id}.svg">View SVG</a><a href="#diagram-text">Read as text</a></p>
<figure class="chart"><img src="${id}.svg" alt="${esc(description)}"><iframe title="Interactive diagram: ${esc(entry.title)}" allowfullscreen></iframe></figure>
${textEquivalent(source)}${enhanceViewer}`,
    footer: `<a href="${esc(site)}/diagrams/">All diagrams</a>${guideLink}<a href="${esc(repo)}/blob/HEAD/docs/diagrams/src/${id}.${esc(entry.type)}.json">Diagram source on GitHub</a>`,
  });
}

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, rootTokensCss } from "../../src/brand.js";
import { HOSTS } from "../../src/hosts.js";
import { KNOWN_TOOLS } from "../../src/repo_config.js";
import { escapeHtml, pageHead } from "./head.mjs";

const SITE = BRAND.site.url.replace(/\/+$/, "");
const REPO = BRAND.site.repo;

const source = (file) => `${REPO}/blob/HEAD/${file}`;
const commands = (body) => `<pre><code>${escapeHtml(body)}</code></pre>`;
const guidePath = (slug) => (slug ? `docs/${slug}/` : "docs/");

// Route names, card summaries, head metadata and the sitemap share this list.
const guides = [
  {
    slug: "",
    label: "Overview",
    heading: "ForgeKit documentation",
    title: "ForgeKit documentation for AI coding agents",
    description:
      "Install the CLI, configure a coding agent, trace a proposed edit and run your project’s tests with ForgeKit.",
  },
  {
    slug: "quickstart",
    label: "Quickstart",
    heading: "Install ForgeKit and run the demo",
    title: "ForgeKit quickstart: install the CLI and run your first check",
    description:
      "Watch ForgeKit catch a broken test in a temporary Git repository, then set up a project and inspect the files it generates.",
    body: ({ pkg }) => `<h2>Try the verifier</h2>
<p>Install Git and Node.js <code>${escapeHtml(pkg.engines.node)}</code> with npm. Run the demo from any directory.</p>
${commands(`npm install -g ${pkg.name}\nforge demo`)}
<p>The demo creates a temporary Git repository and runs a real test three times. Look for <strong>green tree: PASS</strong>, <strong>broken tree: FAIL</strong> and <strong>fixed tree: PASS</strong>. It removes the temporary project when it finishes.</p>
<h2>Set up your own repository</h2>
<p>From the root of your Git checkout, generate the project files, inspect the changes and check your installation.</p>
${commands("forge init --no-settings\ngit status --short\nforge doctor")}
<p>Initialization adds a managed block to <code>AGENTS.md</code> and emits configuration for the tools it detects. A fresh checkout defaults to Claude Code. The <code>--no-settings</code> flag skips the merge into your user-level Claude settings. Doctor can report an optional provider or user setting as missing on this path.</p>
<p>To select particular tools, follow <a href="../integrations/">Configure your coding agent</a>. For plugin installation and alternative install paths, see the <a href="${source("ONBOARDING.md")}">onboarding guide on GitHub</a>.</p>
<h2>Check an edit</h2>
<p>After making a change in a project with tests, run <code>forge verify</code>. Read the suite results when it reports a failure or an incomplete run.</p>
<p class="next"><a href="../workflow/">Follow a change through planning, impact analysis and verification <span aria-hidden="true">→</span></a></p>`,
  },
  {
    slug: "workflow",
    label: "Verification workflow",
    heading: "Trace and verify a code change",
    title: "ForgeKit verification workflow: from change impact to test results",
    description:
      "Use forge substrate and forge impact to plan a change. Run forge verify after editing and interpret passing, failing, incomplete or suspect results.",
    body: () => {
      const svg = readFileSync(join(BRAND.root, "docs/diagrams/verify-pipeline.svg"), "utf8");
      const bounds = svg.match(/<svg\s[^>]*?viewBox="0 0 (\d+) (\d+)"/);
      if (!bounds) throw new Error("verify-pipeline.svg has no supported viewBox");
      return `<h2>Plan with a specific task</h2>
<p>Run these commands from your project root. This example has an <code>add</code> function in <code>add.js</code> and a test that imports it. Substitute a symbol and task from your own checkout.</p>
${commands('forge substrate "Add a regression test for add in add.js"\nforge impact add')}
<p>Read the pre-edit report for assumptions, possible affected files and verification steps. Answer any clarification questions before editing. Impact follows the code graph and other available evidence. An empty result means the analysis found no dependents.</p>
<h2>Run the checks on the edited tree</h2>
${commands("forge impact --diff\nforge verify")}
<p>The diff check reports likely dependents of the changed code. The verifier runs detected project suites and binds its result to the checkout it tested. Edit again and run verification again. Use <code>forge verify --json</code> to read <code>tests.status</code> in a script.</p>
<dl class="verdicts">
  <dt><code>PASS</code></dt><dd>The required checks ran successfully for the tested tree.</dd>
  <dt><code>FAIL</code></dt><dd>A check failed. Use the suite output to locate the failure.</dd>
  <dt><code>NOT_CONFIGURED</code></dt><dd>No test runner was found. Add or configure a real project test command.</dd>
  <dt><code>INCOMPLETE</code></dt><dd>Verification could not finish or bind its result to the tree. Read the reason, such as a missing runner or a file changing during the run.</dd>
  <dt><code>SUSPECT</code></dt><dd>Test integrity checks flagged a change, such as removed assertions. Review the reported evidence.</dd>
</dl>
<figure><a href="../../diagrams/verify-pipeline.html"><img src="../../diagrams/verify-pipeline.svg" width="${bounds[1]}" height="${bounds[2]}" loading="lazy" alt="Verification flow from suite discovery and before-and-after tree fingerprints to the test result and stored evidence"></a>
<figcaption><a href="../../diagrams/verify-pipeline.html">Explore the verification diagram</a></figcaption></figure>
<p>Read the <a href="${source("src/verify.js")}">verifier implementation</a> or examine the <a href="${source("src/demo.js")}">demo that reproduces a failing test</a>.</p>`;
    },
  },
  {
    slug: "integrations",
    label: "Agent integrations",
    heading: "Configure your coding agent",
    title: "ForgeKit agent integrations: project configuration, MCP and hooks",
    description:
      "Select Codex, Cursor or another supported host, inspect its generated configuration and enable project hooks where the client supports them.",
    body: () => `<h2>Select the hosts for a project</h2>
<p>Run these commands in a checkout used with Codex and Cursor.</p>
${commands("forge init --tools codex,cursor --no-settings\nforge sync")}
<p>Both hosts get the shared rules in <code>AGENTS.md</code>. ForgeKit emits MCP server configuration in <code>.codex/config.toml</code> and <code>.cursor/mcp.json</code>. Subsequent syncs use the recorded selection and report how many files changed.</p>
<details><summary>All tool names accepted by <code>--tools</code></summary><p>${KNOWN_TOOLS.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}. The <code>copilot</code> alias selects <code>vscode</code>. Use <code>all</code> to emit configuration for every target.</p></details>
<h2>Enable project hooks</h2>
<p>Project hooks let supported hosts run checks on their own events. Check the current state, enable the two hosts and inspect the resulting configuration.</p>
${commands("forge hooks status\nforge hooks on --hosts codex,cursor\nforge hooks status")}
<p>Review the generated commands before sharing them. In Codex, trust the project and review each hook with <code>/hooks</code>. Keep the CLI on the host’s execution path. The status command reports local wiring. Run the host itself to confirm that a specific callback reaches it.</p>
<table><caption>Project hook files by host</caption><thead><tr><th scope="col">Host</th><th scope="col">Project file</th></tr></thead><tbody>
${Object.values(HOSTS)
  .filter((host) => host.file)
  .map(
    (host) =>
      `<tr><th scope="row">${escapeHtml(host.label)}</th><td><code>${escapeHtml(host.file)}</code></td></tr>`,
  )
  .join("\n")}
</tbody></table>
<p>Kimi Code uses a per-user plugin. Devin can read Claude’s project settings. For host-specific trust steps, MCP registration and the level of testing for each capability, see the <a href="${source("docs/INTEGRATIONS.md")}">full integration matrix</a>.</p>
<p class="next"><a href="../workflow/">Run a verification workflow in your configured project <span aria-hidden="true">→</span></a></p>`,
  },
  {
    slug: "contributing",
    label: "Contributing",
    heading: "Contribute to ForgeKit",
    title: "Contributing to ForgeKit: report issues, test changes and open a pull request",
    description:
      "Find the right GitHub support channel, set up a ForgeKit checkout and verify a contribution before opening a pull request.",
    body: () => `<h2>Choose where to start</h2>
<ul><li><a href="${REPO}/discussions">Ask a question or discuss a larger change</a> with the community.</li>
<li><a href="${REPO}/issues/new/choose">Open a bug report or feature request</a>. For a bug, include the steps to reproduce it, the observed result and your Node.js and ForgeKit versions.</li>
<li><a href="${source("SECURITY.md")}">Use the security policy</a> for private vulnerability reports.</li></ul>
<h2>Verify a pull request</h2>
<p>Fork the repository on GitHub, clone your fork and create a working branch. From its root, run the same development checks a reviewer can reproduce.</p>
${commands("npm ci\nnpm run check\nnpm run typecheck\nnpm test\nnode src/cli.js docs check")}
<p>When a change affects generated documentation, run <code>node src/cli.js docs render</code> and inspect the diff. Keep the change focused, include relevant tests and add a release-note fragment in <code>changelog.d/</code>. Sign off your commit with <code>git commit -s</code> and open your pull request against <code>master</code>.</p>
<p>Find the requirements in the <a href="${source("CONTRIBUTING.md")}">contributing guide</a>, <a href="${source("CODE_OF_CONDUCT.md")}">code of conduct</a> and <a href="${source("LICENSE")}">MIT license</a>.</p>`,
  },
];

function overview() {
  const cards = guides
    .slice(1)
    .map(
      (guide) =>
        `<li><a href="./${guide.slug}/"><strong>${escapeHtml(guide.heading)}</strong><span>${escapeHtml(guide.description)}</span></a></li>`,
    )
    .join("\n");
  return `<h2>Choose a guide</h2><ul class="cards">${cards}</ul>
<h2>Reference</h2>
<ul><li><a href="${source("README.md#all-commands")}">CLI command index</a></li>
<li><a href="../diagrams/">Architecture and workflow diagrams</a></li>
<li><a href="../status/">Repository status and benchmarks</a></li>
<li><a href="${source("SUPPORT.md")}">Getting help on GitHub</a></li></ul>`;
}

function renderGuide(guide, pkg) {
  const root = guide.slug ? "../../" : "../";
  const path = guidePath(guide.slug);
  const nav = guides
    .map(
      (item) =>
        `<li><a href="${root}${guidePath(item.slug)}"${item === guide ? ' aria-current="page"' : ""}>${escapeHtml(item.label)}</a></li>`,
    )
    .join("");
  return `<!doctype html>
<html lang="en"><head>
${pageHead({ path, title: guide.title, description: guide.description, article: Boolean(guide.slug) })}
<link rel="stylesheet" href="${root}docs/guides.css">
</head><body>
<a class="skip" href="#content">Skip to content</a>
<header class="topbar"><div class="site-width"><a class="wordmark" href="${root}">Forge<span>Kit</span></a>
<nav aria-label="Primary"><a href="${root}docs/">Docs</a><a href="${root}diagrams/">Diagrams</a><a href="${root}status/">Status</a><a href="${REPO}">GitHub</a></nav></div></header>
<div class="site-width layout"><nav aria-label="Documentation" class="sidebar"><ul>${nav}</ul></nav>
<main id="content"><h1>${escapeHtml(guide.heading)}</h1><p class="lead">${escapeHtml(guide.description)}</p>
${guide.body ? guide.body({ pkg }) : overview()}
</main></div>
<footer class="site-width"><a href="${root}docs/">Documentation</a><a href="${source("SUPPORT.md")}">Support</a><a href="${source("LICENSE")}">MIT license</a><a href="${root}sitemap.xml">Sitemap</a></footer>
</body></html>
`;
}

export function writeGuides(outDir, pkg, diagrams) {
  for (const guide of guides) {
    const dir = join(outDir, guidePath(guide.slug));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), renderGuide(guide, pkg));
  }
  const css = readFileSync(new URL("./guides.css", import.meta.url), "utf8");
  writeFileSync(join(outDir, "docs/guides.css"), `${rootTokensCss()}\n${css}`);
  const routes = [
    "",
    ...guides.map((guide) => guidePath(guide.slug)),
    "status/",
    "diagrams/",
    ...diagrams.map((entry) => `diagrams/${entry.id}.html`),
  ];
  const entries = routes.map(
    (route) => `  <url><loc>${escapeHtml(new URL(route, `${SITE}/`).href)}</loc></url>`,
  );
  writeFileSync(
    join(outDir, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`,
  );
}

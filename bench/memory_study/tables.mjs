// Render the saved numeric observations only. The dialogue source and any model
// weights are unnecessary for reporting.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";

const { values } = parseArgs({ options: { results: { type: "string" } } });
if (!values.results)
  throw new Error("Usage: node bench/memory_study/tables.mjs --results <directory>");
const file = (name) => readFileSync(join(values.results, name));
const manifest = JSON.parse(file("manifest.json"));
const { primary, groups } = JSON.parse(gunzipSync(file("summary.json.gz")));
const allTrials = gunzipSync(file("trials.jsonl.gz"))
  .toString("utf8")
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s));
if (manifest.schema !== 1 || manifest.observations !== allTrials.length) {
  throw new Error("Result schema or observation count disagrees with the manifest");
}
const trials = allTrials.filter((r) => r.split === "test");
const primaryBudget = 512;
const title = { locomo: "LoCoMo", engineering: "Engineering incidents", handoffs: "Handoffs" };
const names = new Map([
  ["forgekit", "ForgeKit lexical"],
  ["bm25", "BM25 turns"],
  ["sliding-window", "Recent window"],
  ["rolling-summary", "Rolling summary"],
  ["centroid-summary", "Centroid summary"],
  ["lsa", "Latent semantic analysis"],
  ["hybrid-rrf", "BM25 + latent semantic fusion"],
  ["minilm", "MiniLM"],
  ["minilm-rrf", "BM25 + MiniLM fusion"],
  ["forgekit-minilm", "ForgeKit + MiniLM"],
  ["published-summary-route", "Published summary routes to turns"],
  ["published-summary-text", "Published summary text"],
]);
const nameOf = (id) => names.get(id) ?? id;
const out = [];
const write = (...lines) => out.push(...lines, "");
const pct = (n) => (Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : "—");
const pp = (n) => (n >= 0 ? "+" : "") + (n * 100).toFixed(1);
const integerPair = (hits, count) => (count ? `${hits}/${count}` : "—");
const fraction = (x) => integerPair(x.hits, x.n);
const nonempty = (x) => integerPair(x.n - x.hits, x.n);
function table(headers, rows) {
  const line = (cells) => `| ${cells.join(" | ")} |`;
  write(line(headers), line(headers.map(() => "---")), ...rows.map(line));
}

const testGroups = groups.filter((g) => g.split === "test");
const suites = Object.keys(title).filter((id) => testGroups.some((g) => g.corpus === id));
const methodsAt512 = (corpus) =>
  testGroups
    .filter((g) => g.corpus === corpus && g.budget === primaryBudget)
    .sort((a, b) => [...names.keys()].indexOf(a.method) - [...names.keys()].indexOf(b.method));

write("# Memory retrieval experiment tables");
write("## Primary comparison");
if (primary) {
  const { inference, clusterDifferences } = primary;
  const deltas = clusterDifferences.map((c) => c.difference);
  const total = deltas.reduce((a, b) => a + b, 0);
  const loo = deltas.map((d) => (total - d) / (deltas.length - 1));
  const n = clusterDifferences.reduce((sum, d) => sum + d.questions, 0);
  write(
    `ForgeKit lexical minus turn BM25 at ${primary.budget} tokens on LoCoMo. Each of the ${deltas.length} dialogues gets equal weight across its paired questions (${n} total). The hypothesis requires a gain of ${pp(primary.margin)} percentage points.`,
  );
  table(
    [
      "Decision",
      "Difference (pp)",
      "Paired 95% bootstrap CI (pp)",
      "Two-sided sign-flip p",
      "Leave-one-dialogue-out range (pp)",
    ],
    [
      [
        primary.decision,
        pp(inference.estimate),
        `${pp(inference.lower)} to ${pp(inference.upper)}`,
        `${inference.pValue.toPrecision(4)} (${inference.permutations} permutations)`,
        `${pp(Math.min(...loo))} to ${pp(Math.max(...loo))}`,
      ],
    ],
  );
} else {
  write(
    "The primary comparison requires paired observations for all ten external dialogues. This result directory contains no complete primary comparison.",
  );
}

write("## Retrieval under equal output budgets");
write(
  "Percentages average complete-evidence retrieval over eligible clusters with equal cluster weight. The 512-token column also gives the 95% cluster bootstrap interval. The hit count and mean actual returned tokens at 512 use the same answerable question set, weighted by question. Published summary text lacks turn alignments, so its citation score is unavailable. A dash indicates an unavailable measurement.",
);
for (const corpus of suites) {
  write(`### ${title[corpus]}`);
  const at512 = methodsAt512(corpus);
  const lookup = new Map(
    testGroups.filter((g) => g.corpus === corpus).map((g) => [`${g.method}/${g.budget}`, g]),
  );
  const coverage = (method, b) => pct(lookup.get(`${method}/${b}`)?.complete.estimate);
  table(
    ["Method", "256", "512 (95% CI)", "1,024", "Hits / answerable at 512", "Mean tokens at 512"],
    at512.map((g) => {
      const ci = g.complete;
      const middle =
        ci.estimate == null ? "—" : `${pct(ci.estimate)} (${pct(ci.lower)}–${pct(ci.upper)})`;
      return [
        nameOf(g.method),
        coverage(g.method, 256),
        middle,
        coverage(g.method, 1024),
        fraction(g.completeMicro),
        g.answerableTokens.mean?.toFixed(1) ?? "—",
      ];
    }),
  );
}

write("## Missing evidence, gate transfer and hazards at 512 tokens");
write(
  "Missing-query counts distinguish an empty candidate list from a nonempty packed context. Oversized candidates can leave the packed context empty. The gate withholds evidence according to thresholds fitted on six engineering development workspaces from two incident families, with six missing-evidence questions. Gate retention divides retained complete hits by ungated complete hits. Gated coverage divides those retained hits by all answerable questions. Hazards count wrong-scope or outdated evidence on questions carrying hazard annotations. A result can contain both current and outdated evidence.",
);
for (const corpus of suites) {
  write(`### ${title[corpus]}`);
  table(
    [
      "Method",
      "No candidates / missing",
      "Context shown / missing",
      "Gate withheld / missing",
      "Gate retained / ungated hits",
      "Gated hits / answerable",
      "Hazard / annotated",
    ],
    methodsAt512(corpus).map((g) => [
      nameOf(g.method),
      fraction(g.unanswerableAbstention),
      nonempty(g.unanswerableEmpty),
      fraction(g.gateUnanswerableAbstention),
      fraction(g.gateRetentionAmongHits),
      fraction(g.gateRetainedComplete),
      fraction(g.hazard),
    ]),
  );
}
const examples = [];
for (const corpus of suites.filter((c) => c !== "locomo")) {
  const exposed = trials
    .filter(
      (r) =>
        r.corpus === corpus &&
        r.method === "forgekit" &&
        r.budget === primaryBudget &&
        r.annotatedHazard &&
        r.hazard === 1,
    )
    .sort((a, b) => (a.question < b.question ? -1 : a.question > b.question ? 1 : 0));
  for (const outcome of [1, 0, null]) {
    const row = exposed.find((r) => r.complete === outcome);
    if (row)
      examples.push([
        title[corpus],
        row.question,
        row.kind,
        outcome === 1 ? "Complete" : outcome === 0 ? "Incomplete" : "Unanswerable",
        row.tokens,
      ]);
  }
}
if (examples.length) {
  write("### Examples of ForgeKit hazard exposure");
  write(
    "For each outcome present, the example is the first question ID in lexical order with a returned hazard. These examples identify inspectable authored cases.",
  );
  table(["Corpus", "Question ID", "Kind", "Evidence", "Tokens returned"], examples);
}

const surfaceGroups = methodsAt512("locomo").filter((g) => g.answerSurface.n > 0);
if (surfaceGroups.length) {
  write("## Literal answer availability on LoCoMo");
  const example = surfaceGroups[0];
  const clusters = new Set(
    trials
      .filter(
        (r) =>
          r.corpus === "locomo" &&
          r.method === example.method &&
          r.budget === primaryBudget &&
          r.surface != null,
      )
      .map((r) => r.cluster),
  );
  write(
    `At 512 tokens, ${example.answerSurface.n} of ${example.answerable} answerable questions qualify (${pct(example.answerSurface.n / example.answerable)}), spanning ${clusters.size} dialogues. A hit means the returned text contains the eligible answer string. An incidental match can earn credit.`,
  );
  table(
    ["Method", "Surface hits / eligible", "Share"],
    surfaceGroups.map((g) => [
      nameOf(g.method),
      fraction(g.answerSurface),
      pct(g.answerSurface.rate),
    ]),
  );
}

if (suites.includes("engineering")) {
  write("## Engineering history length at 512 tokens");
  write(
    "Cells show complete hits / answerable questions, pooled within each length. Each incident family appears at every length. The wording and answer values change across variants, so the length differences are descriptive.",
  );
  const lengths = new Map(
    manifest.workspaces
      .filter((w) => w.split === "test" && w.corpus === "engineering")
      .map((w) => [w.workspace, w.turns]),
  );
  const sizes = [...new Set(lengths.values())].sort((a, b) => a - b);
  const rows = trials.filter(
    (r) => r.corpus === "engineering" && r.budget === primaryBudget && r.complete != null,
  );
  table(
    ["Method", ...sizes.map((n) => `${n} turns`)],
    methodsAt512("engineering").map((g) => [
      nameOf(g.method),
      ...sizes.map((n) => {
        const group = rows.filter((r) => r.method === g.method && lengths.get(r.workspace) === n);
        return integerPair(
          group.reduce((total, r) => total + r.complete, 0),
          group.length,
        );
      }),
    ]),
  );
}
process.stdout.write(out.join("\n"));

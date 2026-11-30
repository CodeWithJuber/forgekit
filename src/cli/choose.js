// forge CLI — `forge choose`: pick between options from a decision file, with the maths in
// src/choose.js (musts remove options, a weighted score ranks the rest, exact weight flips and
// a seeded weight-sampling share say how robust the pick is). Facts come from a sourced catalog
// under data/choices/ or from the decision file itself; nothing here calls a model or the network.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, paint } from "./shared.js";

const CATALOG_DIR = join(BRAND.root, "data", "choices");
const out = (x) => console.log(JSON.stringify(x, null, 2));
const pct = (x) => `${Math.round(x * 100)}%`;

/** Parse a JSON file, naming the file in the error. */
function loadJsonFile(path, what) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`cannot read the ${what} ${path}: ${/** @type {Error} */ (err).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`the ${what} ${path} is not valid JSON: ${/** @type {Error} */ (err).message}`);
  }
}

/** The catalogs shipped under data/choices/, by name. */
export function catalogNames() {
  if (!existsSync(CATALOG_DIR)) return [];
  return readdirSync(CATALOG_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .sort();
}

/** A shipped catalog by name. The name is checked, so it can never point outside the folder. */
export function loadCatalog(name) {
  const names = catalogNames();
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(name) || !names.includes(name))
    throw new Error(
      `no catalog named ${JSON.stringify(name)}; available: ${names.join(", ") || "none"}`,
    );
  return loadJsonFile(join(CATALOG_DIR, `${name}.json`), "catalog");
}

/**
 * One sentence that justifies the result, built from the result alone (no model).
 * @param {any} r choose()'s result
 * @param {{options: any[], criteria: any[]}} resolved resolveDecision()'s result
 */
export function justify(r, resolved) {
  const name = (id) => resolved.options.find((o) => o.id === id)?.name ?? id;
  const label = (id) => resolved.criteria.find((c) => c.id === id)?.label ?? id;
  if (r.verdict === "none") {
    const failed = [...new Set(r.eliminated.map((e) => label(e.criterion)))];
    return `No option meets every must; relax one of: ${failed.join(", ")}.`;
  }
  const leader = r.ranking[0];
  const musts = resolved.criteria.filter((c) => c.must).map((c) => label(c.id));
  const strongest = Object.entries(leader.contributions)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([id]) => label(id));
  const because = [
    musts.length ? `it meets every must (${musts.join(", ")})` : "",
    strongest.length ? `it scores best on ${strongest.join(" and ")}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const share = r.robustness.winShare[leader.option] ?? 0;
  const gaps = r.unknownInLeader.length
    ? ` Its facts for ${r.unknownInLeader.map(label).join(", ")} are unknown, which only ever counts against it.`
    : "";
  if (r.verdict === "single")
    return `${name(leader.option)} is the only option that meets every must${musts.length ? ` (${musts.join(", ")})` : ""}.${gaps}`;
  if (r.verdict === "close") {
    const runnerUp = r.ranking[1];
    const flip = r.robustness.flips[0];
    const decideOn = flip ? ` Decide on ${label(flip.criterion)}.` : "";
    return `Close call: ${name(leader.option)} (${pct(share)} of nearby weightings) against ${name(runnerUp.option)} (${pct(r.robustness.winShare[runnerUp.option] ?? 0)}).${decideOn}${gaps}`;
  }
  return `${name(leader.option)}, because ${because || "it ranks first"}; it wins ${pct(share)} of nearby weightings.${gaps}`;
}

function render(r, resolved, decision) {
  const name = (id) => resolved.options.find((o) => o.id === id)?.name ?? id;
  const label = (id) => resolved.criteria.find((c) => c.id === id)?.label ?? id;
  // heading() prints only with --verbose; the question is part of the answer, so it always prints.
  if (decision.question) console.log(`  ${String(decision.question)}`);
  const tone = { clear: "ok", close: "warn", single: "ok", none: "err" }[r.verdict];
  console.log(`  verdict: ${paint(r.verdict, tone)}`);
  console.log(`  ${justify(r, resolved)}\n`);
  if (r.ranking.length) {
    console.log("  ranking (score 0-1, share of nearby weightings it wins):");
    r.ranking.forEach((x, i) => {
      const share = pct(r.robustness.winShare[x.option] ?? 0);
      const notes = [
        x.unknown.length ? `unknown: ${x.unknown.map(label).join(", ")}` : "",
        x.own?.length ? `your ratings: ${x.own.map(label).join(", ")}` : "",
      ].filter(Boolean);
      console.log(
        `    ${i + 1}. ${name(x.option).padEnd(26)} ${x.score.toFixed(2)}  ${share.padStart(4)}${notes.length ? paint(`  ${notes.join("; ")}`, "dim") : ""}`,
      );
    });
  }
  if (r.eliminated.length) {
    console.log("\n  removed by a must:");
    for (const e of r.eliminated)
      console.log(
        `    ${name(e.option)}: ${label(e.criterion)} ${e.reason === "unknown" ? "is unknown" : "is not met"}${e.source ? paint(`  ${e.source}`, "dim") : ""}`,
      );
  }
  if (r.robustness.flips.length) {
    console.log("\n  what would change the pick (weight change, within 1-5):");
    for (const f of r.robustness.flips.slice(0, 3))
      console.log(
        `    ${label(f.criterion)} ${f.weightChange > 0 ? "+" : ""}${f.weightChange.toFixed(2)} → ${name(f.to)}`,
      );
  }
  console.log(
    paint(
      `\n  ${r.robustness.samples} weightings drawn around yours (seed ${r.robustness.seed}).`,
      "dim",
    ),
  );
  if (r.trial) console.log(`  before you commit: ${r.trial}`);
  if (r.verdict !== "none" && r.ranking.length)
    console.log(
      paint(
        `  record it: ${BRAND.cli} decide "${decision.question ?? "choice"} → ${name(r.ranking[0].option)} — <why>"`,
        "dim",
      ),
    );
}

export async function handleChoose(argv) {
  const { checkArgs } = await import("./args.js");
  const C = await import("../choose.js");
  const parsed = checkArgs("choose", argv);
  const v = parsed?.values ?? {};
  const sub = parsed?.sub ?? "decide";
  const pos = parsed?.positionals ?? [];
  const args = pos.slice(pos[0] === sub ? 1 : 0);
  const json = v.json === true;

  if (sub === "catalogs") {
    const list = catalogNames().map((n) => {
      const c = loadCatalog(n);
      return {
        name: n,
        options: (c.options ?? []).map((o) => o.name),
        checked: c.checked,
        questions: (c.questions ?? []).length,
      };
    });
    if (json) return out(list);
    for (const c of list)
      console.log(
        `  ${c.name.padEnd(12)} ${c.options.join(", ")}  ${paint(`(${c.questions} questions, checked ${c.checked})`, "dim")}`,
      );
    return;
  }

  if (sub === "questions") {
    const catalog = loadCatalog(args[0]);
    const template = {
      question: `Which ${catalog.category} for <your project>?`,
      catalog: args[0],
      answers: Object.fromEntries(catalog.questions.map((q) => [q.id, "unsure"])),
    };
    if (json) return out({ questions: catalog.questions, template });
    for (const q of catalog.questions)
      console.log(
        `  ${q.id.padEnd(22)} ${q.ask}  ${paint(Object.keys(q.answers).join(" | "), "dim")}`,
      );
    console.log(
      `\n  Answer each with ${paint("yes", "ok")}, ${paint("no", "dim")} or unsure in a decision file, then run \`${BRAND.cli} choose <file>\`:\n`,
    );
    console.log(JSON.stringify(template, null, 2));
    return;
  }

  if (args.length !== 1)
    throw new Error(
      `Usage: ${BRAND.cli} choose <decision.json> [--catalog <name>] [--samples <n>] [--seed <n>] [--json]`,
    );
  const decision = loadJsonFile(args[0], "decision file");
  if (!decision || typeof decision !== "object" || Array.isArray(decision))
    throw new Error(`the decision file ${args[0]} must hold a JSON object`);
  const catalogName = v.catalog ?? decision.catalog;
  const catalog = catalogName === undefined ? undefined : loadCatalog(catalogName);
  const opts = {
    ...(v.samples === undefined ? {} : { samples: Number(v.samples) }),
    ...(v.seed === undefined ? {} : { seed: Number(v.seed) }),
  };
  const merged = catalogName === undefined ? decision : { ...decision, catalog: catalogName };
  const r = C.choose(merged, catalog, opts);
  const resolved = C.resolveDecision(merged, catalog);
  if (json) return out({ ...r, sentence: justify(r, resolved) });
  render(r, resolved, decision);
}

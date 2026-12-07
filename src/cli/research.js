// The `research` command: what happened on a topic recently, weighed by evidence
// (../recent_research.js). Items come from the keyless Hacker News source and/or a JSON file the
// host gathered with its own search tools; every claim is reported with its support and status.
// Imported directly, not through ./shared.js: this module is also published on its own in a
// standalone package, and shared.js reads a variable only the full CLI has.
import { readFileSync } from "node:fs";
import { BRAND, commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const CMD = commandLine("research");

const out = (x) => console.log(JSON.stringify(x, null, 2));
const STATUS = {
  corroborated: "ok",
  contested: "warn",
  superseded: "warn",
  unverified: "err",
  weak: "err",
};

/**
 * `research recent "<topic>" …` or `research outcome <domain> confirmed|contradicted`.
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{heading?: (text: string) => void}} [deps] `heading` prints the title line; the full
 *   CLI passes its own, which prints only when asked for (--verbose). Without one, no title.
 */
export async function handleResearch(argv, { heading = () => {} } = {}) {
  const { checkArgs } = await import("./args.js");
  const r = await import("../recent_research.js");
  const root = process.cwd();
  const parsed = checkArgs("research", argv);
  const v = parsed?.values ?? {};
  const sub = parsed?.sub ?? "recent";
  const pos = parsed?.positionals ?? [];
  const args = pos.slice(pos[0] === sub ? 1 : 0);
  const json = v.json === true;

  if (sub === "outcome") {
    const [domain, verdict] = args;
    if (!domain || !["confirmed", "contradicted"].includes(verdict))
      throw new Error(`Usage: ${CMD} outcome <domain> confirmed|contradicted`);
    const e = r.recordOutcome(root, domain, verdict === "confirmed");
    return json
      ? out(e)
      : console.log(
          `${e.domain}: reliability now ${e.reliability.toFixed(2)} (${e.confirmed} confirmed, ${e.contradicted} contradicted)`,
        );
  }
  const topic = args.join(" ").trim();
  if (!topic)
    throw new Error(`Usage: ${CMD} recent "<topic>" [--days N] [--items file.json] [--no-hn]`);
  const days = v.days === undefined ? 30 : Number(v.days);
  const items = [];
  if (v.items) {
    const given = JSON.parse(readFileSync(String(v.items), "utf8"));
    if (!Array.isArray(given))
      throw new Error(
        "--items must be a JSON array of {url, title, text, publishedAt, kind, author, engagement}",
      );
    items.push(...given);
  }
  const notes = [];
  if (v["no-hn"] !== true) {
    try {
      items.push(...(await r.fetchHackerNews(topic, { days })));
    } catch (e) {
      notes.push(`Hacker News unavailable: ${e.message}`);
    }
  }
  const res = {
    ...r.researchRecent(topic, items, { days, reliability: r.readReliability(root) }),
    notes,
  };
  if (json) return out(res);
  heading(`${BRAND.brand} research — ${topic} (last ${days} days)\n`);
  const c = res.counted;
  console.log(
    `  ${c.items} items · ${c.inWindow} in the window · ${c.undated} undated (excluded) · ${c.stories} stories\n`,
  );
  for (const s of res.brief) {
    console.log(
      `  ${paint(s.status.toUpperCase(), STATUS[s.status] ?? "dim")} ${s.title}  (support ${s.support}, ${s.chains.length} independent chain${s.chains.length === 1 ? "" : "s"}, ${s.reports} report${s.reports === 1 ? "" : "s"})`,
    );
    for (const ch of s.chains.slice(0, 4))
      console.log(
        `      ${ch.origin} · ${ch.at.slice(0, 10)}${ch.copies > 1 ? ` · ${ch.copies} copies` : ""} · ${ch.first}`,
      );
    if (s.sides) console.log(`      disputed by: ${s.sides.disputing.join(", ")}`);
    if (s.superseding) console.log(`      superseded by: ${s.superseding}`);
  }
  if (res.verifyFirst.length)
    console.log(`\n  verify before relaying: ${res.verifyFirst.map((x) => x.title).join(" · ")}`);
  for (const n of notes) console.log(`  note: ${n}`);
}

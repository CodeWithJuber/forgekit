// forge CLI — `forge traces analyze`: failure clusters from the kept session summaries, the
// harness runs and Claude Code's transcripts, with the rules and lessons they suggest. The
// proposals are printed and saved; nothing is applied (src/traces.js).
import { relative } from "node:path";
import { checkArgs, guardArgs } from "./args.js";
import { BRAND, paint } from "./shared.js";

const KIND_LABEL = {
  "tool-error": "tool error",
  "verification-failure": "verification failure",
  "repeated-edit": "repeated edit",
  "stop-gate-block": "stop-gate block",
  "human-correction": "human correction",
};

/** @param {string[]} argv as the dispatcher passes it (argv[0] is the command) */
export async function handleTraces(argv) {
  if (!guardArgs("traces", argv, { force: true })) return;
  const parsed = checkArgs("traces", argv, { force: true });
  const v = parsed?.values ?? {};
  const [sub, ...extra] = parsed?.positionals ?? [];
  if (sub !== "analyze" || extra.length) {
    process.stderr.write(
      `${BRAND.cli} traces: expected the analyze subcommand${sub && sub !== "analyze" ? ` (got "${sub}")` : ""}\nusage: ${BRAND.cli} traces analyze [--min <n>] [--no-transcripts] [--json]\n`,
    );
    process.exitCode = 1;
    return;
  }
  const { analyzeTraces, PROPOSAL_MIN } = await import("../traces.js");
  const root = process.cwd();
  const r = await analyzeTraces(root, {
    ...(typeof v.min === "string" ? { min: Number(v.min) } : {}),
    transcripts: v["no-transcripts"] !== true,
  });
  if (v.json === true) return console.log(JSON.stringify(r, null, 2));
  const s = r.sources;
  const out = [
    `\n${BRAND.brand} traces analyze — failure clusters from ${s.sessions} kept session summar${s.sessions === 1 ? "y" : "ies"}, ${s.transcripts} transcript${s.transcripts === 1 ? "" : "s"} and ${s.harnessRuns} harness run${s.harnessRuns === 1 ? "" : "s"}\n`,
  ];
  if (!r.clusters.length) {
    out.push(
      "  no failure signals recorded yet. The Stop hook keeps one summary per session once hooks",
      `  are on (${BRAND.cli} init), and every ${BRAND.cli} harness run is read as it is.`,
    );
    return console.log(out.join("\n"));
  }
  out.push(`  ${"count".padStart(5)}  ${"sessions".padStart(8)}  ${"kind".padEnd(22)} key`);
  for (const c of r.clusters) {
    out.push(
      `  ${String(c.count).padStart(5)}  ${String(c.sessions).padStart(8)}  ${(KIND_LABEL[c.kind] ?? c.kind).padEnd(22)} ${c.key}`,
    );
    for (const e of c.examples)
      out.push(paint(`  ${" ".repeat(17)}e.g. ${e.sid} (${e.source}): ${e.example}`, "dim"));
  }
  const saved = relative(root, r.proposalsPath).split("\\").join("/");
  if (!r.proposals.length)
    out.push(
      `\n  no cluster recurred often enough for a proposal (--min ${typeof v.min === "string" ? v.min : PROPOSAL_MIN}).`,
    );
  else {
    out.push(`\n  proposals, saved to ${saved}. Nothing is applied: accept one by running it.`);
    for (const p of r.proposals)
      out.push(`  ${p.id}  [${p.type}] ${p.text}`, paint(`      accept: ${p.accept}`, "dim"));
  }
  console.log(out.join("\n"));
}

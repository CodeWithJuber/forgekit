// The `humanize` command: score, audit, calibrate, rewrite and check a draft with the measures in
// ../humanize.js. This module reads the arguments and prints; the measures, the voice profile and
// the project's taboo list (both kept in the project's state folder, BRAND.dir) are the
// library's. Imported directly, not through ./shared.js: this module is also published on its
// own as the whole command line of a standalone package, and shared.js reads a variable only the
// full CLI has.
import { BRAND, commandLine } from "../brand.js";
import { paint } from "../fmt.js";

const CMD = commandLine("humanize");

const fail = (msg, usage) => {
  console.error(`  ${CMD}: ${msg}`);
  if (usage) console.error(paint(usage, "dim"));
  process.exitCode = 1;
};

const USAGE = `usage: ${CMD} score <file> [--facts <file>] [--reader <file>] [--json] [--author <files…>]
       ${CMD} audit <file> --facts <file> [--llm] [--json]
       ${CMD} calibrate --author <files…>
       ${CMD} rewrite <file> --facts <file> [--preset <p>] [--reader <file>] [--out <file>] [--json] [--author <files…>]
       ${CMD} check <draft> <rewrite> [--preset <p>] [--facts <file>] [--reader <file>] [--json]
       ${CMD} taboo list [--json]  |  ${CMD} taboo add "<phrase>" [--category <c>]`;

/** humanize's flags: `--author` takes every following non-flag argument, so list it last. */
function humanizeArgs(argv) {
  const a = {
    pos: [],
    author: [],
    facts: null,
    reader: null,
    out: null,
    preset: null,
    category: null,
    json: false,
    llm: false,
  };
  for (let i = 1; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf("=");
    const name = x.startsWith("--") && eq > 0 ? x.slice(0, eq) : x;
    const inline = name !== x ? x.slice(eq + 1) : undefined;
    if (name === "--author") {
      if (inline !== undefined) a.author.push(...inline.split(",").filter(Boolean));
      else while (argv[i + 1] && !argv[i + 1].startsWith("--")) a.author.push(argv[++i]);
    } else if (name === "--facts" || name === "--reader" || name === "--out") {
      const v = inline ?? argv[++i];
      if (!v || v.startsWith("--")) return { error: `${name} needs a file` };
      a[name.slice(2)] = v;
    } else if (name === "--preset" || name === "--category") {
      const v = inline ?? argv[++i];
      if (!v || v.startsWith("--")) return { error: `${name} needs a value` };
      a[name.slice(2)] = v;
    } else if (x === "--json") a.json = true;
    else if (x === "--llm") a.llm = true;
    else if (x.startsWith("--")) return { error: `unknown flag ${x}` };
    else a.pos.push(x);
  }
  return a;
}

const r2 = (x) => (x == null ? "n/a" : x.toFixed(2));

function printScore(file, s, voiceSource) {
  const n = s.sentences.length;
  const idle = s.load.flatMap((p, i) => (p.idle ? [i] : []));
  const backed = s.claims.filter((c) => c.backed).length;
  console.log(`  ${CMD} score — ${file} (${n} sentence(s), ${s.words} words)`);
  console.log(`  D decoration  ${r2(s.D)}  ${paint(`${s.decorations.length} flagged`, "dim")}`);
  console.log(
    `  U idle        ${r2(s.U)}  ${paint(`${idle.length} of ${n} sentence(s); load by ${s.loadBackend}`, "dim")}`,
  );
  console.log(
    `  B backing     ${r2(s.B)}  ${paint(s.B == null ? "not measured (no --facts)" : `${backed} of ${s.claims.length} claim(s) backed, ${s.backingTest} test`, "dim")}`,
  );
  console.log(
    `  R reader fit  ${r2(s.R)}  ${paint(s.R == null ? "not measured (no --reader)" : "share of content words not in the reader's text", "dim")}`,
  );
  console.log(
    `  V voice       ${r2(s.V)}  ${paint(s.V == null ? `not measured (no --author and no ${CMD} calibrate profile)` : `against ${voiceSource}`, "dim")}`,
  );
  console.log(`  J             ${r2(s.J)}  ${paint("D + U + V + R, lower is better", "dim")}`);
  const bySentence = new Map();
  for (const d of s.decorations)
    bySentence.set(d.sentence, [...(bySentence.get(d.sentence) ?? []), `${d.kind} "${d.match}"`]);
  for (const i of idle)
    bySentence.set(i, [
      ...(bySentence.get(i) ?? []),
      `idle, repeats s${(s.load[i].near ?? 0) + 1}`,
    ]);
  if (bySentence.size) {
    console.log("  flagged:");
    for (const [i, what] of [...bySentence].sort((x, y) => x[0] - y[0]))
      console.log(`    s${i + 1}  ${what.join("; ")}`);
  }
  if (s.B != null && s.claims.length) {
    console.log("  claims:");
    for (const c of s.claims)
      console.log(
        `    ${c.backed ? paint("✓", "ok") : paint("✗", "err")} s${c.sentence + 1} ${c.kind} "${c.text}" ${paint(`— ${c.reason}`, "dim")}`,
      );
  }
  if (s.voiceTop.length)
    console.log(
      `  largest voice gaps: ${s.voiceTop
        .slice(0, 3)
        .map((z) => `${z.feature} (z ${z.z.toFixed(1)})`)
        .join("; ")}`,
    );
  if (s.readerUnknown.length)
    console.log(`  words not in the reader's text: ${s.readerUnknown.join(", ")}`);
}

/**
 * `humanize score|audit|calibrate|rewrite|check|taboo …`. Two optional dependencies come from
 * the program that runs it, so this module carries neither in its import closure: `embedder`,
 * an embedding backend for load (see Embedder in ../humanize.js; without one, term-frequency
 * cosine), and `llm`, a loader of the model client that rewrite and --llm need (without one,
 * both are refused and every other subcommand works).
 * @param {string[]} argv as the dispatcher passes it (argv[0] is the command)
 * @param {{embedder?: import("../humanize.js").Embedder | null,
 *   llm?: () => Promise<{resolveHttpProvider: () => unknown,
 *     buildHttpRunner: (o: {timeoutMs: number}) => (prompt: string) => string}>}} [deps]
 */
export async function handleHumanize(argv, { embedder = null, llm } = {}) {
  const h = await import("../humanize.js");
  const { existsSync, readFileSync, statSync, writeFileSync } = await import("node:fs");
  const a = humanizeArgs(argv);
  if ("error" in a) return fail(a.error, USAGE);
  const [sub, file] = a.pos;
  const read = (p) => {
    if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`no such file: ${p}`);
    if (statSync(p).size > 1024 * 1024) throw new Error(`${p} is over 1 MB`);
    return readFileSync(p, "utf8");
  };
  const root = process.cwd();
  const limits = paint(
    "  Scores are evidence for an edit, not proof that a text is human, and not a way past AI detectors. The author approves the final text.",
    "dim",
  );
  try {
    if (sub === "calibrate") {
      if (!a.author.length) return fail("calibrate needs --author <files…>", USAGE);
      const prof = h.buildProfile(a.author.map(read), { root, embedder });
      const path = h.writeProfile(root, prof);
      if (a.json) return console.log(JSON.stringify({ path, ...prof }, null, 2));
      console.log(
        `  wrote ${path}: ${Object.keys(prof.features).length} style features from ${prof.samples} sample(s), ${prof.sentences} sentences`,
      );
      console.log(
        paint(
          `  load threshold ${prof.loadThreshold ?? "n/a"} (lowest tenth of the author's own sentences); score and rewrite use this profile when --author is not given`,
          "dim",
        ),
      );
      return;
    }
    if (sub === "taboo") {
      const [, action, phrase] = a.pos;
      if (action === "add") {
        if (!phrase) return fail('taboo add needs a "<phrase>"', USAGE);
        const r = h.addTaboo(root, phrase, a.category ?? "custom");
        if (a.json) return console.log(JSON.stringify(r, null, 2));
        console.log(
          r.added
            ? `  added to ${r.path} (${r.count} project phrase(s)); score, check and rewrite count it from now on`
            : `  already listed in ${r.path}`,
        );
        return;
      }
      if (action === "list" || action === undefined) {
        const list = h.readTaboo(root);
        if (a.json)
          return console.log(JSON.stringify({ path: h.tabooPath(root), phrases: list }, null, 2));
        if (!list.length)
          console.log(
            `  no project phrases yet — add one with ${CMD} taboo add "<phrase>" (the built-in list always applies)`,
          );
        for (const t of list) console.log(`  ${t.category.padEnd(12)} ${t.phrase}`);
        return;
      }
      return fail("taboo takes list or add", USAGE);
    }
    if (sub === "check") {
      const [, draftFile, rewriteFile] = a.pos;
      if (!draftFile || !rewriteFile) return fail("check needs <draft> and <rewrite>", USAGE);
      const r = h.check(read(draftFile), read(rewriteFile), {
        preset: a.preset ?? "general",
        facts: a.facts ? read(a.facts) : null,
        readerText: a.reader ? read(a.reader) : null,
        root,
        embedder,
      });
      if (a.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(
          `  ${CMD} check — preset ${r.preset}: ${r.pass ? paint("PASS", "ok") : paint("FAIL", "err")}`,
        );
        for (const c of r.checks) {
          console.log(
            `    ${c.pass ? paint("✓", "ok") : paint("✗", "err")} ${c.id.padEnd(12)} ${c.detail}`,
          );
          for (const x of [...(c.lost ?? []), ...(c.added ?? []), ...(c.hits ?? [])].slice(0, 8))
            console.log(paint(`        ${x}`, "dim"));
        }
        console.log("  rubric:");
        for (const x of r.rubric)
          console.log(`    ${String(x.n).padStart(2)}. ${x.status.padEnd(5)} ${x.criterion}`);
        if (!r.pass)
          console.log(paint("  Fix the failing checks in pass 2 and run check again.", "dim"));
      }
      if (!r.pass) process.exitCode = 1;
      return;
    }
    if (!["score", "audit", "rewrite"].includes(sub) || !file)
      return fail("needs a subcommand and a file", USAGE);
    const text = read(file);
    const facts = a.facts ? read(a.facts) : null;
    const readerText = a.reader ? read(a.reader) : null;
    const profile = a.author.length
      ? h.buildProfile(a.author.map(read), { root, embedder })
      : h.readProfile(root);
    const voiceSource = a.author.length
      ? `${a.author.length} author sample(s)`
      : `${BRAND.dir}/voice-profile.json`;
    if (sub !== "score" && !facts) return fail(`${sub} needs --facts <file>`, USAGE);
    const needsModel = sub === "rewrite" || a.llm;
    let runner;
    if (needsModel) {
      const what = sub === "rewrite" ? "rewrite" : "--llm";
      if (!llm)
        return fail(
          `${what} needs a language model, and this command line has no model client; score, audit, calibrate, check and taboo work without one`,
        );
      const { buildHttpRunner, resolveHttpProvider } = await llm();
      if (!resolveHttpProvider())
        return fail(
          `${what} needs a language model: set ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY or GEMINI_API_KEY`,
        );
      runner = buildHttpRunner({ timeoutMs: 60000 });
    }
    const entail = a.llm ? h.llmEntail(runner) : undefined;

    if (sub === "score") {
      const s = h.score(text, { facts, profile, readerText, root, entail, embedder });
      if (a.json)
        return console.log(
          JSON.stringify(
            {
              file,
              ...h.summary(s),
              voiceSource: s.V == null ? null : voiceSource,
              decorations: s.decorations,
              idle: s.load.flatMap((p, i) =>
                p.idle ? [{ sentence: i + 1, repeats: p.near + 1 }] : [],
              ),
              claims: s.claims.map(({ kind, text: t, sentence, backed, reason }) => ({
                kind,
                text: t,
                sentence: sentence + 1,
                backed,
                reason,
              })),
              voiceGaps: s.voiceTop,
              readerUnknown: s.readerUnknown,
            },
            null,
            2,
          ),
        );
      printScore(file, s, voiceSource);
      console.log(limits);
      return;
    }

    if (sub === "audit") {
      const claims = h.auditClaims(text, facts, { entail });
      const questions = claims.filter((c) => !c.backed).map(h.questionFor);
      if (a.json)
        return console.log(
          JSON.stringify(
            {
              file,
              test: entail ? "language model" : "lexical",
              claims: claims.map(({ kind, text: t, sentence, backed, reason }) => ({
                kind,
                text: t,
                sentence: sentence + 1,
                backed,
                reason,
              })),
              questions,
            },
            null,
            2,
          ),
        );
      console.log(
        `  ${CMD} audit — ${file}: ${claims.filter((c) => c.backed).length} of ${claims.length} claim(s) backed (${entail ? "language-model" : "lexical"} test)`,
      );
      for (const c of claims)
        console.log(
          `    ${c.backed ? paint("✓", "ok") : paint("✗", "err")} s${c.sentence + 1} ${c.kind} "${c.text}" ${paint(`— ${c.reason}`, "dim")}`,
        );
      if (questions.length) {
        console.log("  questions for the author:");
        for (const q of questions) console.log(`    - ${q}`);
      }
      if (!entail)
        console.log(
          paint("  The lexical test misses paraphrases; --llm asks a model instead.", "dim"),
        );
      return;
    }

    const r = h.rewrite(text, {
      facts,
      profile,
      readerText,
      root,
      runner,
      entail,
      preset: a.preset ?? "general",
      embedder,
    });
    if (a.out) writeFileSync(a.out, `${r.text}\n`);
    if (a.json)
      return console.log(
        JSON.stringify(
          {
            file,
            out: a.out,
            text: r.text,
            before: h.summary(r.before),
            after: h.summary(r.after),
            accepted: r.accepted,
            rejected: r.rejected,
            passes: r.passes,
            stopReason: r.stopReason,
            restoredMainPoint: r.restored,
            grewOnRestore: r.grewOnRestore,
            removedClaims: r.removed,
            questions: r.questions,
            backingComplete: r.backingComplete,
            gate: r.gate,
          },
          null,
          2,
        ),
      );
    const b = h.summary(r.before);
    const f = h.summary(r.after);
    console.log(`  ${CMD} rewrite — ${file}`);
    console.log(
      `  before  D ${r2(b.D)}  U ${r2(b.U)}  B ${r2(b.B)}  R ${r2(b.R)}  V ${r2(b.V)}  J ${r2(b.J)}  (${b.words} words)`,
    );
    console.log(
      `  after   D ${r2(f.D)}  U ${r2(f.U)}  B ${r2(f.B)}  R ${r2(f.R)}  V ${r2(f.V)}  J ${r2(f.J)}  (${f.words} words)`,
    );
    console.log(
      `  ${r.accepted.length} edit(s) accepted, ${r.rejected.length} rejected; stopped: ${r.stopReason}`,
    );
    for (const e of r.accepted)
      console.log(`    ${paint("+", "ok")} ${e.op} s${e.sentence}: ${e.reason}`);
    for (const e of r.rejected)
      console.log(`    ${paint("-", "dim")} ${e.op} s${e.sentence}: ${e.reason}`);
    if (r.restored)
      console.log(
        `  main point restored from the draft: "${r.restored}"${r.grewOnRestore ? " (this made the text longer than the draft)" : ""}`,
      );
    if (r.removed.length) {
      console.log("  claims no longer stated:");
      for (const c of r.removed)
        console.log(`    - s${c.sentence} ${c.kind} "${c.text}" (${c.why})`);
    }
    if (r.questions.length) {
      console.log("  questions for the author:");
      for (const q of r.questions) console.log(`    - ${q}`);
    }
    if (!r.backingComplete)
      console.log(
        `  ${paint("!", "warn")} some claims are still unbacked; answer the questions or cut them`,
      );
    console.log(
      `  gate (${r.gate.preset}): ${r.gate.pass ? paint("PASS", "ok") : paint("FAIL", "err")} — ${r.gate.checks
        .map((c) => `${c.id} ${c.pass ? "ok" : "failed"}`)
        .join(", ")}`,
    );
    if (a.out) console.log(`  wrote ${a.out}`);
    else console.log(`\n${r.text}\n`);
    console.log(limits);
  } catch (err) {
    return fail(String(err?.message ?? err));
  }
}

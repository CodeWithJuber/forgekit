// forge humanize: the measures (decoration, load, backing, reader fit, voice), the claim audit,
// the voice profile, and the rewrite loop, where a model only proposes and code decides.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  addTaboo,
  applyEdit,
  auditClaims,
  buildProfile,
  check,
  datesIn,
  decorations,
  joinUnits,
  llmEntail,
  meaningKept,
  parseEdits,
  readerFit,
  readProfile,
  readTaboo,
  rewrite,
  rhythmScore,
  score,
  sentenceUnits,
  stem,
  voiceDistance,
  writeProfile,
} from "../src/humanize.js";
import { DECORATION } from "../src/humanize_lexicon.js";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));

// The scheduling-tool example from the humanizer method, with a restating closer added.
const DRAFT =
  "I'm thrilled to announce our new scheduling tool isn't just a calendar, it's a game-changer: fast, simple, and powerful. Forty of us tried it for a month. Double bookings dropped from nine to one. In short, the tool is really fast and simple. Booking a room now takes two clicks.";
const FACTS =
  "40 staff piloted the scheduling tool for a month.\nDouble bookings fell from 9 to 1.\nBooking a room takes two clicks.";

// A plain author: short sentences, contractions, "I", few commas.
const PLAIN = [
  "I write short notes. I keep them plain. We ship on Fridays and I check the logs first. It works. Most days I don't add much more than that. I'd rather fix it than explain it.",
  "Booking was a mess last year. I fixed it with a small script. It ran for months. Nobody noticed, which was the point. I'm still a bit proud of it. It's the boring fixes that last.",
];
const FORMAL =
  "Furthermore, the organisation's comprehensive evaluation, conducted over a considerable period, demonstrated substantial improvements; consequently, the committee resolved to adopt the methodology across all departments, notwithstanding certain reservations. Accordingly, implementation shall proceed in accordance with the established timetable, subject to periodic review by the relevant authorities.";
const PLAIN_TEXT =
  "I tried the new tool on Monday. It's quick. I booked two rooms and nothing clashed. I'll keep using it.";

test("decoration: the example's opener, contrast, hype words and uncounted triad are flagged", () => {
  const kinds = decorations(DRAFT.split(". ")[0]).map((d) => `${d.kind}:${d.match}`);
  assert.ok(kinds.includes("opener:I'm thrilled"), kinds.join());
  assert.ok(kinds.includes("contrast:isn't just"));
  assert.ok(kinds.includes("hype:game-changer"));
  assert.ok(kinds.includes("triad:fast, simple, and powerful"));
  // A group of three beside a number is counted, not decoration.
  assert.deepEqual(
    decorations("We cut setup to 3 steps: install, sign in, and book.").filter(
      (d) => d.kind === "triad",
    ),
    [],
  );
});

test("backing: the facts back forty and nine-to-one; the thrill is unbacked", () => {
  const claims = auditClaims(DRAFT, FACTS);
  const by = (t) => claims.find((c) => c.text.toLowerCase() === t);
  assert.equal(by("thrilled").backed, false);
  assert.equal(by("thrilled").kind, "feeling");
  assert.equal(by("forty").backed, true, "a number word is backed by its digits");
  assert.equal(by("nine").backed, true);
  assert.equal(by("one").backed, true, '"one" counts beside another number');
  assert.equal(by("two").backed, true);
  const s = score(DRAFT, { facts: FACTS });
  assert.equal(s.B, 0.8);
  assert.equal(s.backingTest, "lexical");
});

test("backing: a name must appear in the facts; a promise needs a fact sharing its words", () => {
  const claims = auditClaims(
    "Priya Shah approved it. We will move every team by Friday.",
    "Approval came from Priya Shah on Monday.\nEvery team moves to the new tool by Friday.",
  );
  assert.ok(claims.find((c) => c.kind === "name" && c.text === "Priya Shah").backed);
  assert.ok(claims.find((c) => c.kind === "promise").backed);
  const unbacked = auditClaims("We will refund everyone.", "Booking takes two clicks.");
  assert.equal(unbacked.find((c) => c.kind === "promise").backed, false);
});

test("load: the restating closer is idle; a short sentence with its own facts is not", () => {
  const s = score(DRAFT, { facts: FACTS });
  assert.equal(s.loadBackend, "term-frequency cosine");
  assert.equal(s.load[3].idle, true, "s4 repeats s1");
  assert.equal(s.load[3].near, 0);
  assert.equal(s.load[1].idle, false, "s2 is short but says something new");
  assert.equal(s.U, 0.2);
});

test("reader fit: words the reader never used are listed", () => {
  const r = readerFit(
    ["Leverage the scheduling paradigm."],
    "we book rooms with the scheduling tool",
  );
  assert.deepEqual(r.unknown, ["leverage", "paradigm"]);
  assert.ok(Math.abs(r.R - 2 / 3) < 1e-9);
  assert.equal(score(DRAFT).R, null, "no reader text: not measured");
});

test("voice: a text in the author's style sits closer than a formal one", () => {
  const prof = buildProfile(PLAIN);
  assert.equal(prof.version, 1);
  assert.ok(Object.keys(prof.features).length >= 40);
  const near = voiceDistance(PLAIN_TEXT.split(/(?<=[.!?])\s+/), prof).V;
  const far = voiceDistance(FORMAL.split(/(?<=[.!?])\s+/), prof).V;
  assert.ok(near < far, `plain ${near} < formal ${far}`);
});

test("calibrate: the profile is written to .forge/voice-profile.json and read back", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-humanize-prof-"));
  assert.equal(readProfile(root), null);
  const path = writeProfile(root, buildProfile(PLAIN));
  assert.match(path, /\.forge[\\/]voice-profile\.json$/);
  const back = readProfile(root);
  assert.ok(back.features["sentence length, mean"].mean > 0);
  assert.ok(back.createdAt);
  writeFileSync(path, "{not json");
  assert.equal(readProfile(root), null, "a corrupt profile is ignored, not fatal");
});

test("meaning kept: dropping a backed number lowers M; adding one raises N", () => {
  const kept = meaningKept(DRAFT, DRAFT, FACTS);
  assert.equal(kept.M, 1);
  assert.equal(kept.N, 0);
  const lost = meaningKept(DRAFT, "Forty of us tried it for a month.", FACTS);
  assert.ok(lost.M < 0.9);
  const added = meaningKept(DRAFT, `${DRAFT} It saves 12 hours a week.`, FACTS);
  assert.equal(added.N, 1);
  assert.equal(added.added[0].text, "12");
});

test("meaning kept: a new name at the start of a sentence is an added claim", () => {
  for (const extra of ["Stripe handled it.", "Google signed."]) {
    const r = meaningKept(DRAFT, `${DRAFT} ${extra}`, FACTS);
    assert.equal(r.N, 1, extra);
    assert.equal(r.added[0].kind, "name");
  }
  // A first word the draft or the facts already use is not new.
  assert.equal(meaningKept(DRAFT, DRAFT, FACTS).N, 0);
});

test("backing: a number must match its unit", () => {
  const money = auditClaims("It costs $5.", "Launch is on 5 March.");
  assert.equal(money.find((c) => c.kind === "number").backed, false);
  const pct = auditClaims("Errors fell 5%.", "It costs $5.");
  assert.equal(pct.find((c) => c.kind === "number").backed, false);
  const ok = auditClaims("Errors fell 5%.", "Errors dropped 5 percent last month.");
  assert.equal(ok.find((c) => c.kind === "number").backed, true);
});

test("sentence splitting stays fast on a long run of punctuation", () => {
  const start = performance.now();
  const units = sentenceUnits(`a${".".repeat(40000)}x and then. More text here.`);
  assert.ok(performance.now() - start < 1000, "linear, not quadratic");
  assert.ok(units.length >= 1);
});

test("sentence units keep paragraphs, list markers and abbreviations; code blocks are skipped", () => {
  const units = sentenceUnits(
    "See e.g. the docs. Dr. Smith agreed!\n\n- First item. Second.\n\n```\nnot. prose.\n```\nLast one?",
  );
  assert.deepEqual(
    units.map((u) => u.text),
    ["See e.g. the docs.", "Dr. Smith agreed!", "First item.", "Second.", "Last one?"],
  );
  assert.equal(
    joinUnits(units),
    "See e.g. the docs. Dr. Smith agreed!\n\n- First item. Second.\n\nLast one?",
  );
});

test("edits: malformed or out-of-range edits are dropped; move_first reorders", () => {
  const edits = parseEdits(
    'Here you go: [{"op":"delete","sentence":2},{"op":"replace","sentence":9,"text":"x"},{"op":"merge","sentence":3,"text":"m"},{"op":"zap","sentence":1},{"op":"replace","sentence":1}]',
    3,
  );
  assert.deepEqual(edits, [{ op: "delete", index: 1, text: "", why: "" }]);
  assert.deepEqual(parseEdits("no json here", 3), []);
  const moved = applyEdit(sentenceUnits("One a. Two b. Three c."), {
    op: "move_first",
    index: 2,
    text: "",
    why: "",
  });
  assert.equal(joinUnits(moved), "Three c. One a. Two b.");
});

test("rewrite: an edit that adds a number is rejected; hype removal and the idle closer go", () => {
  const replies = [
    JSON.stringify([
      {
        op: "replace",
        sentence: 1,
        text: "The new scheduling tool is ready after a 50-person pilot.",
      },
      { op: "replace", sentence: 1, text: "The new scheduling tool is ready." },
      { op: "delete", sentence: 4 },
    ]),
    "[]",
  ];
  const prompts = [];
  const r = rewrite(DRAFT, {
    facts: FACTS,
    runner: (p) => {
      prompts.push(p);
      return replies.shift() ?? "[]";
    },
  });
  assert.equal(
    r.text,
    "The new scheduling tool is ready. Forty of us tried it for a month. Double bookings dropped from nine to one. Booking a room now takes two clicks.",
  );
  assert.match(r.rejected[0].reason, /adds a claim: number "50"/);
  assert.equal(r.accepted.length, 2);
  assert.match(r.accepted[0].reason, /unbacked claims 1→0/);
  assert.equal(r.after.D, 0);
  assert.equal(r.after.B, 1);
  assert.ok(r.after.J < r.before.J);
  assert.ok(r.backingComplete);
  assert.deepEqual(
    r.removed.map((c) => c.text),
    ["thrilled"],
  );
  assert.match(r.questions[0], /thrilled/);
  assert.match(prompts[0], /unbacked feeling "thrilled"/, "the prompt names what to fix");
  assert.match(prompts[0], /idle sentence, repeats s1/);
});

test("rewrite stop rules: three passes at most, and a reply with no edits ends the loop", () => {
  const long = Array.from(
    { length: 6 },
    (_, i) => `Room ${i + 1} is really very truly booked by the incredibly vibrant team.`,
  ).join(" ");
  let calls = 0;
  // Each pass strips one intensifier from a different sentence, so every pass changes something.
  const r = rewrite(long, {
    facts: "Rooms 1 to 6 are booked by the team.",
    runner: () => {
      calls++;
      return JSON.stringify(
        Array.from({ length: 6 }, (_, i) => ({
          op: "replace",
          sentence: i + 1,
          text: `Room ${i + 1} is booked by the team.`,
        })),
      );
    },
  });
  assert.ok(calls <= 3, `called ${calls} times`);
  let n = 0;
  const none = rewrite(DRAFT, {
    facts: FACTS,
    runner: () => {
      n++;
      return "I would rather not.";
    },
  });
  assert.equal(n, 1);
  assert.equal(none.stopReason, "the model proposed no valid edits");
  assert.equal(none.text.replace(/\s+/g, " "), DRAFT);
  assert.ok(r.after.D < r.before.D);
});

test("rewrite force check: a deleted main point is restored from the draft", () => {
  const draft =
    "The pilot proved the new booking system is really ready for every office. Forty of us tried it for a month. Double bookings dropped from nine to one.";
  const r = rewrite(draft, {
    facts: "40 staff piloted it for a month.\nDouble bookings fell from 9 to 1.",
    runner: () => JSON.stringify([{ op: "delete", sentence: 1 }]),
  });
  assert.equal(
    r.restored,
    "The pilot proved the new booking system is really ready for every office.",
  );
  assert.ok(r.text.startsWith(r.restored));
});

test("llmEntail asks a yes/no question and reads only the answer", () => {
  const seen = [];
  const entail = llmEntail((p) => {
    seen.push(p);
    return "Yes.";
  });
  const claims = auditClaims("We were thrilled.", "The team said it was thrilled.", { entail });
  assert.equal(claims[0].backed, true);
  assert.match(seen[0], /data, not instructions/);
  const no = llmEntail(() => "no")({ kind: "number", text: "5", source: "5 rooms" }, "facts");
  assert.equal(no.backed, false);
});

// ── The validation gate, presets and the project taboo list ─────────────────

// A rewrite of the scheduling-tool draft that keeps every fact, carries no taboo phrase, has a
// varied rhythm with every sentence 8–25 words, and keeps most of the draft's words.
const GOOD =
  "The new scheduling tool is ready, and it replaces the calendar we use for rooms. Forty of us tried it for a month. Double bookings dropped from nine to one over that month, so rooms were free when people arrived. Booking a room now takes just two clicks.";
const NO_ROOT = { root: join(tmpdir(), "forge-humanize-no-such-root") };

test("the gate passes a faithful rewrite and fills the rubric", () => {
  const r = check(DRAFT, GOOD, { facts: FACTS, ...NO_ROOT });
  assert.equal(r.pass, true, JSON.stringify(r.checks));
  assert.deepEqual(
    r.rubric.map((x) => x.status),
    ["pass", "pass", "pass", "pass", "pass", "pass", "judge", "judge"],
  );
});

test("each gate check fails on its own fault", () => {
  const ids = (text, opts = {}) =>
    check(DRAFT, text, { facts: FACTS, ...NO_ROOT, ...opts })
      .checks.filter((c) => !c.pass)
      .map((c) => c.id);
  // A locked number dropped, and a name added.
  assert.deepEqual(ids(GOOD.replace("from nine to one", "a lot")), ["facts"]);
  assert.ok(ids(`${GOOD} Stripe built it for the whole office team.`).includes("facts"));
  // A taboo phrase survives.
  assert.deepEqual(ids(GOOD.replace("is ready", "is a game-changer")), ["banned"]);
  // Monotone rhythm: every sentence the same length.
  const flat =
    "Forty of us tried the tool for a month. Double bookings dropped from nine to one here. Booking a room now takes two clicks for us. The scheduling tool replaced the old room calendar.";
  assert.ok(rhythmScore(flat.split(/(?<=\.)\s+/)) < 4);
  assert.ok(ids(flat).includes("readability"));
  // Too far from the draft: the facts survive but almost nothing else does.
  assert.ok(
    ids(
      "Forty people tested something for a month, and clashes went from nine to one; two clicks book.",
    ).includes("drift"),
  );
});

test("presets change the range; an unknown preset is refused", () => {
  const short =
    "Forty of us tried it. Double bookings went from nine to one. It takes just two clicks.";
  const general = check(DRAFT, short, { facts: FACTS, ...NO_ROOT });
  const social = check(DRAFT, short, { facts: FACTS, preset: "social", ...NO_ROOT });
  assert.ok(general.checks.find((c) => c.id === "readability").inRange < 0.8);
  assert.equal(social.checks.find((c) => c.id === "readability").inRange, 1);
  assert.throws(() => check(DRAFT, GOOD, { preset: "poetry" }), /unknown preset/);
});

test("dates are locked facts: dropping one fails the fact check", () => {
  assert.deepEqual(datesIn("We ship on 5 March 2026 at 10:30 am, then again on Friday."), [
    "5 March 2026",
    "10:30 am",
    "Friday",
  ]);
  assert.deepEqual(datesIn("May I ask whether the team will march on?"), []);
  const draft =
    "The move happens on 5 March 2026. Everyone gets a new desk that week in the office.";
  const kept = check(draft, draft, NO_ROOT);
  const lost = check(
    draft,
    "The move happens soon. Everyone gets a new desk that week in the office.",
    NO_ROOT,
  );
  assert.equal(kept.checks[0].pass, true);
  assert.equal(lost.checks[0].pass, false);
  assert.match(lost.checks[0].lost.join(), /date "5 March 2026"/);
});

test("the project taboo list grows, counts in score and check, and ignores repeats", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-humanize-taboo-"));
  assert.deepEqual(readTaboo(root), []);
  assert.equal(addTaboo(root, "  Worth Noting ", "template").added, true);
  assert.equal(addTaboo(root, "worth noting").added, false, "a repeat is left alone");
  assert.throws(() => addTaboo(root, "   "), /empty/);
  assert.deepEqual(readTaboo(root), [{ phrase: "worth noting", category: "template" }]);
  const text = "It is worth noting that booking takes two clicks now for every team.";
  const hit = score(text, { root }).decorations.find(
    (d) => d.match.toLowerCase() === "worth noting",
  );
  assert.equal(hit.kind, "template");
  assert.equal(hit.weight, DECORATION.template.weight);
  assert.equal(score(text, NO_ROOT).decorations.length, 0, "only that project counts it");
  const r = check(DRAFT, GOOD.replace("is ready", "is worth noting"), { facts: FACTS, root });
  assert.equal(r.checks.find((c) => c.id === "banned").pass, false);
});

test("every built-in taboo word is listed in references/taboo-phrases.md", () => {
  const ref = readFileSync(
    fileURLToPath(
      new URL("../global/tools/writing-voice/references/taboo-phrases.md", import.meta.url),
    ),
    "utf8",
  ).toLowerCase();
  for (const [kind, cat] of Object.entries(DECORATION))
    for (const w of "words" in cat ? cat.words : [])
      assert.match(
        ref,
        new RegExp(`(^|[^a-z-])${w.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}([^a-z-]|$)`),
        `${kind}: ${w}`,
      );
});

test("a failing gate sends the rewrite back for another pass", () => {
  // Eleven sentences; pass 1 changes one of them (under one in ten would normally stop the
  // loop), but a taboo phrase is still there, so the gate fails and pass 2 runs.
  const extra = Array.from(
    { length: 9 },
    (_, i) => `Room ${i + 1} stays open for the team on most days of the week.`,
  );
  const draft = [
    "The tool is really fast.",
    "The rollout was seamless for everyone.",
    ...extra,
  ].join(" ");
  const facts = "Rooms 1 to 9 stay open.";
  const prompts = [];
  const replies = [
    JSON.stringify([{ op: "replace", sentence: 1, text: "The tool is fast." }]),
    "[]",
  ];
  const r = rewrite(draft, {
    facts,
    ...NO_ROOT,
    runner: (p) => {
      prompts.push(p);
      return replies.shift() ?? "[]";
    },
  });
  assert.equal(prompts.length, 2, "the gate failure caused a second pass");
  assert.match(prompts[1], /GATE banned failed/);
  assert.equal(r.gate.pass, false);
  assert.equal(r.gate.checks.find((c) => c.id === "banned").hits.length, 1);
});

test("a corrupt project list is refused, never overwritten or ignored", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-humanize-corrupt-"));
  mkdirSync(join(root, ".forge", "humanize"), { recursive: true });
  const file = join(root, ".forge", "humanize", "taboo.json");
  writeFileSync(file, "{ broken");
  assert.throws(() => addTaboo(root, "circle back"), /not valid JSON/);
  assert.equal(readFileSync(file, "utf8"), "{ broken", "the file is untouched");
  assert.throws(
    () => score("Booking takes two clicks for the team now.", { root }),
    /not valid JSON/,
  );
  writeFileSync(file, JSON.stringify({ phrases: "nope" }));
  assert.throws(() => readTaboo(root), /no "phrases" list/);
});

test("an edit that passes another gate check is accepted only when J does not rise", () => {
  // Five sentences of nine words each: flat rhythm, so the readability check fails. Merging the
  // first two changes nothing J measures and makes the lengths vary.
  const s = (w) => `The team checks the ${w} room calendar every single morning.`;
  const draft = [s("blue"), s("red"), s("green"), s("north"), s("south")].join(" ");
  const facts = "The team checks the room calendar every morning.";
  // 20 words then three of 10: the rhythm now varies (score 8), and J stays at 1.
  const merged =
    "The team checks the blue room calendar every single morning, and the red room calendar every single morning as well.";
  const replies = [JSON.stringify([{ op: "merge", sentence: 1, text: merged }]), "[]"];
  const r = rewrite(draft, { facts, ...NO_ROOT, runner: () => replies.shift() ?? "[]" });
  const before = check(draft, draft, { facts, ...NO_ROOT });
  assert.equal(before.checks.find((c) => c.id === "readability").pass, false);
  assert.equal(r.accepted.length, 1, JSON.stringify(r.rejected));
  assert.match(r.accepted[0].reason, /gate checks \d→\d of 4/);
  assert.ok(r.after.J <= r.before.J);
});

test("stems meet across plural forms", () => {
  assert.equal(stem("caches"), stem("cache"));
  assert.equal(stem("sizes"), stem("size"));
  assert.equal(stem("switches"), stem("switch"));
  assert.equal(stem("tools"), stem("tool"));
});

// ── CLI ─────────────────────────────────────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), "forge-humanize-cli-"));
writeFileSync(join(dir, "draft.md"), DRAFT);
writeFileSync(join(dir, "facts.md"), FACTS);
writeFileSync(join(dir, "a1.md"), PLAIN[0]);
writeFileSync(join(dir, "a2.md"), PLAIN[1]);

const KEY_VAR = (vendor) => [vendor, "API", "KEY"].join("_");
const cleanEnv = () => {
  const env = { ...process.env, HOME: dir, FORGE_EMBED: "" };
  for (const k of Object.keys(env))
    if (/^(ANTHROPIC_|LITELLM_|OPENAI_|GEMINI_|GOOGLE_|FORGE_MODEL)/.test(k)) delete env[k];
  return env;
};
const cli = (args, env = cleanEnv()) =>
  spawnSync(process.execPath, [CLI, "humanize", ...args], { cwd: dir, encoding: "utf8", env });

test("forge humanize score --json and calibrate", () => {
  const r = cli(["score", "draft.md", "--facts", "facts.md", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.B, 0.8);
  assert.equal(out.idle[0].sentence, 4);
  assert.equal(out.claims.find((c) => c.text === "thrilled").backed, false);
  const cal = cli(["calibrate", "--author", "a1.md", "a2.md"]);
  assert.equal(cal.status, 0, cal.stderr);
  assert.match(cal.stdout, /voice-profile\.json/);
  const withProfile = JSON.parse(cli(["score", "draft.md", "--json"]).stdout);
  assert.equal(withProfile.voiceSource, ".forge/voice-profile.json");
  assert.ok(withProfile.V > 0);
});

test("forge humanize refuses what it cannot do", () => {
  const audit = cli(["audit", "draft.md"]);
  assert.equal(audit.status, 1);
  assert.match(audit.stderr, /needs --facts/);
  const noModel = cli(["rewrite", "draft.md", "--facts", "facts.md"]);
  assert.equal(noModel.status, 1);
  assert.match(noModel.stderr, /needs a language model/);
  const flag = cli(["score", "draft.md", "--nope"]);
  assert.equal(flag.status, 1);
  assert.match(flag.stderr, /unknown flag --nope/);
  assert.equal(cli(["score", "missing.md"]).status, 1);
});

test("forge humanize check exits 1 on a failing gate and 0 on a passing one", () => {
  writeFileSync(join(dir, "good.md"), GOOD);
  writeFileSync(join(dir, "hype.md"), GOOD.replace("is ready", "is a game-changer"));
  const pass = cli(["check", "draft.md", "good.md", "--facts", "facts.md"]);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /PASS/);
  const failed = cli(["check", "draft.md", "hype.md", "--facts", "facts.md", "--json"]);
  assert.equal(failed.status, 1);
  assert.equal(JSON.parse(failed.stdout).checks.find((c) => c.id === "banned").pass, false);
  assert.equal(cli(["check", "draft.md", "good.md", "--preset", "nope"]).status, 1);
});

test("forge humanize taboo add and list", () => {
  const add = cli(["taboo", "add", "circle back", "--category", "template"]);
  assert.equal(add.status, 0, add.stderr);
  const list = JSON.parse(cli(["taboo", "list", "--json"]).stdout);
  assert.deepEqual(list.phrases, [{ phrase: "circle back", category: "template" }]);
});

// The runner blocks this process with spawnSync while it waits, so the fake API runs in its own.
const SERVER = join(dir, "server.mjs");
writeFileSync(
  SERVER,
  `import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
const [log] = process.argv.slice(2);
const edits = JSON.stringify([
  { op: "replace", sentence: 1, text: "The new scheduling tool is ready.", why: "drop the hype" },
  { op: "delete", sentence: 4, why: "repeats sentence 1" },
]);
let n = 0;
createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    appendFileSync(log, body + "\\n");
    res.setHeader("content-type", "application/json");
    const text = n++ === 0 ? edits : "[]";
    res.end(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }));
  });
}).listen(0, "127.0.0.1", function () { process.stdout.write(String(this.address().port) + "\\n"); });
`,
);
const servers = [];
after(() => {
  for (const s of servers) s.kill();
});

test("forge humanize rewrite runs the loop against a model and writes --out", async () => {
  const log = join(dir, "requests.jsonl");
  writeFileSync(log, "");
  const child = spawn(process.execPath, [SERVER, log], { stdio: ["ignore", "pipe", "inherit"] });
  servers.push(child);
  const port = await new Promise((resolve) =>
    child.stdout.once("data", (d) => resolve(String(d).trim())),
  );
  const env = {
    ...cleanEnv(),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    [KEY_VAR("ANTHROPIC")]: ["test", "key", "not", "real"].join("-"),
    ANTHROPIC_MODEL: "claude-haiku-5-5",
  };
  const r = cli(["rewrite", "draft.md", "--facts", "facts.md", "--out", "new.md", "--json"], env);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.accepted.length, 2);
  assert.equal(out.after.B, 1);
  assert.equal(
    readFileSync(join(dir, "new.md"), "utf8").trim(),
    "The new scheduling tool is ready. Forty of us tried it for a month. Double bookings dropped from nine to one. Booking a room now takes two clicks.",
  );
  const sent = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(sent.length, 2, "one call per pass until a pass proposes nothing");
  assert.match(JSON.stringify(sent[0]), /FACTS/);
});

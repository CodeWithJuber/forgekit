// src/humanize.js: the measures (decoration, load, backing, reader fit, voice), the claim audit,
// the voice profile, and the rewrite loop, where a model only proposes and code decides. The
// command through the full CLI is tested in test/humanize_full_cli.test.js.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BRAND } from "../src/brand.js";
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
  loadScores,
  meaningKept,
  parseEdits,
  profilePath,
  readerFit,
  readProfile,
  readTaboo,
  rewrite,
  rhythmScore,
  score,
  sentenceUnits,
  stem,
  tabooPath,
  voiceDistance,
  writeProfile,
} from "../src/humanize.js";
import { DECORATION } from "../src/humanize_lexicon.js";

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

test("calibrate: the profile is written to the state folder's voice-profile.json and read back", () => {
  const root = mkdtempSync(join(tmpdir(), "forge-humanize-prof-"));
  assert.equal(readProfile(root), null);
  const path = writeProfile(root, buildProfile(PLAIN));
  assert.equal(path, join(root, BRAND.dir, "voice-profile.json"));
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
  mkdirSync(join(root, BRAND.dir, "humanize"), { recursive: true });
  const file = join(root, BRAND.dir, "humanize", "taboo.json");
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

test("state lives in the brand's state folder", () => {
  assert.equal(profilePath("/p"), join("/p", BRAND.dir, "voice-profile.json"));
  assert.equal(tabooPath("/p"), join("/p", BRAND.dir, "humanize", "taboo.json"));
});

/** An embedding backend whose vectors are word counts over a fixed vocabulary, logging calls. */
function countingEmbedder(ready = true) {
  const calls = [];
  const vocab = ["tool", "fast", "booking", "room", "team", "clicks"];
  return {
    calls,
    embedder: {
      name: "test-vectors",
      ready: () => ready,
      embed: (texts) => {
        calls.push(texts.length);
        return texts.map((t) => vocab.map((w) => t.toLowerCase().split(w).length - 1 + 0.01));
      },
      cosine: (a, b) => {
        let d = 0;
        let na = 0;
        let nb = 0;
        for (let i = 0; i < a.length; i++) {
          d += a[i] * b[i];
          na += a[i] * a[i];
          nb += b[i] * b[i];
        }
        return na && nb ? d / Math.sqrt(na * nb) : 0;
      },
    },
  };
}

test("an injected embedder measures load; none, or one that is not ready, leaves term frequency", () => {
  const sentences = [
    "The tool is fast.",
    "Booking a room takes two clicks.",
    "The team likes the tool.",
  ];
  const { calls, embedder } = countingEmbedder();
  const on = loadScores(sentences, { ...NO_ROOT, embedder });
  assert.equal(on.backend, "embedding (test-vectors)");
  assert.deepEqual(
    calls,
    [2 * sentences.length + 1],
    "one call: the text, each rest, each sentence",
  );
  assert.equal(loadScores(sentences, NO_ROOT).backend, "term-frequency cosine");
  const idle = countingEmbedder(false);
  assert.equal(
    loadScores(sentences, { ...NO_ROOT, embedder: idle.embedder }).backend,
    "term-frequency cosine",
  );
  assert.deepEqual(idle.calls, [], "a backend that is not ready is never called");
  const silent = { ...embedder, embed: () => null };
  assert.match(loadScores(sentences, { ...NO_ROOT, embedder: silent }).backend, /did not answer/);
  // score() and check() pass it on.
  assert.equal(score(sentences.join(" "), { ...NO_ROOT, embedder }).loadBackend, on.backend);
  const before = calls.length;
  check(sentences.join(" "), sentences.join(" "), { ...NO_ROOT, embedder });
  assert.ok(calls.length > before, "check scored the rewrite with the embedder");
});

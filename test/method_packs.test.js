// The five method packs: structure, links, and the wording rule they were written under
// (generic text only, with no scripture, scholar or prophet names and no verse references).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readSkillResource } from "../src/cortex_skills.js";
import { parseSkillFile } from "../src/skill_audit.js";

const tools = join(dirname(fileURLToPath(import.meta.url)), "..", "global", "tools");
const PACKS = [
  "writing-voice",
  "work-method",
  "change-safety",
  "ai-limits",
  "founder-methods",
  "test-and-review",
  "source-knowledge",
  "records-and-numbers",
  "signals-and-story",
  "persuasion-design",
];
const read = (...p) => readFileSync(join(tools, ...p), "utf8");
const refs = (pack) =>
  readdirSync(join(tools, pack, "references"))
    .filter((f) => f.endsWith(".md"))
    .sort();

const BANNED_WORDS = [
  "qur",
  "quran",
  "qur'an",
  "quranic",
  "ayah",
  "ayat",
  "surah",
  "tafsir",
  "allah",
  "prophet",
  "prophets",
  "musa",
  "yusuf",
  "ibrahim",
  "sulayman",
  "kathir",
  "sa'di",
  "tabari",
  "qurtubi",
  "razi",
  "maarif",
  "tafhim",
  "islahi",
  "maghz",
  "scholar",
];
// Plurals and derived forms count too ("surahs", "prophetic", "scholarly").
const bannedWord = new RegExp(
  `(^|[^a-z'])(${BANNED_WORDS.join("|")})(?:s|es|ic|ical|ically|ly|ship)?(?![a-z])`,
  "i",
);
// A chapter:verse reference such as "(2:247)", "in 2:247" or "Q2:247". Clock times
// ("10:30 am") pass.
const verseRef = /(?<!\d)\d{1,3}:\d{1,3}(?!\d)(?!\s?(?:am|pm)\b)/i;

test("each pack has a SKILL.md whose name matches its folder and a short description", () => {
  for (const pack of PACKS) {
    const fm = parseSkillFile(read(pack, "SKILL.md")).meta;
    assert.equal(fm?.name, pack, `${pack}/SKILL.md name`);
    const desc = String(fm?.description ?? "");
    assert.ok(desc.length > 80 && desc.length <= 1024, `${pack} description length ${desc.length}`);
  }
});

test("the packs hold all 58 reference files and every one is linked from its SKILL.md", () => {
  let total = 0;
  for (const pack of PACKS) {
    const skill = read(pack, "SKILL.md");
    const files = refs(pack);
    total += files.length;
    for (const f of files) assert.ok(skill.includes(`references/${f}`), `${pack} links ${f}`);
    for (const [, linked] of skill.matchAll(/\]\(references\/([a-z0-9-]+\.md)\)/g))
      assert.ok(files.includes(linked), `${pack}/SKILL.md links a missing references/${linked}`);
  }
  // 37 in the first five packs (32 methods, the humanizer's measurable design, and its rubric,
  // edit library, taboo list and fact-preservation rules) plus 21 methods in the five new packs.
  assert.equal(total, 58);
});

test("every method has its Steps and its Limits", () => {
  for (const pack of PACKS) {
    for (const f of refs(pack)) {
      const md = read(pack, "references", f);
      assert.match(md, /^# \S/, `${pack}/${f} title`);
      assert.match(md, /steps|algorithm|generic method/i, `${pack}/${f} steps`);
      assert.match(
        md,
        /^(\*\*Limits|#{2,3} Limits|## What it cannot claim)/m,
        `${pack}/${f} limits`,
      );
    }
  }
});

test("no pack file names the scripture, its scholars or prophets, or cites a verse", () => {
  for (const pack of PACKS) {
    for (const rel of ["SKILL.md", ...refs(pack).map((f) => `references/${f}`)]) {
      const md = read(pack, rel);
      md.split("\n").forEach((line, i) => {
        assert.doesNotMatch(line, bannedWord, `${pack}/${rel}:${i + 1}`);
        assert.doesNotMatch(line, verseRef, `${pack}/${rel}:${i + 1}`);
        assert.doesNotMatch(line, /claude\.ai\/code\/artifact/, `${pack}/${rel}:${i + 1}`);
      });
    }
  }
});

test("the banned-word and verse checks catch what they are meant to", () => {
  assert.match("as the Qur'an says", bannedWord);
  assert.match("Tafsir notes", bannedWord);
  assert.match("wealth is rejected in 2:247.", verseRef);
  assert.match("(12:55)", verseRef);
  assert.match("see Q2:247", verseRef);
  assert.match("two surahs later", bannedWord);
  assert.match("a prophetic warning", bannedWord);
  assert.match("as scholars note", bannedWord);
  assert.doesNotMatch("keep 8 to 10:30 am for one feature", verseRef);
  assert.doesNotMatch("a razor-thin margin", bannedWord);
  assert.doesNotMatch("a quarterly review", bannedWord);
});

test("the MCP Skills extension serves a pack's reference files", () => {
  const hit = readSkillResource(
    join(tools, "..", ".."),
    "skill://writing-voice/references/humanizer-maths.md",
  );
  assert.equal(hit?.mimeType, "text/markdown");
  assert.match(hit?.text ?? "", /Voice distance/);
});

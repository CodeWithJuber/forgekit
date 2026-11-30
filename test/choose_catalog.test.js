// The database choice catalog (data/choices/databases.json) held to its contract with no
// network: every fact names a criterion that exists, has a value of that criterion's type, an
// https source and a real check date that is not in the future; the questionnaire uses only
// known criteria, yes/no/unsure answers, weights 1..5 and musts on booleans only. The same
// checks are run on broken copies, so a catalog that breaks a rule fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILE = join(ROOT, "data", "choices", "databases.json");
const TOP_KEYS = ["category", "checked", "criteria", "options", "questions", "trial"];
const ANSWERS = ["yes", "no", "unsure"];
const ID = /^[a-z][a-z0-9_]*$/;

const load = () => JSON.parse(readFileSync(FILE, "utf8"));
const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const nonEmpty = (s) => typeof s === "string" && s.trim() !== "";

/** A YYYY-MM-DD string naming a day that exists on the calendar. */
function realDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function httpsUrl(s) {
  if (typeof s !== "string") return false;
  try {
    return new URL(s).protocol === "https:";
  } catch (err) {
    if (err instanceof TypeError) return false;
    throw err;
  }
}

function sameType(value, type) {
  if (type === "boolean") return typeof value === "boolean";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return false;
}

/**
 * Every way the catalog breaks its contract, as readable strings; [] when it holds.
 * @param {any} c the parsed catalog
 * @param {string} today YYYY-MM-DD; a check date after it is in the future
 */
function catalogProblems(c, today) {
  const out = [];
  if (!isObject(c)) return ["the catalog is not an object"];
  for (const k of TOP_KEYS) if (!(k in c)) out.push(`missing top-level key ${k}`);
  for (const k of Object.keys(c)) if (!TOP_KEYS.includes(k)) out.push(`unknown top-level key ${k}`);
  if (c.category !== "databases") out.push(`category is ${JSON.stringify(c.category)}`);
  if (!realDate(c.checked)) out.push(`checked ${JSON.stringify(c.checked)} is not a real date`);
  else if (c.checked > today) out.push(`checked ${c.checked} is in the future`);
  if (!nonEmpty(c.trial)) out.push("trial is empty");

  const criteria = isObject(c.criteria) ? c.criteria : {};
  if (!Object.keys(criteria).length) out.push("criteria is empty");
  for (const [id, cr] of Object.entries(criteria)) {
    if (!ID.test(id)) out.push(`criterion id ${id} is not snake_case`);
    if (!isObject(cr)) {
      out.push(`criterion ${id} is not an object`);
      continue;
    }
    if (!nonEmpty(cr.label)) out.push(`criterion ${id} has no label`);
    if (!nonEmpty(cr.desc)) out.push(`criterion ${id} has no desc`);
    if (cr.type !== "boolean" && cr.type !== "number")
      out.push(`criterion ${id} type ${JSON.stringify(cr.type)} is not boolean or number`);
    if (typeof cr.higherIsBetter !== "boolean")
      out.push(`criterion ${id} higherIsBetter is not a boolean`);
  }

  const options = Array.isArray(c.options) ? c.options : [];
  if (!options.length) out.push("options is empty");
  const optionIds = new Set();
  for (const [i, o] of options.entries()) {
    const at = `option ${o?.id ?? `#${i}`}`;
    if (!isObject(o)) {
      out.push(`${at} is not an object`);
      continue;
    }
    if (!nonEmpty(o.id) || !ID.test(o.id)) out.push(`${at} has no snake_case id`);
    else if (optionIds.has(o.id)) out.push(`option id ${o.id} is used twice`);
    else optionIds.add(o.id);
    if (!nonEmpty(o.name)) out.push(`${at} has no name`);
    if (!nonEmpty(o.version)) out.push(`${at} has no version`);
    if (!isObject(o.facts)) {
      out.push(`${at} has no facts object`);
      continue;
    }
    for (const [cid, f] of Object.entries(o.facts)) {
      const where = `${at} fact ${cid}`;
      const cr = criteria[cid];
      if (!isObject(cr)) out.push(`${where} names an unknown criterion`);
      if (!isObject(f)) {
        out.push(`${where} is not an object`);
        continue;
      }
      if (isObject(cr) && !sameType(f.value, cr.type))
        out.push(`${where} value ${JSON.stringify(f.value)} is not a ${cr.type}`);
      if (!httpsUrl(f.source)) out.push(`${where} source is not an https URL`);
      if (!realDate(f.checked))
        out.push(`${where} checked ${JSON.stringify(f.checked)} is not a real date`);
      else if (f.checked > today) out.push(`${where} checked ${f.checked} is in the future`);
      if ("note" in f && !nonEmpty(f.note)) out.push(`${where} note is empty`);
    }
  }

  const questions = Array.isArray(c.questions) ? c.questions : [];
  if (!questions.length) out.push("questions is empty");
  const questionIds = new Set();
  for (const [i, q] of questions.entries()) {
    const at = `question ${q?.id ?? `#${i}`}`;
    if (!isObject(q)) {
      out.push(`${at} is not an object`);
      continue;
    }
    if (!nonEmpty(q.id) || !ID.test(q.id)) out.push(`${at} has no snake_case id`);
    else if (questionIds.has(q.id)) out.push(`question id ${q.id} is used twice`);
    else questionIds.add(q.id);
    if (!nonEmpty(q.ask)) out.push(`${at} has no ask`);
    if (!isObject(q.answers)) {
      out.push(`${at} has no answers object`);
      continue;
    }
    for (const a of ["yes", "no"]) if (!(a in q.answers)) out.push(`${at} has no "${a}" answer`);
    for (const [answer, entries] of Object.entries(q.answers)) {
      const where = `${at} answer ${answer}`;
      if (!ANSWERS.includes(answer)) out.push(`${where} is not yes, no or unsure`);
      if (!Array.isArray(entries)) {
        out.push(`${where} is not a list`);
        continue;
      }
      for (const e of entries) {
        if (!isObject(e)) {
          out.push(`${where} has an entry that is not an object`);
          continue;
        }
        const cr = criteria[e.criterion];
        const name = e.criterion;
        if (!isObject(cr)) out.push(`${where} names unknown criterion ${name}`);
        if (!("weight" in e) && !("must" in e)) out.push(`${where} ${name} has no weight or must`);
        if ("weight" in e && !(Number.isInteger(e.weight) && e.weight >= 1 && e.weight <= 5))
          out.push(`${where} ${name} weight ${JSON.stringify(e.weight)} is not 1..5`);
        if ("must" in e && typeof e.must !== "boolean")
          out.push(`${where} ${name} must is not a boolean`);
        if (e.must === true && isObject(cr) && cr.type !== "boolean")
          out.push(`${where} puts a must on ${name}, which is not a boolean`);
        if (e.must === true && answer === "unsure")
          out.push(`${where} puts a must on an unsure answer`);
      }
    }
  }
  return out;
}

const today = () => new Date().toISOString().slice(0, 10);

test("the database catalog parses and holds its contract", () => {
  const c = load();
  assert.deepEqual(catalogProblems(c, today()), []);
  assert.deepEqual(Object.keys(c).sort(), [...TOP_KEYS].sort());
});

test("the catalog covers the five named databases, each with a version", () => {
  const c = load();
  const ids = c.options.map((o) => o.id);
  for (const id of ["postgresql", "mysql", "sqlite", "mongodb", "redis"])
    assert.ok(ids.includes(id), id);
  assert.ok(c.options.length <= 8, "at most three databases beyond the five named");
  for (const o of c.options) assert.match(o.version, /^\d+(\.\d+)+$/, o.id);
});

test("every fact is dated on or before the catalog's own check date", () => {
  const c = load();
  for (const o of c.options)
    for (const [cid, f] of Object.entries(o.facts))
      assert.ok(f.checked <= c.checked, `${o.id} ${cid} checked ${f.checked} after ${c.checked}`);
});

test("an SSPL-only licence is recorded as not open source", () => {
  const mongo = load().options.find((o) => o.id === "mongodb");
  assert.equal(mongo.facts.open_source_license.value, false);
  assert.match(mongo.facts.open_source_license.note, /SSPL/);
});

test("the dates in the check are real calendar days", () => {
  assert.equal(realDate("2026-11-30"), true);
  assert.equal(realDate("2024-02-29"), true);
  assert.equal(realDate("2026-02-29"), false);
  assert.equal(realDate("2026-13-01"), false);
  assert.equal(realDate("30-11-2026"), false);
  assert.equal(realDate(20261130), false);
});

const FACT = { value: true, source: "https://example.org/", checked: "2026-11-30" };
const NUMBER = { label: "Max size", type: "number", higherIsBetter: true, desc: "Largest size." };
const joins = (c) => c.options[0].facts.joins;
const firstYes = (c) => c.questions[0].answers.yes;
const withNumber = (c) => Object.assign(c.criteria, { max_tb: NUMBER }) && c;

// Each case: what is broken, how a copy of the real catalog is broken, the problem expected.
const cases = [
  ["a fact on an unknown criterion", (c) => (c.options[0].facts.nope = FACT), /unknown criterion/],
  ["a fact value of the wrong type", (c) => (joins(c).value = "yes"), /is not a boolean/],
  ["a number fact on a boolean criterion", (c) => (joins(c).value = 1), /is not a boolean/],
  [
    "a non-finite number fact",
    (c) => (withNumber(c).options[0].facts.max_tb = { ...FACT, value: Number.NaN }),
    /is not a number/,
  ],
  ["an http source", (c) => (joins(c).source = "http://www.postgresql.org/"), /not an https URL/],
  ["a source that is not a URL", (c) => (joins(c).source = "the docs"), /not an https URL/],
  ["a check date in the future", (c) => (joins(c).checked = "2999-01-01"), /in the future/],
  ["a check date that does not exist", (c) => (joins(c).checked = "2026-02-30"), /real date/],
  ["a catalog date in the future", (c) => (c.checked = "2027-01-01"), /2027-01-01 is in the/],
  ["an option without a version", (c) => delete c.options[0].version, /has no version/],
  ["an empty version", (c) => (c.options[1].version = " "), /has no version/],
  ["two options with one id", (c) => (c.options[1].id = c.options[0].id), /option id .* twice/],
  ["two questions with one id", (c) => (c.questions[1].id = c.questions[0].id), /question id/],
  ["an answer other than yes, no or unsure", (c) => (c.questions[0].answers.maybe = []), /yes, no/],
  [
    "a question naming an unknown criterion",
    (c) => firstYes(c).push({ criterion: "team_familiarity", weight: 3 }),
    /unknown criterion team_familiarity/,
  ],
  [
    "a must on a number criterion",
    (c) => withNumber(c).questions[0].answers.yes.push({ criterion: "max_tb", must: true }),
    /must on max_tb, which is not a boolean/,
  ],
  [
    "a must on an unsure answer",
    (c) => (c.questions[0].answers.unsure = [{ criterion: "joins", must: true }]),
    /must on an unsure answer/,
  ],
  ["an entry with no weight or must", (c) => firstYes(c).push({ criterion: "joins" }), /no weight/],
  ["a weight of 0", (c) => (firstYes(c)[0].weight = 0), /weight 0 is not 1..5/],
  ["a weight of 6", (c) => (firstYes(c)[0].weight = 6), /weight 6 is not 1..5/],
  ["a fractional weight", (c) => (firstYes(c)[0].weight = 2.5), /weight 2.5 is not 1..5/],
  ["an empty trial", (c) => (c.trial = "  "), /trial is empty/],
  ["a criterion of an unknown type", (c) => (c.criteria.joins.type = "text"), /boolean or number/],
  ["an unknown top-level key", (c) => (c.extra = true), /unknown top-level key extra/],
];

for (const [name, edit, expected] of cases)
  test(`a broken catalog fails: ${name}`, () => {
    const copy = structuredClone(load());
    edit(copy);
    const problems = catalogProblems(copy, "2026-11-30");
    assert.ok(problems.length > 0, "the broken catalog passed");
    assert.ok(
      problems.some((p) => expected.test(p)),
      `expected a problem matching ${expected}, got:\n${problems.join("\n")}`,
    );
  });

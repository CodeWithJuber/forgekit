import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { adjudicate, asText, asUnit, extractJson } from "../src/adjudicate.js";
import { JSON_REPAIRS, repairJson, strictJson } from "../src/json_repair.js";

const truncated = { allowTruncated: true };

test("one case per repair: the value it recovers and the repair it names", () => {
  const cases = [
    ["fence", '```json\n{"a": 1, "b": [2,]}\n```', {}, { a: 1, b: [2] }, ["trailing_comma"]],
    ["comment", '{"a": 1, // why\n "b": /* inline */ 2}', {}, { a: 1, b: 2 }, []],
    ["trailing_comma", '{"a": [1, 2,], "b": {"c": 3,},}', {}, { a: [1, 2], b: { c: 3 } }, []],
    ["single_quote", "{'a': 'say \"hi\", it\\'s'}", {}, { a: `say "hi", it's` }, []],
    ["smart_quote", "{“a”: “b”, ‘c’: ‘d’}", {}, { a: "b", c: "d" }, []],
    ["bare_key", "{a: 1, _b2: 2, $c: 3}", {}, { a: 1, _b2: 2, $c: 3 }, []],
    [
      "literal",
      '{"a": True, "b": False, "c": None, "d": undefined}',
      {},
      { a: true, b: false, c: null, d: null },
      [],
    ],
    [
      "non_finite",
      '{"a": NaN, "b": Infinity, "c": [-Infinity]}',
      {},
      { a: null, b: null, c: [null] },
      [],
    ],
    ["control_char", '{"a": "x\ty\nz\u0001"}', {}, { a: "x\ty\nz\u0001" }, []],
    ["missing_comma", '{\n "a": 1\n "b": [1\n 2]\n}', {}, { a: 1, b: [1, 2] }, []],
    ["truncated", '{"a": [1, 2], "b": "cut her', truncated, { a: [1, 2], b: "cut her" }, []],
  ];
  assert.deepEqual(
    cases.map((c) => c[0]),
    [...JSON_REPAIRS],
    "every named repair has a case",
  );
  for (const [name, text, opts, value, also] of cases) {
    const r = repairJson(text, opts);
    assert.ok(r, `${name}: ${text}`);
    assert.deepEqual(r.value, value, name);
    assert.deepEqual(
      r.repairs,
      JSON_REPAIRS.filter((n) => n === name || also.includes(n)),
      name,
    );
  }
});

test("combinations: a Python dict, a JS literal, a fenced smart-quoted reply", () => {
  assert.deepEqual(repairJson("{'name': 'x', 'ok': True, 'n': None, 'tags': ['a', 'b',],}"), {
    value: { name: "x", ok: true, n: null, tags: ["a", "b"] },
    repairs: ["trailing_comma", "single_quote", "literal"],
  });
  assert.deepEqual(
    repairJson("{name: 'x', // the name\n  count: NaN,\n  list: [1, 2, undefined,]\n}"),
    {
      value: { name: "x", count: null, list: [1, 2, null] },
      repairs: ["comment", "trailing_comma", "single_quote", "bare_key", "literal", "non_finite"],
    },
  );
  assert.deepEqual(
    repairJson("Here it is:\n```json\n{\n  “band”: “cheap”\n  “reason”: “boilerplate”\n}\n```"),
    {
      value: { band: "cheap", reason: "boilerplate" },
      repairs: ["fence", "smart_quote", "missing_comma"],
    },
  );
});

test("string contents are never repaired: //, quotes, True, braces and commas survive", () => {
  const s = "a // b /* c */ 'd' True None NaN undefined {x} [y], z: ``` “q”";
  // A valid reply passes through untouched…
  assert.deepEqual(repairJson(JSON.stringify({ s })), { value: { s }, repairs: [] });
  // …and so does every string of a reply that needed repairs elsewhere.
  const r = repairJson(`{'s': ${JSON.stringify(s)}, t: 'u // v, "w" {None}', 'u': [True,],}`);
  assert.deepEqual(r.value, { s, t: 'u // v, "w" {None}', u: [true] });
  assert.deepEqual(r.repairs, ["trailing_comma", "single_quote", "bare_key", "literal"]);
  // A fence inside a string value does not cut the candidate short.
  assert.deepEqual(repairJson("```json\n{'code': '```js\\nx()\\n```'}\n```").value, {
    code: "```js\nx()\n```",
  });
});

test("truncation: refused by default, repaired only with allowTruncated", () => {
  for (const text of ['{"a": 1, "b": "cut', '{"a": [1, 2', "[1, 2", '```json\n{"a": 1,\n```'])
    assert.equal(repairJson(text), null, text);
  const cases = [
    ['{"a": [1, 2', { a: [1, 2] }],
    ['{"a": 1, "b": "cut', { a: 1, b: "cut" }],
    ['{"a": 1, "b":', { a: 1 }], // a dangling key is dropped, never given a value
    ['{"a": 1, "b"', { a: 1 }],
    ['{"a": 1, "lon', { a: 1 }], // a key cut inside its own string, too
    ['{"a": {"x": 1, "y": ', { a: { x: 1 } }],
    ['{"a": "x\\u00', { a: "x" }], // a cut escape is dropped, not half-kept
    ["[1, 2,", [1, 2]],
    ['{"a": 1 // why\n', { a: 1 }],
    ["{'a': True, 'b': 'cu", { a: true, b: "cu" }],
  ];
  for (const [text, value] of cases) {
    const r = repairJson(text, truncated);
    assert.ok(r, text);
    assert.deepEqual(r.value, value, text);
    assert.ok(r.repairs.includes("truncated"), text);
  }
  assert.deepEqual(repairJson('```json\n{"a": 1,\n```', truncated), {
    value: { a: 1 },
    repairs: ["fence", "truncated"],
  });
  // A cut that kept nothing is not an answer — a stray brace at the end of prose stays prose —
  // and neither is a "cut" inside a comment, which swallowed the rest of the text.
  for (const text of ['{"a":', "trailing [", "see { the", '{"a": 1 /* cut', "[1 // cut"])
    assert.equal(repairJson(text, truncated), null, text);
});

test("values that must stay null: prose, glued members, a missing value, a guessed literal", () => {
  for (const text of [
    "",
    "no json here",
    "I think {this is fine} and [maybe later], ok?",
    "Use {config} or [list] here.",
    '{"a": 1 "b": 2}', // two members glued on one line: no comma is invented there
    "['a' 'b']",
    '{"a": , "b": 2}', // a missing value is never guessed
    '{"a":}',
    "{'a': }",
    '{"a": 1, "b"}',
    '{"a": yes}',
    '{"a": maybe}',
    '{"a": 01}',
    '{"a": .5}',
    '{"a": [1, 2}',
    "```json\nnot json at all\n```",
  ]) {
    assert.equal(repairJson(text), null, text);
    assert.equal(repairJson(text, truncated), null, `${text} (allowTruncated)`);
  }
  // Two objects are never merged: the first one wins, alone.
  assert.deepEqual(repairJson("{'a': 1}{'b': 2}").value, { a: 1 });
  assert.deepEqual(repairJson("{'a': 1}\n{'b': 2}").value, { a: 1 });
});

test("idempotent: valid JSON is returned untouched, and a repaired value round-trips", () => {
  const values = [
    { a: 1, b: [true, false, null], c: { d: "e // f, 'g'" } },
    [{ a: 1 }, [2, [3]], "s"],
    { "": "", "two words": -0.5, nested: { deep: { deeper: [1e21, 2e-7] } } },
  ];
  for (const v of values) {
    assert.deepEqual(repairJson(JSON.stringify(v)), { value: v, repairs: [] });
    assert.deepEqual(repairJson(JSON.stringify(v, null, 2)), { value: v, repairs: [] });
  }
  const r = repairJson("{a: 'x', b: [1, 2,],}");
  assert.deepEqual(repairJson(JSON.stringify(r.value)), { value: r.value, repairs: [] });
});

// The old test/adjudicate.test.js extractJson inputs: unchanged with repair on, off, and
// through repairJson's own strict-first path.
const OLD_CASES = [
  'sure! {"score":0.4} done',
  "no json here",
  "{not valid}",
  "",
  '{"band":"premium"}\n{"note":"alt"}',
  'Considering the {config} object: {"band":"premium"}',
  '{"band":"premium"} (I ignored the {placeholder})',
  '```json\n{"band":"cheap"}\n```\nFormat was {"band":"cheap|mid|premium"}',
  '{"reason":"a } brace","ok":true}',
  '{"reason":"escaped \\" quote }"}',
];

test("extractJson: the old behaviour is unchanged, and repair:false is the strict scan alone", () => {
  for (const text of OLD_CASES) {
    const strict = strictJson(text);
    assert.deepEqual(extractJson(text, { repair: false }), strict, text);
    assert.deepEqual(extractJson(text), strict, text);
    assert.deepEqual(repairJson(text, { arrays: false })?.value ?? null, strict, text);
  }
});

test("extractJson: repairs only when no candidate parses, objects only", () => {
  assert.deepEqual(extractJson("{'band': 'cheap'}"), { band: "cheap" });
  assert.equal(extractJson("{'band': 'cheap'}", { repair: false }), null);
  // The strict path first: a candidate that parses beats repairing an earlier one.
  assert.deepEqual(extractJson(`{'a': 1} {"b": 2}`), { b: 2 });
  assert.deepEqual(repairJson(`{'a': 1} {"b": 2}`).value, { a: 1 });
  assert.equal(extractJson("[1, 2,]"), null);
  assert.deepEqual(extractJson("[{'a': 1},]"), { a: 1 });
  assert.equal(extractJson('{"a": 1, "b": "cut'), null, "truncation stays opt-in");
});

function metricsRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "forge-json-repair-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lines = () => {
    const file = join(root, ".forge", "metrics.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
  };
  return { root, lines };
}
const parseScore = (o) => {
  const score = asUnit(o.score);
  return score == null ? null : { score, reason: asText(o.reason) };
};

test("adjudicate: a repaired reply is validated like a clean one, and counted", (t) => {
  const m = metricsRoot(t);
  const run = () => "```json\n{'score': 0.4, 'reason': 'ok',}\n```";
  assert.deepEqual(adjudicate({ prompt: "x", parse: parseScore, run, root: m.root }), {
    score: 0.4,
    reason: "ok",
  });
  // A repaired value the validator refuses is still refused — and counted as rejected.
  const bad = () => "{'score': 'high'}";
  assert.equal(adjudicate({ prompt: "x", parse: parseScore, run: bad, root: m.root }), null);
  const lines = m.lines();
  assert.deepEqual(
    lines.map(({ stage, outcome, repairs }) => ({ stage, outcome, repairs })),
    [
      {
        stage: "json_repair",
        outcome: "accepted",
        repairs: ["fence", "trailing_comma", "single_quote"],
      },
      { stage: "json_repair", outcome: "rejected", repairs: ["single_quote"] },
    ],
  );
});

test("adjudicate: a clean reply writes no metric (distinguishable from a repaired one)", (t) => {
  const m = metricsRoot(t);
  const run = () => 'sure: {"score": 0.4, "reason": "ok"}';
  assert.deepEqual(adjudicate({ prompt: "x", parse: parseScore, run, root: m.root }), {
    score: 0.4,
    reason: "ok",
  });
  assert.deepEqual(m.lines(), []);
});

// ---- seeded fuzz --------------------------------------------------------------------------

function rng(seed) {
  let a = seed >>> 0; // mulberry32
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const KEYS = ["name", "a_1", "$ref", "True", "None", "null", "two words", "k-1", "ünï", "", "//x"];
const PIECES = [
  "plain",
  " // not a comment",
  " /* nor this */",
  "'",
  '"',
  "True",
  "None",
  "NaN",
  "{",
  "}",
  "[",
  "]",
  ",",
  ":",
  "\n",
  "\t",
  "\u0001",
  "“smart”",
  "‘single’",
  "\\",
  "```",
  "ü",
];
function genValue(r, depth) {
  const p = r();
  if (depth < 3 && p < 0.2) return genObject(r, depth + 1);
  if (depth < 3 && p < 0.35)
    return Array.from({ length: Math.floor(r() * 4) }, () => genValue(r, depth + 1));
  if (p < 0.6) return Array.from({ length: Math.floor(r() * 4) }, () => pick(r, PIECES)).join("");
  if (p < 0.8) return pick(r, [0, -1, 42, 3.14, -0.5, 1e21, 2e-7, 123456789]);
  return pick(r, [true, false, null]);
}
function genObject(r, depth) {
  const o = {};
  for (let i = 0, n = 1 + Math.floor(r() * 4); i < n; i++) o[pick(r, KEYS)] = genValue(r, depth);
  return o;
}

const DAMAGE = JSON_REPAIRS.filter((d) => d !== "truncated");
/** Serialize `value` with the "model damage" in `d` applied at random sites. */
function damage(value, r, d) {
  const pretty = d.has("missing_comma") || d.has("comment") || r() < 0.5;
  const quote = (s) => {
    let open = '"';
    let close = '"';
    if (d.has("single_quote") && r() < 0.6) open = close = "'";
    else if (d.has("smart_quote") && r() < 0.6) {
      const pair = pick(r, [
        ["“", "”"],
        ["‘", "’"],
      ]);
      if (!s.includes(pair[0]) && !s.includes(pair[1])) [open, close] = pair;
    }
    const raw = d.has("control_char") && r() < 0.7;
    let body = "";
    for (const ch of s) {
      if (ch === "\\") body += "\\\\";
      else if (ch === open && open.length === 1 && (open === '"' || open === "'"))
        body += `\\${ch}`;
      else if (ch < " ") body += raw ? ch : JSON.stringify(ch).slice(1, -1);
      else body += ch;
    }
    return open + body + close;
  };
  const literal = (v) => {
    if (v === null) {
      if (d.has("non_finite") && r() < 0.5) return pick(r, ["NaN", "Infinity", "-Infinity"]);
      return d.has("literal") && r() < 0.6 ? pick(r, ["None", "undefined"]) : "null";
    }
    if (d.has("literal") && r() < 0.6) return v ? "True" : "False";
    return String(v);
  };
  const inline = () => (d.has("comment") && r() < 0.3 ? " /* c */ " : "");
  const ser = (v, ind) => {
    if (v === null || typeof v === "boolean") return literal(v);
    if (typeof v === "number") return JSON.stringify(v);
    if (typeof v === "string") return quote(v);
    const isArray = Array.isArray(v);
    const entries = isArray ? v.map((x) => [null, x]) : Object.entries(v);
    if (!entries.length) return isArray ? "[]" : "{}";
    const pad = pretty ? `\n${"  ".repeat(ind + 1)}` : "";
    let body = "";
    entries.forEach(([k, x], i) => {
      const bare = d.has("bare_key") && k !== null && /^[A-Za-z_$][\w$]*$/.test(k) && r() < 0.7;
      body += pad + (k === null ? "" : `${bare ? k : quote(k)}:${inline()}`) + ser(x, ind + 1);
      if (i < entries.length - 1) body += pretty && d.has("missing_comma") && r() < 0.5 ? "" : ",";
      else if (d.has("trailing_comma") && r() < 0.6) body += ",";
      if (pretty && d.has("comment") && r() < 0.4) body += " // note";
    });
    const end = pretty ? `\n${"  ".repeat(ind)}` : "";
    return isArray ? `[${body}${end}]` : `{${body}${end}}`;
  };
  let text = ser(value, 0);
  if (d.has("fence")) text = `\`\`\`json\n${text}\n\`\`\``;
  if (r() < 0.3) text = `Sure, here is the result:\n${text}\nHope that helps.`;
  return text;
}

test("fuzz: damaged model JSON is recovered exactly, naming only damage that was applied", (t) => {
  const r = rng(0x5eed);
  const N = 1500;
  let recovered = 0;
  let damaged = 0;
  const misses = [];
  for (let n = 0; n < N; n++) {
    const value = genObject(r, 0);
    const d = new Set(DAMAGE.filter(() => r() < 0.35));
    const text = damage(value, r, d);
    const got = repairJson(text);
    if (got?.repairs.length) damaged++;
    if (
      got &&
      isDeepStrictEqual(got.value, value) &&
      got.repairs.every((x) => d.has(x)) &&
      isDeepStrictEqual(repairJson(text, truncated), got) // a complete reply: the flag is inert
    )
      recovered++;
    else if (misses.length < 3) misses.push({ text, got, damage: [...d] });
  }
  t.diagnostic(`recovered ${recovered}/${N}; ${damaged} needed at least one repair`);
  assert.equal(recovered, N, JSON.stringify(misses, null, 2));
  assert.ok(damaged > N / 2, "most cases really were damaged");
});

const WORDS = [
  "the",
  "model",
  "said",
  "True",
  "False",
  "None",
  "null",
  "NaN",
  "undefined",
  "maybe",
  "config",
  "it's",
  "3",
  "2.5",
  "-1",
  "'quoted'",
  '"double"',
  "“smart”",
  "x:",
  "a,",
  "//",
  "/*",
  "*/",
  "```json",
  "```",
];
const INNER = ["the", "True", "None", "null", "3", "'q'", '"d"', "“s”", "maybe", "NaN", "//", "/*"];
function prose(r) {
  const parts = [];
  for (let i = 0, n = 3 + Math.floor(r() * 14); i < n; i++) {
    if (r() < 0.25) {
      const [open, close] = pick(r, [
        ["{", "}"],
        ["[", "]"],
        ["(", ")"],
      ]);
      const inner = Array.from({ length: 2 + Math.floor(r() * 3) }, () => pick(r, INNER));
      parts.push(open + inner.join(" ") + (r() < 0.85 ? close : ""));
    } else parts.push(pick(r, WORDS) + pick(r, ["", "", ",", ".", ":", ";", "!", "\n"]));
  }
  return parts.join(" ");
}

test("fuzz: random non-JSON prose never yields a value (0 false positives)", (t) => {
  const r = rng(0xbad);
  const N = 2000;
  const hits = [];
  for (let n = 0; n < N; n++) {
    const text = prose(r);
    const got = repairJson(text);
    if (got) hits.push({ text, got });
  }
  t.diagnostic(`false positives ${hits.length}/${N}`);
  assert.deepEqual(hits.slice(0, 3), []);
});

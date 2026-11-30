// Replay leaves: unflatten() must rebuild prototype-named keys as own properties and never walk
// into a prototype (2026-11-30 review). Pollution checks run in a fresh process, so a failure
// cannot leak into other tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { flatten, unflatten } from "../src/replay/tokens.js";

const TOKENS = new URL("../src/replay/tokens.js", import.meta.url).href;

/** Run `body` as a module in a fresh Node process; returns its parsed JSON stdout. */
function fresh(body) {
  const r = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { flatten, unflatten } from ${JSON.stringify(TOKENS)};\n${body}`,
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("the review's reproduction no longer pollutes Object.prototype (fresh process)", () => {
  const out = fresh(`
    let error = null;
    let ownKey = null;
    try {
      const back = unflatten(flatten(JSON.parse('{"__proto__":{"forgeReviewPolluted":"yes"}}')));
      ownKey = Object.hasOwn(back, "__proto__") && back.__proto__.forgeReviewPolluted;
    } catch (e) { error = String(e); }
    console.log(JSON.stringify({ error, ownKey, polluted: ({}).forgeReviewPolluted ?? null }));
  `);
  assert.equal(out.error, null);
  assert.equal(out.polluted, null, "Object.prototype was changed");
  assert.equal(out.ownKey, "yes", "the key comes back as an own property");
});

test("constructor and prototype paths never reach Object or Object.prototype (fresh process)", () => {
  const out = fresh(`
    const leaves = [
      { path: ["constructor", "prototype", "forgeViaCtor"], v: "yes" },
      { path: ["constructor", "forgeStatic"], v: "yes" },
      { path: ["a", "__proto__", "forgeNested"], v: "yes" },
    ];
    const back = unflatten(leaves);
    console.log(JSON.stringify({
      viaCtor: ({}).forgeViaCtor ?? null,
      staticOnObject: Object.forgeStatic ?? null,
      nested: ({}).forgeNested ?? null,
      back,
      ownCtor: Object.hasOwn(back, "constructor"),
      ownProto: Object.hasOwn(back.a, "__proto__"),
    }));
  `);
  assert.equal(out.viaCtor, null);
  assert.equal(out.staticOnObject, null);
  assert.equal(out.nested, null);
  assert.equal(out.ownCtor, true);
  assert.equal(out.ownProto, true);
  // JSON.parse, not a literal: in a literal `__proto__:` sets the prototype instead of a key.
  assert.deepStrictEqual(
    out.back,
    JSON.parse(
      '{"constructor":{"prototype":{"forgeViaCtor":"yes"},"forgeStatic":"yes"},"a":{"__proto__":{"forgeNested":"yes"}}}',
    ),
  );
});

test("round trip is lossless for prototype-named keys, in objects and arrays", (t) => {
  t.after(() => {
    // Defensive cleanup: an unfixed unflatten would leave these on Object.prototype.
    for (const k of ["x", "y", "z"]) delete Object.prototype[k];
  });
  const cases = [
    '{"__proto__":{"x":1}}',
    '{"constructor":{"prototype":{"y":2}}}',
    '{"list":[{"__proto__":{"z":[1,{"constructor":null}]}}],"prototype":"p"}',
    '[{"__proto__":[]},{"__proto__":{}}]',
    '{"a":{"__proto__":{"__proto__":{"x":"deep"}}}}',
  ];
  for (const json of cases) {
    const value = JSON.parse(json);
    const back = unflatten(flatten(value));
    assert.deepStrictEqual(back, value, json);
    assert.equal(JSON.stringify(back), JSON.stringify(value), json);
    assert.equal(Object.getPrototypeOf(back), Object.getPrototypeOf(value), json);
  }
  assert.equal(/** @type {any} */ ({}).x, undefined);
  assert.equal(/** @type {any} */ ({}).y, undefined);
  assert.equal(/** @type {any} */ ({}).z, undefined);
});

test("ordinary values still round trip as before", () => {
  for (const value of [
    { tool: "read", path: "src/x.js", n: 3, ok: true, none: null },
    { a: [1, 2, { b: "c" }], d: {}, e: [] },
    [1, "two", { three: 3 }],
    "scalar",
    42,
  ])
    assert.deepStrictEqual(unflatten(flatten(value)), value);
  // A later leaf that names an existing container adds to it.
  assert.deepStrictEqual(
    unflatten([
      { path: ["a", "b"], v: 1 },
      { path: ["a", "c"], v: 2 },
    ]),
    { a: { b: 1, c: 2 } },
  );
});

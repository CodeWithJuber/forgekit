// forge experiment, end to end through the CLI: each form (size, srm, compare, funnel, utm),
// percentages and files as input, --json everywhere, exit statuses and bad input. The maths
// itself is tested in test/experiment.test.js; here the numbers only have to reach it intact.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commandLine } from "../src/brand.js";
import { compare, funnel, lintUtm, sampleSize, srm } from "../src/experiment.js";
import { cliArgv } from "./_cli.js";

const run = (...args) =>
  spawnSync(process.execPath, [...cliArgv("experiment"), ...args], { encoding: "utf8" });
const json = (...args) => {
  const r = run(...args, "--json");
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
/** A file with this text in a fresh folder. */
const file = (name, text) => {
  const path = join(mkdtempSync(join(tmpdir(), "forge-experiment-")), name);
  writeFileSync(path, text);
  return path;
};
const failsWith = (r, re) => {
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, re);
};

test("size: the answer first, percentages read as rates, the JSON is the maths module's", () => {
  // R's power.prop.test(p1 = 0.5, p2 = 0.75, power = 0.9): n = 76.7 per group.
  const r = json("size", "--baseline", "0.5", "--mde", "0.25", "--absolute", "--power", "0.9");
  assert.deepEqual(r, sampleSize({ baseline: 0.5, mde: 0.25, relative: false, power: 0.9 }));
  assert.equal(r.perArm.a, 77);
  assert.deepEqual(
    json("size", "--baseline", "5%", "--mde", "10%"),
    json("size", "--baseline", "0.05", "--mde", "0.1"),
  );
  const drop = json("size", "--baseline", "5%", "--mde=-10%", "--ratio", "2", "--alpha", "1%");
  assert.ok(drop.pB < drop.pA);
  assert.equal(drop.alpha, 0.01);
  assert.equal(drop.ratio, 2);
  assert.ok(drop.perArm.b > drop.perArm.a);
  const text = run("size", "--baseline", "5%", "--mde", "10%");
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.trimEnd().split("\n");
  assert.match(lines[0], /^ {2}31,234 visitors per arm, 62,468 in total\.$/);
  assert.match(lines[1], /from 5% to 5\.5% \(\+10% relative, \+0\.5 points\) 80% of the time/);
  assert.match(lines[2], /How: the two-proportion z test/);
});

test("srm: no mismatch exits 0, a mismatch exits 1, and --weights sets the plan", () => {
  const ok = run("srm", "502", "498");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^ {2}No sample ratio mismatch: .*p = 0\.9\b/);
  assert.deepEqual(json("srm", "502", "498"), {
    observed: [502, 498],
    ...srm({ observed: [502, 498] }),
  });
  const bad = run("srm", "600", "400");
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^ {2}Sample ratio mismatch: .*p = 2\.5e-10/);
  assert.match(bad.stdout, /Find the cause before reading any result/);
  const badJson = run("srm", "600", "400", "--json");
  assert.equal(badJson.status, 1);
  assert.equal(JSON.parse(badJson.stdout).mismatch, true);
  // The same counts against a planned 60/40 split, written as percentages.
  const planned = run("srm", "600", "400", "--weights", "60%,40%");
  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /fits the planned split/);
  // Thousands grouped with commas are one count; three arms work.
  assert.deepEqual(json("srm", "10,000", "10,100", "9,950").observed, [10000, 10100, 9950]);
});

test("compare: the verdict, both intervals and the repeated-look verdict", () => {
  const input = {
    a: { conversions: 480, visitors: 10000 },
    b: { conversions: 560, visitors: 10000 },
  };
  const r = json("compare", "--a", "480/10000", "--b", "560/10000");
  assert.deepEqual(r, compare(input));
  assert.equal(r.verdict, "b-better");
  assert.equal(r.anytime.verdict, "keep-running");
  const text = run("compare", "--a", "480/10000", "--b", "560/10000");
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.trimEnd().split("\n");
  assert.match(
    lines[0],
    /^ {2}B converts better: B 5\.6% \(560 of 10,000\), A 4\.8% \(480 of 10,000\)\.$/,
  );
  assert.match(lines[1], /Difference B − A: \+0\.8 points, 95% interval/);
  assert.match(lines[2], /Relative lift: \+16\.7%/);
  assert.match(lines[3], /more than once: keep running/);
  assert.match(lines[4], /How: /);
  // A 0-conversion arm has no relative lift, and says why.
  const zero = run("compare", "--a", "0/100", "--b", "3/100");
  assert.equal(zero.status, 0, zero.stderr);
  assert.match(zero.stdout, /No clear difference/);
  assert.match(zero.stdout, /relative lift has no interval/);
  assert.equal(json("compare", "--a", "0/100", "--b", "3/100").relativeLift, null);
  assert.equal(
    json("compare", "--a", "480/10000", "--b", "560/10000", "--alpha", "0.01").alpha,
    0.01,
  );
});

test("funnel: steps on the command line, in a JSON file and in a CSV file", () => {
  const steps = [
    { name: "visit", count: 10000 },
    { name: "cart", count: 1200 },
    { name: "checkout", count: 400 },
    { name: "paid", count: 210 },
  ];
  const spec = "visit:10000,cart:1200,checkout:400,paid:210";
  assert.deepEqual(json("funnel", spec), funnel(steps));
  // Several arguments are joined; a name may hold spaces and colons (the count is after the last).
  assert.deepEqual(
    json("funnel", "home page:10000", "add to cart:1200", "step 3: pay:210").steps.map(
      (s) => s.name,
    ),
    ["home page", "add to cart", "step 3: pay"],
  );
  const jsonFile = file("funnel.json", JSON.stringify(steps));
  assert.deepEqual(json("funnel", jsonFile), funnel(steps));
  const csvFile = file(
    "funnel.csv",
    'step,people\r\nvisit,"10,000"\r\ncart,1200\r\ncheckout,400\r\npaid,210\r\n',
  );
  assert.deepEqual(json("funnel", csvFile), funnel(steps));
  const text = run("funnel", spec);
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.split("\n");
  assert.match(
    lines[0],
    /^ {2}Biggest drop: visit → cart, where 12% continue and 8,800 people are lost\.$/,
  );
  assert.match(lines[1], /^ {2}Overall: 2\.1% of visit reach paid \(95% interval/);
  assert.match(text.stdout, /checkout +400 +33\.3% \(/);
  assert.match(text.stdout, /How: exact Clopper–Pearson 95% intervals/);
  assert.match(json("funnel", spec, "--alpha", "0.1").alpha.toString(), /^0\.1$/);
});

test("utm: line numbers, issues per link and across links, exit 1 on an error", () => {
  const links = file(
    "links.txt",
    [
      "https://example.com/?utm_source=google&utm_medium=cpc&utm_campaign=spring",
      "",
      "https://example.com/a?utm_source=Google&utm_medium=cpc&utm_campaign=spring",
      "https://example.com/b?utm_source=newsletter&utm_campaign=spring",
      "not a url",
    ].join("\n"),
  );
  const r = run("utm", links, "--json");
  assert.equal(r.status, 1, r.stderr);
  const out = JSON.parse(r.stdout);
  const lintOf = lintUtm([
    "https://example.com/?utm_source=google&utm_medium=cpc&utm_campaign=spring",
    "https://example.com/a?utm_source=Google&utm_medium=cpc&utm_campaign=spring",
    "https://example.com/b?utm_source=newsletter&utm_campaign=spring",
    "not a url",
  ]);
  assert.deepEqual(out.counts, lintOf.counts);
  assert.deepEqual(
    out.urls.map((u) => u.line),
    [1, 3, 4, 5],
  );
  assert.ok(
    out.urls[2].issues.some((i) => i.code === "missing-parameter" && i.key === "utm_medium"),
  );
  const variants = out.findings.find((f) => f.code === "case-variants");
  assert.deepEqual(variants.lines, [1, 3]);
  const text = run("utm", links);
  assert.equal(text.status, 1);
  assert.match(
    text.stdout,
    /^ {2}4 links: 2 with errors, 0 with warnings only, 2 findings across links\./,
  );
  assert.match(text.stdout, /line 4: https:\/\/example\.com\/b/);
  assert.match(text.stdout, /line 5: not a url\n {4}error the link is not an absolute URL/);
  assert.match(text.stdout, /\(lines 1, 3\)/);
  const clean = file(
    "ok.txt",
    "https://example.com/?utm_source=google&utm_medium=cpc&utm_campaign=spring\n",
  );
  const ok = run("utm", clean);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /All 1 link pass/);
  assert.equal(json("utm", clean).ok, true);
});

test("text from a file is printed without terminal escapes", () => {
  const esc = "\u001b[31mred\u001b[0m";
  const steps = file(
    "steps.json",
    JSON.stringify([
      { name: `visit ${esc}`, count: 10 },
      { name: "paid", count: 1 },
    ]),
  );
  const text = run("funnel", steps);
  assert.equal(text.status, 0, text.stderr);
  assert.ok(!text.stdout.includes("\u001b"), "no escape character reaches the terminal");
  assert.match(text.stdout, /visit \?\[31mred/);
  const links = file(
    "esc.txt",
    `https://example.com/?utm_source=a%1B[2J&utm_medium=b&utm_campaign=c&utm_${esc}=1\n`,
  );
  const lint = run("utm", links);
  assert.ok(!lint.stdout.includes("\u001b"), lint.stdout);
});

test("bad input: a usage line and exit 1, never a guess", () => {
  failsWith(
    run(),
    new RegExp(`say what to work out; one of:\\n {2}${commandLine("experiment")} size`),
  );
  failsWith(run("bogus"), /unknown form "bogus"/);
  failsWith(
    run("size", "--baseline", "5%", "--mde", "10%", "--jsn"),
    /unknown flag --jsn \(did you mean --json\?\)/,
  );
  failsWith(run("srm", "10", "10", "--mde", "3"), /--mde applies to size, not srm/);
  failsWith(run("size", "--mde", "10%"), /experiment size: --baseline is required/);
  failsWith(run("size", "--baseline", "5%"), /--mde is required/);
  failsWith(
    run("size", "--baseline", "five", "--mde", "10%"),
    /--baseline must be a number such as 0\.05 or 5%, got "five"/,
  );
  failsWith(
    run("size", "--baseline", "150%", "--mde", "10%"),
    /baseline must be a number between 0 and 1/,
  );
  failsWith(
    run("size", "--baseline", "5%", "--mde", "0"),
    /mde must be a finite number other than 0/,
  );
  failsWith(
    run("size", "--baseline", "5%", "--mde", "10%", "--ratio", "50%"),
    /--ratio must be a number such as 2/,
  );
  failsWith(run("size", "--baseline", "0.5", "--mde", "1e-9", "--absolute"), /9007199254740991/);
  failsWith(
    run("size", "extra", "--baseline", "5%", "--mde", "10%"),
    /takes no positional arguments/,
  );
  failsWith(run("srm", "5"), /at least two counts/);
  failsWith(run("srm", "5", "1.5"), /count 2 must be a whole number/);
  failsWith(run("srm", "5", "-3"), /unknown flag -3|count 2 must be a whole number/);
  failsWith(
    run("srm", "10", "10", "--weights", "1,2,3"),
    /expected has 3 weights but observed has 2 arms/,
  );
  failsWith(run("srm", "10", "10", "--weights", "1,x"), /--weights entry 2 must be a number/);
  failsWith(
    run("compare", "--a", "5/3", "--b", "1/10"),
    /a\.conversions \(5\) is more than a\.visitors \(3\)/,
  );
  failsWith(run("compare", "--a", "5", "--b", "1/10"), /--a must be conversions\/visitors/);
  failsWith(run("compare", "--b", "1/10"), /--a is required/);
  failsWith(run("compare", "--a", "1/0", "--b", "1/10"), /a\.visitors must be above 0/);
  failsWith(run("funnel", "visit:10,cart:20"), /"cart" \(20\) is higher than the step before/);
  failsWith(run("funnel", "visit,cart:2"), /funnel step 1 must be name:count/);
  failsWith(
    run("funnel", "visit:10,cart:1.5"),
    /the count of funnel step 2 must be a whole number/,
  );
  failsWith(
    run("funnel", join(tmpdir(), "no-such-funnel-file.json")),
    /cannot read the funnel file/,
  );
  failsWith(run("funnel", file("bad.json", "{not json")), /is not valid JSON/);
  failsWith(run("funnel", file("obj.json", '{"steps":[]}')), /must hold a JSON array/);
  failsWith(
    run("funnel", file("str.json", '[{"name":"a","count":"5"},{"name":"b","count":1}]')),
    /steps\[0\]\.count must be a whole number/,
  );
  failsWith(run("funnel", file("three.csv", "a,1,2\nb,1,2\n")), /needs two columns/);
  failsWith(run("utm"), /needs one file/);
  failsWith(run("utm", file("empty.txt", "\n\n")), /has no links/);
});

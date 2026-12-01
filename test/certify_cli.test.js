// forge certify, end to end through the real CLI: reachability (a graph file, a hint, the
// repository's import graph), state-machine equality, learning under a stated bound, the
// independent re-check of every kind (and of tampered certificates), the CI clarify rule, and
// every exit status: 0 a definite answer or a passed check, 1 a failed check, refused input or
// a usage error, 2 undecided (ASK or DEFER). Every test here is EXECUTED.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const FIX = fileURLToPath(new URL("./fixtures/certify/", import.meta.url));
const fx = (name) => join(FIX, name);
const scratch = () => mkdtempSync(join(tmpdir(), "forge-certify-"));
const posixOnly = { skip: process.platform === "win32" && "symlinks and FIFOs need POSIX" };

/** Runs `forge certify …`; NO_COLOR keeps the text plain for matching. */
function certify(args, { cwd } = {}) {
  const r = spawnSync(process.execPath, [CLI, "certify", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
    // A hung open (a FIFO with no writer) fails the test instead of stalling the suite.
    timeout: 60_000,
  });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The --json form: one JSON document, and the same exit status as the text form. */
function both(args, code, opts) {
  const json = certify([...args, "--json"], opts);
  assert.equal(json.code, code, `${args.join(" ")} --json exits ${code}\n${json.stderr}`);
  const text = certify(args, opts);
  assert.equal(text.code, code, `${args.join(" ")} exits ${code} without --json too`);
  return { body: JSON.parse(json.stdout), text: text.stdout };
}

const save = (dir, name, value) => {
  const file = join(dir, name);
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};

test("reach YES: the shortest path, printed and re-checked", () => {
  const args = ["reach", "--graph", fx("workflow.json"), "--from", "plan", "--to", "deploy"];
  const { body, text } = both(args, 0);
  assert.equal(body.kind, "reach");
  assert.equal(body.answer, "YES");
  assert.deepEqual(body.witness, ["plan", "build", "test", "deploy"]);
  assert.ok(body.assumptions.length > 0, "the certificate lists its assumptions");
  assert.match(text, /YES/);
  assert.match(text, /plan → build → test → deploy/);
  assert.match(text, /accepted/);
});

test("reach NO: the closed set that separates, printed readably", () => {
  const args = ["reach", "--graph", fx("workflow.json"), "--from", "test", "--to", "plan"];
  const { body, text } = both(args, 0);
  assert.equal(body.answer, "NO");
  assert.deepEqual([...body.witness].sort(), ["deploy", "test"]);
  assert.match(text, /NO/);
  assert.match(text, /closed set \(2 vertices\)/);
  assert.match(text, /no edge leaves it/);
});

test("reach --hint: a valid hint is taken as given; an invalid one falls back to the search", () => {
  const base = ["reach", "--graph", fx("workflow.json"), "--from", "plan", "--to", "deploy"];
  const good = both([...base, "--hint", fx("hint-via-lint.json")], 0);
  assert.deepEqual(good.body.witness, ["plan", "lint", "test", "deploy"]);
  assert.match(good.text, /hint accepted/);
  const bad = both([...base, "--hint", fx("hint-bad.json")], 0);
  assert.deepEqual(bad.body.witness, ["plan", "build", "test", "deploy"]);
  assert.match(bad.text, /hint rejected/);
});

test("reach: an adjacency object and an adjacency array (integer vertices) are graphs too", () => {
  const ring = both(["reach", "--graph", fx("ring.json"), "--from", "a", "--to", "c"], 0);
  assert.deepEqual(ring.body.witness, ["a", "b", "c"]);
  const cut = both(["reach", "--graph", fx("ring.json"), "--from", "a", "--to", "d"], 0);
  assert.deepEqual([...cut.body.witness].sort(), ["a", "b", "c"]);
  const dir = scratch();
  const file = save(dir, "chain.json", [[1], [2], []]);
  const chain = both(["reach", "--graph", file, "--from", "0", "--to", "2"], 0);
  assert.deepEqual(chain.body.witness, [0, 1, 2]);
});

test("reach --imports: a tiny repository's import graph, then the independent re-check", () => {
  const repo = scratch();
  mkdirSync(join(repo, "src"));
  save(repo, "package.json", { name: "tiny", type: "module" });
  save(repo, "src/a.js", 'import { b } from "./b.js";\nexport const a = b;\n');
  save(repo, "src/b.js", 'import { c } from "./c.js";\nexport const b = c;\n');
  save(repo, "src/c.js", "export const c = 1;\n");
  save(repo, "src/d.js", "export const d = 2;\n");
  const yes = both(["reach", "--imports", "--from", "src/a.js", "--to", "src/c.js"], 0, {
    cwd: repo,
  });
  assert.deepEqual(yes.body.witness, ["src/a.js", "src/b.js", "src/c.js"]);
  assert.ok(yes.body.assumptions.some((a) => /import/.test(a)));
  const no = both(["reach", "--imports", "--from", "./src/c.js", "--to", "src/a.js"], 0, {
    cwd: repo,
  });
  assert.equal(no.body.answer, "NO");
  assert.deepEqual(no.body.witness, ["src/c.js"]);
  const file = save(repo, "cert.json", yes.body);
  assert.equal(certify(["check", file, "--imports"], { cwd: repo }).code, 0);
  // The same certificate against a graph where the path is gone fails the check.
  save(repo, "src/b.js", "export const b = 3;\n");
  const stale = certify(["check", file, "--imports", "--json"], { cwd: repo });
  assert.equal(stale.code, 1);
  assert.equal(JSON.parse(stale.stdout).ok, false);
  const missing = certify(["reach", "--imports", "--from", "src/a.js", "--to", "src/z.js"], {
    cwd: repo,
  });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /src\/z\.js is not a source file in the import graph/);
});

test("fsm: equal machines give a relation; different ones give the first word they differ on", () => {
  const eq = both(["fsm", "--a", fx("left.json"), "--b", fx("left-renumbered.json")], 0);
  assert.equal(eq.body.kind, "fsm-equivalence");
  assert.equal(eq.body.answer, "YES");
  assert.deepEqual(eq.body.witness.relation, [
    [0, 2],
    [1, 0],
    [2, 1],
  ]);
  assert.match(eq.text, /YES/);
  assert.match(eq.text, /3 state pairs/);
  const ne = both(["fsm", "--a", fx("left.json"), "--b", fx("right.json")], 0);
  assert.equal(ne.body.answer, "NO");
  assert.deepEqual(ne.body.witness.word, [1, 1, 1, 1]);
  assert.match(ne.text, /NO/);
  assert.match(ne.text, /differ on the word 1 1 1 1/);
  assert.match(ne.text, /left\.json gives 0, right\.json gives 1/);
});

test("learn, then check: every learner, a machine file or a recorded table", () => {
  const dir = scratch();
  for (const extra of [[], ["--probing"]]) {
    const { body, text } = both(
      ["learn", "--target", fx("right.json"), "--bound", "3", ...extra],
      0,
    );
    assert.equal(body.kind, "fsm-learned");
    assert.equal(body.witness.bound, 3);
    assert.deepEqual(body.witness.machine.outputs.length, 3);
    assert.ok(body.assumptions.includes("target has at most 3 states"));
    assert.ok(body.assumptions.includes("each query answer is exact"));
    assert.match(text, /3-state machine/);
    assert.match(text, /target has at most 3 states/);
    const file = save(dir, `learned${extra.length}.json`, body);
    const check = both(["check", file], 0);
    assert.equal(check.body.ok, true);
    assert.equal(check.body.kind, "fsm-learned");
  }
  const table = both(["learn", "--target", fx("right-table.json"), "--bound", "3"], 0);
  assert.equal(table.body.witness.queries.length, 31);
  assert.equal(table.body.question.target, "right-table.json");
});

test("learn: a refuted bound is refused; a false bound is stated, never hidden", () => {
  for (const extra of [[], ["--probing"]]) {
    const r = certify(["learn", "--target", fx("right.json"), "--bound", "2", ...extra]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /more than (the bound of )?2/);
  }
  // The six-state machine under a bound of three: the learned machine is the constant-zero
  // model, certified only under the stated bound, and fsm then finds the word 00000.
  const dir = scratch();
  const { body } = both(["learn", "--target", fx("late.json"), "--bound", "3", "--probing"], 0);
  assert.equal(body.witness.machine.outputs.length, 1);
  assert.ok(body.assumptions.some((a) => /no claim beyond the bound/.test(a)));
  const learned = save(dir, "zero.json", body.witness.machine);
  const diff = both(["fsm", "--a", learned, "--b", fx("late.json")], 0);
  assert.deepEqual(diff.body.witness.word, [0, 0, 0, 0, 0]);
});

test("check: a tampered certificate of every kind fails; an unknown kind fails closed", () => {
  const dir = scratch();
  const graph = fx("workflow.json");
  const reach = both(["reach", "--graph", graph, "--from", "plan", "--to", "deploy"], 0).body;
  const fsm = both(["fsm", "--a", fx("left.json"), "--b", fx("right.json")], 0).body;
  const learned = both(["learn", "--target", fx("left.json"), "--bound", "3"], 0).body;
  const clarify = both(["clarify", "--statuses", "success,skipped"], 2).body.certificate;
  const good = [
    ["reach", reach, ["--graph", graph]],
    ["fsm-equivalence", fsm, []],
    ["fsm-learned", learned, []],
    ["clarify", clarify, []],
  ];
  for (const [kind, cert, extra] of good) {
    const file = save(dir, `${kind}.json`, cert);
    const ok = both(["check", file, ...extra], 0);
    assert.deepEqual([ok.body.ok, ok.body.kind], [true, kind]);
    assert.match(ok.text, /PASS/);
  }
  const forged = {
    reach: { ...reach, witness: ["plan", "deploy"] },
    "fsm-equivalence": { ...fsm, witness: { word: [1, 1, 1] } },
    "fsm-learned": {
      ...learned,
      witness: { ...learned.witness, queries: learned.witness.queries.slice(0, -1) },
    },
    clarify: { ...clarify, answer: "YES" },
    mystery: { ...fsm, kind: "mystery" },
  };
  for (const [kind, cert] of Object.entries(forged)) {
    const file = save(dir, `forged-${kind}.json`, cert);
    const extra = kind === "reach" ? ["--graph", graph] : [];
    const r = both(["check", file, ...extra], 1);
    assert.equal(r.body.ok, false, kind);
    assert.equal(typeof r.body.reason, "string");
    assert.match(r.text, /FAIL/);
    if (kind === "mystery") assert.match(r.body.reason, /no checker is registered/);
  }
  // A reach certificate needs its graph; without one the check fails and says how to give it.
  const noGraph = certify(["check", join(dir, "reach.json")]);
  assert.equal(noGraph.code, 1);
  assert.match(noGraph.stdout, /--graph <file\.json> or --imports/);
  // A JSON value that is not a certificate is a failed check, with the reason.
  const notCert = both(["check", save(dir, "not-cert.json", { kind: "reach" })], 1);
  assert.match(notCert.body.reason, /malformed certificate/);
});

test("clarify: ANSWER when every meaning agrees, ASK with the question, DEFER on bad evidence", () => {
  const yes = both(["clarify", "--statuses", "success,failure"], 0);
  assert.deepEqual([yes.body.verdict, yes.body.answer], ["ANSWER", "YES"]);
  assert.match(yes.text, /ANSWER {2}YES/);
  const no = both(["clarify", "--statuses", "success,neutral"], 0);
  assert.deepEqual([no.body.verdict, no.body.answer], ["ANSWER", "NO"]);
  const ask = both(["clarify", "--statuses", "success,skipped"], 2);
  assert.equal(ask.body.verdict, "ASK");
  assert.equal(ask.body.question.text, "Should skipped jobs count as needing attention?");
  assert.equal(ask.body.certificate.answer, "ASK");
  assert.match(ask.text, /ASK {2}Should skipped jobs count as needing attention\?/);
  const defer = both(["clarify", "--statuses", "success,exploded"], 2);
  assert.equal(defer.body.verdict, "DEFER");
  assert.match(defer.body.reason, /Unknown job status "exploded"/);
  assert.equal(defer.body.certificate, undefined);
  assert.match(defer.text, /DEFER/);
  assert.equal(both(["clarify", "--statuses", ""], 2).body.verdict, "DEFER");
});

test("exit 1: usage errors and refused input, with nothing on stdout", () => {
  const dir = scratch();
  const notJson = save(dir, "broken.json", "{ not json");
  const huge = save(dir, "huge.json", `[${" ".repeat(9 * 1024 * 1024)}]`);
  const machine = fx("left.json");
  const cases = [
    [[], /usage/],
    [["nonsense"], /usage/],
    [["reach", "--graph", fx("workflow.json"), "--from", "plan"], /--from and --to/],
    [["reach", "--from", "a", "--to", "b"], /--graph <file\.json>, or --imports/],
    [
      ["reach", "--graph", fx("workflow.json"), "--imports", "--from", "a", "--to", "b"],
      /not both/,
    ],
    [["reach", "--graph", fx("workflow.json"), "--from", "plan", "--to", "nowhere"], /nowhere/],
    [["reach", "--graph", notJson, "--from", "a", "--to", "b"], /broken\.json is not valid JSON/],
    [["reach", "--graph", join(dir, "absent.json"), "--from", "a", "--to", "b"], /absent\.json/],
    [["reach", "--graph", huge, "--from", "a", "--to", "b"], /huge\.json is .* over the cap/],
    [["reach", "--graph", dir, "--from", "a", "--to", "b"], /not a regular file/],
    [["fsm", "--a", machine], /--a and --b/],
    [["fsm", "--a", machine, "--b", fx("workflow.json")], /workflow\.json/],
    [["fsm", "--a", machine, "--b", machine, "--from", "x"], /--from applies to reach/],
    [["learn", "--target", machine], /--target and --bound/],
    [["learn", "--target", machine, "--bound", "0"], /--bound must be a whole number from 1/],
    [["learn", "--target", fx("workflow.json"), "--bound", "3"], /workflow\.json/],
    [["check"], /usage/],
    [["check", notJson], /broken\.json is not valid JSON/],
    [["clarify"], /--statuses/],
    [["clarify", "--statuses", "success", "--jsno"], /unknown flag --jsno/],
  ];
  for (const [args, reason] of cases) {
    const r = certify(/** @type {string[]} */ (args));
    assert.equal(r.code, 1, `${args.join(" ")} exits 1\n${r.stderr}`);
    assert.equal(r.stdout, "", `${args.join(" ")} prints nothing on stdout`);
    assert.match(r.stderr, /** @type {RegExp} */ (reason), `${args.join(" ")}: ${r.stderr}`);
  }
});

test("learn --probing over the learner's caps is a clear refusal (exit 1), never a stack trace", () => {
  const cases = [
    ["5", /over MAX_CANDIDATES \(1048576\)/],
    ["9", /131071 probes .* over MAX_PROBES \(65536\)/],
  ];
  for (const [bound, reason] of cases) {
    const r = certify(["learn", "--target", fx("right.json"), "--bound", bound, "--probing"]);
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, reason);
    assert.match(r.stderr, /drop --probing to use the observation-table learner/);
    assert.doesNotMatch(r.stderr, /\n\s+at /, "no stack trace");
  }
});

test("learn: a target alphabet over the caps is a clear refusal (exit 1), never a stack trace", () => {
  // fsm.js refuses above MAX_ALPHABET (65,536 symbols); the CLI's own cap (64) refuses first.
  const dir = scratch();
  const wide = (k) => save(dir, `table-${k}.json`, { alphabetSize: k, queries: [[[], 0]] });
  const machine = save(dir, "wide-machine.json", {
    start: 0,
    outputs: [0],
    transitions: [Array.from({ length: 65 }, () => 0)],
  });
  const cases = [
    [wide(65_537), /"alphabetSize" must be a whole number from 0 to 64/],
    [wide(65), /"alphabetSize" must be a whole number from 0 to 64/],
    [machine, /reads 65 symbols, over the cap of 64/],
  ];
  for (const [target, reason] of cases) {
    const r = certify(["learn", "--target", target, "--bound", "1"]);
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, reason);
    assert.doesNotMatch(r.stderr, /\n\s+at /, "no stack trace");
  }
});

test(
  "input files are opened once: a symlink, a FIFO and /dev/zero are refused (exit 1)",
  posixOnly,
  () => {
    const dir = scratch();
    const reach = (graph) =>
      certify(["reach", "--graph", graph, "--from", "plan", "--to", "deploy"]);
    const link = join(dir, "link.json");
    symlinkSync(fx("workflow.json"), link);
    const linked = reach(link);
    assert.equal(linked.code, 1, linked.stderr);
    assert.equal(linked.stdout, "");
    assert.match(linked.stderr, /link\.json: it is a symbolic link; name the file itself/);
    const fifo = join(dir, "pipe.json");
    if (spawnSync("mkfifo", [fifo]).status === 0) {
      const piped = reach(fifo);
      assert.equal(
        piped.code,
        1,
        `a FIFO is refused without waiting for a writer\n${piped.stderr}`,
      );
      assert.match(piped.stderr, /pipe\.json is not a regular file/);
    }
    if (existsSync("/dev/zero")) {
      const zero = reach("/dev/zero");
      assert.equal(zero.code, 1);
      assert.match(zero.stderr, /\/dev\/zero is not a regular file/);
    }
  },
);

test("a path with control characters is echoed without them", () => {
  const bad = join(scratch(), "bad\u001b[31m\u0007.json");
  const r = certify(["reach", "--graph", bad, "--from", "a", "--to", "b"]);
  assert.equal(r.code, 1);
  const controls = [...r.stderr].filter((ch) => {
    const c = /** @type {number} */ (ch.codePointAt(0));
    return (c < 32 && c !== 10) || (c >= 127 && c <= 159);
  });
  assert.deepEqual(controls, [], "no control characters reach the terminal");
  assert.match(r.stderr, /bad\[31m\.json: no such file/);
});

test("help lists every subcommand and every exit status", () => {
  const r = spawnSync(process.execPath, [CLI, "certify", "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  for (const sub of ["reach", "fsm", "learn", "check", "clarify"])
    assert.match(r.stdout, new RegExp(sub));
  for (const code of ["0  ", "1  ", "2  "]) assert.ok(r.stdout.includes(code), `exit ${code}`);
  // The fixtures are plain JSON a user can copy.
  assert.equal(JSON.parse(readFileSync(fx("right-table.json"), "utf8")).queries.length, 31);
});

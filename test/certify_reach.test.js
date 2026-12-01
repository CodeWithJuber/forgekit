// u61-reach: reachability decided with a certificate for BOTH answers.
// Reproduces the kit's census (Research.md, "A guarantee that always produces a definite answer").
// Labels: [ESTABLISHED] = reproduced here by census; tests are EXECUTED.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkReachCertificate,
  decideReach,
  fromEdges,
  fromImportGraph,
  reachCertificate,
  validateGraph,
  verifyReach,
} from "../src/certify/reach.js";
import { directedImportGraph } from "../src/scope.js";

/** The kit's 512 graphs: bit (i*3+j) of mask is the edge i -> j, loops allowed. */
function census3() {
  const graphs = [];
  for (let mask = 0; mask < 512; mask++) {
    const adj = [0, 1, 2].map((i) => new Set([0, 1, 2].filter((j) => mask & (1 << (i * 3 + j)))));
    graphs.push(adj);
  }
  return graphs;
}

/** Independent oracle: Floyd-Warshall transitive closure (reflexive: zero-length path). */
function closureOf(adj) {
  const n = adj.length;
  const c = adj.map((row, i) => Array.from({ length: n }, (_, j) => i === j || row.has(j)));
  for (let k = 0; k < n; k++)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) c[i][j] = c[i][j] || (c[i][k] && c[k][j]);
  return c;
}

const cert = (s, t, answer, witness) => reachCertificate(s, t, answer, witness);

test("validateGraph: throws on endpoints or edges outside the graph", () => {
  assert.doesNotThrow(() => validateGraph([new Set([1]), new Set()], 0, 1));
  assert.throws(() => validateGraph([new Set([1]), new Set()], 0, 2), /endpoint/i);
  assert.throws(() => validateGraph([new Set([1]), new Set()], -1, 1), /endpoint/i);
  assert.throws(() => validateGraph([new Set([5]), new Set()], 0, 1), /edge/i);
  assert.throws(() => validateGraph({ nodes: ["a"], edges: [["a", "b"]] }, "a", "a"), /edge/i);
  assert.throws(() => validateGraph(new Map([["a", new Set(["b"])]]), "a", "a"), /edge/i);
  assert.throws(() => validateGraph(null, 0, 0));
  assert.throws(() => validateGraph([new Set([1.5])], 0, 0));
  assert.throws(() => validateGraph([new Set([0])], "0", "0"), /endpoint/i);
});

test("accepts {nodes,edges}, Map-of-Set, and integer adjacency arrays alike", () => {
  const forms = [
    {
      nodes: ["a", "b", "c"],
      edges: [
        ["a", "b"],
        ["b", "c"],
      ],
    },
    {
      nodes: ["a", "b", "c"],
      edges: new Map([
        ["a", new Set(["b"])],
        ["b", new Set(["c"])],
      ]),
    },
    new Map([
      ["a", new Set(["b"])],
      ["b", new Set(["c"])],
      ["c", new Set()],
    ]),
    fromEdges([
      ["a", "b"],
      ["b", "c"],
    ]),
  ];
  for (const g of forms) {
    const { certificate, fallbackChecks } = decideReach(g, "a", "c");
    assert.equal(certificate.answer, "YES");
    assert.deepEqual(certificate.witness, ["a", "b", "c"]);
    assert.equal(fallbackChecks, 1);
    assert.equal(decideReach(g, "c", "a").certificate.answer, "NO");
  }
  const arr = [[1], new Set([2]), []];
  assert.deepEqual(decideReach(arr, 0, 2).certificate.witness, [0, 1, 2]);
});

test("certificate envelope has the brief's shape", () => {
  const { certificate } = decideReach(fromEdges([["a", "b"]]), "a", "b");
  assert.deepEqual(Object.keys(certificate).sort(), [
    "answer",
    "assumptions",
    "checker",
    "kind",
    "question",
    "version",
    "witness",
  ]);
  assert.equal(certificate.kind, "reach");
  assert.equal(certificate.version, 1);
  assert.deepEqual(certificate.question, { s: "a", t: "b" });
  assert.ok(Array.isArray(certificate.assumptions));
  assert.equal(typeof certificate.checker.name, "string");
  assert.equal(typeof certificate.checker.version, "number");
});

test("census: 512 graphs x 9 pairs = 4,608 decisions agree with the oracle (3,456 YES / 1,152 NO)", () => {
  const count = { YES: 0, NO: 0 };
  let decisions = 0;
  let maxFallback = 0;
  let hintsAccepted = 0;
  for (const adj of census3()) {
    const closure = closureOf(adj);
    for (let s = 0; s < 3; s++)
      for (let t = 0; t < 3; t++) {
        const { certificate, fallbackChecks } = decideReach(adj, s, t, {
          hint: cert(s, t, "YES", [3]), // invalid for every graph
        });
        assert.equal(fallbackChecks, 1);
        assert.equal(verifyReach(adj, s, t, certificate), true);
        assert.equal(certificate.answer === "YES", closure[s][t]);
        assert.equal(checkReachCertificate(adj, JSON.parse(JSON.stringify(certificate))), true);
        // A correct supplied certificate saves the fallback.
        const again = decideReach(adj, s, t, { hint: certificate });
        assert.equal(again.fallbackChecks, 0);
        assert.deepEqual(again.certificate, certificate);
        maxFallback = Math.max(maxFallback, again.fallbackChecks);
        hintsAccepted += 1;
        count[certificate.answer] += 1;
        decisions += 1;
      }
  }
  assert.equal(decisions, 4608);
  assert.equal(count.YES, 3456);
  assert.equal(count.NO, 1152);
  assert.equal(hintsAccepted, 4608);
  assert.equal(maxFallback, 0);
});

test("census: every deliberately malformed hint is rejected, and the answer stays correct", () => {
  const applied = {};
  const bump = (k) => {
    applied[k] = (applied[k] ?? 0) + 1;
  };
  for (const adj of census3()) {
    const closure = closureOf(adj);
    for (let s = 0; s < 3; s++)
      for (let t = 0; t < 3; t++) {
        const good = decideReach(adj, s, t).certificate;
        const bad = [];
        bad.push(["wrong endpoint", cert(s, t, "YES", [(s + 1) % 3, t])]);
        if (!adj[s].has(t) || s === t) {
          if (s === t ? !adj[s].has(s) : true)
            bad.push(["non-edge step", cert(s, t, "YES", [s, t].concat(s === t ? [] : []))]);
        }
        bad.push(["cut contains t", cert(s, t, "NO", [s, t])]);
        if ([...adj[s]].some((v) => v !== s)) bad.push(["cut not closed", cert(s, t, "NO", [s])]);
        bad.push(["wrong kind", { ...good, kind: "fsm" }]);
        bad.push(["wrong answer label", { ...good, answer: "MAYBE" }]);
        bad.push(["flipped answer", { ...good, answer: good.answer === "YES" ? "NO" : "YES" }]);
        bad.push(["witness is a string", { ...good, witness: "012" }]);
        bad.push(["witness is null", { ...good, witness: null }]);
        bad.push(["witness has non-node", { ...good, witness: [...good.witness, 99] }]);
        bad.push(["empty path", cert(s, t, "YES", [])]);
        bad.push(["proposal is null", null]);
        bad.push(["proposal is a string", "YES"]);
        bad.push(["proposal is an array", ["YES", [s, t]]]);
        bad.push(["proposal is a number", 7]);
        bad.push(["question for other endpoints", { ...good, question: { s: (s + 1) % 3, t } }]);
        for (const [name, hint] of bad) {
          bump(name);
          assert.equal(verifyReach(adj, s, t, hint), false, name);
          const r = decideReach(adj, s, t, { hint });
          assert.equal(r.fallbackChecks, 1, name);
          assert.equal(r.certificate.answer === "YES", closure[s][t], name);
        }
      }
  }
  // Every variant was exercised on a non-trivial number of cases.
  for (const k of [
    "wrong endpoint",
    "non-edge step",
    "cut contains t",
    "cut not closed",
    "wrong kind",
    "witness is a string",
  ])
    assert.ok(applied[k] > 100, `${k} applied ${applied[k]}`);
});

test("verifyReach: YES needs a non-empty path from s to t over real edges", () => {
  const g = fromEdges([
    ["a", "b"],
    ["b", "c"],
  ]);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "YES", ["a", "b", "c"])), true);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "YES", ["a", "c"])), false);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "YES", ["b", "c"])), false);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "YES", ["a", "b"])), false);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "YES", [])), false);
  assert.equal(verifyReach(g, "a", "a", cert("a", "a", "YES", ["a"])), true);
});

test("verifyReach: NO needs s in, t out, closed under every outgoing edge", () => {
  const g = fromEdges([
    ["a", "b"],
    ["c", "a"],
  ]);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "NO", ["a", "b"])), true);
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "NO", ["a"])), false); // a->b leaves
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "NO", ["b"])), false); // no s
  assert.equal(verifyReach(g, "a", "c", cert("a", "c", "NO", ["a", "b", "c"])), false); // has t
  // A NO certificate cannot be used where t is actually reachable.
  assert.equal(verifyReach(g, "c", "b", cert("c", "b", "NO", ["c", "a"])), false);
});

test("verifyReach never throws on garbage proposals and fails closed", () => {
  const g = [new Set([1]), new Set()];
  const weird = [
    undefined,
    {},
    { kind: "reach" },
    { kind: "reach", version: 1, answer: "YES" },
    { kind: "reach", version: 1, answer: "YES", witness: { length: 2, 0: 0, 1: 1 } },
    { kind: "reach", version: 1, answer: "YES", witness: [0, 1], question: null },
    { kind: "reach", version: 2, answer: "YES", witness: [0, 1] },
    Object.create(null),
    new Proxy(
      {},
      {
        get() {
          throw new Error("hostile");
        },
      },
    ),
  ];
  for (const p of weird) assert.doesNotThrow(() => verifyReach(g, 0, 1, p));
  for (const p of weird) assert.equal(verifyReach(g, 0, 1, p), false);
});

test("checkReachCertificate re-checks a JSON round-trip and rejects tampering", () => {
  const g = fromEdges([
    ["a", "b"],
    ["b", "c"],
    ["d", "a"],
  ]);
  const yes = JSON.parse(JSON.stringify(decideReach(g, "a", "c").certificate));
  const no = JSON.parse(JSON.stringify(decideReach(g, "a", "d").certificate));
  assert.equal(checkReachCertificate(g, yes), true);
  assert.equal(checkReachCertificate(g, no), true);
  assert.equal(checkReachCertificate(g, { ...yes, witness: ["a", "c"] }), false);
  assert.equal(checkReachCertificate(g, { ...no, witness: [...no.witness, "d"] }), false);
  assert.equal(checkReachCertificate(g, { ...yes, question: { s: "zzz", t: "c" } }), false);
  assert.equal(checkReachCertificate(g, null), false);
  assert.equal(checkReachCertificate(g, { ...yes, kind: "fsm" }), false);
  assert.equal(checkReachCertificate(g, { ...yes, question: undefined }), false);
});

test("decideReach returns a shortest path, and a valid hint (even a longer one) is accepted as given", () => {
  const g = fromEdges([
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
    ["a", "d"],
  ]);
  assert.deepEqual(decideReach(g, "a", "d").certificate.witness, ["a", "d"]);
  const longer = cert("a", "d", "YES", ["a", "b", "c", "d"]);
  const r = decideReach(g, "a", "d", { hint: longer });
  assert.equal(r.fallbackChecks, 0);
  assert.deepEqual(r.certificate.witness, ["a", "b", "c", "d"]);
});

test("zero-length paths, self-loops and disconnected components", () => {
  const g = fromEdges(
    [
      ["a", "a"],
      ["x", "y"],
    ],
    ["lonely"],
  );
  assert.deepEqual(decideReach(g, "a", "a").certificate.witness, ["a"]);
  assert.deepEqual(decideReach(g, "lonely", "lonely").certificate.witness, ["lonely"]);
  const n = decideReach(g, "a", "y").certificate;
  assert.equal(n.answer, "NO");
  assert.deepEqual(n.witness, ["a"]);
  const m = decideReach(g, "x", "lonely").certificate;
  assert.equal(m.answer, "NO");
  assert.deepEqual([...m.witness].sort(), ["x", "y"]);
  // A self-loop alone is not a way to reach a different vertex.
  assert.equal(decideReach(g, "a", "x").certificate.answer, "NO");
});

test("scale: 10,000-vertex path, then a closed cut of 9,999 after changing one edge (no recursion)", () => {
  const size = 10_000;
  const chain = Array.from({ length: size }, (_, i) => new Set(i < size - 1 ? [i + 1] : []));
  const { certificate: path } = decideReach(chain, 0, size - 1);
  assert.equal(path.answer, "YES");
  assert.equal(path.witness.length, size);
  assert.deepEqual(
    path.witness,
    Array.from({ length: size }, (_, i) => i),
  );
  assert.equal(verifyReach(chain, 0, size - 1, path), true);
  chain[size - 2] = new Set([0]);
  const { certificate: cut } = decideReach(chain, 0, size - 1);
  assert.equal(cut.answer, "NO");
  assert.equal(cut.witness.length, size - 1);
  assert.equal(verifyReach(chain, 0, size - 1, cut), true);
  // A hint that is the old path no longer verifies.
  assert.equal(verifyReach(chain, 0, size - 1, path), false);
});

test("fromEdges: first-seen node order, isolated nodes, malformed pairs throw", () => {
  const g = fromEdges(
    [
      ["b", "a"],
      ["a", "c"],
    ],
    ["z"],
  );
  assert.deepEqual(g.nodes, ["b", "a", "c", "z"]);
  assert.deepEqual([...g.edges.get("b")], ["a"]);
  assert.equal(g.edges.get("z").size, 0);
  assert.throws(() => fromEdges([["a"]]));
  assert.throws(() => fromEdges("ab"));
  assert.throws(() => fromEdges([["a", 1.5]]));
});

test("fromImportGraph adapts directedImportGraph (importer -> imported) without editing scope.js", () => {
  const root = mkdtempSync(join(tmpdir(), "reach-imp-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.js"), 'import { b } from "./b.js";\n');
  writeFileSync(join(root, "src", "b.js"), 'import { c } from "./c.js";\n');
  writeFileSync(join(root, "src", "c.js"), "export const c = 1;\n");
  writeFileSync(join(root, "src", "d.js"), "export const d = 1;\n");
  const g = fromImportGraph(directedImportGraph(root));
  assert.deepEqual(decideReach(g, "src/a.js", "src/c.js").certificate.witness, [
    "src/a.js",
    "src/b.js",
    "src/c.js",
  ]);
  const n = decideReach(g, "src/c.js", "src/a.js").certificate;
  assert.equal(n.answer, "NO");
  assert.equal(checkReachCertificate(g, n), true);
  assert.equal(decideReach(g, "src/a.js", "src/d.js").certificate.answer, "NO");
  // The adapter copies: mutating the adapted graph leaves the source untouched.
  const src = directedImportGraph(root);
  const adapted = fromImportGraph(src);
  adapted.edges.get("src/a.js").clear();
  assert.ok(src.edges.get("src/a.js").size > 0);
  assert.throws(
    () => fromImportGraph({ nodes: ["a"], edges: new Map([["a", new Set(["b"])]]) }),
    /edge/i,
  );
  assert.throws(() => fromImportGraph(null));
});

test("decideReach checks and returns a snapshot of the hint, never the proposer's object", () => {
  // Regression: the hint was checked through its getters and returned uncopied. A witness
  // getter that gave [0, 1] once and [1, 0] after saved the fallback (fallbackChecks 0), and the
  // returned certificate then read as an invalid path.
  const g = fromEdges([[0, 1]]);
  let reads = 0;
  const shifty = {
    ...reachCertificate(0, 1, "YES", [0, 1]),
    get witness() {
      reads++;
      return reads === 1 ? [0, 1] : [1, 0];
    },
  };
  const r = decideReach(g, 0, 1, { hint: shifty });
  assert.equal(r.fallbackChecks, 1, "a hint with a getter is refused, so BFS decides");
  assert.equal(reads, 0, "the getter never ran");
  assert.deepEqual(r.certificate.witness, [0, 1]);
  assert.equal(checkReachCertificate(g, r.certificate), true);
  assert.equal(verifyReach(g, 0, 1, shifty), false);
  assert.equal(reads, 0);
  // A plain valid hint is accepted, but what comes back is a fresh copy: later changes to the
  // proposer's object cannot reach it.
  const plain = reachCertificate(0, 1, "YES", [0, 1]);
  const kept = decideReach(g, 0, 1, { hint: plain });
  assert.equal(kept.fallbackChecks, 0);
  assert.notEqual(kept.certificate, plain);
  assert.notEqual(kept.certificate.witness, plain.witness);
  plain.witness.reverse();
  plain.answer = "NO";
  plain.question.s = 1;
  assert.deepEqual(kept.certificate, reachCertificate(0, 1, "YES", [0, 1]));
  assert.equal(checkReachCertificate(g, kept.certificate), true);
  // Non-plain hints are refused as core's JSON check refuses them: proxies, class instances,
  // functions inside, non-string assumptions.
  const nonPlain = [
    new Proxy(reachCertificate(0, 1, "YES", [0, 1]), {}),
    Object.assign(Object.create({ inherited: true }), reachCertificate(0, 1, "YES", [0, 1])),
    { ...reachCertificate(0, 1, "YES", [0, 1]), extra: () => 1 },
    { ...reachCertificate(0, 1, "YES", [0, 1]), assumptions: [1] },
  ];
  for (const hint of nonPlain) {
    assert.equal(decideReach(g, 0, 1, { hint }).fallbackChecks, 1);
    assert.equal(verifyReach(g, 0, 1, hint), false);
  }
});

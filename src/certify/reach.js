// Reachability on finite directed graphs, decided WITH a certificate for both answers.
//
// The proposer (a model, a human, a hint) may suggest a certificate; the checker
// (verifyReach) decides whether it holds, and BFS is the complete fallback, so the
// answer is correct whoever proposed it.
//   YES: a non-empty path starting at s and ending at t over real edges.
//   NO : a vertex set containing s, excluding t, closed under every outgoing edge.
// Soundness [ESTABLISHED by Research.md proof + the census in test/certify_reach.test.js]:
// by induction on path length every vertex reachable from s lies in a closed set that
// contains s, so a t outside it is unreachable. Coverage: the BFS tree path, or the
// visited set on exhaustion, always exists. Everything below is O(V+E) and iterative.
//
// A proposal is checked as a snapshot: core's snapshotJson copies it without running any
// getter or proxy trap (and refuses anything that is not plain JSON data), the copy is
// verified, and decideReach returns a fresh certificate built from that copy. So nothing the
// proposer still holds can change a certificate after it was checked.
import { snapshotJson } from "./core.js";

/** @typedef {string | number} Node  A string, or an integer (integer-indexed adjacency). */
/** @typedef {{ nodes: Set<Node>, out: Map<Node, Set<Node>> }} Normalized */
/** @typedef {{ kind: "reach", version: 1, question: { s: Node, t: Node }, answer: "YES" | "NO",
 *   witness: Node[], assumptions: string[], checker: { name: string, version: number } }} ReachCertificate */

export const REACH_KIND = "reach";
export const REACH_VERSION = 1;
export const REACH_CHECKER = Object.freeze({ name: "reach.verifyReach", version: 1 });

/** @param {unknown} v @returns {v is Node} */
const isNode = (v) => typeof v === "string" || Number.isSafeInteger(v);

/** Rows of an adjacency structure: a Set or an array of nodes. */
function rowOf(row, label) {
  if (row instanceof Set) return [...row];
  if (Array.isArray(row)) return row;
  throw new TypeError(`Supply an adjacency set or array for ${label}`);
}

/**
 * Canonical form of every accepted graph shape. Throws on a malformed graph or an
 * edge that points outside it. Missing adjacency rows mean "no outgoing edges".
 * @param {unknown} graph
 * @returns {Normalized}
 */
function normalize(graph) {
  /** @type {Set<Node>} */
  const nodes = new Set();
  /** @type {Map<Node, Set<Node>>} */
  const out = new Map();
  /** @type {Array<[Node, unknown[]]>} */
  const rows = [];
  if (Array.isArray(graph)) {
    graph.forEach((row, i) => {
      nodes.add(i);
      rows.push([i, rowOf(row, `vertex ${i}`)]);
    });
  } else if (graph instanceof Map) {
    for (const [k, row] of graph) {
      if (!isNode(k)) throw new TypeError("Nodes must be strings or integers");
      nodes.add(k);
      rows.push([k, rowOf(row, `node ${String(k)}`)]);
    }
  } else if (graph && typeof graph === "object" && "nodes" in graph && "edges" in graph) {
    const g = /** @type {{ nodes: unknown, edges: unknown }} */ (graph);
    if (!g.nodes || typeof g.nodes[Symbol.iterator] !== "function")
      throw new TypeError("nodes must be iterable");
    for (const n of /** @type {Iterable<unknown>} */ (g.nodes)) {
      if (!isNode(n)) throw new TypeError("Nodes must be strings or integers");
      nodes.add(n);
    }
    if (g.edges instanceof Map) {
      for (const [k, row] of g.edges) {
        if (!nodes.has(k)) throw new RangeError("An edge starts outside the graph");
        rows.push([k, rowOf(row, `node ${String(k)}`)]);
      }
    } else if (Array.isArray(g.edges)) {
      const byFrom = new Map();
      for (const pair of g.edges) {
        if (!Array.isArray(pair) || pair.length !== 2)
          throw new TypeError("An edge must be a [from, to] pair");
        if (!nodes.has(pair[0])) throw new RangeError("An edge starts outside the graph");
        if (!byFrom.has(pair[0])) byFrom.set(pair[0], []);
        byFrom.get(pair[0]).push(pair[1]);
      }
      for (const [k, row] of byFrom) rows.push([k, row]);
    } else {
      throw new TypeError("edges must be a Map of adjacency sets or an array of pairs");
    }
  } else {
    throw new TypeError(
      "Graph must be {nodes, edges}, a Map of adjacency sets, or an adjacency array",
    );
  }
  for (const n of nodes) out.set(n, new Set());
  for (const [from, row] of rows) {
    const set = /** @type {Set<Node>} */ (out.get(from));
    for (const to of row) {
      if (!isNode(to) || !nodes.has(to)) throw new RangeError("An edge points outside the graph");
      set.add(to);
    }
  }
  return { nodes, out };
}

/**
 * Throws unless the graph is well formed and both endpoints are vertices of it.
 * @param {unknown} graph
 * @param {Node} s
 * @param {Node} t
 * @returns {Normalized}
 */
export function validateGraph(graph, s, t) {
  const g = normalize(graph);
  if (!g.nodes.has(s) || !g.nodes.has(t)) throw new RangeError("Endpoints must be graph vertices");
  return g;
}

/**
 * A private deep copy of a proposal, or null when it is not plain JSON data (a getter, a
 * proxy, a class instance, a function inside): such a proposal is refused, not read.
 * @param {unknown} proposal
 * @returns {Record<string, any> | null}
 */
function snapshot(proposal) {
  try {
    const copy = snapshotJson(proposal);
    return copy !== null && typeof copy === "object" && !Array.isArray(copy) ? copy : null;
  } catch {
    return null;
  }
}

/**
 * Checks a SNAPSHOT (plain data the proposer cannot reach); call it only on snapshot output
 * or on a certificate built here.
 * @param {Normalized} g @param {Node} s @param {Node} t @param {unknown} proposal
 */
function holds(g, s, t, proposal) {
  try {
    const p = /** @type {Record<string, any>} */ (proposal);
    if (!p || typeof p !== "object" || Array.isArray(p)) return false;
    if (p.kind !== REACH_KIND || p.version !== REACH_VERSION) return false;
    const a = p.assumptions;
    if (a !== undefined && (!Array.isArray(a) || a.some((x) => typeof x !== "string" || !x.trim())))
      return false;
    if (p.question !== undefined) {
      const q = p.question;
      if (!q || typeof q !== "object" || q.s !== s || q.t !== t) return false;
    }
    const w = p.witness;
    if (!Array.isArray(w)) return false;
    for (const v of w) if (!g.nodes.has(v)) return false;
    if (p.answer === "YES") {
      if (w.length === 0 || w[0] !== s || w[w.length - 1] !== t) return false;
      for (let i = 0; i + 1 < w.length; i++) if (!g.out.get(w[i])?.has(w[i + 1])) return false;
      return true;
    }
    if (p.answer === "NO") {
      const cut = new Set(w);
      if (!cut.has(s) || cut.has(t)) return false;
      for (const a of cut)
        for (const b of /** @type {Set<Node>} */ (g.out.get(a))) if (!cut.has(b)) return false;
      return true;
    }
    return false;
  } catch {
    // A hostile or malformed proposal never throws out of the checker: it fails closed.
    return false;
  }
}

/**
 * The INDEPENDENT checker: boolean, never throws on a bad proposal, fails closed.
 * Throws only if the graph or endpoints themselves are invalid (not a proposal fault).
 * @param {unknown} graph @param {Node} s @param {Node} t @param {unknown} proposal
 */
export function verifyReach(graph, s, t, proposal) {
  const g = validateGraph(graph, s, t);
  const copy = snapshot(proposal);
  return copy !== null && holds(g, s, t, copy);
}

/**
 * Re-check a stored certificate against a graph, taking s and t from its question.
 * Fails closed: a certificate without a usable question, or one that is not plain JSON data,
 * is rejected. The question and the witness are read from one snapshot.
 * @param {unknown} graph @param {unknown} cert
 */
export function checkReachCertificate(graph, cert) {
  try {
    const copy = snapshot(cert);
    const q = copy?.question;
    if (!q || typeof q !== "object" || !isNode(q.s) || !isNode(q.t)) return false;
    return holds(validateGraph(graph, q.s, q.t), q.s, q.t, copy);
  } catch {
    return false;
  }
}

/**
 * Build a certificate envelope. It is a claim, not a proof: verifyReach decides.
 * @param {Node} s @param {Node} t @param {"YES" | "NO"} answer @param {Node[]} witness
 * @param {string[]} [assumptions]
 * @returns {ReachCertificate}
 */
export function reachCertificate(s, t, answer, witness, assumptions = []) {
  return {
    kind: REACH_KIND,
    version: REACH_VERSION,
    question: { s, t },
    answer,
    witness,
    assumptions,
    checker: { ...REACH_CHECKER },
  };
}

/**
 * Decide reachability. A valid hint is accepted and costs no fallback; otherwise BFS
 * builds a shortest path or the closed visited set, and the result is checked before
 * it is returned (an invalid self-built certificate is an internal error). The hint is
 * snapshotted first and the snapshot is what gets checked; the certificate returned is a
 * fresh one built from it, never the proposer's object.
 * @param {unknown} graph @param {Node} s @param {Node} t
 * @param {{ hint?: unknown }} [options]
 * @returns {{ certificate: ReachCertificate, fallbackChecks: 0 | 1 }}
 */
export function decideReach(graph, s, t, { hint } = {}) {
  const g = validateGraph(graph, s, t);
  const copy = hint == null ? null : snapshot(hint);
  if (copy !== null && holds(g, s, t, copy)) {
    const certificate = reachCertificate(s, t, copy.answer, copy.witness, copy.assumptions ?? []);
    return { certificate, fallbackChecks: 0 };
  }
  /** @type {Map<Node, Node | null>} */
  const parent = new Map([[s, null]]);
  const queue = [s];
  for (let head = 0; head < queue.length && !parent.has(t); head++) {
    const here = queue[head];
    for (const next of /** @type {Set<Node>} */ (g.out.get(here))) {
      if (!parent.has(next)) {
        parent.set(next, here);
        queue.push(next);
      }
    }
  }
  let certificate;
  if (parent.has(t)) {
    /** @type {Node[]} */
    const path = [];
    /** @type {Node | null | undefined} */
    let at = t;
    while (at !== null && at !== undefined) {
      path.push(at);
      at = parent.get(at);
    }
    certificate = reachCertificate(s, t, "YES", path.reverse());
  } else {
    certificate = reachCertificate(s, t, "NO", [...parent.keys()]);
  }
  if (!holds(g, s, t, certificate))
    throw new Error("internal error: BFS constructed an invalid certificate");
  return { certificate, fallbackChecks: 1 };
}

/**
 * Adapter: [from, to] pairs to a {nodes, edges} graph, nodes in first-seen order.
 * @param {Array<[Node, Node]>} pairs @param {Node[]} [extraNodes] isolated vertices
 */
export function fromEdges(pairs, extraNodes = []) {
  if (!Array.isArray(pairs)) throw new TypeError("pairs must be an array of [from, to]");
  /** @type {Map<Node, Set<Node>>} */
  const edges = new Map();
  const add = (n) => {
    if (!isNode(n)) throw new TypeError("Nodes must be strings or integers");
    if (!edges.has(n)) edges.set(n, new Set());
  };
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2)
      throw new TypeError("An edge must be a [from, to] pair");
    add(pair[0]);
    add(pair[1]);
    /** @type {Set<Node>} */ (edges.get(pair[0])).add(pair[1]);
  }
  for (const n of extraNodes) add(n);
  return { nodes: [...edges.keys()], edges };
}

/**
 * Adapter for directedImportGraph() in src/scope.js ({nodes: files[], edges: Map<file, Set<file>>},
 * importer to imported). Copies, so the source graph is never aliased.
 * @param {{ nodes: Iterable<string>, edges: Map<string, Iterable<string>> }} graph
 */
export function fromImportGraph(graph) {
  if (!graph?.edges || typeof graph.edges.get !== "function")
    throw new TypeError("Expected a directedImportGraph result");
  const nodes = [...graph.nodes];
  const edges = new Map(nodes.map((n) => [n, new Set(graph.edges.get(n) ?? [])]));
  const adapted = { nodes, edges };
  normalize(adapted); // throws if an import points outside the node list
  return adapted;
}

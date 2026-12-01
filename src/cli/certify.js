// forge CLI — `forge certify`: decide a question with a certificate, then re-check that
// certificate with the kind's independent checker before printing it (src/certify/). A
// proposer may be wrong; the checker always terminates and decides, and the producers here are
// complete, so the answer is right whoever proposed it. Nothing is guessed: an undecided
// question ends in ASK or DEFER (exit 2), never in a YES or NO.
//
// Every input file is checked before use: a regular file, under a size cap, valid JSON, and an
// error that names the file. Nothing here reads the network or calls a model.
import { Buffer } from "node:buffer";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename, relative, resolve, sep } from "node:path";
import { stripControl } from "../meeting.js";
import { BRAND, paint } from "./shared.js";

/** A value from the command line or an input file, safe to print: C0/C1 controls removed. */
export const shown = (value) => stripControl(String(value));

/**
 * How an input file is opened: read-only, never through a symbolic link, and without waiting
 * for a writer on a pipe. A flag the platform lacks (Windows has neither) is left out.
 */
const OPEN_INPUT = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
/** Plain words for the open errors a user can act on. */
const OPEN_REFUSALS = {
  ENOENT: "no such file",
  EACCES: "permission denied",
  EPERM: "permission denied",
  ELOOP: "it is a symbolic link; name the file itself",
};

/** Cap for a graph, machine or table file. A 10,000-vertex path graph is about 200 KB. */
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
/** Most states a machine file may have: the product walk visits up to states(a) × states(b). */
const MAX_STATES = 1000;
/** Most symbols a machine file may read. */
const MAX_SYMBOLS = 64;
/** How many vertices a NO cut prints before it says how many more there are. */
const SHOWN = 30;

export const out = (x) => console.log(JSON.stringify(x, null, 2));
const SCOPE = "--repo <owner/name> --workflow <path> --run <id> --attempt <n> --sha <commit>";
const USAGE = {
  reach: `${BRAND.cli} certify reach (--graph <file.json> | --imports) --from <s> --to <t> [--hint <cert.json>] [--json]`,
  fsm: `${BRAND.cli} certify fsm --a <m.json> --b <m.json> [--json]`,
  learn: `${BRAND.cli} certify learn --target <m.json> --bound <n> [--probing] [--json]`,
  check: `${BRAND.cli} certify check <cert.json> [--graph <file.json> | --imports] [--public-key <file> ${SCOPE} [--now <seconds>]] [--json]`,
  clarify: `${BRAND.cli} certify clarify --statuses <list> [--json]`,
  "ci-attention": `${BRAND.cli} certify ci-attention (--snapshot <file.json> | --receipt <file.json> --public-key <file> ${SCOPE} | --collect --private-key <file> ${SCOPE} | --keygen <dir>) [--json]`,
};

/** A usage error: the problem, then the usage line of the form. */
export function usage(sub, problem) {
  const lines = sub ? [USAGE[sub]] : Object.values(USAGE);
  return new Error(
    `${BRAND.cli} certify: ${problem}\nusage: ${lines.join("\n       ")}\nRun \`${BRAND.cli} certify --help\` for every flag.`,
  );
}

/** @param {unknown} x */
const isPlainObject = (x) =>
  x !== null &&
  typeof x === "object" &&
  !Array.isArray(x) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(x));

/**
 * Reads one input file as text, for every certify form (graphs, machines, certificates, keys,
 * receipts). The file is opened once, without following a symbolic link and without waiting on
 * a pipe; the open descriptor is then checked (a regular file, at most `cap` bytes) and read,
 * so what is checked is what is read. Every message names the file. A leading byte-order mark
 * is dropped.
 * @param {string} path @param {string} what @param {number} cap
 * @returns {{text: string, mode: number}}
 */
export function readInput(path, what, cap) {
  const name = `the ${what} ${shown(path)}`;
  let fd;
  try {
    fd = openSync(path, OPEN_INPUT);
  } catch (err) {
    const code = /** @type {{code?: string}} */ (err).code;
    if (code === "EISDIR") throw new Error(`${name} is not a regular file`);
    throw new Error(
      `cannot read ${name}: ${(code && OPEN_REFUSALS[code]) || shown(/** @type {Error} */ (err).message)}`,
    );
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error(`${name} is not a regular file`);
    if (info.size > cap) throw new Error(`${name} is ${info.size} bytes, over the cap of ${cap}`);
    /** @type {Buffer[]} */
    const chunks = [];
    const chunk = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      total += n;
      if (total > cap)
        throw new Error(`${name} grew past the cap of ${cap} bytes while it was read`);
      chunks.push(Buffer.from(chunk.subarray(0, n)));
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return { text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, mode: info.mode };
  } finally {
    closeSync(fd);
  }
}

/**
 * One input file parsed as JSON (see readInput); a parse error names the file.
 * @param {string} path @param {string} what @param {number} cap
 */
export function inputJson(path, what, cap) {
  const { text } = readInput(path, what, cap);
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`the ${what} ${path} is not valid JSON: ${/** @type {Error} */ (err).message}`);
  }
}

// ------------------------------------------------------------------------------ graphs

/** @typedef {string | number} Vertex */
/** @typedef {{graph: {nodes: Vertex[], edges: Map<Vertex, Set<Vertex>>}, vertices: Set<Vertex>,
 *   assumptions: string[], imports: boolean}} LoadedGraph */

const isVertex = (v) => typeof v === "string" || Number.isSafeInteger(v);

/**
 * A graph file in any of four JSON shapes, as {nodes, edges: Map} for src/certify/reach.js.
 * @param {string} path
 * @returns {Promise<LoadedGraph>}
 */
async function loadGraph(path) {
  const { fromEdges } = await import("../certify/reach.js");
  const data = inputJson(path, "graph file", MAX_INPUT_BYTES);
  const where = `the graph file ${path}`;
  /** @type {[Vertex, Vertex][]} */
  let pairs;
  /** @type {Vertex[]} */
  let listed;
  const pairOf = (pair, i) => {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isVertex))
      throw new Error(`${where}: edge ${i} is not a [from, to] pair of strings or integers`);
    return /** @type {[Vertex, Vertex]} */ (pair);
  };
  if (Array.isArray(data)) {
    listed = data.map((_, i) => i);
    pairs = data.flatMap((row, i) => {
      if (!Array.isArray(row)) throw new Error(`${where}: row ${i} is not a list of vertices`);
      return row.map((to, j) => pairOf([i, to], `${i}.${j}`));
    });
  } else if (isPlainObject(data) && "edges" in data) {
    if (!Array.isArray(data.edges)) throw new Error(`${where}: "edges" must be a list of pairs`);
    pairs = data.edges.map(pairOf);
    listed = [];
    if ("nodes" in data) {
      if (!Array.isArray(data.nodes) || !data.nodes.every(isVertex))
        throw new Error(`${where}: "nodes" must be a list of strings or integers`);
      listed = data.nodes;
      const known = new Set(listed);
      for (const [from, to] of pairs)
        if (!known.has(from) || !known.has(to))
          throw new Error(
            `${where}: the edge ${JSON.stringify([from, to])} names a vertex missing from "nodes"`,
          );
    }
  } else if (isPlainObject(data)) {
    listed = Object.keys(data);
    pairs = Object.entries(data).flatMap(([from, row]) => {
      if (!Array.isArray(row))
        throw new Error(`${where}: "${from}" must map to a list of vertices`);
      return row.map((to, j) => pairOf([from, to], `${from}.${j}`));
    });
  } else {
    throw new Error(
      `${where} must hold {"nodes", "edges"}, {"edges"}, an adjacency object or an adjacency array`,
    );
  }
  const graph = fromEdges(pairs, listed);
  return {
    graph,
    vertices: new Set(graph.nodes),
    assumptions: ["the graph lists every vertex and every edge of the system it models"],
    imports: false,
  };
}

/** The import graph of the folder the command runs in, files as relative POSIX paths. */
async function loadImportGraph(root) {
  const { directedImportGraph } = await import("../scope.js");
  const { fromImportGraph } = await import("../certify/reach.js");
  const graph = fromImportGraph(directedImportGraph(root));
  return {
    graph,
    vertices: new Set(graph.nodes),
    assumptions: [
      `the import graph is complete: ${BRAND.brand}'s import scanner reads the source files as they are now with regular expressions, so an import it cannot see (a computed path, a loader plugin) is not an edge`,
    ],
    imports: true,
  };
}

/** --graph or --imports, never both. @returns {Promise<LoadedGraph | null>} */
async function graphFrom(values, sub, required) {
  if (values.graph !== undefined && values.imports)
    throw usage(sub, "give --graph <file.json> or --imports, not both");
  if (values.graph !== undefined) return loadGraph(values.graph);
  if (values.imports) return loadImportGraph(process.cwd());
  if (required)
    throw usage(
      sub,
      "give the graph: --graph <file.json>, or --imports for this repository's import graph",
    );
  return null;
}

/** A command-line vertex as the graph names it: an integer string matches an integer vertex. */
function vertexOf(loaded, raw, flag) {
  if (loaded.imports) {
    const path = relative(process.cwd(), resolve(process.cwd(), raw)).split(sep).join("/");
    if (loaded.vertices.has(path)) return path;
    throw new Error(`${flag}: ${path} is not a source file in the import graph`);
  }
  if (loaded.vertices.has(raw)) return raw;
  if (/^-?\d+$/.test(raw) && loaded.vertices.has(Number(raw))) return Number(raw);
  throw new Error(`${flag} ${raw} is not a vertex of the graph`);
}

/** The first `SHOWN` items joined, then how many more there are. */
function listed(items) {
  const first = items.slice(0, SHOWN).map(shown).join(", ");
  return items.length > SHOWN
    ? `${first}, … and ${items.length - SHOWN} more (--json lists all)`
    : first;
}

// ------------------------------------------------------------------------------ machines

/** A machine file, validated by fsm.js and capped. */
async function loadMachine(path) {
  const { machine } = await import("../certify/fsm.js");
  const data = inputJson(path, "machine file", MAX_INPUT_BYTES);
  let m;
  try {
    m = machine(data);
  } catch (err) {
    throw new Error(`the machine file ${path}: ${/** @type {Error} */ (err).message}`);
  }
  if (m.outputs.length > MAX_STATES)
    throw new Error(
      `the machine file ${path} has ${m.outputs.length} states, over the cap of ${MAX_STATES}`,
    );
  if (m.transitions[0].length > MAX_SYMBOLS)
    throw new Error(
      `the machine file ${path} reads ${m.transitions[0].length} symbols, over the cap of ${MAX_SYMBOLS}`,
    );
  return m;
}

/**
 * The black box for `learn`: a machine file, asked only through queries, or a recorded table of
 * answers. Each gives a membership oracle and an equivalence oracle for the observation-table
 * learner; the table's equivalence oracle can only compare against what it recorded.
 */
async function loadTarget(path) {
  const F = await import("../certify/fsm.js");
  const { showWord } = await import("../certify/index.js");
  const data = inputJson(path, "target file", MAX_INPUT_BYTES);
  if (isPlainObject(data) && "transitions" in data) {
    const m = await loadMachine(path);
    return {
      alphabetSize: m.transitions[0].length,
      table: null,
      query: (word) => F.run(m, word),
      equivalence: (h) => {
        const r = F.equivalent(m, h);
        return "word" in r ? r.word : null;
      },
    };
  }
  if (!(isPlainObject(data) && "queries" in data))
    throw new Error(
      `the target file ${path} is neither a machine {"outputs", "transitions", "start"} nor a recorded table {"alphabetSize", "queries"}`,
    );
  const k = data.alphabetSize;
  if (!Number.isSafeInteger(k) || k < 0 || k > MAX_SYMBOLS)
    throw new Error(
      `the table ${path}: "alphabetSize" must be a whole number from 0 to ${MAX_SYMBOLS}`,
    );
  if (!Array.isArray(data.queries)) throw new Error(`the table ${path}: "queries" must be a list`);
  /** @type {Map<string, string | number>} */
  const answers = new Map();
  /** @type {number[][]} */
  const recorded = [];
  data.queries.forEach((item, i) => {
    const [word, answer] = Array.isArray(item) && item.length === 2 ? item : [];
    if (!Array.isArray(word) || word.some((s) => !Number.isSafeInteger(s) || s < 0 || s >= k))
      throw new Error(
        `the table ${path}: query ${i} is not [word, output] over symbols 0..${k - 1}`,
      );
    if (typeof answer !== "string" && !Number.isSafeInteger(answer))
      throw new Error(
        `the table ${path}: query ${i} records an output that is not a string or an integer`,
      );
    const key = word.join(",");
    if (answers.has(key) && answers.get(key) !== answer)
      throw new Error(`the table ${path} records two answers for the word ${showWord(word)}`);
    answers.set(key, answer);
    recorded.push(word);
  });
  return {
    alphabetSize: k,
    table: recorded,
    query: (word) => {
      const key = word.join(",");
      if (!answers.has(key))
        throw new Error(
          `the table ${path} has no answer for the word ${showWord(word)}: record it, or learn with --probing, which needs every word through depth 2n − 2`,
        );
      return /** @type {string | number} */ (answers.get(key));
    },
    equivalence: (h) => {
      for (const word of recorded) if (F.run(h, word) !== answers.get(word.join(","))) return word;
      return null;
    },
  };
}

// ------------------------------------------------------------------------------ output

/**
 * Re-checks a certificate this command built, with the registered independent checker, and
 * refuses to print one that fails or would not fit the codec's size cap.
 */
async function rechecked(cert, context) {
  const { certificateCodec } = await import("../certify/core.js");
  const { checkCertificate } = await import("../certify/index.js");
  const r = checkCertificate(cert, context);
  if (!r.ok)
    throw new Error(
      `internal error: the ${cert.kind} checker rejected our own certificate: ${r.reason}`,
    );
  try {
    certificateCodec.encode(cert);
  } catch (err) {
    throw new Error(`the certificate is too large to print: ${/** @type {Error} */ (err).message}`);
  }
  return r;
}

export function printAssumptions(assumptions) {
  if (!assumptions.length) return;
  console.log(paint("  assumptions:", "dim"));
  for (const a of assumptions) console.log(`    - ${shown(a)}`);
}

const verdictTone = { YES: "ok", NO: "ok", ANSWER: "ok", ASK: "warn", DEFER: "warn", WAIT: "warn" };
export const tag = (word) => paint(word, verdictTone[word] ?? "dim");

// ------------------------------------------------------------------------------ subcommands

async function reach(v, args, json) {
  if (args.length) throw usage("reach", `unexpected argument ${args[0]}`);
  const loaded = await graphFrom(v, "reach", true);
  if (v.from === undefined || v.to === undefined)
    throw usage("reach", "--from and --to are both required");
  const s = vertexOf(loaded, v.from, "--from");
  const t = vertexOf(loaded, v.to, "--to");
  const { decideReach, reachCertificate } = await import("../certify/reach.js");
  const hint = v.hint === undefined ? undefined : inputJson(v.hint, "hint", 4 * 1024 * 1024);
  const { certificate, fallbackChecks } = decideReach(loaded.graph, s, t, { hint });
  const cert = reachCertificate(s, t, certificate.answer, certificate.witness, loaded.assumptions);
  const check = await rechecked(cert, { graph: loaded.graph });
  if (json) return out(cert);
  const path = /** @type {Vertex[]} */ (cert.witness);
  if (cert.answer === "YES") {
    console.log(`  ${tag("YES")}  ${shown(s)} reaches ${shown(t)}`);
    console.log(`  path (${path.length - 1} edges): ${path.map(shown).join(" → ")}`);
  } else {
    console.log(`  ${tag("NO")}  ${shown(s)} cannot reach ${shown(t)}`);
    console.log(`  closed set (${path.length} vertices): ${listed(path)}`);
    console.log(
      `  It contains ${shown(s)}, leaves out ${shown(t)}, and no edge leaves it, so no path exists.`,
    );
  }
  if (hint !== undefined)
    console.log(
      fallbackChecks === 0
        ? "  hint accepted by the checker: no search was needed"
        : "  hint rejected by the checker: the complete search answered instead",
    );
  printAssumptions(cert.assumptions);
  console.log(
    paint(`  re-checked by the independent reach checker: accepted — ${check.reason}`, "dim"),
  );
}

async function fsm(v, args, json) {
  if (args.length) throw usage("fsm", `unexpected argument ${args[0]}`);
  if (v.a === undefined || v.b === undefined) throw usage("fsm", "--a and --b are both required");
  const A = await loadMachine(v.a);
  const B = await loadMachine(v.b);
  if (A.transitions[0].length !== B.transitions[0].length)
    throw new Error(
      `the machines read different alphabets: ${v.a} has ${A.transitions[0].length} symbols, ${v.b} has ${B.transitions[0].length}`,
    );
  const { fsmCertificate, run } = await import("../certify/fsm.js");
  const { showWord } = await import("../certify/index.js");
  const cert = fsmCertificate(A, B, {
    assumptions: [
      "each machine file models its workflow completely: every state, output and transition",
    ],
  });
  await rechecked(cert);
  if (json) return out(cert);
  const nameA = shown(basename(v.a));
  const nameB = shown(basename(v.b));
  if (cert.answer === "YES") {
    const pairs = /** @type {{relation: number[][]}} */ (cert.witness).relation.length;
    console.log(
      `  ${tag("YES")}  ${nameA} and ${nameB} give the same output after every finite word`,
    );
    console.log(
      `  relation: ${pairs} state pairs that hold the start pair, agree on outputs and stay inside under every symbol (Theorem 4)`,
    );
  } else {
    const word = /** @type {{word: number[]}} */ (cert.witness).word;
    console.log(`  ${tag("NO")}  the machines differ on the word ${showWord(word)}`);
    console.log(
      `  ${nameA} gives ${JSON.stringify(run(A, word))}, ${nameB} gives ${JSON.stringify(run(B, word))}; no shorter word tells them apart`,
    );
  }
  printAssumptions(cert.assumptions);
  console.log(paint("  re-checked by the independent relation checker: accepted", "dim"));
}

async function learnCmd(v, args, json) {
  if (args.length) throw usage("learn", `unexpected argument ${args[0]}`);
  if (v.target === undefined || v.bound === undefined)
    throw usage("learn", "--target and --bound are both required");
  const bound = Number(v.bound);
  const target = await loadTarget(v.target);
  const k = target.alphabetSize;
  const F = await import("../certify/fsm.js");
  const { learnedCertificate } = await import("../certify/index.js");
  /** @type {number[][]} */
  const asked = [];
  const recording = (word) => {
    asked.push([...word]);
    return target.query(word);
  };
  let learned;
  try {
    learned = v.probing
      ? F.learnByProbing({ query: recording, alphabetSize: k, bound })
      : F.learn({ query: recording, alphabetSize: k, bound, equivalence: target.equivalence });
  } catch (err) {
    // fsm.js refuses a probe set or a candidate search over MAX_PROBES / MAX_CANDIDATES before
    // asking anything; say so plainly, with the way out.
    const message = /** @type {Error} */ (err).message;
    const capped = /over MAX_(PROBES|CANDIDATES)/.test(message)
      ? "; drop --probing to use the observation-table learner, or lower --bound"
      : "";
    throw new Error(`no machine was learned: ${message}${capped}`);
  }
  let cert;
  try {
    cert = learnedCertificate({
      machine: learned.machine,
      query: target.query,
      bound,
      target: basename(v.target),
      asked: target.table ?? asked,
    });
  } catch (err) {
    throw new Error(
      `the learned machine cannot be certified: ${/** @type {Error} */ (err).message}`,
    );
  }
  const check = await rechecked(cert);
  if (json) return out(cert);
  const witness =
    /** @type {{machine: {outputs: unknown[], transitions: number[][], start: number}, queries: unknown[]}} */ (
      cert.witness
    );
  const m = witness.machine;
  const how = v.probing
    ? `probing, ${learned.queries} probes through depth ${/** @type {{depth: number}} */ (learned).depth}`
    : `the observation-table learner, ${learned.queries} queries and ${/** @type {{equivalenceQueries: number}} */ (learned).equivalenceQueries} equivalence queries`;
  console.log(
    `  ${tag("YES")}  learned a ${m.outputs.length}-state machine from ${shown(basename(v.target))} (${how})`,
  );
  const symbols = Array.from({ length: k }, (_, a) => a).join(", ");
  console.log(paint(`  state  output  next state on ${symbols || "no symbols"}`, "dim"));
  m.transitions.forEach((row, s) => {
    const start = s === m.start ? "→" : " ";
    console.log(
      `  ${start}${String(s).padEnd(5)} ${JSON.stringify(m.outputs[s]).padEnd(7)} ${row.join(", ")}`,
    );
  });
  console.log(
    `  recorded answers: ${witness.queries.length}, covering every word through depth ${bound + m.outputs.length - 2} (bound + states − 2, Theorem 3)`,
  );
  printAssumptions(cert.assumptions);
  console.log(
    paint(`  re-checked by the independent fsm-learned checker: accepted — ${check.reason}`, "dim"),
  );
}

async function check(v, args, json) {
  if (args.length !== 1) throw usage("check", "name one certificate file");
  const { MAX_CERTIFICATE_BYTES } = await import("../certify/core.js");
  const { checkCertificate } = await import("../certify/index.js");
  const cert = inputJson(args[0], "certificate file", MAX_CERTIFICATE_BYTES);
  const loaded = await graphFrom(v, "check", false);
  // The operator's key, scope and clock for a ci-attention receipt answer: from the flags and
  // the system clock, never from the certificate.
  const { operatorContext } = await import("./certify_attention.js");
  const context = { ...(await operatorContext(v)), ...(loaded ? { graph: loaded.graph } : {}) };
  const r = checkCertificate(cert, context);
  const kind = isPlainObject(cert) && typeof cert.kind === "string" ? cert.kind : null;
  const answer = isPlainObject(cert) && typeof cert.answer === "string" ? cert.answer : null;
  /** @type {{mode?: string | null, signed?: boolean}} */
  let attention = {};
  if (kind === "ci-attention") {
    const { checkAttentionCertificate } = await import("../certify/ci_attention.js");
    const detail = checkAttentionCertificate(cert, context);
    attention = { mode: detail.mode, signed: r.ok && detail.signed };
  }
  if (!r.ok) process.exitCode = 1;
  if (json) return out({ ok: r.ok, kind, answer, reason: r.reason, ...attention });
  const label = kind ? `${shown(kind)} certificate` : "certificate";
  const facts = [answer, attention.mode && `${attention.mode} mode`]
    .concat(kind === "ci-attention" ? [`signed: ${attention.signed === true}`] : [])
    .filter(Boolean);
  console.log(
    `  ${paint(r.ok ? "PASS" : "FAIL", r.ok ? "ok" : "err")}  ${label}${facts.length ? ` (${shown(facts.join(", "))})` : ""}: ${shown(r.reason)}`,
  );
  if (!r.ok && kind === "reach" && !loaded)
    console.log(`  give the graph it was found in: --graph <file.json> or --imports`);
  if (!r.ok && kind === "ci-attention" && attention.mode === "receipt")
    console.log(
      `  a receipt answer re-checks only with the operator's --public-key <file> and the scope flags (${SCOPE}); --now defaults to the clock`,
    );
  if (r.ok && isPlainObject(cert) && Array.isArray(cert.assumptions))
    printAssumptions(cert.assumptions);
}

async function clarify(v, args, json) {
  if (args.length) throw usage("clarify", `unexpected argument ${args[0]}`);
  if (v.statuses === undefined) throw usage("clarify", "--statuses <list> is required");
  const { certifyCi } = await import("../certify/clarify.js");
  const list = v.statuses
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let cert;
  try {
    cert = certifyCi(list);
  } catch (err) {
    // An unknown status or an empty run is invalid evidence: DEFER, never a guess.
    const reason = /** @type {Error} */ (err).message;
    process.exitCode = 2;
    if (json) return out({ verdict: "DEFER", reason });
    console.log(`  ${tag("DEFER")}  ${reason}`);
    return;
  }
  await rechecked(cert);
  const w =
    /** @type {{byMeaning: Record<string, boolean>, tree?: any, expectedQuestions?: number, worstCase?: number}} */ (
      cert.witness
    );
  if (cert.answer === "ASK") {
    process.exitCode = 2;
    const question = w.tree.question;
    if (json) return out({ verdict: "ASK", question, certificate: cert });
    console.log(`  ${tag("ASK")}  ${question.text}`);
    const say = (value) =>
      Object.keys(w.byMeaning)
        .filter((id) => w.byMeaning[id] === value)
        .join(", ");
    console.log(
      `  the meanings of "needs attention" disagree: YES under ${say(true)}; NO under ${say(false)}`,
    );
    console.log(
      paint(
        `  expected questions to settle it: ${w.expectedQuestions} (at most ${w.worstCase})`,
        "dim",
      ),
    );
  } else {
    if (json) return out({ verdict: "ANSWER", answer: cert.answer, certificate: cert });
    console.log(
      `  ${tag("ANSWER")}  ${cert.answer} — all ${Object.keys(w.byMeaning).length} meanings of "needs attention" agree`,
    );
  }
  printAssumptions(cert.assumptions);
}

/** `forge certify <reach|fsm|learn|check|clarify|ci-attention>`. */
export async function handleCertify(argv) {
  try {
    return await dispatch(argv);
  } catch (err) {
    // Messages echo paths and values the user gave; none may carry a terminal escape.
    if (err instanceof Error) err.message = err.message.split("\n").map(shown).join("\n");
    throw err;
  }
}

async function dispatch(argv) {
  const { checkArgs } = await import("./args.js");
  const parsed = checkArgs("certify", argv);
  const v = parsed?.values ?? {};
  const sub = parsed?.sub ?? null;
  const pos = parsed?.positionals ?? [];
  const args = pos.slice(sub && pos[0] === sub ? 1 : 0);
  const json = v.json === true;
  if (sub === "reach") return reach(v, args, json);
  if (sub === "fsm") return fsm(v, args, json);
  if (sub === "learn") return learnCmd(v, args, json);
  if (sub === "check") return check(v, args, json);
  if (sub === "clarify") return clarify(v, args, json);
  if (sub === "ci-attention")
    return (await import("./certify_attention.js")).attention(v, args, json);
  throw usage(
    null,
    pos.length
      ? `unknown subcommand ${pos[0]}`
      : "choose a subcommand: reach, fsm, learn, check, clarify or ci-attention",
  );
}

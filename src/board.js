// forge board — turn forgekit's own graphs into a board you can open and rearrange: the impact
// graph of a symbol or file, or the decision log. Output is JSON Canvas 1.0 (jsoncanvas.org,
// read by Obsidian and other canvas tools) or a Mermaid flowchart you can paste into Claude to
// start a whiteboard. The layout is a deterministic grid, so the same input gives the same file.

const NODE_W = 260;
const NODE_H = 80;
const GAP_X = 120;
const GAP_Y = 40;

/** A stable short id for a canvas node from any key. */
function idFor(key, ids) {
  if (!ids.has(key)) ids.set(key, `n${ids.size}`);
  return /** @type {string} */ (ids.get(key));
}

/**
 * Nodes and edges for an impact result (`atlas.impact()`): the target in column 0, each impacted
 * node in the column of its hop distance, an edge from the previous step on its path.
 * @param {any} result
 */
export function impactGraph(result) {
  const ids = new Map();
  const nodes = [];
  const edges = [];
  const cols = new Map();
  const place = (key, label, col, extra = {}) => {
    const id = idFor(key, ids);
    if (nodes.some((n) => n.id === id)) return id;
    const row = cols.get(col) ?? 0;
    cols.set(col, row + 1);
    nodes.push({ id, label, col, row, ...extra });
    return id;
  };
  const root = place(`target:${result.target}`, String(result.target), 0, { color: "4" });
  for (const hit of result.impacted ?? []) {
    const label = `${hit.node?.file ?? hit.node?.name ?? hit.id}\n${hit.node?.kind ?? ""} · ${Math.round((hit.confidence ?? 0) * 100)}%`;
    const id = place(hit.id, label, hit.hopDistance ?? 1);
    const path = Array.isArray(hit.path) ? hit.path : [];
    const prevKey = path.length >= 2 ? path[path.length - 2] : null;
    const from = prevKey && ids.has(prevKey) ? ids.get(prevKey) : root;
    edges.push({ id: `e${edges.length}`, from, to: id, label: (hit.edgeKinds ?? []).join(", ") });
  }
  return { nodes, edges };
}

/** Nodes for the decision log, oldest first, chained in order. */
export function decisionsGraph(decisions) {
  const nodes = decisions.map((d, i) => ({
    id: `n${i}`,
    label: `${d.id} (${d.date})\n${d.text}`,
    col: i % 4,
    row: Math.floor(i / 4),
  }));
  const edges = nodes
    .slice(1)
    .map((n, i) => ({ id: `e${i}`, from: nodes[i].id, to: n.id, label: "" }));
  return { nodes, edges };
}

/** JSON Canvas 1.0. */
export function toCanvas({ nodes, edges }) {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: "text",
      text: n.label,
      x: n.col * (NODE_W + GAP_X),
      y: n.row * (NODE_H + GAP_Y),
      width: NODE_W,
      height: NODE_H,
      ...(n.color ? { color: n.color } : {}),
    })),
    edges: edges.map((e) => ({
      id: e.id,
      fromNode: e.from,
      fromSide: "right",
      toNode: e.to,
      toSide: "left",
      ...(e.label ? { label: e.label } : {}),
    })),
  };
}

/** A Mermaid flowchart. Labels are quoted, with quotes and brackets made safe. */
export function toMermaid({ nodes, edges }) {
  const text = (s) =>
    String(s)
      .replace(/"/g, "#quot;")
      .replace(/[[\]{}<>|]/g, " ")
      .replace(/\n/g, "<br/>");
  const lines = ["flowchart LR"];
  for (const n of nodes) lines.push(`  ${n.id}["${text(n.label)}"]`);
  for (const e of edges)
    lines.push(e.label ? `  ${e.from} -->|${text(e.label)}| ${e.to}` : `  ${e.from} --> ${e.to}`);
  return `${lines.join("\n")}\n`;
}

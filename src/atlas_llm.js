// The language-model pass of the impact search ("imagination", §8), kept apart from atlas.js so
// the code graph carries no model client in its import closure. A model only PROPOSES files the
// regex graph structurally misses: dynamic dispatch, dependency injection, reflection,
// string-keyed lookups. atlas.js impact() then keeps a proposed file only if it is a real file of
// the graph AND the caller's `verify` predicate (a grep) confirms it references the target.
// Unverifiable → dropped, never added.
import { adjudicate, asText, buildRunner, llmEnabled } from "./adjudicate.js";

export function buildImpactPrompt(atlas, target) {
  const files = [...new Set((atlas.nodes || []).map((n) => n.file).filter(Boolean))].slice(0, 60);
  return `A code symbol/file is about to change. Name the OTHER files in this repo that most
likely break or depend on it through edges a regex misses: dynamic dispatch, dependency
injection, reflection, string-keyed registries, event handlers.
Changing target: ${String(target).slice(0, 120)}
Files in repo:
${files.map((f) => `- ${f}`).join("\n")}
Answer with STRICT JSON and nothing else, listing only files from the list above:
{"files":["<path>"...]}
No text outside the JSON object.`;
}

export function parseImpactProposal(obj) {
  const files = Array.isArray(obj.files)
    ? [...new Set(obj.files.map((f) => asText(f, 240)).filter(Boolean))].slice(0, 20)
    : [];
  return { files };
}

export function impactLLM(atlas, target, { run = buildRunner() } = {}) {
  return adjudicate({
    prompt: buildImpactPrompt(atlas, target),
    parse: parseImpactProposal,
    run,
  });
}

/**
 * The `propose` hook atlas.js impact() takes: it asks the model through `run`. Undefined when
 * the pass is off (`llm` is false, or unset and the environment does not turn it on; see
 * llmEnabled) or no runner was given, so impact() walks the graph alone.
 * @param {{llm?: boolean, run?: (prompt: string) => string}} [opts]
 * @returns {((atlas: object, target: string) => {files: string[]} | null) | undefined}
 */
export function llmProposer({ llm, run } = {}) {
  if (!llmEnabled({ llm }) || !run) return undefined;
  return (atlas, target) => impactLLM(atlas, target, { run });
}

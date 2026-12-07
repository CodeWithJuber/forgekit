// The language-model pass of the impact search (src/atlas_llm.js): the prompt, the parser and
// the propose hook that atlas.js impact() takes. No model is called; `run` is a stub.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildImpactPrompt,
  impactLLM,
  llmProposer,
  parseImpactProposal,
} from "../src/atlas_llm.js";

const atlas = {
  nodes: [
    { id: "a.js", file: "a.js" },
    { id: "a.js:f", file: "a.js" },
    { id: "b.js", file: "b.js" },
    { id: "x", name: "x" },
  ],
};

test("buildImpactPrompt names the target and lists each graph file once", () => {
  const p = buildImpactPrompt(atlas, "computeTax");
  assert.match(p, /Changing target: computeTax\n/);
  assert.equal(p.split("\n- a.js").length - 1, 1, "a.js listed once");
  assert.match(p, /\n- b\.js\n/);
  assert.match(p, /\{"files":\["<path>"\.\.\.\]\}/);
  assert.equal(buildImpactPrompt(atlas, "y".repeat(500)).includes("y".repeat(121)), false);
});

test("parseImpactProposal keeps unique non-empty entries as text, at most 20", () => {
  assert.deepEqual(parseImpactProposal({ files: ["a.js", " a.js ", "", null, "b.js"] }).files, [
    "a.js",
    "b.js",
  ]);
  assert.deepEqual(parseImpactProposal({ files: "a.js" }), { files: [] });
  const many = Array.from({ length: 30 }, (_, i) => `f${i}.js`);
  assert.equal(parseImpactProposal({ files: many }).files.length, 20);
});

test("impactLLM parses the model's JSON reply through the given runner", () => {
  const prompts = [];
  const r = impactLLM(atlas, "computeTax", {
    run: (prompt) => {
      prompts.push(prompt);
      return '{"files":["b.js"]}';
    },
  });
  assert.deepEqual(r, { files: ["b.js"] });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /computeTax/);
});

test("llmProposer: a hook only when the pass is on and a runner is given", () => {
  const run = () => '{"files":["a.js"]}';
  assert.equal(llmProposer({ llm: false, run }), undefined);
  assert.equal(llmProposer({ llm: true }), undefined, "no runner, no hook");
  const propose = llmProposer({ llm: true, run });
  assert.equal(typeof propose, "function");
  assert.deepEqual(propose?.(atlas, "computeTax"), { files: ["a.js"] });
  // Unset `llm` defers to the environment (test/_setup.js clears it, so the pass is off).
  assert.equal(llmProposer({ run }), undefined);
  process.env.FORGE_LLM = "1";
  try {
    assert.equal(typeof llmProposer({ run }), "function");
  } finally {
    delete process.env.FORGE_LLM;
  }
});

// fromImportGraph against forgekit's own import-graph scanner (src/scope.js). Kept out of
// test/certify_reach.test.js so the certify child package does not need src/scope.js.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkReachCertificate, decideReach, fromImportGraph } from "../src/certify/reach.js";
import { directedImportGraph } from "../src/scope.js";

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

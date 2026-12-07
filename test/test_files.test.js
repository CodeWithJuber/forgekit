// isTestFile decides by path alone; the verify gate, test integrity and ship guards share it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isTestFile } from "../src/test_files.js";

test("recognizes test folders and suffixes across languages", () => {
  for (const f of [
    "a.test.js",
    "src/a.spec.ts",
    "test/helpers.js",
    "pkg/__tests__/x.jsx",
    "spec/thing.rb",
    "svc/handler_test.go",
    "lib_test.rs",
    "tests/test_api.py",
    "test_api.py",
    "A.TEST.JS",
  ])
    assert.equal(isTestFile(f), true, f);
});

test("leaves ordinary sources alone", () => {
  for (const f of ["src/a.js", "src/testing.js", "contest/x.js", "src/latest.py", "spec.md", ""])
    assert.equal(isTestFile(f), false, f);
});

// src/context_tokens.js: the chars/3.6 estimate as a leaf, shared by the assembler and the
// learned-skill cost.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TOKEN_ESTIMATE, tokensOf } from "../src/context_tokens.js";

test("tokensOf rounds chars/3.6 up and says how it measures", () => {
  assert.equal(tokensOf(""), 0);
  assert.equal(tokensOf("x"), 1);
  assert.equal(tokensOf("x".repeat(36)), 10);
  assert.equal(tokensOf("x".repeat(37)), 11);
  assert.equal(tokensOf(12345), 2, "non-strings are measured as their text");
  assert.match(TOKEN_ESTIMATE, /chars\/3\.6 estimate/);
});

test("the leaf imports nothing", () => {
  const text = readFileSync(new URL("../src/context_tokens.js", import.meta.url), "utf8");
  assert.doesNotMatch(text, /^\s*import\b/m);
});

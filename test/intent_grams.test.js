// src/intent_grams.js: the intent tokenizer as a leaf, re-exported unchanged by src/intent.js.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as intent from "../src/intent.js";
import { INTENT_STOP, intentGrams } from "../src/intent_grams.js";

test("function words drop, task verbs stay, plurals stem, and adjacent pairs become bigrams", () => {
  const grams = intentGrams("Please fix the failing tests in our API");
  assert.ok(grams.has("fix"), "task verbs are the intent signal");
  assert.ok(grams.has("test"), "a trailing s is stemmed");
  assert.ok(grams.has("fix failing"));
  for (const word of ["please", "the", "in", "our"]) assert.ok(!grams.has(word), word);
  assert.ok(INTENT_STOP.has("hai"), "Hinglish auxiliaries are function words");
});

test("a caller's own stop set replaces the default", () => {
  assert.ok(intentGrams("i prefer tabs", new Set()).has("i"));
  assert.ok(!intentGrams("i prefer tabs").has("i"));
});

test("intent.js re-exports the same tokenizer, and the leaf imports nothing", () => {
  assert.equal(intent.intentGrams, intentGrams);
  assert.equal(intent.INTENT_STOP, INTENT_STOP);
  const text = readFileSync(new URL("../src/intent_grams.js", import.meta.url), "utf8");
  assert.doesNotMatch(text, /^\s*import\b/m);
});

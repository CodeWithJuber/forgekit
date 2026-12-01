import assert from "node:assert/strict";
import test from "node:test";
import { relaxedCitation } from "./citation_sensitivity.mjs";
import { score } from "./scoring.mjs";

const ref = (turn, quote, session = "a") => ({ session, turn, quote });
const item = (turn, text, session = "a") => ({ text, refs: [{ session, turn }] });
const query = (...sets) => ({ gold: sets, hazards: [] });
const visible = (...items) => ({ items, proposed: items.length > 0 });

test("a same-source five-word window can localize a citation while the answer is missing", () => {
  const q = query([ref(1, "We discussed the new release today and settled on version five")]);
  const context = visible(item(1, "operator: DISCUSSED the new, release today"));
  assert.equal(score(context, q).complete, 0);
  assert.equal(relaxedCitation(context, q), 1);
  assert.equal(relaxedCitation(visible(item(1, "discussed the new release")), q), 0);
  assert.equal(relaxedCitation(visible(item(2, "discussed the new release today")), q), 0);
  assert.equal(relaxedCitation(visible(item(1, "discussed the new release today", "b")), q), 0);
});

test("short and Unicode citations require all words in order with whole-word boundaries", () => {
  const q = query([ref(4, "Café — opens at 5")]);
  assert.equal(relaxedCitation(visible(item(4, "CAFE\u0301 opens at 5.")), q), 1);
  assert.equal(relaxedCitation(visible(item(4, "Café opens at 55")), q), 0);
  assert.equal(relaxedCitation(visible(item(4, "opens Café at 5")), q), 0);
});

test("parts cannot be joined to satisfy a citation, and every citation of one alternative is required", () => {
  const q = query(
    [ref(1, "first second third fourth fifth sixth"), ref(2, "yes")],
    [ref(3, "alternative")],
  );
  assert.equal(
    relaxedCitation(
      visible(item(1, "first second third"), item(1, "fourth fifth sixth"), item(2, "yes")),
      q,
    ),
    0,
  );
  assert.equal(relaxedCitation(visible(item(1, "second third fourth fifth sixth")), q), 0);
  assert.equal(
    relaxedCitation(visible(item(1, "second third fourth fifth sixth"), item(2, "yes")), q),
    1,
  );
  assert.equal(relaxedCitation(visible(item(3, "alternative")), q), 1);
});

test("multi-turn item validates fragment provenance while unaligned abstracts get no credit", () => {
  const references = [
    { session: "a", turn: 1 },
    { session: "a", turn: 2 },
  ];
  const q = query([ref(1, "snippet of five words in a row")]);
  const mixed = {
    text: "hello\nsnippet of five words in",
    refs: references,
    parts: [
      { ...references[0], text: "hello" },
      { ...references[1], text: "snippet of five words in" },
    ],
  };
  assert.equal(relaxedCitation(visible(mixed), q), 0);
  assert.equal(
    relaxedCitation(visible({ text: "snippet of five words in", refs: [], parts: [] }), q),
    0,
  );
  assert.equal(relaxedCitation(visible(mixed), query()), null);
});

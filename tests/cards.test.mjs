import assert from "node:assert/strict";
import test from "node:test";
import { cardId, mergeClueStack } from "../lib/cards.js";

test("card ids are stable and Clues keeps a pinned note that dropped out of the search", () => {
  const first = { kind: "figure", text: "112 MVA", fileName: "notes.txt", locator: "p. 1" };
  assert.equal(cardId(first), cardId({ ...first }));
  assert.notEqual(cardId(first), cardId({ ...first, text: "130 MVA" }));
  const pinned = { ...first, id: cardId(first) };
  const stacked = mergeClueStack([pinned], [{ kind: "talking_point", text: "Ask for the outage window." }], new Set([pinned.id]));
  assert.equal(stacked[0].text, "Ask for the outage window.");
  assert.equal(stacked[0].fresh, true);
  assert.equal(stacked[1].id, pinned.id);
  assert.equal(stacked[1].faded, false);
});

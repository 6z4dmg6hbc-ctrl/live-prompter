import assert from "node:assert/strict";
import test from "node:test";
import { cardId, mergeStack, suggestionDelayMs } from "../lib/cards.js";

test("card ids are stable and the stack keeps pins above new notes", () => {
  const first = { kind: "figure", text: "112 MVA", fileName: "notes.txt", locator: "p. 1" };
  assert.equal(cardId(first), cardId({ ...first }));
  assert.notEqual(cardId(first), cardId({ ...first, text: "130 MVA" }));
  const pinned = { ...first, id: cardId(first) };
  const stacked = mergeStack([pinned], [{ kind: "warning", text: "80 percent" }], new Set([pinned.id]));
  assert.equal(stacked[0].id, pinned.id);
  assert.equal(stacked[1].kind, "warning");
  assert.equal(stacked[1].fresh, true);
});

test("old unpinned cards fade and the first suggestion arrives quickly", () => {
  const old = { id: "old", kind: "next", text: "Say the lead time." };
  const stacked = mergeStack([old], [{ kind: "answer", text: "September." }], []);
  assert.equal(stacked[0].text, "September.");
  assert.equal(stacked[1].faded, true);
  assert.equal(suggestionDelayMs(15, false), 3000);
  assert.equal(suggestionDelayMs(15, true), 15000);
  assert.equal(suggestionDelayMs(90, true), 60000);
});

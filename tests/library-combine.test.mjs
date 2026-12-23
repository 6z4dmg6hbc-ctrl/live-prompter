import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { DB_NAME, createSet, openDb } from "../lib/db.js";
import { clueSourceChunks, includedSetIds, includeSelectionLabel, ingestBytes, loadSetsMaterial } from "../lib/library.js";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";
import { buildSequence } from "../lib/sequence.js";

async function freshDb() {
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return openDb();
}

test("included set ids keep the primary set first and drop unknown extras", () => {
  assert.deepEqual(includedSetIds("primary", ["extra", "primary", "missing"], ["primary", "extra"]), [
    "primary",
    "extra",
  ]);
  assert.deepEqual(includedSetIds("only", [], ["only"]), ["only"]);
});

test("include selection labels stay compact for none, a few names, or many sets", () => {
  const sets = [
    { id: "talk", name: "This talk" },
    { id: "prayer", name: "Prayer" },
    { id: "duty", name: "Duty of delight" },
    { id: "notes", name: "Background notes" },
  ];
  assert.equal(includeSelectionLabel(sets, [], "talk"), "None");
  assert.equal(includeSelectionLabel(sets, ["prayer"], "talk"), "Prayer");
  assert.equal(includeSelectionLabel(sets, ["prayer", "duty"], "talk"), "Prayer, Duty of delight");
  assert.equal(includeSelectionLabel(sets, ["prayer", "duty", "notes"], "talk"), "3 sets selected");
  assert.equal(includeSelectionLabel(sets, ["talk", "prayer"], "talk"), "Prayer");
});

test("combining Ordered sets walks each set in selection order", async () => {
  const db = await freshDb();
  const first = await createSet(db, "Table talk", "ordered");
  const second = await createSet(db, "Riverside briefing", "ordered");
  await ingestBytes(db, second.id, "second.txt", new TextEncoder().encode("Then cover the Riverside outage window.\n"));
  await ingestBytes(db, first.id, "first.txt", new TextEncoder().encode("Open with the table purpose.\n"));

  const combined = await loadSetsMaterial(db, [first.id, second.id]);
  assert.equal(combined.files.length, 2);
  assert.ok(combined.chunks.some((chunk) => chunk.setOrder === 0 && /table purpose/.test(chunk.text)));
  assert.ok(combined.chunks.some((chunk) => chunk.setOrder === 1 && /Riverside outage/.test(chunk.text)));

  const steps = buildSequence(combined.chunks, combined.files);
  const titles = steps.map((step) => step.text).join("\n");
  assert.match(titles, /table purpose/);
  assert.match(titles, /Riverside outage/);
  assert.ok(titles.indexOf("table purpose") < titles.indexOf("Riverside outage"));
  db.close();
});

test("combining Clues sets searches notes from every included set", async () => {
  const db = await freshDb();
  const first = await createSet(db, "Background", "clues");
  const second = await createSet(db, "Harbor notes", "clues");
  await ingestBytes(db, first.id, "background.txt", new TextEncoder().encode("The spare transformer lead time is 16 months.\n"));
  await ingestBytes(db, second.id, "harbor.txt", new TextEncoder().encode("The harbor crane inspection is due in March.\n"));

  const combined = await loadSetsMaterial(db, [first.id, second.id]);
  const chunks = clueSourceChunks({
    cluesMaterial: "own",
    orderedChunks: [],
    ownChunks: combined.chunks,
  });
  const index = buildIndex(chunks);
  const transformer = materialForTranscript({
    index,
    transcript: "The spare transformer lead time is 16 months.",
    prep: {},
  });
  const crane = materialForTranscript({
    index,
    transcript: "The harbor crane inspection is due in March.",
    prep: {},
  });
  assert.equal(transformer.some((card) => /16 months/.test(card.text)), true);
  assert.equal(crane.some((card) => /harbor crane/.test(card.text)), true);
  db.close();
});

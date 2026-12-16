import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { DB_NAME, createSet, deleteFile, listFiles, loadChunks, openDb } from "../lib/db.js";
import { ingestBytes } from "../lib/library.js";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";

async function freshDb() {
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return openDb();
}

test("a source set keeps parsed notes in IndexedDB and retrieval still cites them", async () => {
  const db = await freshDb();
  const set = await createSet(db, "Riverside briefing");
  await ingestBytes(
    db,
    set.id,
    "loading-notes.txt",
    new TextEncoder().encode("Last July the Riverside tie reached 112 MVA.\n\nKeep loading at or below 80 percent.\n"),
  );
  await ingestBytes(db, set.id, "talk-outline.md", new TextEncoder().encode("## NERC reminder\nMention the NERC standard.\n"));
  const chunks = await loadChunks(db, set.id);
  assert.ok(chunks.length >= 3);
  const cards = materialForTranscript({
    index: buildIndex(chunks),
    transcript: "Last July the Riverside tie reached one hundred twelve MVA.",
    prep: { goal: "Outage window" },
  });
  assert.ok(cards.some((card) => card.fileName === "loading-notes.txt" && /112/.test(card.text)));
  assert.ok(cards.some((card) => card.kind === "reminder" && /NERC/.test(card.text)));
  const files = await listFiles(db, set.id);
  await deleteFile(db, files[0].id);
  const names = (await listFiles(db, set.id)).map((file) => file.name);
  assert.equal(names.includes(files[0].name), false);
  db.close();
});

import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { DB_NAME, createSet, deleteFile, listFiles, loadChunks, openDb } from "../lib/db.js";
import { clueSourceChunks, ingestBytes } from "../lib/library.js";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";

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

test("Clues can keep their own documents, and search uses that material", async () => {
  const db = await freshDb();
  const ordered = await createSet(db, "Talk", "ordered");
  const clues = await createSet(db, "Clues", "clues");
  await ingestBytes(db, ordered.id, "talk-outline.md", new TextEncoder().encode("## Spare transformer\nThe spare transformer lead time is 16 months.\n"));
  await ingestBytes(db, clues.id, "clues-notes.txt", new TextEncoder().encode("The harbor crane inspection is due in March.\n"));
  const orderedChunks = await loadChunks(db, ordered.id);
  let clueChunks = await loadChunks(db, clues.id);
  assert.equal(orderedChunks.some((chunk) => /16 months/.test(chunk.text)), true);
  assert.equal(clueChunks.some((chunk) => /harbor crane/.test(chunk.text)), true);
  assert.equal(orderedChunks.some((chunk) => /harbor crane/.test(chunk.text)), false);

  const storage = memoryStorage();
  assert.equal(loadSettings(storage).cluesMaterial, "same");
  const shared = clueSourceChunks({
    cluesMaterial: loadSettings(storage).cluesMaterial,
    orderedChunks,
    ownChunks: clueChunks,
  });
  assert.equal(shared, orderedChunks);

  saveSettings(storage, { cluesMaterial: "own" });
  const own = clueSourceChunks({
    cluesMaterial: loadSettings(storage).cluesMaterial,
    orderedChunks,
    ownChunks: clueChunks,
  });
  const cards = materialForTranscript({
    index: buildIndex(own),
    transcript: "The harbor crane inspection is due in March.",
    prep: {},
  });
  assert.equal(cards[0].fileName, "clues-notes.txt");
  assert.equal(cards.some((card) => /16 months/.test(card.text)), false);

  const clueFile = (await listFiles(db, clues.id))[0];
  await deleteFile(db, clueFile.id);
  clueChunks = await loadChunks(db, clues.id);
  assert.equal(clueChunks.length, 0);
  assert.equal((await loadChunks(db, ordered.id)).some((chunk) => /16 months/.test(chunk.text)), true);
  db.close();
});


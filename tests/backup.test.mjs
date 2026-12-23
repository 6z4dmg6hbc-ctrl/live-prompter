import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupFilename,
  buildLibraryBackup,
  parseLibraryBackup,
  restoreLibraryBackup,
} from "../lib/backup.js";
import { DB_NAME, createSet, listFiles, listSets, loadChunks, openDb } from "../lib/db.js";
import { ingestBytes } from "../lib/library.js";

async function freshDb() {
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return openDb();
}

test("a library backup includes Ordered and Clues sets, documents, chunks, and metadata", async () => {
  const db = await freshDb();
  const ordered = await createSet(db, "Riverside briefing", "ordered");
  const clues = await createSet(db, "Background notes", "clues");
  await ingestBytes(db, ordered.id, "talk-outline.md", new TextEncoder().encode("## Spare transformer\nLead time is 16 months.\n"));
  await ingestBytes(
    db,
    clues.id,
    "Harbor article.txt",
    new TextEncoder().encode("The harbor crane inspection is due in March.\n"),
    { sourceUrl: "https://example.com/harbor" },
  );
  const backup = await buildLibraryBackup(db, {
    activeSetId: ordered.id,
    activeCluesSetId: clues.id,
    cluesMaterial: "own",
    prep: { goal: "Outage window", audience: "Ops managers" },
  });
  assert.equal(backup.format, BACKUP_FORMAT);
  assert.equal(backup.version, BACKUP_VERSION);
  assert.equal(backup.sets.length, 2);
  assert.equal(backup.files.length, 2);
  assert.ok(backup.chunks.length >= 2);
  assert.equal(backup.metadata.activeSetId, ordered.id);
  assert.equal(backup.metadata.cluesMaterial, "own");
  assert.equal(backup.metadata.prep.goal, "Outage window");
  assert.equal(backup.files.some((file) => file.sourceUrl === "https://example.com/harbor"), true);
  assert.match(backupFilename(new Date(2026, 11, 22, 9, 5)), /live-prompter-library-2026-12-22-0905\.json/);
  db.close();
});

test("importing a backup merges sets and skips duplicate documents without wiping unrelated sets", async () => {
  const source = await freshDb();
  const ordered = await createSet(source, "Riverside briefing", "ordered");
  const clues = await createSet(source, "Background notes", "clues");
  await ingestBytes(source, ordered.id, "talk-outline.md", new TextEncoder().encode("## Spare transformer\nLead time is 16 months.\n"));
  await ingestBytes(source, clues.id, "clues-notes.txt", new TextEncoder().encode("The harbor crane inspection is due in March.\n"));
  const backup = await buildLibraryBackup(source, { cluesMaterial: "own" });
  source.close();

  const db = await freshDb();
  const keep = await createSet(db, "Keep this talk", "ordered");
  await ingestBytes(db, keep.id, "keep-notes.txt", new TextEncoder().encode("Keep the spare transformer on site.\n"));
  const existing = await createSet(db, "Riverside briefing", "ordered");
  await ingestBytes(db, existing.id, "talk-outline.md", new TextEncoder().encode("## Old outline\nThis copy should stay.\n"));

  const result = await restoreLibraryBackup(db, backup);
  assert.equal(result.ok, true);
  assert.ok(result.setsAdded >= 1);
  assert.ok(result.filesSkipped >= 1);
  assert.match(result.message, /Restored/);
  assert.match(result.message, /skipped/i);

  const sets = await listSets(db);
  assert.equal(sets.some((set) => set.name === "Keep this talk"), true);
  assert.equal(sets.some((set) => set.name === "Background notes" && set.lane === "clues"), true);
  const keepChunks = await loadChunks(db, keep.id);
  assert.equal(keepChunks.some((chunk) => /Keep the spare transformer/.test(chunk.text)), true);
  const riverside = sets.find((set) => set.name === "Riverside briefing" && set.lane !== "clues");
  const riversideFiles = await listFiles(db, riverside.id);
  assert.equal(riversideFiles.filter((file) => file.name === "talk-outline.md").length, 1);
  const riversideChunks = await loadChunks(db, riverside.id);
  assert.equal(riversideChunks.some((chunk) => /This copy should stay/.test(chunk.text)), true);
  assert.equal(riversideChunks.some((chunk) => /Lead time is 16 months/.test(chunk.text)), false);
  db.close();
});

test("import rejects a file that is not a Live Prompter library backup", () => {
  const bad = parseLibraryBackup("{not json");
  assert.equal(bad.ok, false);
  assert.match(bad.message, /backup/i);
  const wrong = parseLibraryBackup(JSON.stringify({ format: "other", version: 1, sets: [] }));
  assert.equal(wrong.ok, false);
  assert.match(wrong.message, /Live Prompter/);
  const empty = parseLibraryBackup(JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, sets: [], files: [], chunks: [] }));
  assert.equal(empty.ok, true);
});

test("importing into an empty library restores every set and document", async () => {
  const source = await freshDb();
  const ordered = await createSet(source, "Talk", "ordered");
  await ingestBytes(source, ordered.id, "talk-outline.md", new TextEncoder().encode("## NERC reminder\nMention the NERC standard.\n"));
  const backup = await buildLibraryBackup(source, { activeSetId: ordered.id });
  source.close();

  const db = await freshDb();
  const result = await restoreLibraryBackup(db, backup);
  assert.equal(result.ok, true);
  assert.equal(result.setsAdded, 1);
  assert.equal(result.filesAdded, 1);
  assert.match(result.message, /1 set/);
  assert.match(result.message, /1 document/);
  const sets = await listSets(db);
  const chunks = await loadChunks(db, sets[0].id);
  assert.equal(chunks.some((chunk) => /NERC/.test(chunk.text)), true);
  db.close();
});

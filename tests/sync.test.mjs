import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { BACKUP_FORMAT, BACKUP_VERSION, buildLibraryBackup } from "../lib/backup.js";
import { DB_NAME, createSet, listAllFiles, listSets, loadChunks, openDb } from "../lib/db.js";
import { ingestBytes } from "../lib/library.js";
import { memoryStorage } from "../lib/settings.js";
import {
  SYNC_DIRTY_KEY,
  SYNC_UPDATED_AT_KEY,
  applyLibrarySnapshot,
  formatSyncStatus,
  libraryHasContent,
  mergeLibrarySnapshots,
  planLibrarySync,
  runLibrarySync,
} from "../lib/sync.js";

async function freshDb() {
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return openDb();
}

function snapshotOf({ sets = [], files = [], chunks = [], metadata = {}, exportedAt = "2026-12-24T10:00:00.000Z" } = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    metadata: {
      activeSetId: metadata.activeSetId || sets[0]?.id || null,
      activeCluesSetId: metadata.activeCluesSetId || null,
      includedSetIds: metadata.includedSetIds || [],
      includedCluesSetIds: metadata.includedCluesSetIds || [],
      cluesMaterial: metadata.cluesMaterial || "same",
      prep: metadata.prep || { goal: "", audience: "" },
    },
    sets,
    files,
    chunks,
  };
}

async function seedTalk(db, name, fileName, text) {
  const set = await createSet(db, name, "ordered");
  await ingestBytes(db, set.id, fileName, new TextEncoder().encode(text));
  return set;
}

test("libraryHasContent treats a default empty talk as empty and a set with notes as filled", async () => {
  const db = await freshDb();
  await createSet(db, "This talk", "ordered");
  const empty = await buildLibraryBackup(db);
  assert.equal(libraryHasContent(empty), false);
  await seedTalk(db, "Riverside briefing", "talk-outline.md", "## Spare transformer\nLead time is 16 months.\n");
  const filled = await buildLibraryBackup(db);
  assert.equal(libraryHasContent(filled), true);
  db.close();
});

test("planLibrarySync pulls cloud data onto a fresh empty device", () => {
  assert.equal(
    planLibrarySync({
      localEmpty: true,
      cloudEmpty: false,
      dirty: false,
      lastSyncedAt: null,
      cloudUpdatedAt: "2026-12-24T12:00:00.000Z",
    }),
    "pull",
  );
});

test("planLibrarySync seeds an empty cloud from a device that already has notes", () => {
  assert.equal(
    planLibrarySync({
      localEmpty: false,
      cloudEmpty: true,
      dirty: false,
      lastSyncedAt: null,
      cloudUpdatedAt: null,
    }),
    "push",
  );
});

test("planLibrarySync pulls a newer cloud snapshot when the device has no dirty edits", () => {
  assert.equal(
    planLibrarySync({
      localEmpty: false,
      cloudEmpty: false,
      dirty: false,
      lastSyncedAt: "2026-12-24T10:00:00.000Z",
      cloudUpdatedAt: "2026-12-24T12:00:00.000Z",
    }),
    "pull",
  );
});

test("planLibrarySync pushes dirty local edits when the cloud is unchanged", () => {
  assert.equal(
    planLibrarySync({
      localEmpty: false,
      cloudEmpty: false,
      dirty: true,
      lastSyncedAt: "2026-12-24T12:00:00.000Z",
      cloudUpdatedAt: "2026-12-24T12:00:00.000Z",
    }),
    "push",
  );
});

test("planLibrarySync merges when both the device and the cloud changed", () => {
  assert.equal(
    planLibrarySync({
      localEmpty: false,
      cloudEmpty: false,
      dirty: true,
      lastSyncedAt: "2026-12-24T10:00:00.000Z",
      cloudUpdatedAt: "2026-12-24T12:00:00.000Z",
    }),
    "merge",
  );
});

test("mergeLibrarySnapshots keeps unique sets and documents from both devices", () => {
  const local = snapshotOf({
    sets: [
      { id: "iphone-set", name: "iPhone talk", lane: "ordered", createdAt: 10, updatedAt: 20 },
      { id: "shared-set", name: "Shared talk", lane: "ordered", createdAt: 1, updatedAt: 50, guidingQuestions: [{ beatIndex: 0, heading: "Local", questions: ["Local question?"] }] },
    ],
    files: [
      { id: "iphone-file", setId: "iphone-set", name: "iphone-notes.txt", addedAt: 11 },
      { id: "shared-local-file", setId: "shared-set", name: "shared-local.txt", addedAt: 21 },
    ],
    chunks: [
      { id: "c1", setId: "iphone-set", fileId: "iphone-file", text: "iPhone only", order: 0 },
      { id: "c2", setId: "shared-set", fileId: "shared-local-file", text: "Local shared note", order: 0 },
    ],
  });
  const cloud = snapshotOf({
    exportedAt: "2026-12-24T12:00:00.000Z",
    sets: [
      { id: "ipad-set", name: "iPad talk", lane: "ordered", createdAt: 12, updatedAt: 22 },
      { id: "shared-set", name: "Shared talk", lane: "ordered", createdAt: 1, updatedAt: 40, guidingQuestions: [{ beatIndex: 0, heading: "Cloud", questions: ["Cloud question?"] }] },
    ],
    files: [
      { id: "ipad-file", setId: "ipad-set", name: "ipad-notes.txt", addedAt: 13 },
      { id: "shared-cloud-file", setId: "shared-set", name: "shared-cloud.txt", addedAt: 23 },
    ],
    chunks: [
      { id: "c3", setId: "ipad-set", fileId: "ipad-file", text: "iPad only", order: 0 },
      { id: "c4", setId: "shared-set", fileId: "shared-cloud-file", text: "Cloud shared note", order: 0 },
    ],
  });
  const merged = mergeLibrarySnapshots(local, cloud);
  const names = merged.sets.map((set) => set.name).sort();
  assert.deepEqual(names, ["Shared talk", "iPad talk", "iPhone talk"]);
  const files = merged.files.map((file) => file.name).sort();
  assert.deepEqual(files, ["ipad-notes.txt", "iphone-notes.txt", "shared-cloud.txt", "shared-local.txt"]);
  const shared = merged.sets.find((set) => set.id === "shared-set");
  assert.equal(shared.guidingQuestions[0].questions[0], "Local question?");
  assert.equal(merged.chunks.some((chunk) => chunk.text === "iPhone only"), true);
  assert.equal(merged.chunks.some((chunk) => chunk.text === "iPad only"), true);
});

test("a fresh device pulls the cloud snapshot and keeps working from local storage", async () => {
  const db = await freshDb();
  await createSet(db, "This talk", "ordered");
  const storage = memoryStorage();
  const cloud = snapshotOf({
    sets: [{ id: "cloud-set", name: "Riverside briefing", lane: "ordered", createdAt: 5, updatedAt: 6 }],
    files: [{ id: "cloud-file", setId: "cloud-set", name: "talk-outline.md", addedAt: 7 }],
    chunks: [{ id: "cloud-chunk", setId: "cloud-set", fileId: "cloud-file", fileName: "talk-outline.md", locator: "p1", text: "Lead time is 16 months.", order: 0 }],
    metadata: { activeSetId: "cloud-set", prep: { goal: "Outage window", audience: "Ops" } },
  });
  const calls = [];
  const result = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET" });
      if ((options.method || "GET") === "GET") {
        return new Response(JSON.stringify({ ok: true, available: true, snapshot: cloud, updatedAt: "2026-12-24T12:00:00.000Z" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("fresh device should pull, not push");
    },
  });
  assert.equal(result.action, "pull");
  assert.equal(result.ok, true);
  const sets = await listSets(db);
  assert.equal(sets.some((set) => set.name === "Riverside briefing"), true);
  const files = await listAllFiles(db);
  assert.equal(files.some((file) => file.name === "talk-outline.md"), true);
  const chunks = await loadChunks(db, "cloud-set");
  assert.equal(chunks.some((chunk) => /16 months/.test(chunk.text)), true);
  assert.equal(storage.getItem(SYNC_UPDATED_AT_KEY), "2026-12-24T12:00:00.000Z");
  assert.equal(storage.getItem(SYNC_DIRTY_KEY), null);
  db.close();
});

test("a device with notes seeds an empty cloud", async () => {
  const db = await freshDb();
  await seedTalk(db, "Riverside briefing", "talk-outline.md", "## Spare transformer\nLead time is 16 months.\n");
  const storage = memoryStorage();
  let pushed = null;
  const result = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET") {
        return new Response(JSON.stringify({ ok: true, available: true, snapshot: null, updatedAt: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      pushed = JSON.parse(options.body);
      return new Response(JSON.stringify({ ok: true, updatedAt: "2026-12-24T13:00:00.000Z" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(result.action, "push");
  assert.equal(pushed.snapshot.sets.some((set) => set.name === "Riverside briefing"), true);
  assert.equal(storage.getItem(SYNC_UPDATED_AT_KEY), "2026-12-24T13:00:00.000Z");
  db.close();
});

test("a clean device pulls a newer cloud snapshot without dropping local notes first", async () => {
  const db = await freshDb();
  const local = await seedTalk(db, "Keep this talk", "keep-notes.txt", "Keep the spare transformer on site.\n");
  const storage = memoryStorage({ [SYNC_UPDATED_AT_KEY]: "2026-12-24T10:00:00.000Z" });
  const cloud = snapshotOf({
    sets: [
      { id: local.id, name: "Keep this talk", lane: "ordered", createdAt: local.createdAt, updatedAt: local.createdAt },
      { id: "cloud-set", name: "iPad talk", lane: "ordered", createdAt: 20, updatedAt: 21 },
    ],
    files: [
      { id: "keep-file", setId: local.id, name: "keep-notes.txt", addedAt: 8 },
      { id: "ipad-file", setId: "cloud-set", name: "ipad-notes.txt", addedAt: 22 },
    ],
    chunks: [
      { id: "keep-chunk", setId: local.id, fileId: "keep-file", text: "Keep the spare transformer on site.", order: 0 },
      { id: "ipad-chunk", setId: "cloud-set", fileId: "ipad-file", text: "iPad added this note.", order: 0 },
    ],
  });
  const result = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (_url, options = {}) => {
      if ((options.method || "GET") === "GET") {
        return new Response(JSON.stringify({ ok: true, available: true, snapshot: cloud, updatedAt: "2026-12-24T12:00:00.000Z" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error("clean newer cloud should pull");
    },
  });
  assert.equal(result.action, "pull");
  const sets = await listSets(db);
  assert.equal(sets.some((set) => set.name === "Keep this talk"), true);
  assert.equal(sets.some((set) => set.name === "iPad talk"), true);
  const files = await listAllFiles(db);
  assert.equal(files.some((file) => file.name === "keep-notes.txt"), true);
  assert.equal(files.some((file) => file.name === "ipad-notes.txt"), true);
  db.close();
});

test("dirty local edits push when the cloud timestamp is unchanged", async () => {
  const db = await freshDb();
  await seedTalk(db, "Riverside briefing", "talk-outline.md", "## Spare transformer\nLead time is 16 months.\n");
  const storage = memoryStorage({
    [SYNC_UPDATED_AT_KEY]: "2026-12-24T12:00:00.000Z",
    [SYNC_DIRTY_KEY]: "1",
  });
  let pushed = false;
  const result = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (_url, options = {}) => {
      if ((options.method || "GET") === "GET") {
        const snapshot = await buildLibraryBackup(db);
        return new Response(JSON.stringify({ ok: true, available: true, snapshot, updatedAt: "2026-12-24T12:00:00.000Z" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      pushed = true;
      return new Response(JSON.stringify({ ok: true, updatedAt: "2026-12-24T12:05:00.000Z" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(result.action, "push");
  assert.equal(pushed, true);
  assert.equal(storage.getItem(SYNC_DIRTY_KEY), null);
  db.close();
});

test("offline conflict merges both devices and pushes the union", async () => {
  const db = await freshDb();
  await seedTalk(db, "iPhone talk", "iphone-notes.txt", "iPhone only note.\n");
  const storage = memoryStorage({
    [SYNC_UPDATED_AT_KEY]: "2026-12-24T10:00:00.000Z",
    [SYNC_DIRTY_KEY]: "1",
  });
  const cloud = snapshotOf({
    sets: [{ id: "ipad-set", name: "iPad talk", lane: "ordered", createdAt: 30, updatedAt: 31 }],
    files: [{ id: "ipad-file", setId: "ipad-set", name: "ipad-notes.txt", addedAt: 32 }],
    chunks: [{ id: "ipad-chunk", setId: "ipad-set", fileId: "ipad-file", text: "iPad only note.", order: 0 }],
  });
  let pushed = null;
  const result = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (_url, options = {}) => {
      if ((options.method || "GET") === "GET") {
        return new Response(JSON.stringify({ ok: true, available: true, snapshot: cloud, updatedAt: "2026-12-24T12:00:00.000Z" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      pushed = JSON.parse(options.body);
      return new Response(JSON.stringify({ ok: true, updatedAt: "2026-12-24T12:10:00.000Z" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(result.action, "merge");
  const sets = await listSets(db);
  assert.equal(sets.some((set) => set.name === "iPhone talk"), true);
  assert.equal(sets.some((set) => set.name === "iPad talk"), true);
  assert.equal(pushed.snapshot.sets.some((set) => set.name === "iPhone talk"), true);
  assert.equal(pushed.snapshot.sets.some((set) => set.name === "iPad talk"), true);
  db.close();
});

test("sync skips GitHub Pages and unavailable blob storage without throwing", async () => {
  const db = await freshDb();
  const storage = memoryStorage();
  let called = 0;
  const pages = await runLibrarySync({
    db,
    storage,
    hostname: "6z4dmg6hbc-ctrl.github.io",
    online: true,
    fetchImpl: async () => {
      called += 1;
      throw new Error("static host should not call the API");
    },
  });
  assert.equal(pages.skipped, true);
  assert.equal(pages.status, "Unavailable on static host");
  assert.equal(called, 0);

  const unavailable = await runLibrarySync({
    db,
    storage,
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, available: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  });
  assert.equal(unavailable.skipped, true);
  db.close();
});

test("offline sync reports that notes were saved locally", async () => {
  const db = await freshDb();
  const result = await runLibrarySync({
    db,
    storage: memoryStorage(),
    hostname: "live-prompter-sandy.vercel.app",
    online: false,
    fetchImpl: async () => {
      throw new Error("offline should not fetch");
    },
  });
  assert.equal(result.status, "Offline — saved locally");
  db.close();
});

test("formatSyncStatus describes synced, syncing, and offline states", () => {
  assert.equal(formatSyncStatus({ state: "syncing" }), "Syncing...");
  assert.equal(formatSyncStatus({ state: "offline" }), "Offline — saved locally");
  assert.equal(formatSyncStatus({ state: "static" }), "Unavailable on static host");
  assert.match(formatSyncStatus({ state: "synced", updatedAt: new Date().toISOString() }), /^Synced · /);
});

test("applyLibrarySnapshot restores cloud notes into an empty library", async () => {
  const db = await freshDb();
  const cloud = snapshotOf({
    sets: [{ id: "cloud-set", name: "Riverside briefing", lane: "ordered", createdAt: 5 }],
    files: [{ id: "cloud-file", setId: "cloud-set", name: "talk-outline.md", addedAt: 7 }],
    chunks: [{ id: "cloud-chunk", setId: "cloud-set", fileId: "cloud-file", text: "Lead time is 16 months.", order: 0 }],
  });
  const result = await applyLibrarySnapshot(db, cloud);
  assert.equal(result.ok, true);
  const sets = await listSets(db);
  assert.equal(sets[0].name, "Riverside briefing");
  db.close();
});

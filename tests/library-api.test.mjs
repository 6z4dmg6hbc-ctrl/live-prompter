import assert from "node:assert/strict";
import test from "node:test";
import library from "../api/library.js";
import { BACKUP_FORMAT, BACKUP_VERSION } from "../lib/backup.js";
import { handleLibrary, LIBRARY_BLOB_KEY, stripSnapshotSecrets } from "../lib/server/library.js";

function request(url, { method = "GET", body, passcode } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response) {
  return { status: response.status, body: await response.json() };
}

function memoryStore(initial = null) {
  let value = initial;
  return {
    kind: "memory",
    async get(key) {
      assert.equal(key, LIBRARY_BLOB_KEY);
      return value;
    },
    async put(key, next) {
      assert.equal(key, LIBRARY_BLOB_KEY);
      value = String(next);
    },
    snapshot() {
      return value ? JSON.parse(value) : null;
    },
  };
}

function sampleSnapshot(extra = {}) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: "2026-12-24T12:00:00.000Z",
    metadata: {
      activeSetId: "set-ordered",
      activeCluesSetId: "set-clues",
      includedSetIds: [],
      includedCluesSetIds: [],
      cluesMaterial: "own",
      prep: { goal: "Outage window", audience: "Ops managers" },
    },
    sets: [
      {
        id: "set-ordered",
        name: "Riverside briefing",
        lane: "ordered",
        createdAt: 1,
        guidingQuestions: [{ beatIndex: 0, heading: "Spare transformer", questions: ["What is the lead time?"] }],
      },
      { id: "set-clues", name: "Background notes", lane: "clues", createdAt: 2 },
    ],
    files: [
      { id: "file-beats", setId: "set-ordered", name: "AI organized beats.md", addedAt: 3 },
      { id: "file-clues", setId: "set-clues", name: "clues-notes.txt", addedAt: 4 },
    ],
    chunks: [
      { id: "chunk-1", setId: "set-ordered", fileId: "file-beats", fileName: "AI organized beats.md", locator: "beat", text: "Lead time is 16 months.", order: 0 },
      { id: "chunk-2", setId: "set-clues", fileId: "file-clues", fileName: "clues-notes.txt", locator: "p1", text: "Harbor crane inspection is due in March.", order: 0 },
    ],
    preferences: {
      speechLanguage: "en",
      includeGuidingQuestions: true,
      cluesMaterial: "own",
    },
    ...extra,
  };
}

test("api/library exports a Vercel fetch handler", async () => {
  assert.equal(typeof library.fetch, "function");
});

test("GET /api/library reports unavailable when the blob token is missing", async () => {
  const result = await read(
    await handleLibrary(request("https://prompter.example/api/library"), {
      env: {},
    }),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, available: false });
});

test("GET /api/library returns an empty snapshot when none is stored yet", async () => {
  const store = memoryStore();
  const result = await read(
    await handleLibrary(request("https://prompter.example/api/library"), {
      env: { BLOB_READ_WRITE_TOKEN: "blob-token" },
      store,
    }),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, available: true, snapshot: null, updatedAt: null });
});

test("PUT /api/library saves a snapshot and GET reloads it", async () => {
  const store = memoryStore();
  const snapshot = sampleSnapshot();
  const saved = await read(
    await handleLibrary(
      request("https://prompter.example/api/library", { method: "PUT", body: { snapshot } }),
      { env: { BLOB_READ_WRITE_TOKEN: "blob-token" }, store },
    ),
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.match(saved.body.updatedAt, /^\d{4}-\d{2}-\d{2}T/);

  const loaded = await read(
    await handleLibrary(request("https://prompter.example/api/library"), {
      env: { BLOB_READ_WRITE_TOKEN: "blob-token" },
      store,
    }),
  );
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.ok, true);
  assert.equal(loaded.body.available, true);
  assert.equal(loaded.body.updatedAt, saved.body.updatedAt);
  assert.equal(loaded.body.snapshot.sets.length, 2);
  assert.equal(loaded.body.snapshot.files[0].name, "AI organized beats.md");
  assert.equal(loaded.body.snapshot.sets[0].guidingQuestions[0].questions[0], "What is the lead time?");
  assert.equal(loaded.body.snapshot.metadata.prep.goal, "Outage window");
});

test("POST /api/library also saves a snapshot", async () => {
  const store = memoryStore();
  const saved = await read(
    await handleLibrary(
      request("https://prompter.example/api/library", { method: "POST", body: sampleSnapshot() }),
      { env: { BLOB_READ_WRITE_TOKEN: "blob-token" }, store },
    ),
  );
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(store.snapshot().snapshot.sets[0].name, "Riverside briefing");
});

test("PUT /api/library strips device-local secrets before storing", async () => {
  const store = memoryStore();
  const snapshot = sampleSnapshot({
    sttApiKey: "stt-secret-should-not-store",
    webhookKey: "webhook-secret-should-not-store",
    passcode: "talk-pass",
    preferences: {
      speechLanguage: "ru",
      sttApiKey: "nested-stt-secret",
      xaiApiKey: "nested-xai-secret",
      webhookKey: "nested-webhook-secret",
      passcode: "nested-pass",
      aiPasscode: "ai-pass",
    },
    metadata: {
      activeSetId: "set-ordered",
      prep: { goal: "Keep this goal", audience: "Ops" },
      sttApiKey: "meta-secret",
      webhookKey: "meta-webhook",
      passcode: "meta-pass",
    },
  });
  const saved = await read(
    await handleLibrary(
      request("https://prompter.example/api/library", { method: "PUT", body: { snapshot } }),
      { env: { BLOB_READ_WRITE_TOKEN: "blob-token" }, store },
    ),
  );
  assert.equal(saved.status, 200);
  const stored = JSON.stringify(store.snapshot());
  assert.doesNotMatch(stored, /stt-secret-should-not-store|webhook-secret-should-not-store|talk-pass|nested-stt-secret|nested-xai-secret|nested-webhook-secret|nested-pass|ai-pass|meta-secret|meta-webhook|meta-pass/);
  assert.equal(store.snapshot().snapshot.preferences.speechLanguage, "ru");
  assert.equal(store.snapshot().snapshot.metadata.prep.goal, "Keep this goal");
  const stripped = stripSnapshotSecrets(snapshot);
  assert.equal(stripped.sttApiKey, undefined);
  assert.equal(stripped.preferences.sttApiKey, undefined);
  assert.equal(stripped.preferences.xaiApiKey, undefined);
  assert.equal(stripped.preferences.speechLanguage, "ru");
});

test("PUT /api/library rejects a payload that is not a library snapshot", async () => {
  const store = memoryStore();
  const result = await read(
    await handleLibrary(
      request("https://prompter.example/api/library", { method: "PUT", body: { snapshot: { format: "nope" } } }),
      { env: { BLOB_READ_WRITE_TOKEN: "blob-token" }, store },
    ),
  );
  assert.equal(result.status, 400);
  assert.equal(result.body.ok, false);
  assert.equal(store.snapshot(), null);
});

test("library routes enforce the app passcode when one is configured", async () => {
  const store = memoryStore();
  const denied = await read(
    await handleLibrary(request("https://prompter.example/api/library"), {
      env: { BLOB_READ_WRITE_TOKEN: "blob-token", APP_PASSCODE: "talk-pass" },
      store,
    }),
  );
  assert.equal(denied.status, 401);

  const allowed = await read(
    await handleLibrary(request("https://prompter.example/api/library", { passcode: "talk-pass" }), {
      env: { BLOB_READ_WRITE_TOKEN: "blob-token", APP_PASSCODE: "talk-pass" },
      store,
    }),
  );
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.available, true);
});

test("blob store writes the private library snapshot with overwrite enabled", async () => {
  const calls = [];
  const blobImpl = {
    async put(key, value, options) {
      calls.push({ op: "put", key, value, options });
    },
    async get(key, options) {
      calls.push({ op: "get", key, options });
      return null;
    },
  };
  const empty = await read(
    await handleLibrary(request("https://prompter.example/api/library"), {
      env: { BLOB_READ_WRITE_TOKEN: "blob-token" },
      blobImpl,
    }),
  );
  assert.equal(empty.body.snapshot, null);
  assert.equal(calls[0].key, LIBRARY_BLOB_KEY);
  assert.equal(calls[0].options.access, "private");
  assert.equal(calls[0].options.useCache, false);

  await handleLibrary(
    request("https://prompter.example/api/library", { method: "PUT", body: { snapshot: sampleSnapshot() } }),
    { env: { BLOB_READ_WRITE_TOKEN: "blob-token" }, blobImpl },
  );
  const put = calls.find((call) => call.op === "put");
  assert.equal(put.key, "library/snapshot.json");
  assert.equal(put.options.access, "private");
  assert.equal(put.options.allowOverwrite, true);
  assert.equal(put.options.addRandomSuffix, false);
  assert.equal(put.options.token, "blob-token");
});

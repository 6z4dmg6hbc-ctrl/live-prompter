import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { handlePrep } from "../lib/server/handlers.js";
import { handlePrepJobs } from "../lib/server/prep-jobs.js";
import { createPrepStore } from "../lib/server/prep-store.js";
import { buildLibraryBackup, restoreLibraryBackup } from "../lib/backup.js";
import { DB_NAME, createSet, listSets, openDb, putSet } from "../lib/db.js";
import {
  GUIDING_QS_OPEN_KEY,
  hasGuidingQuestions,
  normalizeGuidingQuestions,
  questionsForBeat,
  rankGuidingBeatsForClues,
  readGuidingPanelOpen,
  writeGuidingPanelOpen,
} from "../lib/guiding.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";

function request(url, { method = "GET", body, passcode, authorization } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  if (authorization) headers.Authorization = authorization;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response) {
  return { status: response.status, body: await response.json() };
}

async function freshDb() {
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
  return openDb();
}

test("includeGuidingQuestions is an optional persisted setting", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).includeGuidingQuestions, false);
  saveSettings(storage, { includeGuidingQuestions: true });
  assert.equal(loadSettings(storage).includeGuidingQuestions, true);
  saveSettings(storage, { includeGuidingQuestions: false });
  assert.equal(loadSettings(storage).includeGuidingQuestions, false);
});

test("guiding questions normalize, match a beat, and keep general questions", () => {
  const questions = normalizeGuidingQuestions([
    { beatIndex: 0, heading: "Summer peak", questions: ["What was the peak?", ""] },
    { beatIndex: 1, heading: "Spare transformer", questions: ["How long is the lead time?"] },
    { heading: "", questions: ["What decision do we need?"] },
    { beatIndex: "nope", questions: "bad" },
  ]);
  assert.equal(questions.length, 3);
  assert.deepEqual(questionsForBeat(questions, { index: 0, heading: "Summer peak" }), [
    "What was the peak?",
    "What decision do we need?",
  ]);
  assert.deepEqual(questionsForBeat(questions, { index: 1, heading: "Spare transformer" }), [
    "How long is the lead time?",
    "What decision do we need?",
  ]);
  assert.deepEqual(questionsForBeat(questions, { index: 0, heading: "Riverside summer briefing" }), [
    "What decision do we need?",
  ]);
  assert.deepEqual(
    questionsForBeat(questions, { index: 8, heading: "Summer peak" }),
    ["What was the peak?", "What decision do we need?"],
  );
  assert.equal(hasGuidingQuestions(questions), true);
  assert.equal(hasGuidingQuestions([]), false);
});

test("the guiding questions panel open state persists in storage", () => {
  const storage = memoryStorage();
  assert.equal(readGuidingPanelOpen(storage, { hasQuestions: false }), false);
  assert.equal(readGuidingPanelOpen(storage, { hasQuestions: true }), false);
  writeGuidingPanelOpen(storage, true);
  assert.equal(storage.getItem(GUIDING_QS_OPEN_KEY), "1");
  assert.equal(readGuidingPanelOpen(storage, { hasQuestions: true }), true);
  writeGuidingPanelOpen(storage, false);
  assert.equal(readGuidingPanelOpen(storage, { hasQuestions: true }), false);
});

test("library backup restores guiding questions with the Ordered set", async () => {
  const source = await freshDb();
  const ordered = await createSet(source, "Riverside briefing", "ordered");
  await putSet(source, {
    ...ordered,
    guidingQuestions: [
      { beatIndex: 0, heading: "Summer peak", questions: ["What was the peak load?"] },
    ],
  });
  const backup = await buildLibraryBackup(source, { activeSetId: ordered.id });
  assert.equal(backup.sets[0].guidingQuestions[0].questions[0], "What was the peak load?");
  source.close();

  const db = await freshDb();
  const result = await restoreLibraryBackup(db, backup);
  assert.equal(result.ok, true);
  const sets = await listSets(db);
  assert.equal(sets[0].guidingQuestions[0].heading, "Summer peak");
  db.close();
});

test("direct xAI prep returns guiding questions when requested", async () => {
  let system = "";
  const result = await read(
    await handlePrep(
      request("http://local/api/ai/prep", {
        method: "POST",
        body: {
          goal: "Outage window",
          audience: "Ops",
          language: "en",
          includeGuidingQuestions: true,
          documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
        },
      }),
      {
        env: { XAI_API_KEY: "test-key-not-real" },
        fetchImpl: async (_url, options) => {
          const payload = JSON.parse(options.body);
          system = payload.messages[0].content;
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      beats: [{ heading: "Summer peak", points: ["Last July the tie reached 112 MVA."] }],
                      guidingQuestions: [
                        { beatIndex: 0, heading: "Summer peak", questions: ["What was the July peak?"] },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.match(system, /guidingQuestions/);
  assert.equal(result.body.guidingQuestions[0].questions[0], "What was the July peak?");
});

test("Grok Bot prep stores includeGuidingQuestions and returns callback guiding questions", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-guiding-prep-"));
  const store = createPrepStore({ env: {}, tmpDir: dir });
  const calls = [];
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          method: "POST",
          body: {
            goal: "Outage window",
            audience: "Ops",
            language: "en",
            includeGuidingQuestions: true,
            documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
            webhookUrl: "https://hooks.example/automations/webhook/prep",
            webhookKey: "webhook-secret",
          },
        }),
        {
          env: {},
          store,
          lookupImpl: async () => [{ address: "93.184.216.34" }],
          fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return new Response("{}", { status: 200 });
          },
        },
      ),
    );
    assert.equal(created.status, 200);
    const bridge = JSON.parse(calls[0].options.body);
    const payload = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=payload&token=${bridge.callbackToken}`),
        { env: {}, store },
      ),
    );
    assert.equal(payload.status, 200);
    assert.equal(payload.body.includeGuidingQuestions, true);

    const callback = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=callback`, {
          method: "POST",
          authorization: `Bearer ${bridge.callbackToken}`,
          body: {
            title: "Beats",
            markdown: "## Summer peak\n- 112 MVA",
            guidingQuestions: [
              { beatIndex: 0, heading: "Summer peak", questions: ["What was the July peak?"] },
            ],
          },
        }),
        { env: {}, store },
      ),
    );
    assert.equal(callback.status, 200);

    const done = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=${created.body.readToken}`),
        { env: {}, store },
      ),
    );
    assert.equal(done.body.status, "done");
    assert.equal(done.body.guidingQuestions[0].questions[0], "What was the July peak?");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Setup and Clues markup include the guiding questions controls", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(html, /id="include-guiding-questions"/);
  assert.match(html, /Include AI guiding questions/);
  assert.match(html, /beside or below the Clues cards/);
  assert.doesNotMatch(html, /right side of Ordered and Clues/);
  assert.match(app, /includeGuidingQuestions/);
  assert.match(app, /guidingQuestions/);
  assert.match(app, /normalizeGuidingQuestions\(merged\.guidingQuestions\)/);
  assert.match(app, /clues-guiding-qs-toggle/);
  assert.doesNotMatch(app, /id = "guiding-qs-toggle"/);
  assert.match(readme, /includeGuidingQuestions/);
  assert.match(readme, /guidingQuestions/);
  assert.match(readme, /beside or below the Clues cards/);
  assert.doesNotMatch(readme, /On the Ordered pane, \*\*Guiding Qs\*\*/);
});

test("Clues guiding questions stay grouped by beat and lift the beats that match live cards or speech", () => {
  const questions = [
    { beatIndex: 0, heading: "Summer peak", questions: ["What was the July peak?"] },
    { beatIndex: 1, heading: "Spare transformer", questions: ["How long is the lead time?"] },
    { beatIndex: 2, heading: "Outage window", questions: ["Which two weeks should we pick?"] },
    { heading: "", questions: ["What decision do we need?"] },
  ];
  const idle = rankGuidingBeatsForClues(questions, { cards: [], speech: "" });
  assert.deepEqual(
    idle.map((entry) => entry.heading || "General"),
    ["Summer peak", "Spare transformer", "Outage window", "General"],
  );
  assert.equal(idle.every((entry) => entry.relevant === false), true);

  const ranked = rankGuidingBeatsForClues(questions, {
    cards: [{ text: "The spare transformer lead time is 16 months.", fileName: "talk-outline.md" }],
    speech: "the spare transformer lead time",
  });
  assert.equal(ranked[0].heading, "Spare transformer");
  assert.equal(ranked[0].relevant, true);
  assert.deepEqual(ranked[0].questions, ["How long is the lead time?"]);
  assert.equal(ranked.some((entry) => entry.heading === "Summer peak"), true);
  assert.equal(ranked.some((entry) => entry.heading === "Outage window"), true);
  assert.equal(ranked.find((entry) => entry.heading === "Summer peak")?.relevant, false);

  const spoken = rankGuidingBeatsForClues(questions, {
    cards: [
      { text: "Why summer peak matters. The Riverside 138 kV tie carries the neighborhood.", fileName: "talk-outline.md" },
      { text: "The decision we need today is a two-week outage window in September.", fileName: "talk-outline.md" },
    ],
    speech: "the spare transformer lead time is sixteen months",
  });
  assert.equal(spoken[0].heading, "Spare transformer");
  assert.equal(spoken[0].relevant, true);
});

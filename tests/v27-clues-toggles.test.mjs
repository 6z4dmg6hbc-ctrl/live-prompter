import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import liveAssist from "../api/live-assist.js";
import { handleLiveAssist, handlePrep } from "../lib/server/handlers.js";
import { handlePrepJobs } from "../lib/server/prep-jobs.js";
import { createPrepStore } from "../lib/server/prep-store.js";
import { stripSnapshotSecrets } from "../lib/server/library.js";
import {
  SEMANTIC_CLUE_TTL_MS,
  mergeSemanticClues,
  postApi,
  semanticCluesStillFresh,
} from "../lib/ai.js";
import { buildLibraryBackup, restoreLibraryBackup } from "../lib/backup.js";
import { DB_NAME, createSet, listSets, openDb, putSet } from "../lib/db.js";
import { buildIndex, createIndexCache, search } from "../lib/retrieve.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import { applySyncedPreferences, mergeLibrarySnapshots, nonSecretPreferences } from "../lib/sync.js";
import {
  attachBeatTriggers,
  beatTriggersFromBeats,
  normalizeBeatTriggers,
} from "../lib/triggers.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8127;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";

function request(url, { method = "POST", body, passcode, apiKey, authorization } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  if (apiKey) headers["x-xai-api-key"] = apiKey;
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

function grokJson(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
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

function startServer() {
  return spawn("python3", ["scripts/serve.py", "--port", String(port)], {
    cwd: root,
    stdio: "ignore",
  });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      if ((await fetch(base)).ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("v27 server did not start");
}

async function openApp(browser, deviceName = "iPhone 15") {
  const device = devices[deviceName];
  const context = await browser.newContext({
    ...device,
    hasTouch: true,
    isMobile: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    class FakeRecognition {
      start() {}
      stop() {}
      abort() {}
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    try { localStorage.setItem("lp.installHint", "1"); } catch {}
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  return { context, page };
}

test("the v27 shell adds toggleable semantic Clues and synonym triggers", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(html, /v31/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v31"/);
  assert.match(html, /id="include-trigger-keywords"/);
  assert.match(html, /Include synonym/);
  assert.match(html, /id="settings-semantic-clues"/);
  assert.match(html, /id="settings-use-trigger-keywords"/);
  assert.match(html, /AI semantic Clues/);
  assert.match(app, /semanticClues/);
  assert.match(app, /includeTriggerKeywords/);
  assert.match(app, /useTriggerKeywords/);
  assert.match(app, /api\/live-assist/);
  assert.match(app, /mergeSemanticClues/);
  assert.match(readme, /AI semantic Clues/);
  assert.match(readme, /synonym/);
  assert.equal(typeof liveAssist.fetch, "function");
});

test("semantic Clues and trigger toggles persist and sync without secrets", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).semanticClues, false);
  assert.equal(loadSettings(storage).includeTriggerKeywords, false);
  assert.equal(loadSettings(storage).useTriggerKeywords, false);
  saveSettings(storage, {
    semanticClues: true,
    includeTriggerKeywords: true,
    useTriggerKeywords: true,
    xaiApiKey: "device-key-not-real",
  });
  const loaded = loadSettings(storage);
  assert.equal(loaded.semanticClues, true);
  assert.equal(loaded.includeTriggerKeywords, true);
  assert.equal(loaded.useTriggerKeywords, true);
  const prefs = nonSecretPreferences(loaded);
  assert.equal(prefs.semanticClues, true);
  assert.equal(prefs.includeTriggerKeywords, true);
  assert.equal(prefs.useTriggerKeywords, true);
  assert.equal(prefs.xaiApiKey, undefined);
  const stripped = stripSnapshotSecrets({
    preferences: { semanticClues: true, useTriggerKeywords: true, xaiApiKey: "device-key-not-real" },
  });
  assert.equal(stripped.preferences.semanticClues, true);
  assert.equal(stripped.preferences.useTriggerKeywords, true);
  assert.equal(stripped.preferences.xaiApiKey, undefined);
  const synced = applySyncedPreferences(memoryStorage(), prefs);
  assert.equal(synced.semanticClues, true);
  assert.equal(synced.includeTriggerKeywords, true);
  assert.equal(synced.useTriggerKeywords, true);
});

test("direct xAI prep returns beat triggers when synonym keywords are requested", async () => {
  let system = "";
  const result = await read(
    await handlePrep(
      request("http://local/api/ai/prep", {
        body: {
          goal: "Outage window",
          audience: "Ops",
          language: "both",
          includeTriggerKeywords: true,
          documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
        },
      }),
      {
        env: { XAI_API_KEY: "test-key-not-real" },
        fetchImpl: async (_url, options) => {
          const payload = JSON.parse(options.body);
          system = payload.messages[0].content;
          return grokJson({
            beats: [
              {
                heading: "Summer peak",
                points: ["Last July the tie reached 112 MVA."],
                triggers: ["peak load", "пиковая нагрузка", "July maximum"],
              },
            ],
          });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.match(system, /triggers/);
  assert.match(system, /Russian|bilingual|paraphrase/i);
  assert.deepEqual(result.body.beats[0].triggers, ["peak load", "пиковая нагрузка", "July maximum"]);
  assert.equal(result.body.beatTriggers[0].heading, "Summer peak");
  assert.equal(result.body.beatTriggers[0].triggers[1], "пиковая нагрузка");
  assert.doesNotMatch(result.body.markdown, /пиковая нагрузка/);
  assert.match(result.body.markdown, /112 MVA/);
});

test("direct xAI prep omits triggers when the synonym toggle is off", async () => {
  let system = "";
  const result = await read(
    await handlePrep(
      request("http://local/api/ai/prep", {
        body: {
          documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
        },
      }),
      {
        env: { XAI_API_KEY: "test-key-not-real" },
        fetchImpl: async (_url, options) => {
          system = JSON.parse(options.body).messages[0].content;
          return grokJson({
            beats: [{ heading: "Summer peak", points: ["Last July the tie reached 112 MVA."], triggers: ["peak load"] }],
          });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.doesNotMatch(system, /"triggers"/);
  assert.equal(result.body.beats[0].triggers, undefined);
  assert.equal(result.body.beatTriggers, undefined);
});

test("Grok Bot prep stores includeTriggerKeywords and returns callback beat triggers", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-v27-triggers-"));
  const store = createPrepStore({ env: {}, tmpDir: dir });
  const calls = [];
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          body: {
            goal: "Outage window",
            language: "both",
            includeTriggerKeywords: true,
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
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=payload&token=${bridge.callbackToken}`, {
          method: "GET",
        }),
        { env: {}, store },
      ),
    );
    assert.equal(payload.body.includeTriggerKeywords, true);

    const callback = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&action=callback`, {
          authorization: `Bearer ${bridge.callbackToken}`,
          body: {
            title: "Beats",
            markdown: "## Summer peak\n- 112 MVA",
            beatTriggers: [{ beatIndex: 0, heading: "Summer peak", triggers: ["peak load", "пиковая нагрузка"] }],
          },
        }),
        { env: {}, store },
      ),
    );
    assert.equal(callback.status, 200);

    const done = await read(
      await handlePrepJobs(
        request(`https://prompter.example/api/prep-jobs?id=${created.body.jobId}&token=${created.body.readToken}`, {
          method: "GET",
        }),
        { env: {}, store },
      ),
    );
    assert.equal(done.body.status, "done");
    assert.equal(done.body.beatTriggers[0].triggers[1], "пиковая нагрузка");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("beat triggers normalize, attach to matching chunks, and stay out of visible text", () => {
  const triggers = normalizeBeatTriggers([
    { beatIndex: 0, heading: "Summer peak", triggers: ["peak load", "пиковая нагрузка", "", "peak load"] },
    { heading: "Spare transformer", triggers: ["backup unit", "резервный трансформатор"] },
  ]);
  assert.equal(triggers.length, 2);
  assert.deepEqual(triggers[0].triggers, ["peak load", "пиковая нагрузка"]);
  const fromBeats = beatTriggersFromBeats([
    { heading: "Summer peak", points: ["112 MVA"], triggers: ["peak load"] },
  ]);
  assert.equal(fromBeats[0].triggers[0], "peak load");
  const chunks = attachBeatTriggers(
    [
      { id: "c1", locator: "Summer peak", text: "Summer peak\nLast July the tie reached 112 MVA." },
      { id: "c2", locator: "paragraph 1", text: "Unrelated harbor note." },
    ],
    triggers,
  );
  assert.deepEqual(chunks[0].triggers, ["peak load", "пиковая нагрузка"]);
  assert.equal(chunks[1].triggers, undefined);
  assert.doesNotMatch(chunks[0].text, /пиковая нагрузка/);
});

test("BM25 indexes triggers only when the live matching toggle is on", () => {
  const chunks = [
    {
      fileName: "AI organized beats.md",
      locator: "Summer peak",
      text: "Summer peak\nLast July the Riverside tie reached 112 MVA.",
      triggers: ["peak load", "пиковая нагрузка", "July maximum"],
    },
    {
      fileName: "harbor.txt",
      locator: "text",
      text: "The harbor feeder peaked at 40 MVA.",
    },
  ];
  const off = search(buildIndex(chunks, { useTriggers: false }), "пиковая нагрузка", 3, { useTriggers: false });
  assert.equal(off.some((hit) => hit.chunk.locator === "Summer peak"), false);
  const on = search(buildIndex(chunks, { useTriggers: true }), "пиковая нагрузка", 3, { useTriggers: true });
  assert.equal(on[0].chunk.locator, "Summer peak");
  const paraphrase = search(buildIndex(chunks, { useTriggers: true }), "what was the peak load", 3, { useTriggers: true });
  assert.equal(paraphrase[0].chunk.locator, "Summer peak");
  const exact = search(buildIndex(chunks, { useTriggers: true }), "Riverside tie reached 112 MVA", 3, { useTriggers: true });
  assert.equal(exact[0].chunk.locator, "Summer peak");
  const cache = createIndexCache();
  cache.get(chunks, { relatedForms: true, useTriggers: false });
  cache.get(chunks, { relatedForms: true, useTriggers: true });
  assert.equal(cache.builds, 2);
});

test("POST /api/live-assist returns semantic clue matches with v26 xAI auth", async () => {
  const missing = await read(
    await handleLiveAssist(
      request("http://local/api/live-assist", {
        body: { candidateChunks: [{ id: "c1", text: "The spare transformer lead time is 16 months." }] },
      }),
      { env: {} },
    ),
  );
  assert.equal(missing.status, 503);

  const env = { APP_PASSCODE: "talk-pass", XAI_MODEL: "grok-4.3" };
  const denied = await read(
    await handleLiveAssist(
      request("http://local/api/live-assist", {
        body: { candidateChunks: [{ id: "c1", text: "lead time" }] },
      }),
      { env },
    ),
  );
  assert.equal(denied.status, 401);

  let system = "";
  const result = await read(
    await handleLiveAssist(
      request("http://local/api/live-assist", {
        passcode: "talk-pass",
        apiKey: "device-key-not-real",
        body: {
          goal: "Outage window",
          language: "both",
          semanticClues: true,
          recentTranscript: "how long until the backup unit arrives",
          candidateChunks: [
            { id: "c1", fileName: "notes.txt", locator: "Spare transformer", text: "The spare transformer lead time is 16 months." },
            { id: "c2", fileName: "notes.txt", locator: "Summer peak", text: "Last July the tie reached 112 MVA." },
          ],
        },
      }),
      {
        env: { ...env, XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async (_url, options) => {
          assert.equal(options.headers.Authorization, "Bearer env-key-not-real");
          system = JSON.parse(options.body).messages[0].content;
          return grokJson({
            clues: [{ id: "c1", excerpt: "spare transformer lead time is 16 months" }],
          });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.clues[0].id, "c1");
  assert.match(system, /meaning|paraphrase|Russian/i);

  const off = await read(
    await handleLiveAssist(
      request("http://local/api/live-assist", {
        passcode: "talk-pass",
        apiKey: "device-key-not-real",
        body: {
          semanticClues: false,
          recentTranscript: "the backup unit",
          candidateChunks: [{ id: "c1", text: "The spare transformer lead time is 16 months." }],
        },
      }),
      {
        env,
        fetchImpl: async () => {
          throw new Error("semantic clues should not call Grok when the toggle is off");
        },
      },
    ),
  );
  assert.equal(off.status, 200);
  assert.deepEqual(off.body.clues, []);
  assert.equal(off.body.semanticClues, false);

  const viaRoute = await read(
    await liveAssist.fetch(
      request("http://local/api/live-assist", {
        apiKey: "device-key-not-real",
        body: {
          semanticClues: true,
          recentTranscript: "backup unit",
          candidateChunks: [{ id: "c1", text: "The spare transformer lead time is 16 months." }],
        },
      }),
    ),
  );
  assert.ok(viaRoute.status === 200 || viaRoute.status === 503 || viaRoute.status === 502);
});

test("semantic clue cards pin, badge, dedupe, and expire as speech moves on", () => {
  const chunks = [
    { id: "c1", fileName: "notes.txt", locator: "Spare transformer", text: "The spare transformer lead time is 16 months." },
    { id: "c2", fileName: "notes.txt", locator: "Summer peak", text: "Last July the tie reached 112 MVA." },
  ];
  const local = [
    { id: "local-c2", kind: "figure", text: chunks[1].text, fileName: "notes.txt", locator: "Summer peak", matches: ["112"] },
    { id: "local-c1", kind: "talking_point", text: chunks[0].text, fileName: "notes.txt", locator: "Spare transformer", matches: [] },
  ];
  const merged = mergeSemanticClues(local, [{ id: "c1", excerpt: "spare transformer lead time" }], chunks, {
    enabled: true,
    now: 10_000,
    receivedAt: 9_500,
    transcript: "how long until the backup unit arrives",
  });
  assert.equal(merged[0].ai, true);
  assert.equal(merged[0].locator, "Spare transformer");
  assert.equal(merged.filter((card) => card.locator === "Spare transformer").length, 1);
  assert.equal(merged.some((card) => /112 MVA/.test(card.text)), true);

  const disabled = mergeSemanticClues(local, [{ id: "c1", excerpt: "spare transformer" }], chunks, { enabled: false });
  assert.equal(disabled.some((card) => card.ai), false);
  assert.equal(disabled[0].locator, "Summer peak");

  const expired = mergeSemanticClues(local, [{ id: "c1", excerpt: "spare transformer" }], chunks, {
    enabled: true,
    now: 10_000 + SEMANTIC_CLUE_TTL_MS + 1,
    receivedAt: 10_000,
    transcript: "now let us talk about the outage window next week",
    previousTranscript: "how long until the backup unit arrives",
  });
  assert.equal(expired.some((card) => card.ai), false);

  assert.equal(
    semanticCluesStillFresh({
      now: 12_000,
      receivedAt: 11_000,
      transcript: "how long until the backup unit arrives",
      previousTranscript: "how long until the backup unit arrives",
    }),
    true,
  );
  assert.equal(
    semanticCluesStillFresh({
      now: 12_000,
      receivedAt: 11_000,
      transcript: "the outage window should be the first two weeks of September",
      previousTranscript: "how long until the backup unit arrives",
    }),
    false,
  );
});

test("library backup and cloud merge keep beat triggers with the Ordered set", async () => {
  const source = await freshDb();
  const ordered = await createSet(source, "Riverside briefing", "ordered");
  await putSet(source, {
    ...ordered,
    beatTriggers: [{ beatIndex: 0, heading: "Summer peak", triggers: ["peak load", "пиковая нагрузка"] }],
  });
  const backup = await buildLibraryBackup(source, { activeSetId: ordered.id });
  assert.equal(backup.sets[0].beatTriggers[0].triggers[1], "пиковая нагрузка");
  source.close();

  const db = await freshDb();
  const result = await restoreLibraryBackup(db, backup);
  assert.equal(result.ok, true);
  const sets = await listSets(db);
  assert.equal(sets[0].beatTriggers[0].heading, "Summer peak");
  db.close();

  const merged = mergeLibrarySnapshots(
    {
      format: backup.format,
      version: backup.version,
      exportedAt: new Date(50).toISOString(),
      sets: [{ id: "shared-set", name: "Shared talk", lane: "ordered", createdAt: 1, updatedAt: 50 }],
      files: [],
      chunks: [],
    },
    {
      format: backup.format,
      version: backup.version,
      exportedAt: new Date(80).toISOString(),
      sets: [{
        id: "shared-set",
        name: "Shared talk",
        lane: "ordered",
        createdAt: 1,
        updatedAt: 80,
        beatTriggers: [{ beatIndex: 0, heading: "Cloud peak", triggers: ["cloud trigger"] }],
      }],
      files: [],
      chunks: [],
    },
  );
  assert.equal(merged.sets[0].beatTriggers[0].triggers[0], "cloud trigger");
});

test("live-assist client does not send a device xAI key", async () => {
  const calls = [];
  await postApi(
    "./api/live-assist",
    { semanticClues: true, candidateChunks: [{ id: "c1", text: "lead time" }] },
    {
      fetchImpl: async (url, options) => {
        calls.push({ url, headers: options.headers });
        return new Response(JSON.stringify({ ok: true, clues: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  assert.equal(calls[0].url, "./api/live-assist");
  assert.equal(calls[0].headers["x-xai-api-key"], undefined);
});

test("Prep and Settings expose the new Clues toggles on iPhone and iPad", async () => {
  mkdirSync(shots, { recursive: true });
  const server = startServer();
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    const iphone = await openApp(browser, "iPhone 15");
    await iphone.page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    const triggerToggle = iphone.page.locator("#include-trigger-keywords");
    await triggerToggle.scrollIntoViewIfNeeded();
    assert.equal(await triggerToggle.isChecked(), false);
    await triggerToggle.check();
    const storedPrep = await iphone.page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings") || "{}"));
    assert.equal(storedPrep.includeTriggerKeywords, true);
    await iphone.page.screenshot({ path: path.join(shots, "v27-iphone-prep-triggers.png"), fullPage: true });

    await iphone.page.route("**/api/health", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, aiConfigured: true, botPrepConfigured: false, blobConfigured: false, passcodeRequired: false }),
      }),
    );
    await iphone.page.reload({ waitUntil: "domcontentloaded" });
    await iphone.page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await iphone.page.click("#open-settings");
    await iphone.page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    const semantic = iphone.page.locator("#settings-semantic-clues");
    const useTriggers = iphone.page.locator("#settings-use-trigger-keywords");
    await semantic.scrollIntoViewIfNeeded();
    assert.equal(await semantic.isChecked(), false);
    assert.equal(await useTriggers.isChecked(), false);
    await semantic.check();
    await useTriggers.check();
    const storedSettings = await iphone.page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings") || "{}"));
    assert.equal(storedSettings.semanticClues, true);
    assert.equal(storedSettings.useTriggerKeywords, true);
    const version = await iphone.page.locator("#app-version").textContent();
    assert.equal(version, "v31");
    await iphone.page.screenshot({ path: path.join(shots, "v27-iphone-settings-toggles.png"), fullPage: true });
    await iphone.context.close();

    const ipad = await openApp(browser, "iPad Pro 11");
    await ipad.page.route("**/api/health", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, aiConfigured: true, botPrepConfigured: false, blobConfigured: false, passcodeRequired: false }),
      }),
    );
    await ipad.page.reload({ waitUntil: "domcontentloaded" });
    await ipad.page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await ipad.page.click("#open-settings");
    await ipad.page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    assert.equal(await ipad.page.locator("#settings-semantic-clues").isChecked(), false);
    await ipad.page.locator("#settings-semantic-clues").check();
    await ipad.page.screenshot({ path: path.join(shots, "v27-ipad-settings-toggles.png"), fullPage: true });
    await ipad.page.click("#close-settings");
    await ipad.page.click("#open-prompts");
    const liveSemantic = await ipad.page.locator("#live-semantic-clues").count();
    assert.equal(liveSemantic, 0);
    await ipad.context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

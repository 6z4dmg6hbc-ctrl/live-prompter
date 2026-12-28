import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { handleClues, handlePrep } from "../lib/server/handlers.js";
import { handlePrepJobs } from "../lib/server/prep-jobs.js";
import { createPrepStore } from "../lib/server/prep-store.js";
import {
  aiStatusText,
  apiHeaders,
  postApi,
  readWebhookKey,
  readWebhookUrl,
  resolvePrepAiMode,
  saveWebhookSettings,
} from "../lib/ai.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import { stripSnapshotSecrets } from "../lib/server/library.js";
import { nonSecretPreferences } from "../lib/sync.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8126;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";
const WEBHOOK_401 =
  "The Grok Bot webhook returned 401 — check your Webhook key in Settings, or switch Prep AI mode to Direct xAI API.";

function request(url, { method = "POST", body, passcode, apiKey } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  if (apiKey) headers["x-xai-api-key"] = apiKey;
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
  throw new Error("v26 server did not start");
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
  await page.route("**/api/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        aiConfigured: false,
        botPrepConfigured: false,
        blobConfigured: false,
        passcodeRequired: false,
      }),
    }),
  );
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  return { context, page };
}

test("the v26 shell uses the device xAI key for Direct xAI API and live AI assist", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const ai = readFileSync(new URL("../lib/ai.js", import.meta.url), "utf8");
  assert.match(html, /v26/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v26"/);
  assert.match(html, /id="prep-ai-xai"/);
  assert.match(html, /id="live-ai-assist"/);
  assert.match(html, /id="live-ai-assist-note"/);
  assert.match(app, /x-xai-api-key|xaiApiKey/);
  assert.match(ai, /x-xai-api-key/);
  assert.match(html, /saved xAI API key|xAI API key saved on this device/i);
});

test("POST /api/ai/prep accepts a device xAI key when Vercel has none", async () => {
  const result = await read(
    await handlePrep(
      request("https://prompter.example/api/ai/prep", {
        apiKey: "  header-key-not-real  ",
        body: {
          goal: "Outage window",
          documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
        },
      }),
      {
        env: {},
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer header-key-not-real");
          return grokJson({ beats: [{ heading: "Summer peak", points: ["Last July the tie reached 112 MVA."] }] });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.beats[0].heading, "Summer peak");
});

test("POST /api/ai/clues accepts a device xAI key when Vercel has none", async () => {
  const result = await read(
    await handleClues(
      request("https://prompter.example/api/ai/clues", {
        apiKey: "header-key-not-real",
        body: {
          recentTranscript: "the transformer reserve",
          candidateChunks: [{ id: "c1", fileName: "notes.txt", locator: "paragraph 1", text: "The spare transformer lead time is 16 months." }],
        },
      }),
      {
        env: {},
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer header-key-not-real");
          return grokJson({ clues: [{ id: "c1", excerpt: "spare transformer lead time" }], nudge: "Ask next." });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.clues[0].id, "c1");
});

test("POST /api/ai/* prefers the Vercel XAI_API_KEY over a device header", async () => {
  const prep = await read(
    await handlePrep(
      request("https://prompter.example/api/ai/prep", {
        apiKey: "header-key-not-real",
        body: { documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }] },
      }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer env-key-not-real");
          return grokJson({ beats: [{ heading: "Summer peak", points: ["112 MVA"] }] });
        },
      },
    ),
  );
  assert.equal(prep.status, 200);

  const clues = await read(
    await handleClues(
      request("https://prompter.example/api/ai/clues", {
        apiKey: "header-key-not-real",
        body: { candidateChunks: [{ id: "c1", text: "112 MVA" }] },
      }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer env-key-not-real");
          return grokJson({ clues: [{ id: "c1", excerpt: "112 MVA" }], nudge: "Next." });
        },
      },
    ),
  );
  assert.equal(clues.status, 200);
});

test("direct xAI prep with a device key returns guiding questions when requested", async () => {
  let system = "";
  const result = await read(
    await handlePrep(
      request("https://prompter.example/api/ai/prep", {
        apiKey: "header-key-not-real",
        body: {
          goal: "Outage window",
          audience: "Ops",
          language: "en",
          includeGuidingQuestions: true,
          documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
        },
      }),
      {
        env: {},
        fetchImpl: async (_url, options) => {
          const payload = JSON.parse(options.body);
          system = payload.messages[0].content;
          assert.equal(options.headers.Authorization, "Bearer header-key-not-real");
          return grokJson({
            beats: [{ heading: "Summer peak", points: ["Last July the tie reached 112 MVA."] }],
            guidingQuestions: [{ beatIndex: 0, heading: "Summer peak", questions: ["What was the July peak?"] }],
          });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.match(system, /guidingQuestions/);
  assert.deepEqual(result.body.guidingQuestions, [
    { beatIndex: 0, heading: "Summer peak", questions: ["What was the July peak?"] },
  ]);
});

test("client AI helpers unlock Direct xAI and send the device key on /api/ai requests", async () => {
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: false }, xaiApiKey: "device-key-not-real" }), "xai");
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: true }, xaiApiKey: "" }), "xai");
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: false } }), "bot");
  assert.equal(
    aiStatusText({
      online: true,
      health: { aiConfigured: false, botPrepConfigured: false },
      prepAiMode: "xai",
      xaiApiKey: "device-key-not-real",
    }),
    "AI ready",
  );
  assert.match(
    aiStatusText({
      online: true,
      health: { aiConfigured: false, botPrepConfigured: false },
      prepAiMode: "bot",
      xaiApiKey: "device-key-not-real",
    }),
    /saved xAI API key|this device/i,
  );

  const headers = apiHeaders("talk-pass", "  device-key-not-real  ");
  assert.equal(headers["x-app-passcode"], "talk-pass");
  assert.equal(headers["x-xai-api-key"], "device-key-not-real");
  assert.equal(apiHeaders("talk-pass")["x-xai-api-key"], undefined);

  const calls = [];
  await postApi(
    "./api/ai/prep",
    { documents: [{ name: "n.txt", text: "112 MVA" }] },
    {
      hostname: "live-prompter-sandy.vercel.app",
      xaiApiKey: "device-key-not-real",
      fetchImpl: async (url, options) => {
        calls.push({ url, headers: options.headers });
        return new Response(JSON.stringify({ ok: true, markdown: "## Peak\n- 112 MVA" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  assert.equal(calls[0].url, "./api/ai/prep");
  assert.equal(calls[0].headers["x-xai-api-key"], "device-key-not-real");
});

test("webhook URL and key trim whitespace on the client and server", async () => {
  const storage = memoryStorage();
  saveWebhookSettings({ url: "  https://hooks.example/prep\n", key: "  webhook-secret \n" }, storage);
  assert.equal(readWebhookUrl(storage), "https://hooks.example/prep");
  assert.equal(readWebhookKey(storage), "webhook-secret");

  const dir = mkdtempSync(path.join(tmpdir(), "lp-v26-webhook-"));
  const store = createPrepStore({ env: {}, tmpDir: dir });
  const calls = [];
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          body: {
            documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
            webhookUrl: "  https://hooks.example/automations/webhook/prep \n",
            webhookKey: "  webhook-secret \n",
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
    assert.equal(calls[0].url, "https://hooks.example/automations/webhook/prep");
    assert.equal(calls[0].options.headers.Authorization, "Bearer webhook-secret");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a Grok Bot webhook 401 tells the speaker to check the key or switch to Direct xAI API", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-v26-401-"));
  const store = createPrepStore({ env: {}, tmpDir: dir });
  try {
    const created = await read(
      await handlePrepJobs(
        request("https://prompter.example/api/prep-jobs", {
          body: {
            documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }],
            webhookUrl: "https://hooks.example/automations/webhook/prep",
            webhookKey: "webhook-secret",
          },
        }),
        {
          env: {},
          store,
          lookupImpl: async () => [{ address: "93.184.216.34" }],
          fetchImpl: async () => new Response("unauthorized", { status: 401 }),
        },
      ),
    );
    assert.equal(created.status, 502);
    assert.equal(created.body.error, WEBHOOK_401);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the device xAI key stays out of cloud sync preferences", () => {
  const storage = memoryStorage();
  saveSettings(storage, { xaiApiKey: "device-key-not-real", prepAiMode: "xai" });
  assert.equal(loadSettings(storage).xaiApiKey, "device-key-not-real");
  const prefs = nonSecretPreferences(loadSettings(storage));
  assert.equal(prefs.xaiApiKey, undefined);
  const stripped = stripSnapshotSecrets({ preferences: { xaiApiKey: "device-key-not-real", prepAiMode: "xai" } });
  assert.equal(stripped.preferences.xaiApiKey, undefined);
});

test("Setup unlocks Direct xAI API and live AI assist when a device xAI key is saved", async () => {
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
    await iphone.page.locator("#ai-settings").scrollIntoViewIfNeeded();
    const locked = await iphone.page.evaluate(() => ({
      version: document.querySelector("#app-version")?.textContent || "",
      xaiDisabled: document.querySelector("#prep-ai-xai")?.disabled === true,
      liveDisabled: document.querySelector("#live-ai-assist")?.disabled === true,
    }));
    assert.equal(locked.version, "v26");
    assert.equal(locked.xaiDisabled, true);
    assert.equal(locked.liveDisabled, true);

    await iphone.page.click("#open-settings");
    await iphone.page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    await iphone.page.fill("#settings-xai-key", "device-key-not-real");
    await iphone.page.click("#close-settings");
    await iphone.page.waitForFunction(() => document.querySelector("#prep-ai-xai")?.disabled === false);
    await iphone.page.click("#prep-ai-xai");
    await iphone.page.waitForFunction(() => document.querySelector("#prep-ai-xai")?.getAttribute("aria-checked") === "true");
    const unlocked = await iphone.page.evaluate(() => ({
      xaiDisabled: document.querySelector("#prep-ai-xai")?.disabled === true,
      xaiChecked: document.querySelector("#prep-ai-xai")?.getAttribute("aria-checked"),
      liveDisabled: document.querySelector("#live-ai-assist")?.disabled === true,
      note: document.querySelector("#prep-ai-xai-note")?.textContent || "",
      liveNote: document.querySelector("#live-ai-assist-note")?.textContent || "",
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}"),
    }));
    assert.equal(unlocked.xaiDisabled, false);
    assert.equal(unlocked.xaiChecked, "true");
    assert.equal(unlocked.liveDisabled, false);
    assert.match(unlocked.note, /saved xAI API key|this device/i);
    assert.match(unlocked.liveNote, /saved xAI API key|this device/i);
    assert.equal(unlocked.stored.xaiApiKey, "device-key-not-real");
    assert.equal(unlocked.stored.prepAiMode, "xai");
    assert.equal(await iphone.page.locator("#ai-status").textContent(), "AI ready");
    await iphone.page.locator("#ai-settings").scrollIntoViewIfNeeded();
    await iphone.page.screenshot({ path: `${shots}/iphone-ai-direct-xai-device-key.png`, fullPage: false });
    await iphone.context.close();

    const ipad = await openApp(browser, "iPad Pro 11");
    await ipad.page.click("#open-settings");
    await ipad.page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    await ipad.page.fill("#settings-xai-key", "device-key-not-real");
    await ipad.page.click("#close-settings");
    await ipad.page.waitForFunction(() => document.querySelector("#prep-ai-xai")?.disabled === false);
    await ipad.page.click("#prep-ai-xai");
    await ipad.page.locator("#ai-settings").scrollIntoViewIfNeeded();
    await ipad.page.screenshot({ path: `${shots}/ipad-ai-direct-xai-device-key.png`, fullPage: false });
    await ipad.context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

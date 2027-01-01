import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { handleClues, handleLiveAssist, handlePrep } from "../lib/server/handlers.js";
import { handleStt, MISSING_XAI_KEY_ERROR } from "../lib/server/stt.js";
import { MISSING_XAI_AI_ERROR, resolveXaiApiKey } from "../lib/server/xai.js";
import {
  aiStatusText,
  apiHeaders,
  liveAiAssistNote,
  postApi,
  prepAiXaiNote,
  resolvePrepAiMode,
  xaiAssistReady,
} from "../lib/ai.js";
import { GROK_MISSING_KEY_MESSAGE, transcribeGrokChunk } from "../lib/grok-stt.js";
import { forgetSavedXaiApiKey, loadSettings, memoryStorage, saveSettings, SETTINGS_KEY } from "../lib/settings.js";
import { stripSnapshotSecrets } from "../lib/server/library.js";
import { nonSecretPreferences } from "../lib/sync.js";
import { encodeWavPcm16 } from "../lib/grok-stt.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8128;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";
const SERVER_MISSING = "AI isn't set up on the server";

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

function wavBase64() {
  const samples = new Float32Array(1600);
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 8) * 0.2;
  return Buffer.from(encodeWavPcm16(samples)).toString("base64");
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
  throw new Error("v29 server did not start");
}

async function openApp(browser, { deviceName = "iPhone 15", aiConfigured = true, savedKey = "" } = {}) {
  const device = devices[deviceName];
  const context = await browser.newContext({
    ...device,
    hasTouch: true,
    isMobile: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  await page.addInitScript((key) => {
    class FakeRecognition {
      start() {}
      stop() {}
      abort() {}
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    try { localStorage.setItem("lp.installHint", "1"); } catch {}
    if (key) {
      try {
        localStorage.setItem("lp.settings", JSON.stringify({ xaiApiKey: key, speechEngine: "browser" }));
      } catch {}
    }
  }, savedKey);
  await page.route("**/api/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        aiConfigured,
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

test("the v29 shell hides the device xAI key and uses only the server key", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const ai = readFileSync(new URL("../lib/ai.js", import.meta.url), "utf8");
  const grok = readFileSync(new URL("../lib/grok-stt.js", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  assert.match(html, /v29/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v29"/);
  assert.doesNotMatch(html, /id="settings-xai-key"/);
  assert.doesNotMatch(html, /id="xai-key"/);
  assert.doesNotMatch(html, /id="settings-xai-key-toggle"/);
  assert.doesNotMatch(html, /id="xai-key-copy"/);
  assert.doesNotMatch(html, /saved xAI API key|enter your xAI API key|paste an xAI/i);
  assert.match(html, /id="bot-webhook-url"/);
  assert.match(html, /id="bot-webhook-key"/);
  assert.match(html, /id="settings-webhook-url"/);
  assert.match(html, /id="settings-webhook-key"/);
  assert.doesNotMatch(app, /x-xai-api-key/);
  assert.doesNotMatch(ai, /x-xai-api-key/);
  assert.doesNotMatch(grok, /x-xai-api-key/);
  assert.match(app, /forgetSavedXaiApiKey/);
  assert.match(readme, /AI isn't set up on the server/);
  assert.doesNotMatch(readme, /x-xai-api-key/);
});

test("saved device xAI keys are cleared on load and stay out of sync", () => {
  const storage = memoryStorage();
  storage.setItem(SETTINGS_KEY, JSON.stringify({ xaiApiKey: "device-key-not-real", speechEngine: "grok" }));
  forgetSavedXaiApiKey(storage);
  const stored = JSON.parse(storage.getItem(SETTINGS_KEY) || "{}");
  assert.equal(stored.xaiApiKey, undefined);
  assert.equal(stored.speechEngine, "grok");
  saveSettings(storage, { speechEngine: "grok", xaiApiKey: "device-key-not-real" });
  assert.equal(loadSettings(storage).xaiApiKey, undefined);
  assert.equal(JSON.parse(storage.getItem(SETTINGS_KEY)).xaiApiKey, undefined);
  const prefs = nonSecretPreferences({ ...loadSettings(storage), xaiApiKey: "device-key-not-real" });
  assert.equal(prefs.xaiApiKey, undefined);
  const stripped = stripSnapshotSecrets({ preferences: { xaiApiKey: "device-key-not-real", speechEngine: "grok" } });
  assert.equal(stripped.preferences.xaiApiKey, undefined);
});

test("AI readiness depends only on the server key", () => {
  assert.equal(xaiAssistReady({ health: { aiConfigured: true } }), true);
  assert.equal(xaiAssistReady({ health: { aiConfigured: false }, xaiApiKey: "device-key-not-real" }), false);
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: true } }), "xai");
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: false }, xaiApiKey: "device-key-not-real" }), "bot");
  assert.equal(
    aiStatusText({ online: true, health: { aiConfigured: false, botPrepConfigured: false }, prepAiMode: "xai" }),
    SERVER_MISSING,
  );
  assert.equal(prepAiXaiNote({ health: { aiConfigured: false } }), SERVER_MISSING);
  assert.match(liveAiAssistNote({ health: { aiConfigured: false } }), /AI isn't set up on the server/);
  assert.equal(GROK_MISSING_KEY_MESSAGE, SERVER_MISSING);
  assert.equal(MISSING_XAI_AI_ERROR, SERVER_MISSING);
  assert.equal(MISSING_XAI_KEY_ERROR, SERVER_MISSING);
});

test("client AI and STT requests never send a device xAI key", async () => {
  assert.equal(apiHeaders("talk-pass")["x-xai-api-key"], undefined);
  assert.equal(apiHeaders("talk-pass", "device-key-not-real")["x-xai-api-key"], undefined);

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
  assert.equal(calls[0].headers["x-xai-api-key"], undefined);

  await transcribeGrokChunk({
    audioBase64: "UklGRg==",
    apiKey: "device-key-not-real",
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers });
      return new Response(JSON.stringify({ ok: true, text: "hello" }), { status: 200 });
    },
  });
  assert.equal(calls[1].headers["x-xai-api-key"], undefined);
});

test("server AI routes ignore a device xAI header and use only XAI_API_KEY", async () => {
  assert.equal(resolveXaiApiKey(request("https://prompter.example/api/ai/prep", { apiKey: "header-key-not-real" }), {}), "");
  assert.equal(
    resolveXaiApiKey(request("https://prompter.example/api/ai/prep", { apiKey: "header-key-not-real" }), {
      XAI_API_KEY: "env-key-not-real",
    }),
    "env-key-not-real",
  );

  const headerOnlyPrep = await read(
    await handlePrep(
      request("https://prompter.example/api/ai/prep", {
        apiKey: "header-key-not-real",
        body: { documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }] },
      }),
      { env: {} },
    ),
  );
  assert.equal(headerOnlyPrep.status, 503);
  assert.equal(headerOnlyPrep.body.error, SERVER_MISSING);

  const headerOnlyClues = await read(
    await handleClues(
      request("https://prompter.example/api/ai/clues", {
        apiKey: "header-key-not-real",
        body: { candidateChunks: [{ id: "c1", text: "112 MVA" }] },
      }),
      { env: {} },
    ),
  );
  assert.equal(headerOnlyClues.status, 503);
  assert.equal(headerOnlyClues.body.error, SERVER_MISSING);

  const headerOnlyAssist = await read(
    await handleLiveAssist(
      request("https://prompter.example/api/live-assist", {
        apiKey: "header-key-not-real",
        body: { semanticClues: true, candidateChunks: [{ id: "c1", text: "112 MVA" }] },
      }),
      { env: {} },
    ),
  );
  assert.equal(headerOnlyAssist.status, 503);
  assert.equal(headerOnlyAssist.body.error, SERVER_MISSING);

  const headerOnlyStt = await read(
    await handleStt(
      request("https://prompter.example/api/stt", {
        apiKey: "header-key-not-real",
        body: { audioBase64: wavBase64() },
      }),
      { env: {} },
    ),
  );
  assert.equal(headerOnlyStt.status, 400);
  assert.equal(headerOnlyStt.body.error, SERVER_MISSING);

  const envPrep = await read(
    await handlePrep(
      request("https://prompter.example/api/ai/prep", {
        apiKey: "header-key-not-real",
        body: { documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }] },
      }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer env-key-not-real");
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ beats: [{ heading: "Summer peak", points: ["112 MVA"] }] }) } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
    ),
  );
  assert.equal(envPrep.status, 200);
});

test("Settings and Setup hide the xAI key and disable AI when the server key is missing", async () => {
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

    const missing = await openApp(browser, { aiConfigured: false, savedKey: "device-key-not-real" });
    const cleared = await missing.page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings") || "{}"));
    assert.equal(cleared.xaiApiKey, undefined);
    assert.equal(await missing.page.locator("#xai-key").count(), 0);
    assert.equal(await missing.page.locator("#settings-xai-key").count(), 0);
    await missing.page.locator("#ai-settings").scrollIntoViewIfNeeded();
    const locked = await missing.page.evaluate(() => ({
      version: document.querySelector("#app-version")?.textContent || "",
      xaiDisabled: document.querySelector("#prep-ai-xai")?.disabled === true,
      liveDisabled: document.querySelector("#live-ai-assist")?.disabled === true,
      semanticDisabled: document.querySelector("#semantic-clues")?.disabled === true,
      grokDisabled: document.querySelector("#speech-engine-grok")?.disabled === true,
      note: document.querySelector("#prep-ai-xai-note")?.textContent || "",
      status: document.querySelector("#ai-status")?.textContent || "",
      webhook: Boolean(document.querySelector("#bot-webhook-url") && document.querySelector("#bot-webhook-key")),
    }));
    assert.equal(locked.version, "v29");
    assert.equal(locked.xaiDisabled, true);
    assert.equal(locked.liveDisabled, true);
    assert.equal(locked.semanticDisabled, true);
    assert.equal(locked.grokDisabled, true);
    assert.match(locked.note, /AI isn't set up on the server/);
    assert.match(locked.status, /AI isn't set up on the server|Grok Bot/);
    assert.equal(locked.webhook, true);
    await missing.page.screenshot({ path: `${shots}/v29-iphone-ai-missing.png`, fullPage: false });
    await missing.page.click("#open-settings");
    await missing.page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    assert.equal(await missing.page.locator("#settings-xai-key").count(), 0);
    assert.equal(await missing.page.locator("#settings-speech-engine-grok").isDisabled(), true);
    await missing.page.screenshot({ path: `${shots}/v29-iphone-settings-no-key.png`, fullPage: false });
    await missing.context.close();

    const ready = await openApp(browser, { deviceName: "iPad Pro 11", aiConfigured: true });
    await ready.page.locator("#ai-settings").scrollIntoViewIfNeeded();
    const unlocked = await ready.page.evaluate(() => ({
      xaiDisabled: document.querySelector("#prep-ai-xai")?.disabled === true,
      liveDisabled: document.querySelector("#live-ai-assist")?.disabled === true,
      grokDisabled: document.querySelector("#speech-engine-grok")?.disabled === true,
      keyFields: document.querySelectorAll("#xai-key, #settings-xai-key").length,
    }));
    assert.equal(unlocked.xaiDisabled, false);
    assert.equal(unlocked.liveDisabled, false);
    assert.equal(unlocked.grokDisabled, false);
    assert.equal(unlocked.keyFields, 0);
    await ready.page.click("#prep-ai-xai");
    await ready.page.screenshot({ path: `${shots}/v29-ipad-ai-ready.png`, fullPage: false });
    await ready.context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

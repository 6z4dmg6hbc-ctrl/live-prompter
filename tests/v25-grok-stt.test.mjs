import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8125;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";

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
  throw new Error("v25 server did not start");
}

async function openApp(browser, viewport = { width: 1194, height: 834 }) {
  const context = await browser.newContext({
    ...devices["iPad Pro 11"],
    viewport,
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

test("the v25 shell adds Grok AI transcription settings and keeps API calls off the cache", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v26/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v26"/);
  assert.match(sw, /lib\/grok-stt\.js/);
  assert.match(sw, /\/api\//);
  assert.match(html, /id="settings-speech-engine-browser"/);
  assert.match(html, /id="settings-speech-engine-grok"/);
  assert.match(html, /id="settings-xai-key"/);
  assert.match(html, /id="settings-xai-key-toggle"/);
  assert.match(html, /id="settings-xai-key-copy"/);
  assert.match(html, /Grok AI \(grok-voice-transcribe-2.0\)/);
  assert.match(html, /id="speech-engine-grok"/);
  assert.match(app, /extractKeyterms/);
  assert.match(app, /speechEngine/);
});

test("Settings shows the Speech engine selector and xAI API key controls on iPad", async () => {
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
    const { context, page } = await openApp(browser);
    await page.click("#open-settings");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    await page.click("#settings-speech-engine-grok");
    await page.fill("#settings-xai-key", "device-key-not-real");
    await page.click("#settings-xai-key-toggle");
    const panel = await page.evaluate(() => ({
      version: document.querySelector("#app-version")?.textContent || "",
      browser: document.querySelector("#settings-speech-engine-browser")?.textContent || "",
      grok: document.querySelector("#settings-speech-engine-grok")?.textContent || "",
      grokChecked: document.querySelector("#settings-speech-engine-grok")?.getAttribute("aria-checked"),
      keyType: document.querySelector("#settings-xai-key")?.type || "",
      toggle: document.querySelector("#settings-xai-key-toggle")?.textContent || "",
      copyDisabled: document.querySelector("#settings-xai-key-copy")?.disabled,
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}"),
    }));
    assert.equal(panel.version, "v26");
    assert.equal(panel.browser, "Browser");
    assert.match(panel.grok, /Grok AI/);
    assert.equal(panel.grokChecked, "true");
    assert.equal(panel.keyType, "text");
    assert.equal(panel.toggle, "Hide");
    assert.equal(panel.copyDisabled, false);
    assert.equal(panel.stored.speechEngine, "grok");
    assert.equal(panel.stored.xaiApiKey, "device-key-not-real");
    await page.locator("#settings-speech-engine-heading").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/ipad-settings-grok-stt.png`, fullPage: false });
    await page.click("#settings-xai-key-copy");
    await page.click("#close-settings");
    await page.waitForFunction(() => document.querySelector("#speech-engine-grok")?.getAttribute("aria-checked") === "true");
    assert.equal(await page.locator("#speech-engine-grok").getAttribute("aria-checked"), "true");
    assert.equal(await page.locator("#xai-key").inputValue(), "device-key-not-real");
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

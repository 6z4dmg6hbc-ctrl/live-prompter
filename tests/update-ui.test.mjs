import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import test from "node:test";
import { chromium, devices } from "playwright-core";

const port = 8103;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";

function startServer() {
  return spawn("python3", ["scripts/serve.py", "--port", String(port)], {
    cwd: new URL("..", import.meta.url),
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
  throw new Error("update ui server did not start");
}

test("Settings offers Update app, shows the version, and refuses an offline reload", async () => {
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
    const context = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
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

    await page.click("#open-settings");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    const panel = await page.evaluate(() => ({
      heading: document.querySelector("#settings-heading")?.textContent || "",
      version: document.querySelector("#app-version")?.textContent || "",
      button: document.querySelector("#update-app")?.textContent || "",
      status: document.querySelector("#update-status")?.textContent || "",
    }));
    assert.equal(panel.heading, "Settings");
    assert.equal(panel.version, "v19");
    assert.equal(panel.button, "Update app");
    assert.equal(await page.locator("#close-settings").isVisible(), true);
    await page.screenshot({ path: `${shots}/iphone-settings-update.png` });

    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });
    await page.click("#update-app");
    await page.waitForFunction(() => /offline/i.test(document.querySelector("#update-status")?.textContent || ""));
    const offline = await page.evaluate(() => ({
      status: document.querySelector("#update-status")?.textContent || "",
      stillOpen: document.querySelector("#settings-panel")?.hidden === false,
      version: document.querySelector("#app-version")?.textContent || "",
    }));
    assert.equal(offline.status, "You're offline — connect to the internet to update.");
    assert.equal(offline.stillOpen, true);
    assert.equal(offline.version, "v19");
    await page.screenshot({ path: `${shots}/iphone-settings-update-offline.png` });

    await page.click("#settings-speech");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === true);
    assert.equal(await page.locator("#speech-settings").isVisible(), true);

    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.click("#open-settings");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);
    assert.equal(await page.locator("#update-app").isVisible(), true);
    assert.equal(await page.locator("#close-settings").isVisible(), true);
    await page.screenshot({ path: `${shots}/iphone-live-settings-update.png` });
    await page.click("#close-settings");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === true);
    assert.equal(await page.locator("#pane-ordered").isVisible(), true);

    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

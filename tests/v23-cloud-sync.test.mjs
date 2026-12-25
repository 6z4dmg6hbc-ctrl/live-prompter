import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8123;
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
  throw new Error("v23 server did not start");
}

async function openApp(browser, viewport = { width: 1194, height: 834 }) {
  const context = await browser.newContext({
    ...devices["iPad Pro 11"],
    viewport,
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
  return { context, page };
}

test("the v23 shell adds cloud sync and keeps backup controls", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v24/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v24"/);
  assert.match(sw, /lib\/sync\.js/);
  assert.match(sw, /\/api\//);
  assert.match(html, /id="cloud-sync-status"/);
  assert.match(html, /id="sync-now"/);
  assert.match(html, /Cloud sync/);
  assert.match(html, /Sync now/);
  assert.match(html, /id="export-library"/);
  assert.match(html, /id="import-library"/);
  assert.match(app, /from "\.\/lib\/sync\.js"/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /scheduleLibrarySync|markLibraryDirty|runLibrarySync/);
});

test("Settings shows Cloud sync status and a Sync now button on iPad", async () => {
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
    await page.locator("#cloud-sync-status").scrollIntoViewIfNeeded();
    const panel = await page.evaluate(() => ({
      heading: document.querySelector("#cloud-sync-heading")?.textContent || "",
      status: document.querySelector("#cloud-sync-status")?.textContent || "",
      button: document.querySelector("#sync-now")?.textContent || "",
      exportBackup: Boolean(document.querySelector("#export-library")),
      importBackup: Boolean(document.querySelector("#import-library")),
      version: document.querySelector("#app-version")?.textContent || "",
    }));
    assert.equal(panel.heading, "Cloud sync");
    assert.equal(panel.button, "Sync now");
    assert.ok(panel.status.length > 0);
    assert.equal(panel.exportBackup, true);
    assert.equal(panel.importBackup, true);
    assert.equal(panel.version, "v24");
    await page.screenshot({ path: `${shots}/ipad-settings-cloud-sync.png` });
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

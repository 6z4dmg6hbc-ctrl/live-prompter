import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import { applySyncedPreferences, nonSecretPreferences } from "../lib/sync.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8133;
const base = `http://127.0.0.1:${port}/`;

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
  throw new Error("v30 server did not start");
}

test("the v30 shell can hide the Clues search bar and syncs that choice", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v30/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v30"/);
  assert.match(app, /clues-search-toggle/);
  assert.match(app, /cluesSearchHidden/);

  const storage = memoryStorage();
  assert.equal(loadSettings(storage).cluesSearchHidden, false);
  saveSettings(storage, { cluesSearchHidden: true });
  assert.equal(loadSettings(storage).cluesSearchHidden, true);
  const prefs = nonSecretPreferences(loadSettings(storage));
  assert.equal(prefs.cluesSearchHidden, true);
  const synced = applySyncedPreferences(memoryStorage(), prefs);
  assert.equal(synced.cluesSearchHidden, true);
});

test("Clues search toggle hides the bar and hint, remembers the choice, and search still works when shown", async () => {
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
    await page.locator("#documents").setInputFiles([path.join(root, "samples/talk-outline.md")]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));

    const shown = await page.evaluate(() => ({
      search: Boolean(document.querySelector("#clue-search")),
      hint: document.querySelector(".pane-kicker")?.textContent || "",
      toggle: document.querySelector("#clues-search-toggle")?.getAttribute("aria-label") || "",
      pressed: document.querySelector("#clues-search-toggle")?.getAttribute("aria-pressed") || "",
    }));
    assert.equal(shown.search, true);
    assert.match(shown.hint, /Type a topic to search your notes|Matched to what you just said/);
    assert.equal(shown.toggle, "Hide search");
    assert.equal(shown.pressed, "true");

    await page.fill("#clue-query", "Riverside");
    await page.waitForFunction(() => /Riverside/i.test(document.querySelector("#pane-clues").innerText));

    await page.click("#clues-search-toggle");
    await page.waitForFunction(() => !document.querySelector("#clue-search") && !document.querySelector("#pane-clues .pane-kicker"));
    const hidden = await page.evaluate(() => ({
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}").cluesSearchHidden,
      toggle: document.querySelector("#clues-search-toggle")?.getAttribute("aria-label") || "",
      cards: document.querySelector("#pane-clues").innerText,
    }));
    assert.equal(hidden.stored, true);
    assert.equal(hidden.toggle, "Show search");
    assert.match(hidden.cards, /Riverside/i);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const restored = await page.evaluate(() => ({
      search: Boolean(document.querySelector("#clue-search")),
      hint: Boolean(document.querySelector("#pane-clues .pane-kicker")),
      toggle: document.querySelector("#clues-search-toggle")?.getAttribute("aria-label") || "",
    }));
    assert.equal(restored.search, false);
    assert.equal(restored.hint, false);
    assert.equal(restored.toggle, "Show search");

    await page.click("#clues-search-toggle");
    await page.waitForSelector("#clue-query");
    await page.fill("#clue-query", "transformer");
    await page.waitForFunction(() => /transformer/i.test(document.querySelector("#pane-clues").innerText));
    const searched = await page.evaluate(() => ({
      hint: document.querySelector("#pane-clues .pane-kicker")?.textContent || "",
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}").cluesSearchHidden,
    }));
    assert.equal(searched.hint, "Search results");
    assert.equal(searched.stored, false);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

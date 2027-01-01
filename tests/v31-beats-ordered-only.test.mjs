import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { AI_BEATS_FILE, clueSourceChunks } from "../lib/library.js";
import { loadSettings, memoryStorage, saveSettings, SETTINGS_KEY } from "../lib/settings.js";
import { applySyncedPreferences, nonSecretPreferences } from "../lib/sync.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8135;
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
  throw new Error("v31 server did not start");
}

test("new installs hide AI beats from Clues, and existing settings keep the earlier behavior", () => {
  const fresh = memoryStorage();
  assert.equal(loadSettings(fresh).cluesBeatsOrderedOnly, true);

  const existing = memoryStorage({
    [SETTINGS_KEY]: JSON.stringify({ cluesAutoSearch: true, speechLanguage: "en" }),
  });
  assert.equal(loadSettings(existing).cluesBeatsOrderedOnly, false);

  saveSettings(fresh, { cluesBeatsOrderedOnly: false });
  assert.equal(loadSettings(fresh).cluesBeatsOrderedOnly, false);
  saveSettings(existing, { cluesBeatsOrderedOnly: true });
  assert.equal(loadSettings(existing).cluesBeatsOrderedOnly, true);

  const prefs = nonSecretPreferences(loadSettings(existing));
  assert.equal(prefs.cluesBeatsOrderedOnly, true);
  const synced = applySyncedPreferences(memoryStorage(), prefs);
  assert.equal(synced.cluesBeatsOrderedOnly, true);
});

test("Clues source drops AI organized beats only when the Ordered-only option is on", () => {
  const chunks = [
    { fileName: "Pasted notes.txt", text: "Original note about the spare transformer." },
    { fileName: AI_BEATS_FILE, text: "Beat rewrite of the spare transformer." },
  ];
  const kept = clueSourceChunks({ cluesMaterial: "same", orderedChunks: chunks, beatsOrderedOnly: true });
  assert.deepEqual(kept.map((chunk) => chunk.fileName), ["Pasted notes.txt"]);
  const all = clueSourceChunks({ cluesMaterial: "same", orderedChunks: chunks, beatsOrderedOnly: false });
  assert.equal(all.length, 2);
});

test("the v31 shell offers Show AI beats only in Ordered", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(html, /v31/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v31"/);
  assert.match(html, /id="clues-beats-ordered-only"/);
  assert.match(html, /id="settings-clues-beats-ordered-only"/);
  assert.match(html, /Show AI beats only in Ordered/);
});

test("with the option on, Clues search skips AI beats while Ordered still walks them", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-beats-"));
  const beatsPath = path.join(dir, AI_BEATS_FILE);
  writeFileSync(beatsPath, "# Harbor crane beat\n\nThe harbor crane inspection uses the phrase zephyr-beacon-check.\n");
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
    assert.equal(await page.locator("#clues-beats-ordered-only").isChecked(), true);

    await page.locator("#documents").setInputFiles([
      path.join(root, "samples/talk-outline.md"),
      beatsPath,
    ]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 2);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));

    const orderedFiles = await page.evaluate(() => window.__prompter.orderedStepTitles());
    const orderedText = await page.evaluate(() => document.querySelector("#pane-ordered").innerText);
    assert.ok(
      /AI organized beats\.md|Harbor crane beat|zephyr-beacon-check/.test(orderedText)
        || orderedFiles.some((title) => /Harbor crane beat|zephyr/i.test(title)),
      `${orderedText}\n${orderedFiles.join(" | ")}`,
    );

    await page.fill("#clue-query", "zephyr-beacon-check");
    await page.waitForFunction(() => document.querySelector("#pane-clues").innerText.length > 0);
    const hiddenBeats = await page.evaluate(() => document.querySelector("#pane-clues").innerText);
    assert.doesNotMatch(hiddenBeats, /AI organized beats\.md/);
    assert.doesNotMatch(hiddenBeats, /zephyr-beacon-check/);

    await page.click("#open-setup");
    await page.locator("#clues-beats-ordered-only").uncheck();
    await page.click("#close-setup");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live") && !document.querySelector(".app").classList.contains("setup-open"));
    await page.fill("#clue-query", "zephyr-beacon-check");
    await page.waitForFunction(() => /zephyr-beacon-check|AI organized beats\.md/i.test(document.querySelector("#pane-clues").innerText));
    const shownBeats = await page.evaluate(() => document.querySelector("#pane-clues").innerText);
    assert.match(shownBeats, /AI organized beats\.md|zephyr-beacon-check/);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { AI_BEATS_FILE, clueSourceChunks, hasAiBeats, orderedChunksForWalk } from "../lib/library.js";
import { loadSettings, memoryStorage, saveSettings, SETTINGS_KEY } from "../lib/settings.js";
import { buildSequence } from "../lib/sequence.js";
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
  throw new Error("v32 server did not start");
}

test("Ordered AI beats only defaults on and syncs, including for existing settings", () => {
  const fresh = memoryStorage();
  assert.equal(loadSettings(fresh).orderedAiBeatsOnly, true);

  const existing = memoryStorage({
    [SETTINGS_KEY]: JSON.stringify({ cluesAutoSearch: true, speechLanguage: "en" }),
  });
  assert.equal(loadSettings(existing).orderedAiBeatsOnly, true);

  saveSettings(existing, { orderedAiBeatsOnly: false });
  assert.equal(loadSettings(existing).orderedAiBeatsOnly, false);

  const prefs = nonSecretPreferences(loadSettings(existing));
  assert.equal(prefs.orderedAiBeatsOnly, false);
  const synced = applySyncedPreferences(memoryStorage(), { orderedAiBeatsOnly: true });
  assert.equal(synced.orderedAiBeatsOnly, true);
});

test("Ordered walk keeps only AI beats when they exist, and Clues still sees every resource", () => {
  const chunks = [
    { fileName: "Pasted notes.txt", locator: "paragraph 1", text: "Original note about the spare transformer.", order: 0 },
    { fileName: AI_BEATS_FILE, locator: "Harbor crane beat", text: "Beat rewrite of the spare transformer.", order: 0 },
  ];
  assert.equal(hasAiBeats(chunks), true);
  const walked = orderedChunksForWalk(chunks, { aiBeatsOnly: true });
  assert.deepEqual(walked.map((chunk) => chunk.fileName), [AI_BEATS_FILE]);
  const steps = buildSequence(walked);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].fileName, AI_BEATS_FILE);

  const fallback = orderedChunksForWalk(chunks.slice(0, 1), { aiBeatsOnly: true });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].fileName, "Pasted notes.txt");

  const clues = clueSourceChunks({ cluesMaterial: "same", orderedChunks: chunks });
  assert.equal(clues.length, 2);
});

test("the v32 shell offers Ordered: AI beats only and leaves Clues unfiltered", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v32/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v32"/);
  assert.match(html, /id="ordered-ai-beats-only"/);
  assert.match(html, /id="settings-ordered-ai-beats-only"/);
  assert.match(html, /Ordered: AI beats only/);
  assert.doesNotMatch(html, /clues-beats-ordered-only/);
  assert.doesNotMatch(app, /cluesBeatsOrderedOnly/);
});

test("Ordered steps only through AI beats, and Clues can still find the original notes", async () => {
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
    assert.equal(await page.locator("#ordered-ai-beats-only").isChecked(), true);

    await page.locator("#documents").setInputFiles([path.join(root, "samples/talk-outline.md")]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const fallback = await page.evaluate(() => ({
      hint: document.querySelector("#ordered-beats-hint")?.textContent || "",
      progress: document.querySelector(".step-progress")?.textContent || "",
    }));
    assert.match(fallback.hint, /AI organize/);
    assert.match(fallback.progress, /talk-outline\.md/);

    await page.click("#open-setup");
    await page.locator("#documents").setInputFiles([beatsPath]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 2);
    await page.click("#close-setup");
    await page.waitForFunction(() => !document.querySelector(".app").classList.contains("setup-open"));
    const beatsOnly = await page.evaluate(() => ({
      hint: document.querySelector("#ordered-beats-hint")?.textContent || "",
      progress: document.querySelector(".step-progress")?.textContent || "",
      ordered: document.querySelector("#pane-ordered").innerText,
      steps: window.__prompter.orderedStepTitles(),
    }));
    assert.equal(beatsOnly.hint, "");
    assert.match(beatsOnly.progress, /AI organized beats\.md/);
    assert.doesNotMatch(beatsOnly.progress, /talk-outline\.md/);
    assert.match(beatsOnly.progress, /Step 1 of 1/);
    assert.equal(beatsOnly.steps.length, 1);

    await page.fill("#clue-query", "Riverside");
    await page.waitForFunction(() => /Riverside/i.test(document.querySelector("#pane-clues").innerText));
    const clues = await page.evaluate(() => document.querySelector("#pane-clues").innerText);
    assert.match(clues, /talk-outline\.md|Riverside/);

    await page.click("#open-setup");
    await page.locator("#ordered-ai-beats-only").uncheck();
    await page.click("#close-setup");
    await page.waitForFunction(() => !document.querySelector(".app").classList.contains("setup-open"));
    const allResources = await page.evaluate(() => ({
      progress: document.querySelector(".step-progress")?.textContent || "",
      steps: window.__prompter.orderedStepTitles().length,
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}").orderedAiBeatsOnly,
    }));
    assert.equal(allResources.stored, false);
    assert.ok(allResources.steps > 1, `steps ${allResources.steps}`);
    assert.match(allResources.progress, /talk-outline\.md|AI organized beats\.md/);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

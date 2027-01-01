import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import {
  beatSourceManifest,
  beatsAreStale,
  mergePrepResults,
  prepDocumentsFromChunks,
  splitPrepDocuments,
} from "../lib/prep-sources.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8136;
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

test("prep documents keep every original resource in priority order and skip the beats file", () => {
  const docs = prepDocumentsFromChunks([
    { fileId: "b", fileName: "AI organized beats.md", fileOrder: 2, order: 0, locator: "Beat", text: "Old beat" },
    { fileId: "p2", fileName: "Pasted notes 2.txt", fileOrder: 1, order: 0, locator: "text", text: "Second paste about the harbor crane." },
    { fileId: "p1", fileName: "Pasted notes.txt", fileOrder: 0, order: 0, locator: "text", text: "First paste about the spare transformer." },
  ]);
  assert.deepEqual(docs.map((doc) => doc.name), ["Pasted notes.txt", "Pasted notes 2.txt"]);
  assert.match(docs[1].text, /harbor crane/);
  const manifest = beatSourceManifest(docs);
  assert.equal(beatsAreStale(manifest, docs, { hasBeats: true }), false);
  const edited = prepDocumentsFromChunks([
    { fileId: "p1", fileName: "Pasted notes.txt", fileOrder: 0, order: 0, locator: "text", text: "First paste about the spare transformer." },
    { fileId: "p2", fileName: "Pasted notes 2.txt", fileOrder: 1, order: 0, locator: "text", text: "Second paste changed." },
  ]);
  assert.equal(beatsAreStale(manifest, edited, { hasBeats: true }), true);
});

test("long prep input is split instead of dropped, and merged beats keep each source", () => {
  const docs = [
    { name: "Pasted notes.txt", text: "A".repeat(40) },
    { name: "Pasted notes 2.txt", text: "B".repeat(40) },
  ];
  const batches = splitPrepDocuments(docs, 30);
  assert.equal(batches.length, 4);
  assert.equal(batches.flat().map((doc) => doc.name).includes("Pasted notes 2.txt"), true);
  const merged = mergePrepResults([
    { sourceName: "Pasted notes.txt", markdown: "## First\n- One" },
    { sourceName: "Pasted notes 2.txt", markdown: "## Second\n- Two", guidingQuestions: [{ beatIndex: 0, heading: "Second", questions: ["Why?"] }] },
  ]);
  assert.match(merged.markdown, /Source: Pasted notes\.txt/);
  assert.match(merged.markdown, /Source: Pasted notes 2\.txt/);
  assert.equal(merged.guidingQuestions[0].beatIndex, 1);
});

test("the v32 shell adds the Ordered source switch", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v32/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v32"/);
  assert.match(sw, /lib\/prep-sources\.js/);
  assert.match(app, /ordered-mode-beats/);
  assert.match(app, /AI beats are out of date/);
  assert.match(html, /setup-beats-reorganize/);
});

test("Ordered header switches between AI beats and Original, and stale beats ask to re-organize", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lp-v32-"));
  const beatsPath = path.join(dir, "AI organized beats.md");
  writeFileSync(beatsPath, "## Harbor crane beat\nSource: Pasted notes 2.txt\n\nThe harbor crane inspection is due.\n");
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
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.fill("#paste", "First paste about the spare transformer lead time.");
    await page.click("#add-paste");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    await page.fill("#paste", "Second paste about the harbor crane inspection.");
    await page.click("#add-paste");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 2);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    assert.equal(await page.locator("#ordered-mode-beats").isDisabled(), true);

    await page.click("#open-setup");
    await page.locator("#documents").setInputFiles([beatsPath]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 3);
    await page.click("#close-setup");
    await page.waitForFunction(() => !document.querySelector(".app").classList.contains("setup-open"));
    const beatsView = await page.evaluate(() => ({
      progress: document.querySelector(".step-progress")?.textContent || "",
      beatsPressed: document.querySelector("#ordered-mode-beats")?.getAttribute("aria-pressed"),
      stale: document.querySelector("#beats-stale")?.innerText || "",
    }));
    assert.match(beatsView.progress, /AI organized beats\.md/);
    assert.equal(beatsView.beatsPressed, "true");
    assert.match(beatsView.stale, /AI beats are out of date/);
    assert.match(beatsView.stale, /Re-organize/);

    await page.click("#ordered-mode-original");
    const original = await page.evaluate(() => ({
      progress: document.querySelector(".step-progress")?.textContent || "",
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}").orderedAiBeatsOnly,
      originalPressed: document.querySelector("#ordered-mode-original")?.getAttribute("aria-pressed"),
    }));
    assert.equal(original.stored, false);
    assert.equal(original.originalPressed, "true");
    assert.match(original.progress, /Pasted notes/);

    await page.click("#toggle-fullscreen");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-fullscreen"));
    assert.equal(await page.locator("#ordered-mode-beats").isVisible(), true);
    await page.click("#ordered-mode-beats");
    const backToBeats = await page.evaluate(() => document.querySelector(".step-progress")?.textContent || "");
    assert.match(backToBeats, /AI organized beats\.md/);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8101;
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
  throw new Error("upgrades ui server did not start");
}

test("setup offers library backup, complete slides, webpage links, and an offline listening notice", async () => {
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
    await page.click("#clues-own");
    await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
    await page.locator("#clues-sources").evaluate((node) => { node.open = true; });

    const setup = await page.evaluate(() => ({
      orderedUrl: Boolean(document.querySelector("#webpage-url")),
      cluesUrl: Boolean(document.querySelector("#clues-webpage-url")),
      addOrdered: document.querySelector("#add-webpage")?.textContent || "",
      addClues: document.querySelector("#clues-add-webpage")?.textContent || "",
      exportLibrary: document.querySelector("#export-library")?.textContent || "",
      importLibrary: Boolean(document.querySelector("#import-library")),
      exportSlides: document.querySelector("#setup-export-slides")?.textContent || "",
      setupExportSlides: document.querySelector("#setup-export-slides")?.textContent || "",
      exportNotes: document.querySelector("#setup-export")?.textContent || "",
    }));
    assert.equal(setup.orderedUrl, true);
    assert.equal(setup.cluesUrl, true);
    assert.match(setup.addOrdered, /webpage/i);
    assert.match(setup.addClues, /webpage/i);
    assert.match(setup.exportLibrary, /Export.*backup|library/i);
    assert.equal(setup.importLibrary, true);
    assert.match(setup.exportSlides, /complete slides/i);
    assert.match(setup.setupExportSlides, /complete slides/i);
    assert.match(setup.exportNotes, /Export notes/);

    await page.locator("#documents").setInputFiles([
      path.join(root, "samples/talk-outline.md"),
      path.join(root, "samples/loading-notes.txt"),
    ]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 2);

    const backup = await page.evaluate(async () => window.__prompter.exportLibraryBackup());
    assert.equal(backup.format, "live-prompter-library");
    assert.ok(backup.sets.length >= 1);
    assert.ok(backup.files.length >= 2);

    const slides = await page.evaluate(() => window.__prompter.completeSlidesHtml());
    assert.match(slides, /<!DOCTYPE html>/i);
    const orderedText = await page.evaluate(() => window.__prompter.orderedStepTitles());
    assert.ok(orderedText.length >= 2);
    for (const title of orderedText) {
      assert.match(slides, new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }

    await page.fill("#webpage-url", "javascript:alert(1)");
    await page.click("#add-webpage");
    await page.waitForFunction(() => /http or https/.test(document.querySelector("#webpage-status")?.textContent || ""));
    const webpageStatus = await page.locator("#webpage-status").textContent();
    assert.match(webpageStatus, /http or https/);

    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });
    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const notice = await page.evaluate(() => ({
      hearing: document.querySelector("#offline-listen-notice")?.textContent || "",
      hidden: document.querySelector("#offline-listen-notice")?.hidden,
      alert: document.querySelector("#live-alert")?.textContent || "",
      ordered: document.querySelector("#pane-ordered")?.innerText || "",
      cluesSearch: Boolean(document.querySelector("#clue-query")),
    }));
    assert.equal(notice.hidden, false);
    assert.match(`${notice.hearing} ${notice.alert}`, /connection|internet|offline/i);
    assert.match(`${notice.hearing} ${notice.alert}`, /Ordered/);
    assert.match(`${notice.hearing} ${notice.alert}`, /Clues/);
    assert.match(notice.ordered, /Prev|Next|Step/);
    assert.equal(notice.cluesSearch, true);

    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

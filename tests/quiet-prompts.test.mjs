import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8098;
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
  throw new Error("quiet prompts server did not start");
}

async function prepare(page) {
  await page.addInitScript(() => {
    window.__mic = { recognition: 0, media: 0 };
    class FakeRecognition {
      start() { window.__mic.recognition += 1; }
      stop() {}
      abort() {}
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    const media = navigator.mediaDevices;
    if (media) {
      media.getUserMedia = async () => {
        window.__mic.media += 1;
        throw new Error("microphone should stay off");
      };
    }
    try { localStorage.setItem("lp.installHint", "1"); } catch {}
  });
}

async function loadNotes(page) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  await page.locator("#documents").setInputFiles([
    path.join(root, "samples/talk-outline.md"),
    path.join(root, "samples/loading-notes.txt"),
  ]);
  await page.waitForFunction(() => window.__prompter.fileCount() >= 2);
}

test("prompts open without the microphone, and listening can turn on without losing the place", async () => {
  const server = startServer();
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    const phone = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
    });
    const page = await phone.newPage();
    await prepare(page);
    await loadNotes(page);

    const setupButton = await page.locator("#open-prompts").innerText();
    assert.equal(setupButton, "Open prompts without listening");
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));

    const opened = await page.evaluate(() => ({
      mic: window.__mic,
      live: document.querySelector(".app").classList.contains("is-live"),
      listeningOff: document.querySelector(".app").classList.contains("prompts-quiet"),
      mode: document.querySelector("#listen-mode").textContent,
      strip: document.querySelector("#listening-off").hidden,
      stripText: document.querySelector("#listening-off").innerText,
      setupBg: getComputedStyle(document.querySelector("#open-setup")).backgroundColor,
      hearingHidden: document.querySelector("#hearing-listen").hidden
        || getComputedStyle(document.querySelector("#hearing-listen")).display === "none",
      listenLabel: document.querySelector("#listen").textContent,
      quietHidden: getComputedStyle(document.querySelector("#open-prompts")).display === "none",
      ordered: document.querySelector("#pane-ordered").innerText,
      indicator: document.querySelector("#step-indicator")?.textContent || "",
      search: document.querySelector("#clue-query")?.placeholder || "",
      searchPrimary: document.querySelector("#clue-search")?.classList.contains("is-primary"),
      orderedTop: document.querySelector("#pane-ordered").getBoundingClientRect().top,
      cluesTop: document.querySelector("#pane-clues").getBoundingClientRect().top,
    }));
    assert.equal(opened.mic.recognition, 0);
    assert.equal(opened.mic.media, 0);
    assert.equal(opened.live, true);
    assert.equal(opened.listeningOff, true);
    assert.equal(opened.mode, "Listening off");
    assert.equal(opened.strip, false);
    assert.match(opened.stripText, /Listening off/);
    assert.equal(opened.hearingHidden, true);
    assert.equal(opened.listenLabel, "Start listening");
    assert.equal(opened.quietHidden, true);
    assert.notEqual(opened.setupBg, "rgb(224, 168, 74)");
    assert.match(opened.ordered, /Step 1 of/);
    assert.match(opened.indicator, /Prev or Next/);
    assert.equal(opened.search, "Type a topic");
    assert.equal(opened.searchPrimary, true);
    assert.ok(opened.orderedTop < opened.cluesTop);

    await page.click("#step-next");
    const stepped = await page.evaluate(() => document.querySelector("#pane-ordered").innerText);
    assert.match(stepped, /Step 2 of/);

    await page.fill("#clue-query", "Riverside");
    await page.waitForFunction(() => /Riverside/i.test(document.querySelector("#pane-clues").innerText));
    const searched = await page.evaluate(() => ({
      clues: document.querySelector("#pane-clues").innerText,
      hits: document.querySelectorAll("#pane-clues mark.hit").length,
    }));
    assert.ok(searched.hits > 0, searched.clues.slice(0, 240));

    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen").textContent === "Stop");
    const listening = await page.evaluate(() => ({
      mic: window.__mic,
      mode: document.querySelector("#listen-mode").textContent,
      ordered: document.querySelector("#pane-ordered").innerText,
      clues: document.querySelector("#pane-clues").innerText,
      query: document.querySelector("#clue-query").value,
      listeningOff: document.querySelector(".app").classList.contains("prompts-quiet"),
    }));
    assert.ok(listening.mic.recognition > 0);
    assert.equal(listening.listeningOff, false);
    assert.equal(listening.mode, "Live captions");
    assert.match(listening.ordered, /Step 2 of/);
    assert.equal(listening.query, "Riverside");
    assert.match(listening.clues, /Riverside/i);

    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen-mode").textContent === "Listening off");
    const stopped = await page.evaluate(() => ({
      ordered: document.querySelector("#pane-ordered").innerText,
      clues: document.querySelector("#pane-clues").innerText,
      query: document.querySelector("#clue-query").value,
      listenLabel: document.querySelector("#listen").textContent,
    }));
    assert.equal(stopped.listenLabel, "Start listening");
    assert.match(stopped.ordered, /Step 2 of/);
    assert.equal(stopped.query, "Riverside");
    assert.match(stopped.clues, /Riverside/i);
    await phone.close();

    const timed = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
    });
    const timedPage = await timed.newPage();
    await prepare(timedPage);
    await loadNotes(timedPage);
    await timedPage.click("#advance-timed");
    await timedPage.click("#open-prompts");
    await timedPage.waitForFunction(() => /Next in/.test(document.querySelector("#step-indicator")?.textContent || ""));
    const before = await timedPage.locator("#step-indicator").innerText();
    await timedPage.waitForTimeout(1200);
    const after = await timedPage.locator("#step-indicator").innerText();
    assert.match(before, /^Next in /);
    assert.notEqual(after, before);
    assert.equal(await timedPage.evaluate(() => window.__mic.recognition), 0);
    await timed.close();

    const ipad = await browser.newContext({
      ...devices["iPad Pro 11"],
      viewport: { width: 834, height: 1194 },
    });
    const pad = await ipad.newPage();
    await prepare(pad);
    await loadNotes(pad);
    await pad.click("#open-prompts");
    await pad.waitForFunction(() => document.querySelector(".app").classList.contains("prompts-quiet"));
    const layout = await pad.evaluate(() => ({
      orderedLeft: document.querySelector("#pane-ordered").getBoundingClientRect().left,
      cluesLeft: document.querySelector("#pane-clues").getBoundingClientRect().left,
      mic: window.__mic,
      searchHeight: document.querySelector("#clue-query").getBoundingClientRect().height,
    }));
    assert.ok(layout.orderedLeft < layout.cluesLeft);
    assert.equal(layout.mic.recognition, 0);
    assert.equal(layout.mic.media, 0);
    assert.ok(layout.searchHeight >= 44);
    await ipad.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

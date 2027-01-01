import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8119;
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
  throw new Error("v20 server did not start");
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
    window.__mic = { starts: 0, stops: 0, aborts: 0 };
    class FakeRecognition {
      start() {
        window.__mic.starts += 1;
      }
      stop() {
        window.__mic.stops += 1;
      }
      abort() {
        window.__mic.aborts += 1;
      }
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    try { localStorage.setItem("lp.installHint", "1"); } catch {}
  });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  return { context, page };
}

test("going back to change settings and restarting listening does not freeze", async () => {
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
    await page.locator("#documents").setInputFiles([path.join(root, "samples/talk-outline.md")]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);

    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen")?.textContent === "Stop");
    const started = await page.evaluate(() => window.__prompter.listeningState());
    assert.equal(started.app, true);
    assert.equal(started.listener, true);

    await page.click("#open-setup");
    await page.click("#speech-lang-ru");
    await page.waitForTimeout(200);
    await page.click("#close-setup");
    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen")?.textContent === "Start listening");
    const stopped = await page.evaluate(() => window.__prompter.listeningState());
    assert.equal(stopped.app, false);
    assert.equal(stopped.listener, false);

    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen")?.textContent === "Stop");
    const restarted = await page.evaluate(() => ({
      state: window.__prompter.listeningState(),
      mic: window.__mic,
      mode: document.querySelector("#listen-mode")?.textContent || "",
    }));
    assert.equal(restarted.state.app, true);
    assert.equal(restarted.state.listener, true);
    assert.equal(restarted.mode, "Live captions");
    assert.ok(restarted.mic.starts >= 2);

    await page.click("#open-setup");
    await page.evaluate(() => window.__prompter.openPrompts());
    const afterOpen = await page.evaluate(() => window.__prompter.listeningState());
    assert.equal(afterOpen.app, false);
    assert.equal(afterOpen.listener, false);
    await page.click("#listen");
    await page.waitForFunction(() => document.querySelector("#listen")?.textContent === "Stop");
    const afterRestart = await page.evaluate(() => window.__prompter.listeningState());
    assert.equal(afterRestart.app, true);
    assert.equal(afterRestart.listener, true);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("Ordered keeps full width with no Guiding Qs, and Clues still has hideable Guiding Qs", async () => {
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
    const { context, page } = await openApp(browser, { width: 1194, height: 834 });
    await page.locator("#documents").setInputFiles([path.join(root, "samples/talk-outline.md")]);
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);

    const toggle = page.locator("#include-guiding-questions");
    assert.equal(await toggle.count(), 1);
    assert.equal(await toggle.isChecked(), false);
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await toggle.check();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings") || "{}").includeGuidingQuestions), true);

    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.evaluate(() => window.__prompter.setGuidingQuestions([
      { beatIndex: 0, heading: window.__prompter.orderedStepTitles()[0], questions: ["What is the first decision?"] },
      { beatIndex: 1, heading: window.__prompter.orderedStepTitles()[1], questions: ["What comes after the opening?"] },
    ]));

    const ordered = await page.evaluate(() => {
      const pane = document.querySelector("#pane-ordered");
      const main = pane.querySelector(".ordered-main, .step-card.current") || pane;
      const paneBox = pane.getBoundingClientRect();
      const mainBox = main.getBoundingClientRect();
      return {
        toggle: document.querySelector("#pane-ordered #guiding-qs-toggle"),
        panel: document.querySelector("#pane-ordered #guiding-qs-panel"),
        cluesToggle: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
        paneText: pane.innerText,
        fullWidth: mainBox.width >= paneBox.width - 28,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    assert.equal(ordered.toggle, null);
    assert.equal(ordered.panel, null);
    assert.doesNotMatch(ordered.paneText, /Guiding Qs|Hide Qs|What is the first decision/);
    assert.match(ordered.cluesToggle, /Guiding Qs/);
    assert.equal(ordered.fullWidth, true);
    assert.equal(ordered.overflow, false);

    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);
    const cluesShown = await page.evaluate(() => ({
      button: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
      text: document.querySelector("#clues-guiding-qs-panel")?.innerText || "",
    }));
    assert.match(cluesShown.button, /Hide Qs/);
    assert.match(cluesShown.text, /What is the first decision/);
    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden !== false);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("the shell is v26 and Setup offers Include AI guiding questions for Clues", async () => {
  const html = (await import("node:fs")).readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = (await import("node:fs")).readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(html, /Include AI guiding questions/);
  assert.match(html, /beside or below the Clues cards/);
  assert.doesNotMatch(html, /right side of Ordered and Clues/);
  assert.match(html, /v29/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v29"/);
  assert.match(sw, /lib\/guiding\.js/);
});

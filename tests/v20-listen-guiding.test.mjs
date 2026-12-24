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

test("Ordered guiding questions stay hideable on the right and follow Prev/Next", async () => {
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
    const hidden = await page.evaluate(() => ({
      button: document.querySelector("#guiding-qs-toggle")?.textContent || "",
      panelHidden: document.querySelector("#guiding-qs-panel")?.hidden !== false,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    assert.match(hidden.button, /Guiding Qs/);
    assert.equal(hidden.panelHidden, true);
    assert.equal(hidden.overflow, false);

    await page.click("#guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#guiding-qs-panel")?.hidden === false);
    const empty = await page.evaluate(() => document.querySelector("#guiding-qs-panel")?.innerText || "");
    assert.match(empty, /Include AI guiding questions/);
    assert.match(empty, /AI organize into beats/);

    await page.evaluate(() => window.__prompter.setGuidingQuestions([
      { beatIndex: 0, heading: window.__prompter.orderedStepTitles()[0], questions: ["What is the first decision?"] },
      { beatIndex: 1, heading: window.__prompter.orderedStepTitles()[1], questions: ["What comes after the opening?"] },
    ]));
    await page.waitForFunction(() => /What is the first decision/.test(document.querySelector("#guiding-qs-panel")?.innerText || ""));
    const shown = await page.evaluate(() => {
      const panel = document.querySelector("#guiding-qs-panel");
      const ordered = document.querySelector("#pane-ordered");
      const current = document.querySelector(".step-card.current");
      const next = document.querySelector("#step-next");
      return {
        button: document.querySelector("#guiding-qs-toggle")?.textContent || "",
        badge: document.querySelector("#guiding-qs-toggle")?.innerText || "",
        panelRight: panel.getBoundingClientRect().left >= current.getBoundingClientRect().right - 2,
        nextVisible: next.getBoundingClientRect().width > 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        text: panel.innerText,
      };
    });
    assert.match(shown.button, /Hide Qs/);
    assert.match(shown.badge, /1|2/);
    assert.equal(shown.panelRight, true);
    assert.equal(shown.nextVisible, true);
    assert.equal(shown.overflow, false);
    assert.match(shown.text, /What is the first decision/);
    await page.screenshot({ path: `${shots}/ipad-landscape-guiding-qs-shown.png` });

    await page.click("#step-next");
    await page.waitForFunction(() => /What comes after the opening/.test(document.querySelector("#guiding-qs-panel")?.innerText || ""));
    await page.click("#guiding-qs-panel button, #guiding-qs-panel li");
    const asked = await page.evaluate(() => document.querySelector("#guiding-qs-panel .is-asked, #guiding-qs-panel [aria-pressed='true']") != null);
    assert.equal(asked, true);
    await page.click("#open-setup");
    await page.click("#new-session");
    await page.waitForFunction(() => /Started a fresh session/.test(
      `${document.querySelector("#session-status")?.textContent || ""} ${document.querySelector("#status")?.textContent || ""}`,
    ));
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    if (await page.locator("#guiding-qs-panel").isHidden()) await page.click("#guiding-qs-toggle");
    const resetAsked = await page.evaluate(() => document.querySelector("#guiding-qs-panel .is-asked, #guiding-qs-panel [aria-pressed='true']") != null);
    assert.equal(resetAsked, false);

    await page.click("#guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#guiding-qs-panel")?.hidden !== false);
    const closed = await page.evaluate(() => ({
      button: document.querySelector("#guiding-qs-toggle")?.textContent || "",
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    assert.match(closed.button, /Guiding Qs/);
    assert.equal(closed.overflow, false);
    await page.screenshot({ path: `${shots}/ipad-landscape-guiding-qs-hidden.png` });
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("the shell is v21 and Setup offers Include AI guiding questions", async () => {
  const html = (await import("node:fs")).readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = (await import("node:fs")).readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(html, /Include AI guiding questions/);
  assert.match(html, /v21/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v21"/);
  assert.match(sw, /lib\/guiding\.js/);
});

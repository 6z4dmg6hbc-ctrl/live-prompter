import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8121;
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
  throw new Error("v21 server did not start");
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

test("Clues guiding questions stay hideable on the right and lift the live beat", async () => {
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

    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));

    const hidden = await page.evaluate(() => ({
      cluesButton: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
      orderedButton: document.querySelector("#pane-ordered #guiding-qs-toggle"),
      orderedPanel: document.querySelector("#pane-ordered #guiding-qs-panel"),
      cluesPanelHidden: document.querySelector("#clues-guiding-qs-panel")?.hidden !== false,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    assert.match(hidden.cluesButton, /Guiding Qs/);
    assert.equal(hidden.orderedButton, null);
    assert.equal(hidden.orderedPanel, null);
    assert.equal(hidden.cluesPanelHidden, true);
    assert.equal(hidden.overflow, false);

    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);
    const empty = await page.evaluate(() => document.querySelector("#clues-guiding-qs-panel")?.innerText || "");
    assert.match(empty, /Include AI guiding questions/);
    assert.match(empty, /AI organize into beats/);

    await page.evaluate(() => window.__prompter.setGuidingQuestions([
      { beatIndex: 0, heading: "Why summer peak matters", questions: ["Why does the summer peak matter?"] },
      { beatIndex: 3, heading: "Spare transformer", questions: ["How long is the spare lead time?"] },
      { beatIndex: 5, heading: "Outage window", questions: ["Which outage window should we pick?"] },
    ]));
    await page.evaluate(() => {
      window.__prompter.setTranscript("the spare transformer lead time is sixteen months");
      window.__prompter.refresh();
    });
    await page.waitForFunction(() => /How long is the spare lead time/.test(document.querySelector("#clues-guiding-qs-panel")?.innerText || ""));

    const shown = await page.evaluate(() => {
      const panel = document.querySelector("#clues-guiding-qs-panel");
      const clues = document.querySelector("#pane-clues");
      const cards = clues.querySelector(".stack, .pane-note");
      const firstBeat = panel.querySelector("[data-beat-heading]");
      return {
        button: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
        orderedButton: document.querySelector("#pane-ordered #guiding-qs-toggle"),
        panelRight: panel.getBoundingClientRect().left >= (cards?.getBoundingClientRect().right || 0) - 4,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        text: panel.innerText,
        firstHeading: firstBeat?.getAttribute("data-beat-heading") || "",
        relevant: firstBeat?.classList.contains("is-relevant") === true,
        headings: [...panel.querySelectorAll("[data-beat-heading]")].map((node) => node.getAttribute("data-beat-heading")),
      };
    });
    assert.match(shown.button, /Hide Qs/);
    assert.equal(shown.orderedButton, null);
    assert.equal(shown.panelRight, true);
    assert.equal(shown.overflow, false);
    assert.match(shown.text, /Spare transformer/);
    assert.match(shown.text, /How long is the spare lead time/);
    assert.match(shown.text, /Why summer peak matters/);
    assert.match(shown.text, /Outage window/);
    assert.equal(shown.firstHeading, "Spare transformer");
    assert.equal(shown.relevant, true);
    assert.deepEqual(shown.headings.includes("Why summer peak matters"), true);
    await page.screenshot({ path: `${shots}/ipad-clues-guiding-qs-shown.png` });

    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden !== false);
    const closed = await page.evaluate(() => ({
      button: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    }));
    assert.match(closed.button, /Guiding Qs/);
    assert.equal(closed.overflow, false);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("AI organize on a GitHub Pages host shows the Vercel link instead of Request failed (405)", async () => {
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
    await page.evaluate(() => {
      window.__prompter.forceApiHostname("6z4dmg6hbc-ctrl.github.io");
    });
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.click("#ai-organize");
    await page.waitForFunction(() => /live-prompter-sandy\.vercel\.app/.test(document.querySelector("#ai-prep-status")?.innerText || ""));
    const status = await page.evaluate(() => {
      const node = document.querySelector("#ai-prep-status");
      const link = node?.querySelector("a");
      return {
        text: node?.innerText || "",
        href: link?.getAttribute("href") || "",
      };
    });
    assert.match(status.text, /AI organize/i);
    assert.match(status.text, /https:\/\/live-prompter-sandy\.vercel\.app/);
    assert.doesNotMatch(status.text, /Request failed \(405\)/);
    assert.equal(status.href, "https://live-prompter-sandy.vercel.app");
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("the shell is v23 and Clues markup can host the guiding questions panel", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v23/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v23"/);
  assert.match(app, /clues-guiding-qs-toggle/);
  assert.match(app, /clues-guiding-qs-panel/);
  assert.match(app, /rankGuidingBeatsForClues/);
  assert.doesNotMatch(app, /id = "guiding-qs-toggle"/);
  assert.doesNotMatch(app, /id = "guiding-qs-panel"/);
});

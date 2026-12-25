import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8124;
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
  throw new Error("v24 server did not start");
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

async function openPresenter(page) {
  await page.locator("#documents").setInputFiles([path.join(root, "samples/talk-outline.md")]);
  await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
  await page.click("#open-prompts");
  await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
}

async function paneWidths(page) {
  return page.evaluate(() => {
    const ordered = document.querySelector("#pane-ordered").getBoundingClientRect();
    const clues = document.querySelector("#pane-clues").getBoundingClientRect();
    const panes = document.querySelector("#panes").getBoundingClientRect();
    return {
      ordered: ordered.width,
      clues: clues.width,
      panes: panes.width,
      orderedPct: (ordered.width / panes.width) * 100,
      cluesPct: (clues.width / panes.width) * 100,
    };
  });
}

async function dragDivider(page, selector, deltaX) {
  const handle = page.locator(selector);
  const box = await handle.boundingBox();
  assert.ok(box, `missing divider ${selector}`);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY, { steps: 8 });
  await page.mouse.up();
}

test("the v24 shell adds optional full screen and pane splitters", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /v24/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v24"/);
  assert.match(sw, /lib\/layout\.js/);
  assert.match(html, /id="toggle-fullscreen"/);
  assert.match(html, /Full screen/);
  assert.match(html, /id="exit-fullscreen"/);
  assert.match(html, /id="pane-split-ordered"/);
  assert.match(html, /role="separator"/);
  assert.match(app, /requestFullscreen/);
  assert.match(app, /Escape/);
  assert.match(app, /setPointerCapture/);
  assert.match(css, /touch-action:\s*none/);
  assert.match(css, /\.app\.is-fullscreen/);
});

test("full screen stays off by default, toggles cleanly, and Escape exits", async () => {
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
    await openPresenter(page);

    const initial = await page.evaluate(() => ({
      fullscreen: document.querySelector(".app").classList.contains("is-fullscreen"),
      toggle: document.querySelector("#toggle-fullscreen")?.textContent || "",
      toggleVisible: getComputedStyle(document.querySelector("#toggle-fullscreen")).display !== "none",
      masthead: getComputedStyle(document.querySelector(".masthead")).display !== "none",
      exitHidden: document.querySelector("#exit-fullscreen")?.hidden !== false,
    }));
    assert.equal(initial.fullscreen, false);
    assert.equal(initial.toggle, "Full screen");
    assert.equal(initial.toggleVisible, true);
    assert.equal(initial.masthead, true);
    assert.equal(initial.exitHidden, true);

    await page.click("#toggle-fullscreen");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-fullscreen"));
    const on = await page.evaluate(() => ({
      fullscreen: document.querySelector(".app").classList.contains("is-fullscreen"),
      toggle: document.querySelector("#toggle-fullscreen")?.textContent || "",
      masthead: getComputedStyle(document.querySelector(".masthead")).display !== "none",
      exit: document.querySelector("#exit-fullscreen")?.textContent || "",
      exitVisible: document.querySelector("#exit-fullscreen")?.hidden === false
        && getComputedStyle(document.querySelector("#exit-fullscreen")).display !== "none",
      listen: document.querySelector("#listen")?.textContent || "",
      listenVisible: getComputedStyle(document.querySelector("#listen")).display !== "none",
    }));
    assert.equal(on.fullscreen, true);
    assert.match(on.toggle, /Exit full screen/);
    assert.equal(on.masthead, false);
    assert.equal(on.exit, "Exit full screen");
    assert.equal(on.exitVisible, true);
    assert.equal(on.listenVisible, true);
    await page.screenshot({ path: `${shots}/ipad-fullscreen-on.png` });

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".app").classList.contains("is-fullscreen"));
    const escaped = await page.evaluate(() => ({
      fullscreen: document.querySelector(".app").classList.contains("is-fullscreen"),
      toggle: document.querySelector("#toggle-fullscreen")?.textContent || "",
      masthead: getComputedStyle(document.querySelector(".masthead")).display !== "none",
    }));
    assert.equal(escaped.fullscreen, false);
    assert.equal(escaped.toggle, "Full screen");
    assert.equal(escaped.masthead, true);

    await page.click("#toggle-fullscreen");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-fullscreen"));
    await page.click("#exit-fullscreen");
    await page.waitForFunction(() => !document.querySelector(".app").classList.contains("is-fullscreen"));
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("Ordered and Clues divider resizes, clamps, persists, and resets on double-click", async () => {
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
    await openPresenter(page);

    const divider = page.locator("#pane-split-ordered");
    await divider.waitFor({ state: "visible" });
    const handle = await divider.evaluate((node) => ({
      role: node.getAttribute("role"),
      tabIndex: node.tabIndex,
      width: node.getBoundingClientRect().width,
      touchAction: getComputedStyle(node).touchAction,
    }));
    assert.equal(handle.role, "separator");
    assert.equal(handle.tabIndex, 0);
    assert.ok(handle.width >= 14);
    assert.equal(handle.touchAction, "none");

    const before = await paneWidths(page);
    await dragDivider(page, "#pane-split-ordered", 140);
    const widerOrdered = await paneWidths(page);
    assert.ok(widerOrdered.ordered > before.ordered + 40, `ordered ${widerOrdered.ordered} vs ${before.ordered}`);
    const stored = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit")));
    assert.ok(stored > 50);
    assert.ok(stored <= 78);
    await page.screenshot({ path: `${shots}/ipad-pane-split-ordered.png` });

    await dragDivider(page, "#pane-split-ordered", 800);
    const clamped = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit")));
    assert.equal(clamped, 78);
    const clampedWidths = await paneWidths(page);
    assert.ok(clampedWidths.cluesPct > 15);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const restored = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit")));
    assert.equal(restored, 78);
    const restoredWidths = await paneWidths(page);
    assert.ok(restoredWidths.orderedPct > restoredWidths.cluesPct);

    await page.locator("#pane-split-ordered").dblclick();
    const reset = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit") || "50"));
    assert.equal(reset, 50);
    const resetWidths = await paneWidths(page);
    assert.ok(Math.abs(resetWidths.ordered - resetWidths.clues) < 40);

    await page.locator("#pane-split-ordered").focus();
    await page.keyboard.press("ArrowLeft");
    const nudged = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit")));
    assert.ok(nudged < 50);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("Clues and Guiding Qs divider resizes, clamps, persists, and resets on double-click", async () => {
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
    await openPresenter(page);
    await page.evaluate(async () => {
      await window.__prompter.setGuidingQuestions([
        { beatIndex: 0, heading: "Opening", questions: ["What should we decide today?"] },
      ]);
    });
    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);

    const divider = page.locator("#pane-split-guiding");
    await divider.waitFor({ state: "visible" });
    const handle = await divider.evaluate((node) => ({
      role: node.getAttribute("role"),
      width: node.getBoundingClientRect().width,
      touchAction: getComputedStyle(node).touchAction,
    }));
    assert.equal(handle.role, "separator");
    assert.ok(handle.width >= 14);
    assert.equal(handle.touchAction, "none");

    const before = await page.evaluate(() => document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect().width);
    await dragDivider(page, "#pane-split-guiding", -80);
    const after = await page.evaluate(() => document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect().width);
    assert.ok(after > before + 20, `guiding ${after} vs ${before}`);
    const stored = await page.evaluate(() => Number(localStorage.getItem("lp.guidingSplit")));
    assert.ok(stored >= 24 && stored <= 60);

    await dragDivider(page, "#pane-split-guiding", -600);
    const clamped = await page.evaluate(() => Number(localStorage.getItem("lp.guidingSplit")));
    assert.equal(clamped, 60);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.evaluate(async () => {
      await window.__prompter.setGuidingQuestions([
        { beatIndex: 0, heading: "Opening", questions: ["What should we decide today?"] },
      ]);
    });
    if (await page.locator("#clues-guiding-qs-toggle").innerText() === "Guiding Qs") {
      await page.click("#clues-guiding-qs-toggle");
    }
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);
    const restored = await page.evaluate(() => Number(localStorage.getItem("lp.guidingSplit")));
    assert.equal(restored, 60);

    await page.locator("#pane-split-guiding").dblclick();
    const reset = await page.evaluate(() => Number(localStorage.getItem("lp.guidingSplit") || "38"));
    assert.equal(reset, 38);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

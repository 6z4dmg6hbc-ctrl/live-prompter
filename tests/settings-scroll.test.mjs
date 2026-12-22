import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { chromium, devices } from "playwright-core";

const port = 8097;
const base = `http://127.0.0.1:${port}/`;

function startServer() {
  return spawn("python3", ["scripts/serve.py", "--port", String(port)], {
    cwd: new URL("..", import.meta.url),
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
  throw new Error("settings scroll server did not start");
}

async function swipeUp(page) {
  const session = await page.context().newCDPSession(page);
  const viewport = page.viewportSize();
  const x = Math.round(viewport.width / 2);
  const y1 = Math.round(viewport.height - 90);
  const y2 = Math.round(viewport.height * 0.28);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y1 }] });
  for (let step = 1; step <= 8; step += 1) {
    const y = Math.round(y1 + ((y2 - y1) * step) / 8);
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function openLongSetup(page) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
  await page.click("#clues-own");
  await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
  await page.locator("#clues-sources").evaluate((node) => { node.open = true; });
}

async function scrollState(page, live) {
  return page.evaluate((isLive) => {
    const scroller = isLive ? document.querySelector("#setup-panel") : document.querySelector("#stage");
    const last = document.querySelector(isLive ? "#import-library" : "#export-slides");
    const quiet = document.querySelector("#open-prompts").getBoundingClientRect();
    const rect = last.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    return {
      overflowY: getComputedStyle(scroller).overflowY,
      clientHeight: scroller.clientHeight,
      scrollHeight: scroller.scrollHeight,
      scrollTop: scroller.scrollTop,
      lastTop: Math.round(rect.top),
      lastBottom: Math.round(rect.bottom),
      quietTop: Math.round(quiet.top),
      quietBottom: Math.round(quiet.bottom),
      scrollerBottom: Math.round(scrollerRect.bottom),
      viewport: window.innerHeight,
      live: document.querySelector(".app").classList.contains("is-live"),
      setupOpen: document.querySelector(".app").classList.contains("setup-open"),
      panesHidden: getComputedStyle(document.querySelector("#panes")).display === "none",
    };
  }, live);
}

async function assertScrollsToBottom(page, live, label) {
  const before = await scrollState(page, live);
  assert.equal(before.overflowY, "auto", `${label}: settings scroller overflow`);
  if (before.scrollHeight > before.clientHeight + 40) {
    await swipeUp(page);
    await page.waitForTimeout(150);
    const afterSwipe = await scrollState(page, live);
    assert.ok(afterSwipe.scrollTop > before.scrollTop + 20, `${label}: touch swipe did not scroll settings: ${JSON.stringify({ before, afterSwipe })}`);
    await page.evaluate((isLive) => {
      const scroller = isLive ? document.querySelector("#setup-panel") : document.querySelector("#stage");
      scroller.scrollTop = scroller.scrollHeight;
    }, live);
  }
  const bottom = await scrollState(page, live);
  if (bottom.scrollHeight > bottom.clientHeight + 2) {
    assert.ok(bottom.scrollTop >= bottom.scrollHeight - bottom.clientHeight - 2, `${label}: did not reach the bottom: ${JSON.stringify(bottom)}`);
  }
  assert.ok(bottom.lastBottom <= bottom.viewport + 1, `${label}: last settings control stayed below the screen: ${JSON.stringify(bottom)}`);
  assert.ok(bottom.lastTop >= 0, `${label}: last settings control was above the screen: ${JSON.stringify(bottom)}`);
  assert.ok(bottom.lastBottom <= bottom.scrollerBottom + 1, `${label}: last settings control was outside the scroller: ${JSON.stringify(bottom)}`);
  if (!live) {
    assert.ok(bottom.quietBottom <= bottom.viewport + 1 && bottom.quietTop >= 0, `${label}: open-without-listening stayed off screen: ${JSON.stringify(bottom)}`);
  }
}

test("settings scroll to the bottom on iPhone and iPad, before and during listening", async () => {
  const server = startServer();
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });

    const cases = [
      { label: "iPhone Safari", device: devices["iPhone 14"], viewport: { width: 390, height: 844 }, standalone: false },
      { label: "iPhone Home Screen", device: devices["iPhone 14"], viewport: { width: 390, height: 844 }, standalone: true },
      { label: "iPad Safari", device: devices["iPad Pro 11"], viewport: { width: 834, height: 1194 }, standalone: false },
      { label: "iPad Home Screen", device: devices["iPad Pro 11"], viewport: { width: 834, height: 1194 }, standalone: true },
    ];

    for (const item of cases) {
      const context = await browser.newContext({
        ...item.device,
        viewport: item.viewport,
        hasTouch: true,
        isMobile: true,
      });
      const page = await context.newPage();
      await page.addInitScript((standalone) => {
        class FakeRecognition { start() {} stop() {} abort() {} }
        window.webkitSpeechRecognition = FakeRecognition;
        window.SpeechRecognition = FakeRecognition;
        try { localStorage.setItem("lp.installHint", "1"); } catch {}
        if (standalone) Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
      }, item.standalone);

      await openLongSetup(page);
      await assertScrollsToBottom(page, false, `${item.label} before listening`);

      await page.evaluate(() => { document.querySelector("#stage").scrollTop = 0; });
      await page.click("#listen");
      await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
      await page.click("#open-setup");
      await page.waitForFunction(() => document.querySelector(".app").classList.contains("setup-open"));
      await openLongSetupKeepLive(page);
      await assertScrollsToBottom(page, true, `${item.label} while listening`);

      await page.click("#close-setup");
      const closed = await page.evaluate(() => ({
        setupOpen: document.querySelector(".app").classList.contains("setup-open"),
        live: document.querySelector(".app").classList.contains("is-live"),
        setupDisplay: getComputedStyle(document.querySelector("#setup-panel")).display,
        panesDisplay: getComputedStyle(document.querySelector("#panes")).display,
      }));
      assert.equal(closed.setupOpen, false, `${item.label}: setup stayed open`);
      assert.equal(closed.live, true, `${item.label}: closing setup left the live view`);
      assert.equal(closed.setupDisplay, "none", `${item.label}: setup panel stayed visible`);
      assert.notEqual(closed.panesDisplay, "none", `${item.label}: panes did not return`);
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

async function openLongSetupKeepLive(page) {
  await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
  await page.click("#clues-own");
  await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
  await page.locator("#clues-sources").evaluate((node) => { node.open = true; });
  await page.evaluate(() => { document.querySelector("#setup-panel").scrollTop = 0; });
}

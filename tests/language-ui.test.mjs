import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import test from "node:test";
import { chromium, devices } from "playwright-core";

const port = 8099;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";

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
  throw new Error("language ui server did not start");
}

async function openApp(browser, device, viewport) {
  const context = await browser.newContext({
    ...device,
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

async function listenBox(page) {
  return page.locator("#listen").evaluate((button) => {
    const box = button.getBoundingClientRect();
    return { width: box.width, height: box.height, label: button.textContent };
  });
}

test("language setting, Russian clues, and the smaller Start listening button", async () => {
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

    const phone = await openApp(browser, devices["iPhone 14"], { width: 390, height: 844 });
    const page = phone.page;
    assert.equal(await page.locator("#speech-lang-en").getAttribute("aria-checked"), "true");
    await page.locator("#speech-settings").scrollIntoViewIfNeeded();
    await page.click("#speech-lang-both");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings")).speechLanguage), "both");
    assert.equal(await page.locator("#speech-lang-note").isHidden(), false);
    await page.locator("#speech-settings").screenshot({ path: `${shots}/iphone-v12-language.png` });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    assert.equal(await page.locator("#speech-lang-both").getAttribute("aria-checked"), "true");

    const setupListen = await listenBox(page);
    assert.equal(setupListen.label, "Start listening");
    assert.ok(setupListen.height >= 44, `setup height ${setupListen.height}`);
    assert.ok(setupListen.height < 56, `setup height ${setupListen.height}`);
    assert.ok(setupListen.width < 280, `setup width ${setupListen.width}`);
    await page.locator("#listen").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/iphone-v12-setup-listen.png` });

    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.fill("#paste", "Подключение трансформатора нужно закончить до пятницы. Он будет говорить о резервном питании.");
    await page.click("#add-paste");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.fill("#clue-query", "подключения");
    await page.waitForFunction(() => /Подключение трансформатора/.test(document.querySelector("#pane-clues").innerText));
    const highlighted = await page.locator("#pane-clues mark.hit").allTextContents();
    assert.ok(highlighted.some((word) => /подключ/i.test(word)), highlighted.join(", "));
    await page.waitForFunction(() => {
      const card = document.querySelector("#pane-clues .card");
      return card && getComputedStyle(card).opacity === "1";
    });
    await page.locator("#pane-clues").screenshot({ path: `${shots}/iphone-v12-clues-russian.png` });

    const liveListen = await listenBox(page);
    assert.ok(liveListen.height >= 44, `live height ${liveListen.height}`);
    assert.ok(liveListen.height < 52, `live height ${liveListen.height}`);
    assert.ok(liveListen.width < 280, `live width ${liveListen.width}`);
    const exportBox = await page.locator("#export").boundingBox();
    const listenLive = await page.locator("#listen").boundingBox();
    assert.ok(listenLive.x + listenLive.width <= exportBox.x + 1, "live Start listening overlaps Export");
    await page.screenshot({ path: `${shots}/iphone-v12-live-listen.png` });
    await phone.context.close();

    const landscape = await openApp(browser, devices["iPhone 14"], { width: 844, height: 390 });
    const landSetup = await listenBox(landscape.page);
    assert.ok(landSetup.height >= 44);
    assert.ok(landSetup.width < 400);
    await landscape.page.click("#open-prompts");
    await landscape.page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const landLive = await listenBox(landscape.page);
    assert.ok(landLive.height >= 44);
    assert.ok(landLive.width < 400);
    await landscape.context.close();

    const ipad = await openApp(browser, devices["iPad Pro 11"], { width: 834, height: 1194 });
    const ipadSetup = await listenBox(ipad.page);
    assert.ok(ipadSetup.height >= 44);
    assert.ok(ipadSetup.height < 56);
    assert.ok(ipadSetup.width < 280);
    await ipad.page.click("#open-prompts");
    await ipad.page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const ipadLive = await listenBox(ipad.page);
    assert.ok(ipadLive.height >= 44);
    assert.ok(ipadLive.width < 280);
    await ipad.context.close();
  } finally {
    await browser?.close();
    server.kill();
  }
});

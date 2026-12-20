import { spawn } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 8093;
const shots = path.join(root, "docs", "screenshots");
const artifacts = "/opt/cursor/artifacts";
const transcript =
  "Good morning. Last July the Riverside tie reached one hundred twelve MVA. I plan to run the transformer at ninety five percent of nameplate through August. Should we approve the outage window?";

function startServer() {
  return spawn("python3", ["scripts/serve.py", "--port", String(port)], { cwd: root, stdio: "inherit" });
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Server did not answer at ${url}`);
}

async function saveShot(page, name) {
  const file = path.join(shots, name);
  await page.screenshot({ path: file });
  await copyFile(file, path.join(artifacts, name));
  return file;
}

async function applyInsets(page, insets) {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setSafeAreaInsetsOverride", { insets });
}

async function prepare(page) {
  await page.addInitScript(() => {
    class FakeRecognition {
      start() {}
      stop() {}
      abort() {}
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    try {
      localStorage.setItem("lp.installHint", "1");
    } catch {
      // about:blank has no storage.
    }
  });
}

async function loadTalk(page, base) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  const grok = await page.evaluate(() => ({
    suggestions: Boolean(document.querySelector("#pane-suggestions, #update-now, #api-key, #frequency, #mode-ordered, #mode-clues")),
    text: document.body.innerText,
  }));
  if (grok.suggestions || /Grok suggestions|Update now|Grok API key/.test(grok.text)) {
    throw new Error("Grok UI was still on the page");
  }
  await page.locator("#documents").setInputFiles([
    path.join(root, "samples/talk-outline.md"),
    path.join(root, "samples/loading-notes.txt"),
    path.join(root, "samples/figures.csv"),
  ]);
  await page.waitForFunction(() => window.__prompter.fileCount() >= 3);
  await page.evaluate((spoken) => {
    window.__prompter.setPrep("Decide the Riverside outage window", "Ops managers");
    window.__prompter.collapseSources();
    window.__prompter.setTranscript(spoken);
  }, transcript);
  await page.click("#listen");
  await page.waitForFunction(() => {
    const snap = window.__prompter.snapshot();
    return snap.live && snap.listenLabel === "Stop" && /Step \d+ of \d+/.test(snap.ordered) && /112|MVA|80 percent/.test(snap.clues);
  });
  await page.waitForTimeout(400);
}

async function metrics(page) {
  return page.evaluate(() => {
    const box = (selector) => {
      const node = document.querySelector(selector);
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        top: Math.round(rect.top),
        left: Math.round(rect.left),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        display: style.display,
        overflow: style.overflow,
      };
    };
    return {
      setup: getComputedStyle(document.querySelector("#setup-panel")).display,
      ordered: box("#pane-ordered"),
      clues: box("#pane-clues"),
      panes: box("#panes"),
      paddingTop: getComputedStyle(document.querySelector(".app")).paddingTop,
      paddingBottom: getComputedStyle(document.querySelector(".app")).paddingBottom,
      label: document.querySelector("#listen").textContent,
      live: document.querySelector(".app").classList.contains("is-live"),
      grok: Boolean(document.querySelector("#pane-suggestions, #update-now, #api-key, .live-mode, #mode-ordered")),
      search: Boolean(document.querySelector("#clue-query")),
      hits: document.querySelectorAll("#pane-clues mark.hit").length,
      orderedText: document.querySelector("#pane-ordered").innerText,
      cluesText: document.querySelector("#pane-clues").innerText,
    };
  });
}

function assertBothVisible(view, label, { sideBySide }) {
  if (view.setup !== "none") throw new Error(`${label}: setup was still visible`);
  if (view.grok) throw new Error(`${label}: Grok UI was still present`);
  if (view.label !== "Stop" || !view.live) throw new Error(`${label}: not listening`);
  if (view.ordered.display === "none" || view.clues.display === "none") {
    throw new Error(`${label}: a pane was hidden: ${JSON.stringify(view)}`);
  }
  const minHeight = sideBySide && view.panes.height < 220 ? 180 : 120;
  if (view.ordered.height < minHeight || view.clues.height < minHeight) {
    throw new Error(`${label}: a pane was a sliver: ${JSON.stringify({ ordered: view.ordered, clues: view.clues })}`);
  }
  if (!/ordered/i.test(view.orderedText) || !/Step \d+ of \d+/.test(view.orderedText)) {
    throw new Error(`${label}: Ordered pane was incomplete: ${view.orderedText.slice(0, 240)}`);
  }
  if (!view.search || view.hits < 1) throw new Error(`${label}: Clues search or highlights missing`);
  if (sideBySide) {
    if (view.ordered.left >= view.clues.left) throw new Error(`${label}: Ordered was not left of Clues`);
    if (view.ordered.width < 160 || view.clues.width < 160) {
      throw new Error(`${label}: columns were too narrow: ${view.ordered.width} / ${view.clues.width}`);
    }
  } else if (view.ordered.top >= view.clues.top) {
    throw new Error(`${label}: Ordered was not above Clues`);
  }
}

async function main() {
  await mkdir(shots, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  const server = startServer();
  const base = `http://127.0.0.1:${port}/`;
  let browser;
  try {
    await waitFor(base);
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
    await applyInsets(page, { top: 47, left: 0, bottom: 34, right: 0 });
    await loadTalk(page, base);
    const iphone = await metrics(page);
    if (parseFloat(iphone.paddingTop) < 47 || parseFloat(iphone.paddingBottom) < 34) {
      throw new Error(`Safe area was not applied: ${iphone.paddingTop} ${iphone.paddingBottom}`);
    }
    assertBothVisible(iphone, "iPhone portrait", { sideBySide: false });
    const iphoneShot = await saveShot(page, "iphone-live-portrait.png");

    await page.click("#open-setup");
    await page.click("#clues-own");
    await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
    await page.locator("#clues-documents").setInputFiles([path.join(root, "samples/clues-notes.txt")]);
    await page.waitForFunction(() => window.__prompter.snapshot().cluesFiles.includes("clues-notes.txt"));
    const orderedStill = await page.evaluate(() => window.__prompter.snapshot().files);
    if (!orderedStill.includes("talk-outline.md") || orderedStill.includes("clues-notes.txt")) {
      throw new Error(`Clues upload changed the Ordered set: ${orderedStill.join(", ")}`);
    }
    await page.evaluate(() => {
      window.__prompter.setTranscript("The harbor crane inspection is due in March.");
      window.__prompter.refresh();
    });
    await page.waitForFunction(() => /harbor crane/i.test(window.__prompter.snapshot().clues));
    if (/16 months/.test(await page.locator("#pane-clues").innerText())) {
      throw new Error("Clues search still used the Ordered material");
    }
    await page.click("#close-setup");
    await phone.close();

    const landscapePhone = await browser.newContext({
      ...devices["iPhone 14 landscape"],
      viewport: { width: 844, height: 390 },
    });
    const land = await landscapePhone.newPage();
    await prepare(land);
    await applyInsets(land, { top: 0, left: 47, bottom: 21, right: 47 });
    await loadTalk(land, base);
    const iphoneLand = await metrics(land);
    assertBothVisible(iphoneLand, "iPhone landscape", { sideBySide: true });
    const iphoneLandShot = await saveShot(land, "iphone-live-landscape.png");
    await landscapePhone.close();

    const ipad = await browser.newContext({
      ...devices["iPad Pro 11"],
      viewport: { width: 834, height: 1194 },
    });
    const pad = await ipad.newPage();
    await prepare(pad);
    await applyInsets(pad, { top: 24, left: 0, bottom: 20, right: 0 });
    await loadTalk(pad, base);
    const portrait = await metrics(pad);
    assertBothVisible(portrait, "iPad portrait", { sideBySide: true });
    const portraitShot = await saveShot(pad, "ipad-live-portrait.png");
    await pad.setViewportSize({ width: 1194, height: 834 });
    await applyInsets(pad, { top: 24, left: 0, bottom: 20, right: 0 });
    await pad.waitForTimeout(200);
    const wide = await metrics(pad);
    assertBothVisible(wide, "iPad landscape", { sideBySide: true });
    const landscapeShot = await saveShot(pad, "ipad-live-landscape.png");
    await ipad.close();

    console.log(JSON.stringify({
      iphoneShot,
      iphoneLandShot,
      portraitShot,
      landscapeShot,
      iphone,
      iphoneLand,
      portrait,
      wide,
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

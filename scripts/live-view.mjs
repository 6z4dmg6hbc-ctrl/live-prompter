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

async function loadNotes(page, base) {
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
}

async function loadTalk(page, base) {
  await loadNotes(page, base);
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
    await loadNotes(page, base);
    await page.evaluate(() => {
      window.__prompter.setTranscript("");
      document.querySelector("#stage").scrollTop = document.querySelector("#stage").scrollHeight;
    });
    const setupQuiet = await page.evaluate(() => {
      const button = document.querySelector("#open-prompts").getBoundingClientRect();
      return {
        label: document.querySelector("#open-prompts").textContent,
        top: Math.round(button.top),
        bottom: Math.round(button.bottom),
        viewport: window.innerHeight,
      };
    });
    if (setupQuiet.label !== "Open prompts without listening" || setupQuiet.bottom > setupQuiet.viewport + 1 || setupQuiet.top < 0) {
      throw new Error(`Setup did not show the no-listening button: ${JSON.stringify(setupQuiet)}`);
    }
    const setupQuietShot = await saveShot(page, "iphone-setup-open-prompts.png");
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("prompts-quiet"));
    await page.fill("#clue-query", "Riverside");
    await page.waitForFunction(() => /Riverside/i.test(document.querySelector("#pane-clues").innerText));
    await page.waitForTimeout(450);
    const quietPhone = await page.evaluate(() => ({
      mode: document.querySelector("#listen-mode").textContent,
      indicator: document.querySelector("#step-indicator")?.textContent || "",
      listen: document.querySelector("#listen").textContent,
      hearing: document.querySelector("#hearing-listen").textContent,
      orderedTop: document.querySelector("#pane-ordered").getBoundingClientRect().top,
      cluesTop: document.querySelector("#pane-clues").getBoundingClientRect().top,
      cardOpacity: getComputedStyle(document.querySelector("#pane-clues .card")).opacity,
      setupBg: getComputedStyle(document.querySelector("#open-setup")).backgroundColor,
    }));
    if (quietPhone.mode !== "Listening off" || quietPhone.listen !== "Start listening" || quietPhone.hearing !== "Start listening") {
      throw new Error(`iPhone quiet prompts were incomplete: ${JSON.stringify(quietPhone)}`);
    }
    if (!/Prev or Next/.test(quietPhone.indicator) || quietPhone.orderedTop >= quietPhone.cluesTop) {
      throw new Error(`iPhone quiet Ordered layout failed: ${JSON.stringify(quietPhone)}`);
    }
    if (quietPhone.cardOpacity !== "1" || quietPhone.setupBg === "rgb(224, 168, 74)") {
      throw new Error(`iPhone quiet prompts were not readable: ${JSON.stringify(quietPhone)}`);
    }
    const quietPhoneShot = await saveShot(page, "iphone-prompts-quiet.png");
    await phone.close();

    const quietPadContext = await browser.newContext({
      ...devices["iPad Pro 11"],
      viewport: { width: 834, height: 1194 },
    });
    const quietPad = await quietPadContext.newPage();
    await prepare(quietPad);
    await applyInsets(quietPad, { top: 24, left: 0, bottom: 20, right: 0 });
    await loadNotes(quietPad, base);
    await quietPad.evaluate(() => window.__prompter.setTranscript(""));
    await quietPad.click("#open-prompts");
    await quietPad.waitForFunction(() => document.querySelector(".app").classList.contains("prompts-quiet"));
    await quietPad.fill("#clue-query", "Riverside");
    await quietPad.waitForFunction(() => /Riverside/i.test(document.querySelector("#pane-clues").innerText));
    await quietPad.waitForTimeout(450);
    const quietPadLayout = await quietPad.evaluate(() => ({
      mode: document.querySelector("#listen-mode").textContent,
      orderedLeft: document.querySelector("#pane-ordered").getBoundingClientRect().left,
      cluesLeft: document.querySelector("#pane-clues").getBoundingClientRect().left,
    }));
    if (quietPadLayout.mode !== "Listening off" || quietPadLayout.orderedLeft >= quietPadLayout.cluesLeft) {
      throw new Error(`iPad quiet prompts were incomplete: ${JSON.stringify(quietPadLayout)}`);
    }
    const quietPadShot = await saveShot(quietPad, "ipad-prompts-quiet.png");
    await quietPadContext.close();

    const phoneLive = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
    });
    const livePage = await phoneLive.newPage();
    await prepare(livePage);
    await applyInsets(livePage, { top: 47, left: 0, bottom: 34, right: 0 });
    await loadTalk(livePage, base);
    const iphone = await metrics(livePage);
    if (parseFloat(iphone.paddingTop) < 47 || parseFloat(iphone.paddingBottom) < 34) {
      throw new Error(`Safe area was not applied: ${iphone.paddingTop} ${iphone.paddingBottom}`);
    }
    assertBothVisible(iphone, "iPhone portrait", { sideBySide: false });
    const portraitClip = await livePage.evaluate(() => {
      const card = document.querySelector(".step-card.current").getBoundingClientRect();
      const scroll = document.querySelector(".step-scroll").getBoundingClientRect();
      return { cardBottom: Math.round(card.bottom), scrollBottom: Math.round(scroll.bottom) };
    });
    if (portraitClip.cardBottom > portraitClip.scrollBottom + 1) {
      throw new Error(`iPhone portrait clipped the current Ordered point: ${JSON.stringify(portraitClip)}`);
    }
    const iphoneShot = await saveShot(livePage, "iphone-live-portrait.png");

    await livePage.click("#open-setup");
    await livePage.evaluate(() => { document.querySelector("#setup-panel").scrollTop = 0; });
    const setupShot = await saveShot(livePage, "iphone-setup-top.png");
    await livePage.click("#clues-own");
    await livePage.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
    await livePage.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await livePage.locator("#clues-sources").evaluate((node) => { node.open = true; });
    await livePage.evaluate(() => {
      const panel = document.querySelector("#setup-panel");
      panel.scrollTop = panel.scrollHeight;
    });
    const setupBottom = await livePage.evaluate(() => {
      const last = document.querySelector("#import-library").getBoundingClientRect();
      return { top: Math.round(last.top), bottom: Math.round(last.bottom), viewport: window.innerHeight };
    });
    if (setupBottom.bottom > setupBottom.viewport + 1 || setupBottom.top < 0) {
      throw new Error(`Setup did not scroll to the last action: ${JSON.stringify(setupBottom)}`);
    }
    const setupBottomShot = await saveShot(livePage, "iphone-setup-bottom.png");
    await livePage.evaluate(() => { document.querySelector("#setup-panel").scrollTop = 0; });
    await livePage.locator("#ordered-settings").scrollIntoViewIfNeeded();
    const setupColorsShot = await saveShot(livePage, "iphone-setup-colors.png");
    await livePage.locator("#ordered-sources").scrollIntoViewIfNeeded();
    const orderedSetupShot = await saveShot(livePage, "iphone-setup-ordered.png");
    await livePage.fill("#paste", "Opening\n\nState last July's peak.\n\nThen name the 80 percent limit.\n\nAsk for the outage window.");
    await livePage.click('[data-paste-toggle="paste"]');
    await livePage.waitForFunction(() => document.querySelector("#paste").classList.contains("is-expanded"));
    const pasteHeight = await livePage.locator("#paste").evaluate((node) => node.getBoundingClientRect().height);
    if (pasteHeight < 420) throw new Error(`Expanded paste box was still short: ${pasteHeight}`);
    await livePage.locator("#add-paste").scrollIntoViewIfNeeded();
    const pasteControls = await livePage.evaluate(() => {
      const visible = (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.height > 0;
      };
      return {
        collapse: document.querySelector('[data-paste-toggle="paste"]').textContent,
        collapseVisible: visible('[data-paste-toggle="paste"]'),
        addVisible: visible("#add-paste"),
      };
    });
    if (pasteControls.collapse !== "Collapse" || !pasteControls.collapseVisible || !pasteControls.addVisible) {
      throw new Error(`Expanded paste controls were hidden: ${JSON.stringify(pasteControls)}`);
    }
    const pasteShot = await saveShot(livePage, "iphone-paste-expanded.png");
    await livePage.click('[data-paste-toggle="paste"]');
    await livePage.locator("#clues-sources").scrollIntoViewIfNeeded();
    const cluesSetupShot = await saveShot(livePage, "iphone-setup-clues.png");
    await livePage.fill("#paste", "");
    await livePage.locator("#clues-documents").setInputFiles([path.join(root, "samples/clues-notes.txt")]);
    await livePage.waitForFunction(() => window.__prompter.snapshot().cluesFiles.includes("clues-notes.txt"));
    const orderedStill = await livePage.evaluate(() => window.__prompter.snapshot().files);
    if (!orderedStill.includes("talk-outline.md") || orderedStill.includes("clues-notes.txt")) {
      throw new Error(`Clues upload changed the Ordered set: ${orderedStill.join(", ")}`);
    }
    await livePage.evaluate(() => {
      window.__prompter.setTranscript("The harbor crane inspection is due in March.");
      window.__prompter.refresh();
    });
    await livePage.waitForFunction(() => /harbor crane/i.test(window.__prompter.snapshot().clues));
    if (/16 months/.test(await livePage.locator("#pane-clues").innerText())) {
      throw new Error("Clues search still used the Ordered material");
    }
    await livePage.click("#close-setup");
    await phoneLive.close();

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
    const overlap = await land.evaluate(() => {
      const title = document.querySelector(".step-card.upcoming .step-title").getBoundingClientRect();
      const current = document.querySelector(".step-card.current").getBoundingClientRect();
      const nav = document.querySelector(".step-nav").getBoundingClientRect();
      const scroll = document.querySelector(".step-scroll").getBoundingClientRect();
      const last = document.querySelector(".step-card.current").getBoundingClientRect();
      return {
        title: document.querySelector(".step-card.upcoming .step-title").textContent,
        titleTop: Math.round(title.top),
        titleBottom: Math.round(title.bottom),
        navTop: Math.round(nav.top),
        scrollTop: Math.round(scroll.top),
        scrollBottom: Math.round(scroll.bottom),
        currentBottom: Math.round(last.bottom),
        currentTop: Math.round(current.top),
      };
    });
    if (overlap.navTop < overlap.scrollBottom - 1) {
      throw new Error(`Prev/Next overlapped the Ordered scroller: ${JSON.stringify(overlap)}`);
    }
    if (overlap.titleBottom > overlap.navTop - 1 || overlap.titleTop < overlap.scrollTop - 1) {
      throw new Error(`Prev/Next covered the Up next title: ${JSON.stringify(overlap)}`);
    }
    if (overlap.currentBottom > overlap.scrollBottom + 1) {
      throw new Error(`The current Ordered point was clipped: ${JSON.stringify(overlap)}`);
    }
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
      setupQuietShot,
      quietPhoneShot,
      quietPadShot,
      iphoneShot,
      setupShot,
      setupBottomShot,
      setupColorsShot,
      orderedSetupShot,
      pasteShot,
      cluesSetupShot,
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

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8131;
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
  throw new Error("v30 server did not start");
}

async function openApp(browser, deviceName, viewport) {
  const context = await browser.newContext({
    ...devices[deviceName],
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
  await page.evaluate(async () => {
    await window.__prompter.setGuidingQuestions([
      {
        beatIndex: 0,
        heading: "Why summer peak matters",
        questions: [
          "Which biblical doctrine most weakens sin at the motivational level?",
          "What should the room notice in this opening beat?",
        ],
      },
    ]);
  });
  if ((await page.locator("#clues-guiding-qs-toggle").innerText()).includes("Guiding Qs")) {
    await page.click("#clues-guiding-qs-toggle");
  }
  await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);
  await page.waitForFunction(() => {
    const card = document.querySelector("#pane-clues .card");
    return !card || getComputedStyle(card).opacity === "1";
  });
}

async function dragHandle(page, selector, delta) {
  const handle = page.locator(selector);
  const box = await handle.boundingBox();
  assert.ok(box, `missing divider ${selector}`);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  if (box.width > box.height) await page.mouse.move(startX, startY + delta, { steps: 8 });
  else await page.mouse.move(startX + delta, startY, { steps: 8 });
  await page.mouse.up();
}

test("the v30 shell makes prompting panes resizable and keeps one control set", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /v30/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v30"/);
  assert.match(app, /togglePaneExpand/);
  assert.match(app, /setGuidingCollapsed/);
  assert.match(css, /data-expanded/);
  assert.match(css, /grid-template-rows: minmax\(0, var\(--ordered-split/);
});

test("iPhone portrait prompting panes resize, expand, scroll, and keep one control bar", async () => {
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
    const { context, page } = await openApp(browser, "iPhone 14", { width: 390, height: 844 });
    await openPresenter(page);
    await page.click("#toggle-fullscreen");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-fullscreen"));

    const chrome = await page.evaluate(() => {
      const visible = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return false;
        const style = getComputedStyle(node);
        return !node.hidden && style.display !== "none" && style.visibility !== "hidden";
      };
      return {
        listenButtons: [...document.querySelectorAll("button")].filter((button) => (
          /Start listening/.test(button.textContent) && visible(`#${button.id}`)
        )).map((button) => button.id),
        exitButtons: [...document.querySelectorAll("button")].filter((button) => (
          /Exit full screen/.test(button.textContent) && !button.hidden && getComputedStyle(button).display !== "none"
        )).map((button) => button.id),
        orderedSplit: getComputedStyle(document.querySelector("#pane-split-ordered")).display !== "none",
        guidingSplit: getComputedStyle(document.querySelector("#pane-split-guiding")).display !== "none",
      };
    });
    assert.deepEqual(chrome.listenButtons, ["listen"]);
    assert.deepEqual(chrome.exitButtons, ["toggle-fullscreen"]);
    assert.equal(chrome.orderedSplit, true);
    assert.equal(chrome.guidingSplit, true);

    const layout = await page.evaluate(() => {
      const ordered = document.querySelector("#pane-ordered").getBoundingClientRect();
      const clues = document.querySelector("#pane-clues").getBoundingClientRect();
      const main = document.querySelector(".clues-main").getBoundingClientRect();
      const guiding = document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect();
      const card = document.querySelector("#pane-clues .card, #pane-clues .pane-note, .clues-main");
      const cardBox = card.getBoundingClientRect();
      return {
        orderedAboveClues: ordered.bottom <= clues.top + 2,
        guidingBelowCards: guiding.top >= main.bottom - 2,
        overlap: !(guiding.top >= cardBox.bottom - 1 || guiding.bottom <= cardBox.top + 1 || guiding.left >= cardBox.right || guiding.right <= cardBox.left),
        orderedScroll: getComputedStyle(document.querySelector(".step-scroll")).overflowY,
        cluesScroll: getComputedStyle(document.querySelector(".clues-main")).overflowY,
        guidingScroll: getComputedStyle(document.querySelector(".guiding-qs-body")).overflowY,
      };
    });
    assert.equal(layout.orderedAboveClues, true);
    assert.equal(layout.guidingBelowCards, true);
    assert.equal(layout.overlap, false);
    assert.equal(layout.orderedScroll, "auto");
    assert.equal(layout.cluesScroll, "auto");
    assert.equal(layout.guidingScroll, "auto");
    await page.screenshot({ path: path.join(shots, "v30-iphone-portrait-prompting.png"), fullPage: false });

    const beforeOrdered = await page.evaluate(() => document.querySelector("#pane-ordered").getBoundingClientRect().height);
    await dragHandle(page, "#pane-split-ordered", 70);
    const afterOrdered = await page.evaluate(() => document.querySelector("#pane-ordered").getBoundingClientRect().height);
    assert.ok(afterOrdered > beforeOrdered + 24, `ordered ${afterOrdered} vs ${beforeOrdered}`);
    const storedPortrait = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit.portrait")));
    assert.ok(storedPortrait > 50);

    const beforeGuiding = await page.evaluate(() => document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect().height);
    await dragHandle(page, "#pane-split-guiding", -50);
    const afterGuiding = await page.evaluate(() => document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect().height);
    assert.ok(afterGuiding > beforeGuiding + 16, `guiding ${afterGuiding} vs ${beforeGuiding}`);
    await page.screenshot({ path: path.join(shots, "v30-iphone-portrait-resized.png"), fullPage: false });

    await page.locator("#pane-split-ordered").dblclick();
    const resetOrdered = await page.evaluate(() => Number(localStorage.getItem("lp.orderedSplit.portrait") || "50"));
    assert.equal(resetOrdered, 50);

    await page.click('.pane-expand[data-pane="ordered"]');
    const expanded = await page.evaluate(() => ({
      expanded: document.querySelector("#panes").dataset.expanded,
      cluesHidden: getComputedStyle(document.querySelector("#pane-clues")).display === "none",
      orderedHeight: document.querySelector("#pane-ordered").getBoundingClientRect().height,
      panesHeight: document.querySelector("#panes").getBoundingClientRect().height,
    }));
    assert.equal(expanded.expanded, "ordered");
    assert.equal(expanded.cluesHidden, true);
    assert.ok(expanded.orderedHeight > expanded.panesHeight * 0.85);
    await page.screenshot({ path: path.join(shots, "v30-iphone-portrait-expanded-ordered.png"), fullPage: false });
    await page.click('.pane-expand[data-pane="ordered"]');
    await page.waitForFunction(() => document.querySelector("#panes").dataset.expanded === "");

    await page.click('.pane-expand[data-pane="guiding"]');
    const guidingExpanded = await page.evaluate(() => ({
      expanded: document.querySelector("#panes").dataset.expanded,
      cluesHeadHidden: getComputedStyle(document.querySelector(".clues-head")).display === "none",
      orderedHidden: getComputedStyle(document.querySelector("#pane-ordered")).display === "none",
      question: document.querySelector(".guiding-q")?.textContent || "",
    }));
    assert.equal(guidingExpanded.expanded, "guiding");
    assert.equal(guidingExpanded.cluesHeadHidden, true);
    assert.equal(guidingExpanded.orderedHidden, true);
    assert.match(guidingExpanded.question, /Which biblical doctrine/);
    await page.click('.pane-expand[data-pane="guiding"]');
    await page.waitForFunction(() => document.querySelector("#panes").dataset.expanded === "");

    await page.click("#clues-guiding-qs-collapse");
    const collapsed = await page.evaluate(() => ({
      collapsed: document.querySelector("#clues-guiding-qs-panel").classList.contains("is-collapsed"),
      bodyHidden: getComputedStyle(document.querySelector(".guiding-qs-body")).display === "none",
      height: document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect().height,
    }));
    assert.equal(collapsed.collapsed, true);
    assert.equal(collapsed.bodyHidden, true);
    assert.ok(collapsed.height < 80);
    await page.click("#clues-guiding-qs-collapse");

    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === true);
    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    const restored = await page.evaluate(() => Number(localStorage.getItem("lp.guidingSplit.portrait")));
    assert.ok(restored >= 24 && restored <= 60);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("iPhone landscape and iPad keep side-by-side resizable panes", async () => {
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

    const phone = await openApp(browser, "iPhone 14", { width: 844, height: 390 });
    await openPresenter(phone.page);
    const landscape = await phone.page.evaluate(() => {
      const ordered = document.querySelector("#pane-ordered").getBoundingClientRect();
      const clues = document.querySelector("#pane-clues").getBoundingClientRect();
      const main = document.querySelector(".clues-main").getBoundingClientRect();
      const guiding = document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect();
      return {
        orderedLeftOfClues: ordered.right <= clues.left + 2,
        guidingRightOfCards: guiding.left >= main.right - 2,
        splitVisible: getComputedStyle(document.querySelector("#pane-split-ordered")).display !== "none",
        guidingHead: document.querySelector(".guiding-qs-head").getBoundingClientRect().height,
        guidingBody: document.querySelector(".guiding-qs-body").getBoundingClientRect().height,
        question: document.querySelector(".guiding-q")?.textContent || "",
        collapseVisible: (() => {
          const button = document.querySelector("#clues-guiding-qs-collapse");
          const pane = document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return box.width > 40 && box.right <= pane.right + 1 && box.left >= pane.left - 1;
        })(),
        expandVisible: (() => {
          const button = document.querySelector('#clues-guiding-qs-panel .pane-expand');
          const pane = document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return box.width > 40 && box.right <= pane.right + 1 && /Expand/.test(button.textContent);
        })(),
      };
    });
    assert.equal(landscape.orderedLeftOfClues, true);
    assert.equal(landscape.guidingRightOfCards, true);
    assert.equal(landscape.splitVisible, true);
    assert.ok(landscape.guidingHead < 72, `guiding header ${landscape.guidingHead}`);
    assert.ok(landscape.guidingBody > 70, `guiding body ${landscape.guidingBody}`);
    assert.equal(landscape.collapseVisible, true);
    assert.equal(landscape.expandVisible, true);
    assert.match(landscape.question, /Which biblical doctrine/);
    await phone.page.screenshot({ path: path.join(shots, "v30-iphone-landscape-prompting.png"), fullPage: false });
    await phone.page.click("#clues-guiding-qs-collapse");
    await phone.page.waitForFunction(() => {
      const card = document.querySelector("#pane-clues .card");
      return card && getComputedStyle(card).opacity === "1";
    });
    const collapsedLandscape = await phone.page.evaluate(() => {
      const guiding = document.querySelector("#clues-guiding-qs-panel").getBoundingClientRect();
      const main = document.querySelector(".clues-main").getBoundingClientRect();
      const card = document.querySelector("#pane-clues .card")?.getBoundingClientRect();
      return {
        guidingWidth: guiding.width,
        mainWidth: main.width,
        cardWidth: card ? card.width : 0,
      };
    });
    assert.ok(collapsedLandscape.guidingWidth < 80, `collapsed guiding ${collapsedLandscape.guidingWidth}`);
    assert.ok(collapsedLandscape.mainWidth > 180, `clues main ${collapsedLandscape.mainWidth}`);
    assert.ok(collapsedLandscape.cardWidth > 140, `card ${collapsedLandscape.cardWidth}`);
    await phone.page.screenshot({ path: path.join(shots, "v30-iphone-landscape-guiding-collapsed.png"), fullPage: false });
    await phone.page.click("#clues-guiding-qs-collapse");
    await phone.context.close();

    const ipad = await openApp(browser, "iPad Pro 11", { width: 834, height: 1194 });
    await openPresenter(ipad.page);
    const portrait = await ipad.page.evaluate(() => {
      const ordered = document.querySelector("#pane-ordered").getBoundingClientRect();
      const clues = document.querySelector("#pane-clues").getBoundingClientRect();
      const guiding = document.querySelector("#clues-guiding-qs-panel");
      return {
        splitVisible: getComputedStyle(document.querySelector("#pane-split-ordered")).display !== "none",
        guidingVisible: guiding && guiding.hidden === false,
        sideBySide: ordered.right <= clues.left + 4,
      };
    });
    assert.equal(portrait.splitVisible, true);
    assert.equal(portrait.guidingVisible, true);
    assert.equal(portrait.sideBySide, true);
    await ipad.page.screenshot({ path: path.join(shots, "v30-ipad-portrait-prompting.png"), fullPage: false });
    await ipad.context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

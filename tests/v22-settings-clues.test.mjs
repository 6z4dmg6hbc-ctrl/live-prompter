import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8122;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";
const sampleUrl = "https://hooks.example/automations/webhook/test-device";
const sampleKey = "test-webhook-key-not-real";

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
  throw new Error("v22 server did not start");
}

async function openApp(browser, viewport = { width: 1194, height: 834 }) {
  const context = await browser.newContext({
    ...devices["iPad Pro 11"],
    viewport,
    hasTouch: true,
    isMobile: true,
    permissions: ["clipboard-read", "clipboard-write"],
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

test("Settings shows saved webhook URL and key with Copy and Show/Hide", async () => {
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
    await page.click("#open-settings");
    await page.waitForFunction(() => document.querySelector("#settings-panel")?.hidden === false);

    const empty = await page.evaluate(() => ({
      urlCopyDisabled: document.querySelector("#settings-webhook-url-copy")?.disabled === true,
      keyCopyDisabled: document.querySelector("#settings-webhook-key-copy")?.disabled === true,
      keyType: document.querySelector("#settings-webhook-key")?.getAttribute("type") || "",
    }));
    assert.equal(empty.urlCopyDisabled, true);
    assert.equal(empty.keyCopyDisabled, true);
    assert.equal(empty.keyType, "password");

    await page.evaluate(({ url, key }) => {
      localStorage.setItem("lp.webhookUrl", url);
      localStorage.setItem("lp.webhookKey", key);
    }, { url: sampleUrl, key: sampleKey });
    await page.click("#close-settings");
    await page.click("#open-settings");
    await page.waitForFunction(() => document.querySelector("#settings-webhook-url")?.value);

    const filled = await page.evaluate(() => ({
      url: document.querySelector("#settings-webhook-url")?.value || "",
      key: document.querySelector("#settings-webhook-key")?.value || "",
      keyType: document.querySelector("#settings-webhook-key")?.getAttribute("type") || "",
      urlCopyDisabled: document.querySelector("#settings-webhook-url-copy")?.disabled === true,
      keyCopyDisabled: document.querySelector("#settings-webhook-key-copy")?.disabled === true,
      showLabel: document.querySelector("#settings-webhook-key-toggle")?.textContent || "",
    }));
    assert.equal(filled.url, sampleUrl);
    assert.equal(filled.key, sampleKey);
    assert.equal(filled.keyType, "password");
    assert.equal(filled.urlCopyDisabled, false);
    assert.equal(filled.keyCopyDisabled, false);
    assert.match(filled.showLabel, /Show/);

    await page.click("#settings-webhook-key-toggle");
    const shown = await page.evaluate(() => ({
      keyType: document.querySelector("#settings-webhook-key")?.getAttribute("type") || "",
      showLabel: document.querySelector("#settings-webhook-key-toggle")?.textContent || "",
    }));
    assert.equal(shown.keyType, "text");
    assert.match(shown.showLabel, /Hide/);

    await page.click("#settings-webhook-url-copy");
    await page.waitForFunction(() => /Copied/.test(document.querySelector("#settings-webhook-url-copy")?.textContent || ""));
    const copiedUrl = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copiedUrl, sampleUrl);

    await page.click("#settings-webhook-key-copy");
    await page.waitForFunction(() => /Copied/.test(document.querySelector("#settings-webhook-key-copy")?.textContent || ""));
    const copiedKey = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copiedKey, sampleKey);

    await page.screenshot({ path: `${shots}/ipad-settings-webhook-copy.png` });
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("Ordered is full width and Clues keeps hideable Guiding Qs", async () => {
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
    await page.evaluate(() => window.__prompter.setGuidingQuestions([
      { beatIndex: 0, heading: "Why summer peak matters", questions: ["Why does the summer peak matter?"] },
      { beatIndex: 3, heading: "Spare transformer", questions: ["How long is the spare lead time?"] },
    ]));
    await page.click("#clues-guiding-qs-toggle");
    await page.waitForFunction(() => document.querySelector("#clues-guiding-qs-panel")?.hidden === false);

    const layout = await page.evaluate(() => {
      const ordered = document.querySelector("#pane-ordered");
      const clues = document.querySelector("#pane-clues");
      const orderedMain = ordered.querySelector(".ordered-main") || ordered;
      const orderedBox = ordered.getBoundingClientRect();
      const mainBox = orderedMain.getBoundingClientRect();
      return {
        orderedToggle: ordered.querySelector("#guiding-qs-toggle"),
        orderedPanel: ordered.querySelector("#guiding-qs-panel"),
        cluesToggle: document.querySelector("#clues-guiding-qs-toggle")?.textContent || "",
        cluesPanelHidden: document.querySelector("#clues-guiding-qs-panel")?.hidden !== false,
        orderedFullWidth: mainBox.width >= orderedBox.width - 28,
        cluesOnRight: clues.getBoundingClientRect().left >= orderedBox.right - 4,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    assert.equal(layout.orderedToggle, null);
    assert.equal(layout.orderedPanel, null);
    assert.match(layout.cluesToggle, /Hide Qs/);
    assert.equal(layout.cluesPanelHidden, false);
    assert.equal(layout.orderedFullWidth, true);
    assert.equal(layout.cluesOnRight, true);
    assert.equal(layout.overflow, false);
    await page.screenshot({ path: `${shots}/ipad-ordered-full-clues-guiding-qs.png` });
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("Clue cards render markdown bold and keep match highlighting", async () => {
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
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.fill("#paste", "The **spare transformer** lead time is 16 months. Mention the spare before asking.");
    await page.click("#add-paste");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.fill("#clue-query", "spare transformer");
    await page.waitForFunction(() => /spare transformer/i.test(document.querySelector("#pane-clues")?.innerText || ""));

    const card = await page.evaluate(() => {
      const body = document.querySelector("#pane-clues .card-text");
      return {
        text: body?.innerText || "",
        html: body?.innerHTML || "",
        bold: body?.querySelector("strong")?.textContent || "",
        hits: [...(body?.querySelectorAll("mark.hit") || [])].map((node) => node.textContent),
      };
    });
    assert.match(card.text, /spare transformer/);
    assert.doesNotMatch(card.text, /\*\*/);
    assert.equal(card.bold, "spare transformer");
    assert.equal(card.hits.some((word) => /spare|transformer/i.test(word)), true);
    assert.doesNotMatch(card.html, /<script/i);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

test("the v22 shell keeps webhook secrets in localStorage and Settings markup", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /v22/);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v22"/);
  assert.match(html, /id="settings-webhook-url"/);
  assert.match(html, /id="settings-webhook-key"/);
  assert.match(html, /id="settings-webhook-url-copy"/);
  assert.match(html, /id="settings-webhook-key-copy"/);
  assert.match(html, /id="settings-webhook-key-toggle"/);
  assert.match(html, /Grok Bot webhook URL/);
  assert.match(html, /Grok Bot webhook key/);
  assert.match(app, /readWebhookUrl/);
  assert.match(app, /readWebhookKey/);
  assert.doesNotMatch(html, /https:\/\/api2\.cursor\.sh\/automations\/webhook\/[A-Za-z0-9]/);
  assert.doesNotMatch(app, /lp\.webhookKey["']\s*,\s*["'][^"']+["']/);
});

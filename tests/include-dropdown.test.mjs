import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8108;
const base = `http://127.0.0.1:${port}/`;
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");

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
  throw new Error("include dropdown server did not start");
}

async function openApp(browser) {
  const context = await browser.newContext({
    ...devices["iPad Pro 11"],
    viewport: { width: 834, height: 1194 },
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

async function addOrderedSet(page, name) {
  await page.fill("#set-name", name);
  await page.click("#add-set");
  await page.waitForFunction((setName) => (
    [...document.querySelector("#set-select").options].some((option) => option.textContent === setName)
  ), name);
}

async function addCluesSet(page, name) {
  await page.fill("#clues-set-name", name);
  await page.click("#clues-add-set");
  await page.waitForFunction((setName) => (
    [...document.querySelector("#clues-set-select").options].some((option) => option.textContent === setName)
  ), name);
}

function dropdownState(page, prefix) {
  return page.evaluate((kind) => {
    const wrap = document.querySelector(`#${kind}-include-wrap`);
    const details = document.querySelector(`#${kind}-include-dropdown`);
    const summary = document.querySelector(`#${kind}-include-summary`);
    const boxes = [...document.querySelectorAll(`#${kind}-include-sets input[type="checkbox"]`)];
    return {
      wrapHidden: wrap?.hidden === true,
      detailsOpen: details?.open === true,
      summary: summary?.textContent || "",
      boxCount: boxes.length,
      names: boxes.map((input) => input.parentElement?.textContent?.trim() || ""),
      checked: boxes.filter((input) => input.checked).map((input) => input.parentElement?.textContent?.trim() || ""),
    };
  }, prefix);
}

test("Also include markup is a collapsed multi-select dropdown in Ordered and Clues", () => {
  assert.match(html, /id="ordered-include-dropdown"[^>]*class="[^"]*multi-select-dropdown/);
  assert.match(html, /id="clues-include-dropdown"[^>]*class="[^"]*multi-select-dropdown/);
  assert.match(html, /id="ordered-include-summary"/);
  assert.match(html, /id="clues-include-summary"/);
  assert.match(html, /id="ordered-include-sets"/);
  assert.match(html, /id="clues-include-sets"/);
  assert.doesNotMatch(html, /<details[^>]*id="ordered-include-dropdown"[^>]*\sopen/);
  assert.doesNotMatch(html, /<details[^>]*id="clues-include-dropdown"[^>]*\sopen/);
  assert.match(css, /\.multi-select-dropdown/);
  assert.match(css, /\.multi-select-dropdown summary/);
  assert.match(app, /includeSelectionLabel/);
  assert.match(app, /Escape/);
});

test("Also include dropdowns start collapsed, keep open while toggling, and close on outside tap or Escape", async () => {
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
    assert.equal(await page.locator("#ordered-include-wrap").isHidden(), true);

    await addOrderedSet(page, "Prayer");
    await addOrderedSet(page, "Duty of delight");
    await addOrderedSet(page, "Background notes");
    await page.selectOption("#set-select", { label: "This talk" });
    await page.waitForFunction(() => {
      const wrap = document.querySelector("#ordered-include-wrap");
      const names = [...document.querySelectorAll("#ordered-include-sets span")].map((node) => node.textContent);
      return wrap?.hidden === false && names.length === 3 && !names.includes("This talk");
    });

    let ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.wrapHidden, false);
    assert.equal(ordered.detailsOpen, false);
    assert.equal(ordered.summary, "None");
    assert.equal(ordered.boxCount, 3);
    assert.equal(await page.locator('#ordered-include-sets input[type="checkbox"]').first().isVisible(), false);
    assert.equal(ordered.names.includes("This talk"), false);

    const trigger = await page.locator("#ordered-include-dropdown summary").boundingBox();
    const sourceSet = await page.locator("#set-select").boundingBox();
    assert.ok(trigger && trigger.height >= 44);
    assert.ok(sourceSet && Math.abs(trigger.height - sourceSet.height) <= 8);

    await page.click("#ordered-include-dropdown summary");
    await page.waitForFunction(() => document.querySelector("#ordered-include-dropdown")?.open === true);
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, true);
    assert.equal(await page.locator('#ordered-include-sets input[type="checkbox"]').first().isVisible(), true);

    await page.locator('#ordered-include-sets input[type="checkbox"]').nth(0).check();
    await page.waitForFunction(() => document.querySelector("#ordered-include-summary")?.textContent === "Prayer"
      || document.querySelector("#ordered-include-summary")?.textContent === "Duty of delight"
      || document.querySelector("#ordered-include-summary")?.textContent === "Background notes");
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, true);
    assert.equal(ordered.checked.length, 1);
    assert.equal(ordered.summary, ordered.checked[0]);

    const remaining = page.locator('#ordered-include-sets input[type="checkbox"]:not(:checked)');
    await remaining.nth(0).check();
    await page.waitForFunction(() => (document.querySelector("#ordered-include-summary")?.textContent || "").includes(","));
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, true);
    assert.equal(ordered.checked.length, 2);
    assert.match(ordered.summary, /,/);

    await remaining.nth(0).check();
    await page.waitForFunction(() => document.querySelector("#ordered-include-summary")?.textContent === "3 sets selected");
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, true);
    assert.equal(ordered.summary, "3 sets selected");
    assert.equal(ordered.checked.length, 3);

    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem("lp.includedSets") || "[]"));
    assert.equal(persisted.length, 3);

    await page.click("#goal");
    await page.waitForFunction(() => document.querySelector("#ordered-include-dropdown")?.open === false);
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, false);
    assert.equal(ordered.summary, "3 sets selected");
    assert.equal(await page.locator('#ordered-include-sets input[type="checkbox"]').first().isVisible(), false);

    await page.click("#ordered-include-dropdown summary");
    await page.waitForFunction(() => document.querySelector("#ordered-include-dropdown")?.open === true);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#ordered-include-dropdown")?.open === false);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    ordered = await dropdownState(page, "ordered");
    assert.equal(ordered.detailsOpen, false);
    assert.equal(ordered.summary, "3 sets selected");
    assert.equal(ordered.checked.length, 3);

    await page.click("#clues-own");
    await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
    await page.locator("#clues-sources").evaluate((node) => { node.open = true; });
    assert.equal(await page.locator("#clues-include-wrap").isHidden(), true);

    await addCluesSet(page, "Yard notes");
    await addCluesSet(page, "Harbor notes");
    await page.selectOption("#clues-set-select", { label: "Clues" });
    await page.waitForFunction(() => {
      const wrap = document.querySelector("#clues-include-wrap");
      const names = [...document.querySelectorAll("#clues-include-sets span")].map((node) => node.textContent);
      return wrap?.hidden === false && names.length === 2 && !names.includes("Clues");
    });

    let clues = await dropdownState(page, "clues");
    assert.equal(clues.detailsOpen, false);
    assert.equal(clues.summary, "None");
    assert.equal(clues.boxCount, 2);
    assert.equal(await page.locator('#clues-include-sets input[type="checkbox"]').first().isVisible(), false);
    assert.equal(clues.names.includes("Clues"), false);

    await page.click("#clues-include-dropdown summary");
    await page.waitForFunction(() => document.querySelector("#clues-include-dropdown")?.open === true);
    clues = await dropdownState(page, "clues");
    assert.equal(await page.locator('#clues-include-sets input[type="checkbox"]').first().isVisible(), true);

    await page.locator('#clues-include-sets input[type="checkbox"]').nth(0).check();
    await page.waitForFunction(() => {
      const text = document.querySelector("#clues-include-summary")?.textContent || "";
      return text === "Yard notes" || text === "Harbor notes";
    });
    clues = await dropdownState(page, "clues");
    assert.equal(clues.detailsOpen, true);
    assert.equal(clues.checked.length, 1);
    assert.equal(clues.summary, clues.checked[0]);

    await page.locator('#clues-include-sets input[type="checkbox"]:not(:checked)').check();
    await page.waitForFunction(() => (document.querySelector("#clues-include-summary")?.textContent || "").includes(","));
    clues = await dropdownState(page, "clues");
    assert.equal(clues.detailsOpen, true);
    assert.equal(clues.checked.length, 2);
    assert.match(clues.summary, /Yard notes/);
    assert.match(clues.summary, /Harbor notes/);

    const cluesPersisted = await page.evaluate(() => JSON.parse(localStorage.getItem("lp.includedCluesSets") || "[]"));
    assert.equal(cluesPersisted.length, 2);

    await page.click("#audience");
    await page.waitForFunction(() => document.querySelector("#clues-include-dropdown")?.open === false);
    clues = await dropdownState(page, "clues");
    assert.equal(clues.summary.includes("Yard notes"), true);
    assert.equal(await page.locator('#clues-include-sets input[type="checkbox"]').first().isVisible(), false);

    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

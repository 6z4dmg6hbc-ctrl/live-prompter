import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { chromium, devices } from "playwright-core";

const port = 8096;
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
  throw new Error("setup collapse server did not start");
}

test("Setup section collapse survives a reload and settings still scroll", async () => {
  const server = startServer();
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const context = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      try { localStorage.setItem("lp.installHint", "1"); } catch {}
    });
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);

    const open = await page.evaluate(() => [...document.querySelectorAll(".setup-toggle")].map((button) => button.getAttribute("aria-expanded")));
    assert.deepEqual(open, ["true", "true", "true", "true", "true", "true"]);

    await page.click('[data-setup-section="session"] .setup-toggle');
    await page.click('[data-setup-section="ordered"] .setup-toggle');
    const collapsed = await page.evaluate(() => ({
      session: document.querySelector("#session-body").hidden || getComputedStyle(document.querySelector("#session-body")).display === "none",
      ordered: getComputedStyle(document.querySelector("#ordered-body")).display === "none",
      sessionExpanded: document.querySelector('[data-setup-section="session"] .setup-toggle').getAttribute("aria-expanded"),
      stored: JSON.parse(localStorage.getItem("lp.settings") || "{}").setupCollapsed,
    }));
    assert.equal(collapsed.session, true);
    assert.equal(collapsed.ordered, true);
    assert.equal(collapsed.sessionExpanded, "false");
    assert.equal(collapsed.stored.session, true);
    assert.equal(collapsed.stored.ordered, true);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    const restored = await page.evaluate(() => ({
      session: getComputedStyle(document.querySelector("#session-body")).display === "none",
      clues: getComputedStyle(document.querySelector("#clues-body")).display !== "none",
      expanded: document.querySelector('[data-setup-section="session"] .setup-toggle').getAttribute("aria-expanded"),
    }));
    assert.equal(restored.session, true);
    assert.equal(restored.clues, true);
    assert.equal(restored.expanded, "false");

    await page.click('[data-setup-section="session"] .setup-toggle');
    await page.click('[data-setup-section="ordered"] .setup-toggle');
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.click("#clues-own");
    await page.locator("#clues-sources").evaluate((node) => { node.open = true; });
    const scrolled = await page.evaluate(() => {
      const stage = document.querySelector("#stage");
      stage.scrollTop = stage.scrollHeight;
      const last = document.querySelector("#export-slides").getBoundingClientRect();
      return {
        overflowY: getComputedStyle(stage).overflowY,
        scrollTop: stage.scrollTop,
        lastBottom: Math.round(last.bottom),
        viewport: window.innerHeight,
      };
    });
    assert.equal(scrolled.overflowY, "auto");
    assert.ok(scrolled.scrollTop > 40, JSON.stringify(scrolled));
    assert.ok(scrolled.lastBottom <= scrolled.viewport + 1, JSON.stringify(scrolled));
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

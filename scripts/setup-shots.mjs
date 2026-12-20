import { spawn } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 8094;
const shots = path.join(root, "docs", "screenshots");
const artifacts = "/opt/cursor/artifacts";

function startServer() {
  return spawn("python3", ["scripts/serve.py", "--port", String(port)], { cwd: root, stdio: "ignore" });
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

async function main() {
  await mkdir(shots, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  const server = startServer();
  let browser;
  try {
    await waitFor(`http://127.0.0.1:${port}/`);
    browser = await chromium.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const context = await browser.newContext({
      ...devices["iPhone 14"],
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      try { localStorage.setItem("lp.installHint", "1"); } catch {}
    });
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    await page.evaluate(() => { document.querySelector("#stage").scrollTop = 0; });
    const expanded = await saveShot(page, "iphone-setup-expanded.png");

    for (const key of ["session", "ordered", "clues", "speech", "actions"]) {
      await page.click(`[data-setup-section="${key}"] .setup-toggle`);
    }
    await page.evaluate(() => { document.querySelector("#stage").scrollTop = 0; });
    const collapsedCount = await page.locator(".setup-group.is-collapsed").count();
    if (collapsedCount !== 5) throw new Error(`Expected 5 collapsed sections, saw ${collapsedCount}`);
    const collapsed = await saveShot(page, "iphone-setup-collapsed.png");

    await page.click('[data-setup-section="clues"] .setup-toggle');
    await page.locator("#clues-tune").scrollIntoViewIfNeeded();
    const tuneVisible = await page.evaluate(() => {
      const tune = document.querySelector("#clues-tune").getBoundingClientRect();
      return tune.top < window.innerHeight && tune.bottom > 0 && document.querySelector("#clues-listen-words");
    });
    if (!tuneVisible) throw new Error("Clues fine-tune controls were not on screen");
    const tune = await saveShot(page, "iphone-setup-clues-tune.png");
    console.log(JSON.stringify({ expanded, collapsed, tune }, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

import { spawn } from "node:child_process";
import { mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = 8091;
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
      const response = await fetch(url);
      if (response.ok) return;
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
  const base = `http://127.0.0.1:${port}/`;
  let browser;
  try {
    await waitFor(base);
    browser = await puppeteer.launch({
      executablePath: "/usr/bin/google-chrome",
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await browser.newPage();
    page.on("pageerror", (error) => console.error("PAGE", error));
    page.on("console", (message) => {
      if (message.type() === "error") console.error("CONSOLE", message.text());
    });
    await page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem("lp.installHint", "1");
      } catch {
        // The script also runs on about:blank, which has no storage.
      }
    });

    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
    const input = await page.$("#documents");
    await input.uploadFile(
      ...[
        "samples/talk-outline.md",
        "samples/loading-notes.txt",
        "samples/figures.csv",
        "samples/nameplate.pdf",
        "samples/spare-transformer.docx",
        "samples/briefing.pptx",
      ].map((file) => path.join(root, file)),
    );
    await input.evaluate((element) => {
      if (element.files.length) element.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(() => window.__prompter.fileCount() >= 6, { timeout: 30000 });
    await page.evaluate((spoken) => {
      window.__prompter.setPrep("Decide the Riverside outage window", "Ops managers");
      window.__prompter.setTranscript(spoken);
      window.__prompter.collapseSources();
    }, transcript);
    await page.click("#listen");
    await page.evaluate(() => window.__prompter.refresh());
    await page.waitForFunction(() => {
      const snap = window.__prompter.snapshot();
      return snap.live && /Step \d+ of \d+/.test(snap.ordered) && /112|MVA/.test(snap.clues);
    }, { timeout: 15000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const iphone = await saveShot(page, "iphone-both.png");
    await page.setViewport({ width: 1194, height: 834, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const both = await page.evaluate(() => {
      const ordered = document.querySelector("#pane-ordered").getBoundingClientRect();
      const clues = document.querySelector("#pane-clues").getBoundingClientRect();
      return {
        ordered: ordered.width,
        clues: clues.width,
        text: window.__prompter.snapshot(),
      };
    });
    if (both.ordered < 200 || both.clues < 200) {
      throw new Error(`iPad panes were not side by side: ${both.ordered} / ${both.clues}`);
    }
    if (!/Step \d+ of \d+/.test(both.text.ordered) || !/112|MVA/.test(both.text.clues)) {
      throw new Error(`Panes were not filled: ${JSON.stringify(both.text)}`);
    }
    const ipad = await saveShot(page, "ipad-both.png");
    console.log(JSON.stringify({ iphone, ipad, files: both.text.files, errors: both.text.errors }, null, 2));
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

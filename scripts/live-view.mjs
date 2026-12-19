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
const suggestions = {
  suggestions: [
    {
      kind: "warning",
      text: "Your notes cap continuous loading at 80 percent of nameplate. You just said ninety five percent.",
    },
    {
      kind: "answer",
      text: "The decision in your outline is a two-week outage window in September for the Riverside tie.",
    },
    {
      kind: "next",
      text: "You have not mentioned the spare transformer. The lead time in your notes is 16 months.",
    },
    {
      kind: "wording",
      text: "Say one hundred twelve MVA against a one hundred thirty MVA nameplate.",
    },
  ],
};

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
  await page.addInitScript((payload) => {
    class FakeRecognition {
      start() {}
      stop() {}
      abort() {}
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechRecognition = FakeRecognition;
    try {
      localStorage.setItem(
        "lp.settings",
        JSON.stringify({
          apiKey: "test-key-not-real",
          baseUrl: "https://api.x.ai/v1",
          model: "grok-4.7",
          sttBaseUrl: "",
          sttApiKey: "",
          sttModel: "whisper-1",
          frequencySec: 15,
        }),
      );
      localStorage.setItem("lp.installHint", "1");
    } catch {
      // about:blank has no storage.
    }
    const original = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      if (String(url).includes("/chat/completions")) {
        const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(payload) } }] })}\n\ndata: [DONE]\n\n`;
        return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return original(url, options);
    };
  }, suggestions);
}

async function chooseOrdered(page, advance) {
  await page.click("#open-setup");
  const cluesHidden = await page.locator("#ordered-settings").getAttribute("hidden");
  if (cluesHidden === null) throw new Error("Ordered settings were visible while Clues was selected");
  await page.click("#mode-ordered");
  await page.waitForFunction(() => document.querySelector("#ordered-settings").hidden === false);
  if (advance === "timed") {
    await page.click("#advance-timed");
    await page.waitForFunction(() => document.querySelector("#ordered-seconds-field").hidden === false);
  } else {
    await page.waitForFunction(() => document.querySelector("#ordered-seconds-field").hidden === true);
  }
  await page.click("#close-setup");
  await page.waitForFunction(() => {
    const snap = window.__prompter.snapshot();
    const liveToggle = document.querySelector("#live-mode-ordered, #live-mode-clues, .live-mode");
    return snap.promptMode === "ordered"
      && snap.live
      && !liveToggle
      && !document.querySelector("#clue-query")
      && /Step \d+ of \d+/.test(snap.material)
      && /up next/i.test(snap.material)
      && /current/i.test(snap.material);
  });
  await page.waitForTimeout(400);
}

async function loadTalk(page, base) {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__prompter && window.__prompter.ready);
  const input = page.locator("#documents");
  await input.setInputFiles([
    path.join(root, "samples/talk-outline.md"),
    path.join(root, "samples/loading-notes.txt"),
    path.join(root, "samples/figures.csv"),
  ]);
  await page.waitForFunction(() => window.__prompter.fileCount() >= 3);
  await page.evaluate(() => {
    window.__prompter.setPrep("Decide the Riverside outage window", "Ops managers");
  });
  await page.click("#listen");
  await page.waitForFunction(() => {
    const snap = window.__prompter.snapshot();
    return snap.live && snap.listenLabel === "Stop";
  });
  const missingKey = await page.evaluate(async () => {
    const settings = JSON.parse(localStorage.getItem("lp.settings"));
    settings.apiKey = "";
    localStorage.setItem("lp.settings", JSON.stringify(settings));
    window.__prompter.setTranscript("Should we approve the outage window?");
    await window.__prompter.refresh();
    return document.querySelector("#live-alert").textContent;
  });
  if (!/API key/.test(missingKey)) throw new Error(`Missing-key error was not in the live view: ${missingKey}`);
  await page.evaluate(async (spoken) => {
    const settings = JSON.parse(localStorage.getItem("lp.settings"));
    settings.apiKey = "test-key-not-real";
    localStorage.setItem("lp.settings", JSON.stringify(settings));
    window.__prompter.setTranscript(spoken);
    document.querySelector("#update-now").click();
    await window.__prompter.refresh();
  }, transcript);
  await page.waitForFunction(() => /80 percent/.test(window.__prompter.snapshot().suggestions));
  await page.waitForTimeout(400);
}

async function metrics(page) {
  return page.evaluate(() => {
    const box = (selector) => {
      const node = document.querySelector(selector);
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return { h: Math.round(rect.height), w: Math.round(rect.width), display: style.display, order: style.order };
    };
    const setup = getComputedStyle(document.querySelector("#setup-panel"));
    const material = document.querySelector("#pane-material").getBoundingClientRect();
    const suggestions = document.querySelector("#pane-suggestions").getBoundingClientRect();
    const app = getComputedStyle(document.querySelector(".app"));
    return {
      setup: setup.display,
      material: { width: material.width, height: material.height, display: getComputedStyle(document.querySelector("#pane-material")).display },
      suggestions: { width: suggestions.width, height: suggestions.height, display: getComputedStyle(document.querySelector("#pane-suggestions")).display },
      paddingTop: app.paddingTop,
      paddingBottom: app.paddingBottom,
      label: document.querySelector("#listen").textContent,
      live: document.querySelector(".app").classList.contains("is-live"),
      parts: {
        app: box(".app"),
        stage: box(".stage"),
        alert: box("#live-alert"),
        transcript: box("#transcript"),
        tabs: box(".pane-switch"),
        panes: box("#panes"),
        controls: box(".controls"),
        status: box("#status"),
        header: box(".masthead"),
      },
    };
  });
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
    if (iphone.setup !== "none") throw new Error(`Setup was still visible on iPhone: ${iphone.setup}`);
    if (iphone.material.height < 360) throw new Error(`Material pane was a sliver: ${JSON.stringify(iphone.parts)}`);
    if (iphone.label !== "Stop" || !iphone.live) throw new Error(`Not in the listening live view: ${JSON.stringify(iphone)}`);
    if (parseFloat(iphone.paddingTop) < 47 || parseFloat(iphone.paddingBottom) < 34) {
      throw new Error(`Safe area was not applied: ${iphone.paddingTop} ${iphone.paddingBottom}`);
    }
    if (await page.locator(".live-mode").count()) throw new Error("The live screen still has a mode toggle");
    const clueUi = await page.evaluate(() => ({
      search: Boolean(document.querySelector("#clue-query")),
      hits: document.querySelectorAll("#pane-material mark.hit").length,
      source: document.querySelector("#pane-material .source")?.textContent || "",
    }));
    if (!clueUi.search) throw new Error("Clues search bar was missing");
    if (clueUi.hits < 1) throw new Error("Clue cards did not highlight the matched words");
    if (!/loading-notes|talk-outline|figures/.test(clueUi.source)) throw new Error(`Clue source was unclear: ${clueUi.source}`);
    await page.fill("#clue-query", "spare transformer");
    await page.waitForFunction(() => /spare transformer/i.test(window.__prompter.snapshot().material));
    await page.click("#clue-clear");
    await page.waitForFunction(() => document.querySelector("#clue-query").value === "" && /112 MVA|Riverside/.test(window.__prompter.snapshot().material));
    const materialShot = await saveShot(page, "iphone-live-material.png");
    const cluesShot = await saveShot(page, "iphone-live-clues.png");
    const heard = await page.locator("#transcript-final").innerText();
    await chooseOrdered(page, "speak");
    const orderedPhone = await metrics(page);
    if (orderedPhone.material.height < 360 || orderedPhone.setup !== "none") {
      throw new Error(`Ordered iPhone live view failed: ${JSON.stringify(orderedPhone.parts)}`);
    }
    const stillHeard = await page.locator("#transcript-final").innerText();
    if (stillHeard !== heard) throw new Error("Switching mode cleared the transcript");
    const storedMode = await page.evaluate(() => JSON.parse(localStorage.getItem("lp.settings")).promptMode);
    if (storedMode !== "ordered") throw new Error(`Mode was not saved: ${storedMode}`);
    const speakText = await page.locator("#pane-material").innerText();
    if (!/talk through/i.test(speakText)) throw new Error(`Speak-through indicator missing: ${speakText.slice(0, 240)}`);
    const orderedShot = await saveShot(page, "iphone-live-ordered.png");
    await page.click("#tab-suggestions");
    await page.waitForTimeout(400);
    const suggestionsShot = await saveShot(page, "iphone-live-suggestions.png");
    await page.click("#tab-material");
    await page.setViewportSize({ width: 393, height: 852 });
    await applyInsets(page, { top: 59, left: 0, bottom: 34, right: 0 });
    await page.waitForTimeout(200);
    const iphone15 = await metrics(page);
    const activePane = iphone15.material.display === "none" ? iphone15.suggestions : iphone15.material;
    if (activePane.height < 360 || iphone15.setup !== "none") {
      throw new Error(`iPhone 15 live view failed: ${JSON.stringify(iphone15)}`);
    }
    const iphone15Shot = await saveShot(page, "iphone15-live.png");
    await phone.close();

    const ipad = await browser.newContext({ ...devices["iPad Pro 11"] });
    const pad = await ipad.newPage();
    await prepare(pad);
    await applyInsets(pad, { top: 24, left: 0, bottom: 20, right: 0 });
    await loadTalk(pad, base);
    const portrait = await metrics(pad);
    if (portrait.material.width < 200 || portrait.suggestions.width < 200 || portrait.suggestions.display === "none") {
      throw new Error(`iPad portrait was not side by side: ${JSON.stringify(portrait)}`);
    }
    const portraitShot = await saveShot(pad, "ipad-live-portrait.png");
    const padClues = await pad.evaluate(() => ({
      search: Boolean(document.querySelector("#clue-query")),
      hits: document.querySelectorAll("#pane-material mark.hit").length,
    }));
    if (!padClues.search || padClues.hits < 1) throw new Error(`iPad clues were missing search or highlights: ${JSON.stringify(padClues)}`);
    const ipadCluesShot = await saveShot(pad, "ipad-live-clues.png");
    const landscape = devices["iPad Pro 11 landscape"] || {
      viewport: { width: 1194, height: 834 },
    };
    await pad.setViewportSize({ width: landscape.viewport.width, height: landscape.viewport.height });
    await pad.waitForTimeout(200);
    const wide = await metrics(pad);
    if (wide.material.width < 200 || wide.suggestions.width < 200) {
      throw new Error(`iPad landscape was not side by side: ${JSON.stringify(wide)}`);
    }
    const landscapeShot = await saveShot(pad, "ipad-live-landscape.png");
    const ipadCluesLandscapeShot = await saveShot(pad, "ipad-live-clues-landscape.png");
    await pad.setViewportSize({ width: devices["iPad Pro 11"].viewport.width, height: devices["iPad Pro 11"].viewport.height });
    await chooseOrdered(pad, "timed");
    const timedText = await pad.locator("#pane-material").innerText();
    if (!/Next in \d+:\d+/.test(timedText)) throw new Error(`Timed indicator missing: ${timedText.slice(0, 240)}`);
    const orderedPad = await metrics(pad);
    if (orderedPad.material.width < 200 || orderedPad.suggestions.width < 200) {
      throw new Error(`Ordered iPad portrait was not side by side: ${JSON.stringify(orderedPad)}`);
    }
    const ipadOrderedShot = await saveShot(pad, "ipad-live-ordered.png");
    await pad.setViewportSize({ width: landscape.viewport.width, height: landscape.viewport.height });
    await pad.waitForTimeout(200);
    const orderedWide = await metrics(pad);
    if (orderedWide.material.width < 200 || orderedWide.suggestions.width < 200) {
      throw new Error(`Ordered iPad landscape was not side by side: ${JSON.stringify(orderedWide)}`);
    }
    const ipadOrderedLandscapeShot = await saveShot(pad, "ipad-live-ordered-landscape.png");
    console.log(JSON.stringify({
      materialShot,
      cluesShot,
      orderedShot,
      suggestionsShot,
      iphone15Shot,
      portraitShot,
      ipadCluesShot,
      landscapeShot,
      ipadCluesLandscapeShot,
      ipadOrderedShot,
      ipadOrderedLandscapeShot,
      iphone,
      orderedPhone,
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

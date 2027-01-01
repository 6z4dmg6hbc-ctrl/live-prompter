import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8107;
const base = `http://127.0.0.1:${port}/`;
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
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
  throw new Error("v17 ux server did not start");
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

test("export buttons appear once, webhook fields save on input, and the shell is v26", () => {
  const exportNotes = [...html.matchAll(/>Export notes</g)];
  const exportSlides = [...html.matchAll(/>Export complete slides</g)];
  assert.equal(exportNotes.length, 1);
  assert.equal(exportSlides.length, 1);
  assert.match(html, /id="setup-export"/);
  assert.match(html, /id="setup-export-slides"/);
  assert.doesNotMatch(html, /id="export"/);
  assert.doesNotMatch(html, /id="export-slides"/);
  assert.match(html, /id="ordered-include-sets"/);
  assert.match(html, /id="clues-include-sets"/);
  assert.match(app, /bot-webhook-url"\)\?\.addEventListener\("input"/);
  assert.match(app, /bot-webhook-key"\)\?\.addEventListener\("input"/);
  assert.match(html, /v31/);
});

test("AI organize ingests pasted Ordered notes, a fresh session resets, and sets can be combined", async () => {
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
    await page.fill("#paste", "Teleology deals with the purposes and goals of things. Christian teleology says all things were made to glorify God.");
    await page.click("#ai-organize");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    const afterOrganize = await page.evaluate(() => ({
      paste: document.querySelector("#paste")?.value || "",
      summary: document.querySelector("#sources-summary")?.textContent || "",
      status: document.querySelector("#ai-prep-status")?.textContent || "",
      files: window.__prompter.snapshot().files,
    }));
    assert.equal(afterOrganize.paste, "");
    assert.match(afterOrganize.summary, /document/);
    assert.doesNotMatch(afterOrganize.status, /Add Ordered material first/);
    assert.ok(afterOrganize.files.some((name) => /Pasted notes/.test(name)));

    await page.fill("#goal", "Decide the outage window");
    await page.fill("#audience", "Ops managers");
    await page.fill("#paste", "Unsaved paste that should clear.");
    await page.evaluate(() => window.__prompter.setTranscript("The Riverside tie reached one hundred twelve MVA."));
    await page.click("#open-prompts");
    await page.waitForFunction(() => document.querySelector(".app").classList.contains("is-live"));
    await page.click("#open-setup");
    await page.click("#new-session");
    await page.waitForFunction(() => /Started a fresh session/.test(
      `${document.querySelector("#session-status")?.textContent || ""} ${document.querySelector("#status")?.textContent || ""}`,
    ));
    const reset = await page.evaluate(() => ({
      goal: document.querySelector("#goal")?.value || "",
      audience: document.querySelector("#audience")?.value || "",
      paste: document.querySelector("#paste")?.value || "",
      cluesPaste: document.querySelector("#clues-paste")?.value || "",
      transcript: document.querySelector("#transcript-final")?.textContent || "",
      live: document.querySelector(".app").classList.contains("is-live"),
      files: window.__prompter.fileCount(),
      status: `${document.querySelector("#session-status")?.textContent || ""} ${document.querySelector("#status")?.textContent || ""}`,
    }));
    assert.equal(reset.goal, "");
    assert.equal(reset.audience, "");
    assert.equal(reset.paste, "");
    assert.equal(reset.cluesPaste, "");
    assert.equal(reset.transcript, "");
    assert.equal(reset.live, false);
    assert.ok(reset.files >= 1);
    assert.match(reset.status, /Started a fresh session/);
    const confirmationVisible = await page.evaluate(() => {
      const status = document.querySelector("#session-status");
      const mode = document.querySelector("#listen-mode")?.textContent || "";
      const rect = status?.getBoundingClientRect();
      const inView = Boolean(rect && rect.bottom > 0 && rect.top < window.innerHeight);
      return { mode, inView, text: status?.textContent || "" };
    });
    assert.match(confirmationVisible.mode, /Started a fresh session/);
    assert.match(confirmationVisible.text, /Started a fresh session/);
    assert.equal(confirmationVisible.inView, true);

    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.fill("#set-name", "Riverside briefing");
    await page.click("#add-set");
    await page.waitForFunction(() => [...document.querySelector("#set-select").options].some((option) => option.textContent === "Riverside briefing"));
    await page.fill("#paste", "The spare transformer lead time is 16 months.");
    await page.click("#add-paste");
    await page.waitForFunction(() => window.__prompter.fileCount() >= 1);
    const firstSetId = await page.evaluate(() => {
      const select = document.querySelector("#set-select");
      return [...select.options].find((option) => option.textContent !== "Riverside briefing")?.value || "";
    });
    await page.click("#ordered-include-dropdown summary");
    await page.locator(`#ordered-include-sets input[value="${firstSetId}"]`).check();
    await page.waitForFunction(() => /2 sets|combined|This talk/i.test(document.querySelector("#sources-summary")?.textContent || "")
      || window.__prompter.orderedStepTitles().join(" ").includes("glorify God"));
    const orderedTitles = await page.evaluate(() => window.__prompter.orderedStepTitles().join("\n"));
    assert.match(orderedTitles, /glorify God|purposes and goals/);
    assert.match(orderedTitles, /16 months/);

    await page.locator("#ordered-include-dropdown").evaluate((node) => { node.open = false; });
    await page.locator("#clues-own").scrollIntoViewIfNeeded();
    await page.locator("#clues-own").click();
    await page.waitForFunction(() => document.querySelector("#clues-sources").hidden === false);
    await page.locator("#clues-sources").evaluate((node) => { node.open = true; });
    await page.fill("#clues-paste", "The harbor crane inspection is due in March.");
    await page.click("#clues-add-paste");
    await page.waitForFunction(() => window.__prompter.snapshot().cluesFiles.length >= 1);
    await page.fill("#clues-set-name", "Yard notes");
    await page.click("#clues-add-set");
    await page.waitForFunction(() => [...document.querySelector("#clues-set-select").options].some((option) => option.textContent === "Yard notes"));
    await page.fill("#clues-paste", "Keep loading at or below 80 percent of nameplate.");
    await page.click("#clues-add-paste");
    await page.waitForFunction(() => window.__prompter.snapshot().cluesFiles.some((name) => /Pasted notes/.test(name)));
    const firstCluesId = await page.evaluate(() => {
      const select = document.querySelector("#clues-set-select");
      return [...select.options].find((option) => option.textContent !== "Yard notes")?.value || "";
    });
    await page.click("#clues-include-dropdown summary");
    await page.locator(`#clues-include-sets input[value="${firstCluesId}"]`).check();
    await page.click("#open-prompts");
    await page.fill("#clue-query", "harbor crane inspection");
    await page.waitForFunction(() => /harbor crane/.test(document.querySelector("#pane-clues")?.innerText || ""));
    await page.fill("#clue-query", "loading nameplate");
    await page.waitForFunction(() => /80 percent/.test(document.querySelector("#pane-clues")?.innerText || ""));

    const exports = await page.evaluate(() => ({
      notes: [...document.querySelectorAll("button")].filter((button) => button.textContent.trim() === "Export notes").length,
      slides: [...document.querySelectorAll("button")].filter((button) => button.textContent.trim() === "Export complete slides").length,
      bottomNotes: Boolean(document.querySelector(".controls #export")),
      bottomSlides: Boolean(document.querySelector(".controls #export-slides")),
    }));
    assert.equal(exports.notes, 1);
    assert.equal(exports.slides, 1);
    assert.equal(exports.bottomNotes, false);
    assert.equal(exports.bottomSlides, false);

    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, devices } from "playwright-core";
import { documentsFromChunks } from "../lib/ai.js";
import { buildLibraryBackup, restoreLibraryBackup } from "../lib/backup.js";
import { DB_NAME, createSet, listFiles, openDb } from "../lib/db.js";
import { ingestBytes, loadSetsMaterial, persistSetFileOrder } from "../lib/library.js";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";
import {
  RESOURCE_ORDER_KEY,
  applyFileOrder,
  moveFileId,
  readResourceOrder,
  resourceBoost,
  resourceKind,
  resourceText,
  stampFilePriorities,
} from "../lib/resources.js";
import { mergeLibrarySnapshots } from "../lib/sync.js";
import { memoryStorage } from "../lib/settings.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 8129;
const base = `http://127.0.0.1:${port}/`;
const shots = "/opt/cursor/artifacts";

async function freshDb() {
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
  return openDb();
}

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
  throw new Error("v29 resource server did not start");
}

async function openApp(browser, deviceName = "iPhone 15") {
  const context = await browser.newContext({
    ...devices[deviceName],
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

test("existing resources keep added order and can move up or down", () => {
  const files = stampFilePriorities([
    { id: "a", name: "first.txt", addedAt: 10 },
    { id: "b", name: "second.txt", addedAt: 20 },
    { id: "c", name: "third.txt", addedAt: 30 },
  ]);
  assert.deepEqual(files.map((file) => file.id), ["a", "b", "c"]);
  assert.deepEqual(moveFileId(["a", "b", "c"], "c", -1), ["a", "c", "b"]);
  assert.deepEqual(applyFileOrder(files, ["c", "a", "b"]).map((file) => file.id), ["c", "a", "b"]);
  assert.equal(resourceBoost(0) > resourceBoost(2), true);
});

test("resource order persists in IndexedDB, localStorage, backups, and cloud merge", async () => {
  const storage = memoryStorage();
  const db = await freshDb();
  const set = await createSet(db, "Riverside briefing");
  await ingestBytes(db, set.id, "first.txt", new TextEncoder().encode("First resource about the spare transformer."));
  await ingestBytes(db, set.id, "second.txt", new TextEncoder().encode("Second resource about the harbor crane."));
  const files = await listFiles(db, set.id);
  assert.deepEqual(files.map((file) => file.name), ["first.txt", "second.txt"]);
  await persistSetFileOrder(db, set.id, [files[1], files[0]], storage);
  const reordered = await listFiles(db, set.id);
  assert.deepEqual(reordered.map((file) => file.name), ["second.txt", "first.txt"]);
  assert.deepEqual(readResourceOrder(storage)[set.id], reordered.map((file) => file.id));
  assert.equal(storage.getItem(RESOURCE_ORDER_KEY).includes(reordered[0].id), true);

  const backup = await buildLibraryBackup(db, { activeSetId: set.id });
  assert.equal(backup.files.find((file) => file.name === "second.txt").priority, 0);
  db.close();

  const restoredDb = await freshDb();
  const restored = await restoreLibraryBackup(restoredDb, backup);
  assert.equal(restored.ok, true);
  const names = (await listFiles(restoredDb, set.id)).map((file) => file.name);
  assert.deepEqual(names, ["second.txt", "first.txt"]);
  restoredDb.close();

  const merged = mergeLibrarySnapshots(backup, backup);
  assert.equal(merged.files.every((file) => Number.isFinite(Number(file.priority))), true);
});

test("prep payloads and Clues ranking prefer earlier resources", async () => {
  const db = await freshDb();
  const set = await createSet(db, "Talk");
  await ingestBytes(db, set.id, "later.txt", new TextEncoder().encode("The spare transformer lead time is 16 months."));
  await ingestBytes(db, set.id, "earlier.txt", new TextEncoder().encode("The spare transformer lead time is 16 months."));
  const files = await listFiles(db, set.id);
  await persistSetFileOrder(db, set.id, [files[1], files[0]], memoryStorage());
  const material = await loadSetsMaterial(db, [set.id]);
  const docs = documentsFromChunks(material.chunks);
  assert.equal(docs[0].name, "earlier.txt");
  const cards = materialForTranscript({
    index: buildIndex(material.chunks),
    transcript: "the spare transformer lead time is sixteen months",
    prep: { goal: "Outage window" },
  });
  assert.equal(cards[0].fileName, "earlier.txt");
  db.close();
});

test("resource helpers classify paste, links, and files and rebuild readable text", () => {
  assert.equal(resourceKind({ name: "Pasted notes.txt" }), "paste");
  assert.equal(resourceKind({ name: "Harbor crane.txt", sourceUrl: "https://example.com/harbor" }), "link");
  assert.equal(resourceKind({ name: "briefing.pdf" }), "file");
  assert.match(
    resourceText(
      { id: "f1" },
      [
        { fileId: "f1", order: 1, text: "Second paragraph." },
        { fileId: "f1", order: 0, text: "First paragraph." },
      ],
    ),
    /First paragraph[\s\S]*Second paragraph/,
  );
});

test("Setup can reorder resources and open them without using Remove", async () => {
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
    const { context, page } = await openApp(browser, "iPhone 15");
    await page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await page.fill("#paste", "First pasted note about the spare transformer.");
    await page.click("#add-paste");
    await page.waitForFunction(() => document.querySelectorAll("#file-list li").length === 1);
    await page.fill("#paste", "Second pasted note about the harbor crane.");
    await page.click("#add-paste");
    await page.waitForFunction(() => document.querySelectorAll("#file-list li").length === 2);

    const namesBefore = await page.locator("#file-list .file-open").allTextContents();
    assert.deepEqual(namesBefore, ["Pasted notes.txt", "Pasted notes 2.txt"]);
    await page.locator("#file-list li").nth(1).getByRole("button", { name: /Move Pasted notes 2.txt up/ }).click();
    await page.waitForFunction(() => document.querySelector("#file-list .file-open")?.textContent === "Pasted notes 2.txt");
    const storedOrder = await page.evaluate(() => JSON.parse(localStorage.getItem("lp.resourceOrder") || "{}"));
    assert.equal(Object.values(storedOrder)[0].length, 2);

    await page.locator("#file-list .file-open").first().click();
    await page.waitForFunction(() => document.querySelector("#resource-viewer")?.hidden === false);
    assert.match(await page.locator("#resource-viewer-text").textContent(), /harbor crane/);
    await page.click("#resource-viewer-close");
    await page.waitForFunction(() => document.querySelector("#resource-viewer")?.hidden === true);

    await page.locator("#file-list li").first().getByRole("button", { name: "Remove" }).click();
    await page.waitForFunction(() => document.querySelectorAll("#file-list li").length === 1);
    assert.equal(await page.locator("#resource-viewer").isHidden(), true);
    await page.screenshot({ path: path.join(shots, "v29-iphone-resource-order.png"), fullPage: true });
    await context.close();

    const ipad = await openApp(browser, "iPad Pro 11");
    await ipad.page.locator("#ordered-sources").evaluate((node) => { node.open = true; });
    await ipad.page.fill("#paste", "iPad pasted note.");
    await ipad.page.click("#add-paste");
    await ipad.page.waitForFunction(() => document.querySelectorAll("#file-list li").length === 1);
    await ipad.page.locator("#file-list .file-open").click();
    await ipad.page.waitForFunction(() => document.querySelector("#resource-viewer")?.hidden === false);
    await ipad.page.screenshot({ path: path.join(shots, "v29-ipad-resource-viewer.png"), fullPage: false });
    await ipad.context.close();
  } finally {
    if (browser) await browser.close();
    server.kill("SIGTERM");
  }
});

import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import test from "node:test";
import { DB_NAME, createSet, listFiles, loadChunks, openDb } from "../lib/db.js";
import { ingestBytes } from "../lib/library.js";
import { buildIndex, materialForQuery } from "../lib/retrieve.js";
import {
  corsBlockedMessage,
  extractWebpage,
  fetchWebpage,
  normalizeWebpageUrl,
} from "../lib/webpage.js";

async function freshDb() {
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
  return openDb();
}

test("bare hostnames become https and unsafe schemes are rejected", () => {
  assert.equal(normalizeWebpageUrl("example.com/article").url, "https://example.com/article");
  assert.equal(normalizeWebpageUrl("  https://example.com/a  ").url, "https://example.com/a");
  assert.equal(normalizeWebpageUrl("http://example.com/a").url, "http://example.com/a");
  assert.equal(normalizeWebpageUrl("javascript:alert(1)").ok, false);
  assert.equal(normalizeWebpageUrl("file:///etc/passwd").ok, false);
  assert.equal(normalizeWebpageUrl("data:text/html,hi").ok, false);
  assert.match(normalizeWebpageUrl("javascript:alert(1)").message, /http/i);
  assert.equal(normalizeWebpageUrl("").ok, false);
});

test("readable title and text are extracted from fetched HTML", () => {
  const extracted = extractWebpage(
    `<html><head><title>Harbor crane</title><script>secret()</script></head>
     <body><h1>Inspection</h1><p>The harbor crane inspection is due in March.</p></body></html>`,
    "https://example.com/harbor",
  );
  assert.equal(extracted.title, "Harbor crane");
  assert.match(extracted.text, /harbor crane inspection is due in March/);
  assert.doesNotMatch(extracted.text, /secret/);
  assert.equal(extracted.sourceUrl, "https://example.com/harbor");
});

test("a fetched webpage is stored with its source URL and can be searched", async () => {
  const db = await freshDb();
  const set = await createSet(db, "Talk");
  const page = await fetchWebpage("example.com/harbor", {
    fetchImpl: async (url) => {
      assert.equal(url, "https://example.com/harbor");
      return new Response(
        "<html><head><title>Harbor crane</title></head><body><p>The harbor crane inspection is due in March.</p></body></html>",
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    },
  });
  assert.equal(page.ok, true);
  await ingestBytes(db, set.id, `${page.title}.txt`, new TextEncoder().encode(page.text), { sourceUrl: page.sourceUrl });
  const files = await listFiles(db, set.id);
  assert.equal(files[0].sourceUrl, "https://example.com/harbor");
  const chunks = await loadChunks(db, set.id);
  const cards = materialForQuery({
    index: buildIndex(chunks),
    query: "harbor crane inspection",
  });
  assert.equal(cards[0].fileName, "Harbor crane.txt");
  db.close();
});

test("a CORS or network block returns a plain-language way to bring the page in", async () => {
  const blocked = await fetchWebpage("https://blocked.example/article", {
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "cors");
  assert.match(blocked.message, /blocked/i);
  assert.match(blocked.message, /paste/i);
  assert.match(blocked.message, /PDF/i);
  assert.equal(blocked.message, corsBlockedMessage("https://blocked.example/article"));

  const offline = await fetchWebpage("https://example.com/article", {
    online: false,
    fetchImpl: async () => {
      throw new Error("should not fetch");
    },
  });
  assert.equal(offline.ok, false);
  assert.match(offline.message, /offline|connection/i);
});

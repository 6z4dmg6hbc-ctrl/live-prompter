import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LIVE_APP_URL,
  aiStatusText,
  blendAiClues,
  candidateChunks,
  createLiveAiGate,
  documentsFromChunks,
  fetchHealth,
  pollPrepJob,
  postApi,
  resolvePrepAiMode,
  startPrepJob,
  staticHostApiMessage,
} from "../lib/ai.js";
import { fetchWebpage } from "../lib/webpage.js";

test("AI status text covers Grok Bot prep, direct xAI, missing setup, and offline fallback", () => {
  assert.equal(aiStatusText({ online: false }), "Offline — using on-device engine");
  assert.equal(
    aiStatusText({ online: true, health: { aiConfigured: false, botPrepConfigured: true }, prepAiMode: "bot" }),
    "Grok Bot prep ready",
  );
  assert.equal(
    aiStatusText({ online: true, health: { aiConfigured: true, botPrepConfigured: false }, prepAiMode: "xai" }),
    "AI ready",
  );
  assert.equal(
    aiStatusText({ online: true, health: { aiConfigured: false, botPrepConfigured: false }, prepAiMode: "bot" }),
    "Add a Grok Bot webhook to organize beats",
  );
  assert.equal(aiStatusText({ online: true, health: null }), "Offline — using on-device engine");
});

test("prep AI defaults to Grok Bot and can switch to direct xAI when the key is configured", () => {
  assert.equal(resolvePrepAiMode({ stored: "", health: { aiConfigured: false } }), "bot");
  assert.equal(resolvePrepAiMode({ stored: "bot", health: { aiConfigured: true } }), "bot");
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: true } }), "xai");
  assert.equal(resolvePrepAiMode({ stored: "xai", health: { aiConfigured: false } }), "bot");
});

test("Grok Bot prep submits a job and polls until markdown is ready", async () => {
  const calls = [];
  const started = await startPrepJob(
    { goal: "Outage", documents: [{ name: "n.txt", text: "112 MVA" }] },
    {
      passcode: "talk-pass",
      fetchImpl: async (url, options) => {
        calls.push({ url, method: options.method, body: options.body });
        return new Response(JSON.stringify({ ok: true, jobId: "job-1", readToken: "read-1", status: "processing" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  assert.equal(started.jobId, "job-1");
  assert.equal(calls[0].url, "./api/prep-jobs");

  let polls = 0;
  const done = await pollPrepJob("job-1", "read-1", {
    intervalMs: 1,
    fetchImpl: async (url) => {
      polls += 1;
      assert.match(String(url), /id=job-1/);
      assert.match(String(url), /token=read-1/);
      const body =
        polls === 1
          ? { ok: true, jobId: "job-1", status: "processing" }
          : { ok: true, jobId: "job-1", status: "done", title: "Beats", markdown: "## Peak\n- 112 MVA" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(done.markdown.includes("112 MVA"), true);
  assert.equal(polls, 2);
});

test("live AI assist waits for new transcript and throttles requests", () => {
  let now = 1_000;
  const gate = createLiveAiGate({ intervalMs: 7000, now: () => now });
  assert.equal(gate.shouldRequest(""), false);
  assert.equal(gate.shouldRequest("the spare transformer"), true);
  gate.begin("the spare transformer");
  gate.end();
  assert.equal(gate.shouldRequest("the spare transformer"), false);
  now += 3000;
  assert.equal(gate.shouldRequest("the spare transformer lead time"), false);
  now += 5000;
  assert.equal(gate.shouldRequest("the spare transformer lead time"), true);
});

test("prep documents keep original file names and live candidates stay compact", () => {
  const docs = documentsFromChunks([
    { fileName: "talk-outline.md", text: "Opening", locator: "paragraph 1" },
    { fileName: "talk-outline.md", text: "Ask for the window", locator: "paragraph 2" },
    { fileName: "scan.pdf", text: "unreadable", locator: "unreadable" },
  ]);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].name, "talk-outline.md");
  assert.match(docs[0].text, /Ask for the window/);
  const candidates = candidateChunks(
    Array.from({ length: 14 }, (_, index) => ({ id: `c${index}`, fileName: "n.txt", locator: "p", text: `Note ${index}` })),
    10,
  );
  assert.equal(candidates.length, 10);
});

test("AI clues blend ahead of local BM25 cards without dropping local matches", () => {
  const chunks = [{ id: "c1", fileName: "notes.txt", locator: "paragraph 1", text: "The spare transformer lead time is 16 months." }];
  const local = [{ id: "local", kind: "figure", text: "Reached 112 MVA.", fileName: "loading-notes.txt" }];
  const blended = blendAiClues(local, [{ id: "c1", excerpt: "spare transformer lead time" }], chunks);
  assert.equal(blended[0].fileName, "notes.txt");
  assert.equal(blended.some((card) => /112 MVA/.test(card.text)), true);
});

test("webpage loading tries the server helper before a direct browser fetch", async () => {
  const page = await fetchWebpage("example.com/harbor", {
    online: true,
    serverFetch: async (url) => {
      assert.equal(url, "https://example.com/harbor");
      return { ok: true, url, title: "Harbor crane", text: "Inspection is due in March." };
    },
    fetchImpl: async () => {
      throw new Error("direct fetch should not run");
    },
  });
  assert.equal(page.ok, true);
  assert.equal(page.fileName, "Harbor crane.txt");
  assert.match(page.text, /March/);

  const fallback = await fetchWebpage("https://example.com/harbor", {
    online: true,
    serverFetch: async () => {
      throw new Error("no api");
    },
    fetchImpl: async () =>
      new Response("<html><head><title>Harbor crane</title></head><body><p>Inspection is due in March.</p></body></html>", { status: 200 }),
  });
  assert.equal(fallback.ok, true);
  assert.match(fallback.text, /March/);
});

test("health fetch failure is treated as the on-device fallback", async () => {
  const offline = await fetchHealth({ online: false });
  assert.equal(offline.offline, true);
  const missing = await fetchHealth({
    online: true,
    fetchImpl: async () => {
      throw new Error("no server");
    },
  });
  assert.equal(missing.ok, false);
});

test("the service worker never caches API routes", () => {
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /CACHE_VERSION = "live-prompter-v23"/);
  assert.match(sw, /\/api\//);
  assert.match(sw, /if \(request\.method !== "GET"\) return;/);
  assert.match(sw, /lib\/ai\.js/);
});

test("HTTP 405 and GitHub Pages hosts explain that AI needs the live Vercel app", async () => {
  assert.equal(LIVE_APP_URL, "https://live-prompter-sandy.vercel.app");
  const friendly = staticHostApiMessage();
  assert.match(friendly, /AI organize/i);
  assert.match(friendly, /Webpage/i);
  assert.match(friendly, /https:\/\/live-prompter-sandy\.vercel\.app/);
  assert.match(friendly, /GitHub Pages/i);
  assert.doesNotMatch(friendly, /Request failed \(405\)/);

  await assert.rejects(
    () =>
      postApi("./api/prep-jobs", { goal: "Outage" }, {
        hostname: "127.0.0.1",
        fetchImpl: async () => new Response("<html><h1>405 Not Allowed</h1></html>", { status: 405 }),
      }),
    (error) => {
      assert.match(error.message, /https:\/\/live-prompter-sandy\.vercel\.app/);
      assert.doesNotMatch(error.message, /Request failed \(405\)/);
      assert.equal(error.status, 405);
      return true;
    },
  );

  let fetched = 0;
  await assert.rejects(
    () =>
      startPrepJob(
        { goal: "Outage", documents: [{ name: "n.txt", text: "112 MVA" }] },
        {
          hostname: "6z4dmg6hbc-ctrl.github.io",
          fetchImpl: async () => {
            fetched += 1;
            return new Response("{}", { status: 200 });
          },
        },
      ),
    (error) => {
      assert.match(error.message, /https:\/\/live-prompter-sandy\.vercel\.app/);
      assert.doesNotMatch(error.message, /Request failed \(405\)/);
      return true;
    },
  );
  assert.equal(fetched, 0);
});

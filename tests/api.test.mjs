import assert from "node:assert/strict";
import test from "node:test";
import health from "../api/health.js";
import fetchPage from "../api/fetch-page.js";
import prep from "../api/ai/prep.js";
import clues from "../api/ai/clues.js";
import stt from "../api/stt.js";
import { handleClues, handleFetchPage, handleHealth, handlePrep } from "../lib/server/handlers.js";
import { assertPublicUrl, hostnameBlocked, isPrivateIp } from "../lib/server/ssrf.js";

function request(url, { method = "GET", body, passcode } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response) {
  return { status: response.status, body: await response.json() };
}

function invoke(route, req) {
  assert.equal(typeof route.fetch, "function");
  return route.fetch(req);
}

test("api routes export Vercel Web Fetch handlers", async () => {
  for (const route of [health, fetchPage, prep, clues, stt]) {
    assert.equal(typeof route.fetch, "function");
    assert.equal(typeof route, "object");
  }
});

test("health reports whether AI, Grok Bot prep, blob storage, and the passcode are configured", async () => {
  const previous = {
    XAI_API_KEY: process.env.XAI_API_KEY,
    APP_PASSCODE: process.env.APP_PASSCODE,
    PROMPTER_WEBHOOK_URL: process.env.PROMPTER_WEBHOOK_URL,
    PROMPTER_WEBHOOK_KEY: process.env.PROMPTER_WEBHOOK_KEY,
    BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
  };
  delete process.env.XAI_API_KEY;
  delete process.env.APP_PASSCODE;
  delete process.env.PROMPTER_WEBHOOK_URL;
  delete process.env.PROMPTER_WEBHOOK_KEY;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  const bare = await read(await invoke(health, request("http://local/api/health")));
  assert.equal(bare.status, 200);
  assert.deepEqual(bare.body, {
    ok: true,
    aiConfigured: false,
    botPrepConfigured: false,
    blobConfigured: false,
    passcodeRequired: false,
  });

  process.env.XAI_API_KEY = "test-key-not-real";
  process.env.APP_PASSCODE = "talk-pass";
  process.env.PROMPTER_WEBHOOK_URL = "https://hooks.example/prep";
  process.env.PROMPTER_WEBHOOK_KEY = "webhook-secret";
  process.env.BLOB_READ_WRITE_TOKEN = "blob-token-not-real";
  const ready = await read(await handleHealth(request("http://local/api/health")));
  assert.equal(ready.body.aiConfigured, true);
  assert.equal(ready.body.botPrepConfigured, true);
  assert.equal(ready.body.blobConfigured, true);
  assert.equal(ready.body.passcodeRequired, true);

  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("SSRF checks block local, private, and metadata addresses", async () => {
  assert.equal(hostnameBlocked("localhost"), true);
  assert.equal(hostnameBlocked("notes.local"), true);
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.0.0.8"), true);
  assert.equal(isPrivateIp("192.168.1.9"), true);
  assert.equal(isPrivateIp("169.254.169.254"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  const local = await assertPublicUrl("http://127.0.0.1/secret");
  assert.equal(local.ok, false);
  const scheme = await assertPublicUrl("file:///etc/passwd");
  assert.equal(scheme.ok, false);
  const pub = await assertPublicUrl("https://example.com/article", async () => [{ address: "93.184.216.34" }]);
  assert.equal(pub.ok, true);
  const rebound = await assertPublicUrl("https://evil.example/article", async () => [{ address: "10.1.2.3" }]);
  assert.equal(rebound.ok, false);
});

test("fetch-page extracts title and text, enforces passcode, and blocks unsafe URLs", async () => {
  const env = { APP_PASSCODE: "talk-pass" };
  const denied = await read(await handleFetchPage(request("http://local/api/fetch-page", { method: "POST", body: { url: "https://example.com" } }), { env }));
  assert.equal(denied.status, 401);

  const blocked = await read(
    await handleFetchPage(request("http://local/api/fetch-page", { method: "POST", body: { url: "http://localhost/admin" }, passcode: "talk-pass" }), {
      env,
    }),
  );
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /not allowed|http/i);

  const fetched = await read(
    await handleFetchPage(request("http://local/api/fetch-page", { method: "POST", body: { url: "example.com/harbor" }, passcode: "talk-pass" }), {
      env,
      lookupImpl: async () => [{ address: "93.184.216.34" }],
      fetchImpl: async (url) => {
        assert.equal(url, "https://example.com/harbor");
        return new Response("<html><head><title>Harbor crane</title></head><body><p>The harbor crane inspection is due in March.</p><script>secret()</script></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      },
    }),
  );
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.title, "Harbor crane");
  assert.match(fetched.body.text, /harbor crane inspection is due in March/);
  assert.doesNotMatch(fetched.body.text, /secret/);
  assert.equal(fetched.body.url, "https://example.com/harbor");

  const js = await read(await invoke(fetchPage, request("http://local/api/fetch-page", { method: "POST", body: { url: "javascript:alert(1)" } })));
  assert.equal(js.status, 400);
});

test("prep and clues require a key, honor the passcode, and parse mocked Grok JSON", async () => {
  const missing = await read(await handlePrep(request("http://local/api/ai/prep", { method: "POST", body: { documents: [{ name: "n", text: "Peak 112" }] } }), { env: {} }));
  assert.equal(missing.status, 503);

  const env = { XAI_API_KEY: "test-key-not-real", APP_PASSCODE: "talk-pass", XAI_MODEL: "grok-4.3" };
  const denied = await read(await handleClues(request("http://local/api/ai/clues", { method: "POST", body: { candidateChunks: [{ id: "c1", text: "112 MVA" }] } }), { env }));
  assert.equal(denied.status, 401);

  const prepResult = await read(
    await handlePrep(
      request("http://local/api/ai/prep", {
        method: "POST",
        passcode: "talk-pass",
        body: { goal: "Outage window", audience: "Ops", language: "en", documents: [{ name: "notes.txt", text: "Last July the tie reached 112 MVA." }] },
      }),
      {
        env,
        fetchImpl: async (url, options) => {
          assert.equal(url, "https://api.x.ai/v1/chat/completions");
          assert.equal(options.headers.Authorization, "Bearer test-key-not-real");
          const payload = JSON.parse(options.body);
          assert.equal(payload.model, "grok-4.3");
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ beats: [{ heading: "Summer peak", points: ["Last July the tie reached 112 MVA."] }] }) } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
    ),
  );
  assert.equal(prepResult.status, 200);
  assert.equal(prepResult.body.beats[0].heading, "Summer peak");
  assert.match(prepResult.body.markdown, /112 MVA/);

  const clueResult = await read(
    await handleClues(
      request("http://local/api/ai/clues", {
        method: "POST",
        passcode: "talk-pass",
        body: {
          goal: "Outage window",
          recentTranscript: "the transformer reserve",
          candidateChunks: [{ id: "c1", fileName: "notes.txt", locator: "paragraph 1", text: "The spare transformer lead time is 16 months." }],
        },
      }),
      {
        env,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ clues: [{ id: "c1", excerpt: "spare transformer lead time is 16 months" }], nudge: "Ask for the outage window next." }) } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      },
    ),
  );
  assert.equal(clueResult.status, 200);
  assert.equal(clueResult.body.clues[0].id, "c1");
  assert.match(clueResult.body.nudge, /outage window/);

  const failed = await read(
    await invoke(
      prep,
      request("http://local/api/ai/prep", {
        method: "POST",
        body: { documents: [{ name: "n", text: "hello" }] },
      }),
    ),
  );
  assert.ok(failed.status === 503 || failed.status === 401 || failed.status === 400);
});

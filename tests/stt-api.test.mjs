import assert from "node:assert/strict";
import test from "node:test";
import stt from "../api/stt.js";
import {
  GROK_STT_MODEL,
  MISSING_XAI_KEY_ERROR,
  XAI_STT_URL,
  buildSttFormData,
  handleStt,
  normalizeKeyterms,
} from "../lib/server/stt.js";
import { encodeWavPcm16 } from "../lib/grok-stt.js";

function request(url, { method = "POST", body, passcode, apiKey } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  if (apiKey) headers["x-xai-api-key"] = apiKey;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response) {
  return { status: response.status, body: await response.json() };
}

function wavBase64() {
  const samples = new Float32Array(1600);
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 8) * 0.2;
  return Buffer.from(encodeWavPcm16(samples)).toString("base64");
}

test("api/stt exports a Vercel fetch handler", async () => {
  assert.equal(typeof stt.fetch, "function");
  const missing = await read(await stt.fetch(request("http://local/api/stt", { method: "GET" })));
  assert.equal(missing.status, 405);
});

test("STT form appends file last, sends format only with language, and filters keyterms", () => {
  const audioBytes = Buffer.from(encodeWavPcm16(new Float32Array(160)));
  const withLang = buildSttFormData({
    audioBytes,
    language: "en",
    keyterms: ["Riverside", "riverside", "John 3:16", "x".repeat(80), "", "MVA"],
  });
  const keys = [...withLang.keys()];
  assert.equal(keys.at(-1), "file");
  assert.equal(withLang.get("model"), GROK_STT_MODEL);
  assert.equal(withLang.get("language"), "en");
  assert.equal(withLang.get("format"), "true");
  assert.deepEqual(withLang.getAll("keyterm"), ["Riverside", "John 3:16", "x".repeat(50), "MVA"]);

  const both = buildSttFormData({
    audioBytes,
    language: "both",
    keyterms: ["Spare transformer"],
  });
  assert.equal([...both.keys()].at(-1), "file");
  assert.equal(both.get("language"), null);
  assert.equal(both.get("format"), null);
  assert.deepEqual(normalizeKeyterms(Array.from({ length: 50 }, (_, i) => `Term ${i}`)).length, 40);
});

test("POST /api/stt uses the Vercel env key before a device header", async () => {
  const calls = [];
  const result = await read(
    await handleStt(
      request("https://prompter.example/api/stt", {
        apiKey: "header-key-not-real",
        body: { audioBase64: wavBase64(), mimeType: "audio/wav", language: "ru", keyterms: ["Псалом 23"] },
      }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async (url, init) => {
          calls.push({ url, init });
          return new Response(JSON.stringify({ text: "привет", language: "ru", duration: 1.4 }), { status: 200 });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, text: "привет", language: "ru", duration: 1.4 });
  assert.equal(calls[0].url, XAI_STT_URL);
  assert.equal(calls[0].init.headers.Authorization, "Bearer env-key-not-real");
  const form = calls[0].init.body;
  assert.equal([...form.keys()].at(-1), "file");
  assert.equal(form.get("language"), "ru");
  assert.equal(form.get("format"), "true");
});

test("POST /api/stt accepts a device xAI key when Vercel has none", async () => {
  const result = await read(
    await handleStt(
      request("https://prompter.example/api/stt", {
        apiKey: "header-key-not-real",
        body: { audioBase64: wavBase64(), language: "both" },
      }),
      {
        env: {},
        fetchImpl: async (_url, init) => {
          assert.equal(init.headers.Authorization, "Bearer header-key-not-real");
          assert.equal(init.body.get("language"), null);
          assert.equal(init.body.get("format"), null);
          return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
        },
      },
    ),
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.text, "hello");
});

test("POST /api/stt asks for a key, honors the passcode, and maps xAI errors", async () => {
  const missing = await read(
    await handleStt(request("https://prompter.example/api/stt", { body: { audioBase64: wavBase64() } }), { env: {} }),
  );
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, MISSING_XAI_KEY_ERROR);

  const denied = await read(
    await handleStt(
      request("https://prompter.example/api/stt", { body: { audioBase64: wavBase64() } }),
      { env: { APP_PASSCODE: "talk-pass", XAI_API_KEY: "env-key-not-real" } },
    ),
  );
  assert.equal(denied.status, 401);

  const unauthorized = await read(
    await handleStt(
      request("https://prompter.example/api/stt", {
        passcode: "talk-pass",
        body: { audioBase64: wavBase64(), language: "en" },
      }),
      {
        env: { APP_PASSCODE: "talk-pass", XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async () => new Response("nope", { status: 401 }),
      },
    ),
  );
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.body.error, /xAI API key was rejected/);

  const busy = await read(
    await handleStt(
      request("https://prompter.example/api/stt", { body: { audioBase64: wavBase64() } }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async () => new Response("slow down", { status: 429 }),
      },
    ),
  );
  assert.equal(busy.status, 429);

  const upstream = await read(
    await handleStt(
      request("https://prompter.example/api/stt", { body: { audioBase64: wavBase64() } }),
      {
        env: { XAI_API_KEY: "env-key-not-real" },
        fetchImpl: async () => new Response("bad", { status: 503 }),
      },
    ),
  );
  assert.equal(upstream.status, 502);
});

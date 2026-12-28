import assert from "node:assert/strict";
import test from "node:test";
import {
  TARGET_SAMPLE_RATE,
  bytesToBase64,
  createVadChunker,
  encodeWavPcm16,
  extractKeyterms,
  grokFailureMessage,
  grokRequestLanguage,
  resampleLinear,
  rms,
  speechEngine,
  stitchTranscript,
  transcribeGrokChunk,
  wavInfo,
} from "../lib/grok-stt.js";
import { createListener } from "../lib/speech.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import { nonSecretPreferences } from "../lib/sync.js";
import { stripSnapshotSecrets } from "../lib/server/library.js";

function tone(length, amplitude = 0.2) {
  const samples = new Float32Array(length);
  for (let i = 0; i < length; i += 1) samples[i] = Math.sin(i / 6) * amplitude;
  return samples;
}

test("16 kHz WAV encoding writes a mono PCM header and round-trips through base64", () => {
  const wav = encodeWavPcm16(tone(1600), TARGET_SAMPLE_RATE);
  const info = wavInfo(wav);
  assert.equal(info.channels, 1);
  assert.equal(info.sampleRate, 16000);
  assert.equal(info.bitsPerSample, 16);
  assert.equal(info.dataBytes, 3200);
  const encoded = bytesToBase64(wav);
  assert.equal(Buffer.from(encoded, "base64").length, wav.length);
});

test("resampling converts 48 kHz audio to 16 kHz without changing duration much", () => {
  const source = tone(4800);
  const resampled = resampleLinear(source, 48000, 16000);
  assert.equal(resampled.length, 1600);
  assert.ok(rms(resampled) > 0.05);
});

test("VAD skips silence, flushes after a pause, and caps long speech", () => {
  const chunker = createVadChunker({
    sampleRate: 16000,
    rmsThreshold: 0.02,
    pauseMs: 400,
    maxSpeechMs: 1700,
    minSpeechMs: 200,
    overlapMs: 160,
  });
  const silence = new Float32Array(1600);
  assert.deepEqual(chunker.push(silence), []);

  const speech = tone(16000 * 0.5, 0.3);
  assert.deepEqual(chunker.push(speech), []);
  const paused = chunker.push(new Float32Array(16000 * 0.45));
  assert.equal(paused.length, 1);
  assert.ok(paused[0].length > speech.length);

  const long = createVadChunker({ sampleRate: 16000, maxSpeechMs: 800, minSpeechMs: 200, pauseMs: 400 });
  const flushed = long.push(tone(16000 * 0.9, 0.3));
  assert.equal(flushed.length, 1);
});

test("keyterm extraction keeps headings, Scripture, acronyms, and proper nouns", () => {
  const terms = extractKeyterms([
    { fileName: "talk-outline.md", locator: "Spare transformer", text: "## Riverside outage\nLead time is 16 MVA.\nSee John 3:16 and Psalm 23." },
    { fileName: "clues.txt", locator: "paragraph 1", text: "Harbor Crane inspection with NASA notes." },
  ]);
  assert.ok(terms.includes("Spare transformer"));
  assert.ok(terms.includes("Riverside outage") || terms.some((term) => /Riverside/.test(term)));
  assert.ok(terms.some((term) => /John 3:16/.test(term)));
  assert.ok(terms.includes("MVA") || terms.includes("NASA"));
  assert.ok(terms.length <= 40);
  assert.ok(terms.every((term) => term.length <= 50));
});

test("transcript stitching drops overlapped words from the next chunk", () => {
  const first = stitchTranscript("", "Lead time is sixteen months");
  assert.equal(first.delta, "Lead time is sixteen months");
  const second = stitchTranscript(first.committed, "sixteen months for the spare");
  assert.equal(second.delta, "for the spare");
});

test("Grok helpers keep browser as the default engine and omit language for both", () => {
  assert.equal(speechEngine(""), "browser");
  assert.equal(speechEngine("grok"), "grok");
  assert.equal(grokRequestLanguage("en"), "en");
  assert.equal(grokRequestLanguage("ru"), "ru");
  assert.equal(grokRequestLanguage("both"), "");
  assert.match(grokFailureMessage({ status: 405, hostname: "example.github.io" }), /live-prompter-sandy\.vercel\.app/);
  assert.match(grokFailureMessage({ online: false }), /Browser/);
});

test("client STT posts JSON to /api/stt and sends the device key header", async () => {
  const calls = [];
  const result = await transcribeGrokChunk({
    audioBase64: "UklGRg==",
    language: "en",
    keyterms: ["Riverside"],
    apiKey: "device-key-not-real",
    hostname: "live-prompter-sandy.vercel.app",
    online: true,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, text: "hello there", language: "en", duration: 1.2 }), { status: 200 });
    },
  });
  assert.equal(result.text, "hello there");
  assert.equal(calls[0].url, "./api/stt");
  assert.equal(calls[0].init.headers["x-xai-api-key"], "device-key-not-real");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.language, "en");
  assert.deepEqual(body.keyterms, ["Riverside"]);
});

test("settings persist speechEngine and xaiApiKey, and sync strips the key", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).speechEngine, "browser");
  assert.equal(loadSettings(storage).xaiApiKey, "");
  saveSettings(storage, { speechEngine: "grok", xaiApiKey: "device-key-not-real", speechLanguage: "both" });
  assert.equal(loadSettings(storage).speechEngine, "grok");
  assert.equal(loadSettings(storage).xaiApiKey, "device-key-not-real");
  const prefs = nonSecretPreferences(loadSettings(storage));
  assert.equal(prefs.xaiApiKey, undefined);
  assert.equal(prefs.speechEngine, "grok");
  const stripped = stripSnapshotSecrets({ preferences: { xaiApiKey: "device-key-not-real", speechEngine: "grok" } });
  assert.equal(stripped.preferences.xaiApiKey, undefined);
  assert.equal(stripped.preferences.speechEngine, "grok");
});

test("Grok speech engine starts the capture helper instead of browser captions", async () => {
  const finals = [];
  let started = 0;
  let stopped = 0;
  const listener = createListener({
    Recognition: class {
      start() {
        throw new Error("browser captions should stay off");
      }
    },
    getSettings: () => ({ speechEngine: "grok", speechLanguage: "en" }),
    createGrokCapture: () => ({
      async start() {
        started += 1;
      },
      stop() {
        stopped += 1;
      },
    }),
    onFinal: (text) => finals.push(text),
  });
  assert.equal(listener.start({ force: true }), "grok");
  assert.equal(listener.listening, true);
  await Promise.resolve();
  assert.equal(started, 1);
  listener.stop();
  assert.equal(stopped, 1);
  assert.equal(listener.listening, false);
});

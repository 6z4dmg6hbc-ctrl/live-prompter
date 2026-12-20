import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTranscriptionRequest,
  createListener,
  extensionForMime,
  isStandaloneDisplay,
  pickRecorderMime,
  transcribeClip,
} from "../lib/speech.js";

class FakeRecognition {
  static instances = [];
  constructor() {
    this.continuous = false;
    this.interimResults = false;
    this.lang = "";
    this.started = 0;
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started += 1;
  }
  stop() {
    this.stopped = true;
  }
}

function queuedSchedule() {
  const queued = [];
  return {
    queued,
    schedule(fn, ms) {
      const id = queued.length + 1;
      queued.push({ id, fn, ms });
      return id;
    },
    clear() {},
  };
}

test("live captions restart after the browser ends a session", () => {
  FakeRecognition.instances = [];
  const clock = queuedSchedule();
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({}),
  });
  assert.equal(listener.start(), "captions");
  assert.equal(FakeRecognition.instances[0].continuous, true);
  assert.equal(FakeRecognition.instances[0].interimResults, true);
  FakeRecognition.instances[0].onend();
  assert.equal(clock.queued[0].ms, 300);
  clock.queued[0].fn();
  assert.equal(FakeRecognition.instances.length, 2);
  assert.equal(FakeRecognition.instances[1].started, 1);
  listener.stop();
  const count = FakeRecognition.instances.length;
  FakeRecognition.instances.at(-1).onend?.();
  assert.equal(FakeRecognition.instances.length, count);
});

test("a blocked recognizer falls back only when a transcription address exists", async () => {
  FakeRecognition.instances = [];
  const statuses = [];
  const modes = [];
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({}),
    onStatus: (status) => statuses.push(status),
    onMode: (mode) => modes.push(mode),
  });
  listener.start();
  FakeRecognition.instances[0].onerror({ error: "not-allowed" });
  assert.equal(listener.mode, "needs-transcription");
  assert.equal(listener.listening, false);
  assert.ok(statuses.includes("no-transcription-address"));
  assert.ok(modes.includes("needs-transcription"));

  const recorded = [];
  const withAddress = createListener({
    Recognition: FakeRecognition,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({ sttBaseUrl: "https://example.test/v1", sttApiKey: "test-key-not-real" }),
    onStatus: (status) => statuses.push(status),
    recordClip: async () => {
      recorded.push("clip");
      if (recorded.length > 1) withAddress.stop();
      return new Blob(["audio"], { type: "audio/mp4" });
    },
    fetchImpl: async () => new Response(JSON.stringify({ text: "" }), { status: 200 }),
  });
  withAddress.start();
  FakeRecognition.instances.at(-1).onerror({ error: "not-allowed" });
  assert.equal(withAddress.listening, false);
  assert.equal(recorded.length, 0);
  assert.ok(statuses.includes("tap-to-record"));
  assert.equal(withAddress.start(), "recorder");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(recorded.length >= 1);
});

test("without live captions the app records clips for an OpenAI-compatible transcription endpoint", async () => {
  const finals = [];
  let recorded = 0;
  const listener = createListener({
    Recognition: null,
    schedule(fn) {
      return fn;
    },
    clear() {},
    getSettings: () => ({ sttBaseUrl: "https://example.test/v1", sttApiKey: "test-key-not-real", sttModel: "whisper-1" }),
    onFinal: (text) => finals.push(text),
    recordClip: async () => {
      recorded += 1;
      if (recorded > 1) listener.stop();
      return new Blob(["audio"], { type: "audio/webm" });
    },
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://example.test/v1/audio/transcriptions");
      assert.equal(options.headers.Authorization, "Bearer test-key-not-real");
      assert.equal(options.headers["Content-Type"], undefined);
      return new Response(JSON.stringify({ text: "Riverside tie" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  assert.equal(listener.start(), "recorder");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(finals, ["Riverside tie"]);
  assert.equal(pickRecorderMime((type) => type === "audio/mp4"), "audio/mp4");
  assert.equal(extensionForMime("audio/webm;codecs=opus"), "webm");
  assert.equal(isStandaloneDisplay({ navigator: { standalone: true } }), true);
  const request = buildTranscriptionRequest({
    baseUrl: "https://example.test/v1/",
    apiKey: "test-key-not-real",
    model: "whisper-1",
    file: new Blob(["a"], { type: "audio/mp4" }),
  });
  assert.equal(request.url, "https://example.test/v1/audio/transcriptions");
});

test("transcription reads the text field", async () => {
  const text = await transcribeClip(
    {
      fetchImpl: async () => new Response(JSON.stringify({ text: "  hello  " }), { status: 200 }),
    },
    { sttBaseUrl: "https://example.test/v1", sttApiKey: "k", sttModel: "whisper-1" },
    new Blob(["a"], { type: "audio/mp4" }),
  );
  assert.equal(text, "hello");
});

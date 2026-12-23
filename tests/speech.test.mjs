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
    if (FakeRecognition.throwOnStart) {
      const error = new Error("InvalidStateError");
      error.name = "InvalidStateError";
      throw error;
    }
  }
  stop() {
    this.stopped = true;
  }
  abort() {
    this.aborted = true;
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
  FakeRecognition.throwOnStart = false;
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
  FakeRecognition.throwOnStart = false;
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
  assert.equal(listener.mode, "idle");
  assert.equal(listener.listening, false);
  assert.ok(statuses.includes("not-allowed"));
  assert.equal(statuses.includes("no-transcription-address"), false);
  assert.equal(modes.includes("needs-transcription"), false);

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
  assert.equal(withAddress.start(), "captions");
  FakeRecognition.instances.at(-1).onerror({ error: "not-allowed" });
  assert.equal(withAddress.listening, false);
  assert.ok(statuses.includes("tap-to-record"));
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

function listenerWithStatuses(settings = {}) {
  const statuses = [];
  const modes = [];
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => settings,
    onStatus: (status) => statuses.push(status),
    onMode: (mode) => modes.push(mode),
  });
  return { listener, statuses, modes };
}

test("recognition errors do not permanently block later Start listening taps", () => {
  FakeRecognition.throwOnStart = false;
  for (const code of ["audio-capture", "not-allowed", "service-not-allowed"]) {
    FakeRecognition.instances = [];
    const { listener, statuses } = listenerWithStatuses();
    assert.equal(listener.start(), "captions");
    FakeRecognition.instances[0].onerror({ error: code });
    assert.equal(listener.listening, false);
    assert.equal(listener.mode, "idle");
    assert.ok(statuses.includes(code), `${code} status should be kept`);
    assert.equal(statuses.includes("no-transcription-address"), false);
    statuses.length = 0;
    assert.equal(listener.start(), "captions");
    assert.equal(listener.listening, true);
    assert.equal(FakeRecognition.instances.length, 2);
    assert.equal(FakeRecognition.instances[1].started, 1);
    listener.stop();
  }
});

test("a synchronous recognition start throw stays retryable when no transcription address is set", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = true;
  const { listener, statuses } = listenerWithStatuses();
  assert.equal(listener.start(), "idle");
  assert.equal(listener.listening, false);
  assert.equal(statuses.includes("no-transcription-address"), false);
  assert.ok(statuses.includes("recognition-start-failed"));
  FakeRecognition.throwOnStart = false;
  assert.equal(listener.start(), "captions");
  assert.equal(listener.listening, true);
  assert.equal(FakeRecognition.instances.at(-1).started, 1);
  listener.stop();
});

test("aborted recognition errors are ignored and do not stop a live session", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const { listener, statuses } = listenerWithStatuses();
  assert.equal(listener.start(), "captions");
  FakeRecognition.instances[0].onerror({ error: "aborted" });
  assert.equal(listener.listening, true);
  assert.equal(listener.mode, "captions");
  assert.deepEqual(statuses, []);
  listener.stop();
});

test("stale recognition error and end events from a replaced session are ignored", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const clock = queuedSchedule();
  const statuses = [];
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({}),
    onStatus: (status) => statuses.push(status),
  });
  assert.equal(listener.start(), "captions");
  const first = FakeRecognition.instances[0];
  const staleError = first.onerror;
  const staleEnd = first.onend;
  listener.stop();
  assert.equal(first.onresult, null);
  assert.equal(first.onerror, null);
  assert.equal(first.onend, null);
  assert.equal(first.aborted, true);
  assert.equal(listener.start(), "captions");
  const second = FakeRecognition.instances[1];
  staleError?.({ error: "audio-capture" });
  staleEnd?.();
  assert.equal(listener.listening, true);
  assert.equal(listener.mode, "captions");
  assert.equal(statuses.includes("audio-capture"), false);
  assert.equal(statuses.includes("no-transcription-address"), false);
  assert.equal(FakeRecognition.instances.length, 2);
  second.onend();
  assert.equal(clock.queued.length, 1);
  clock.queued[0].fn();
  assert.equal(FakeRecognition.instances.length, 3);
  listener.stop();
});

test("a configured transcription address still records after recognition fails to start", async () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = true;
  const recorded = [];
  const statuses = [];
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({ sttBaseUrl: "https://example.test/v1", sttApiKey: "test-key-not-real" }),
    onStatus: (status) => statuses.push(status),
    recordClip: async () => {
      recorded.push("clip");
      if (recorded.length > 1) listener.stop();
      return new Blob(["audio"], { type: "audio/mp4" });
    },
    fetchImpl: async () => new Response(JSON.stringify({ text: "" }), { status: 200 }),
  });
  assert.equal(listener.start(), "recorder");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(recorded.length >= 1);
  assert.equal(statuses.includes("no-transcription-address"), false);
  FakeRecognition.throwOnStart = false;
});

test("missing recognition still asks for a transcription address, and a configured address still records", async () => {
  const statuses = [];
  const missing = createListener({
    Recognition: null,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({}),
    onStatus: (status) => statuses.push(status),
  });
  assert.equal(missing.start(), "needs-transcription");
  assert.equal(missing.listening, false);
  assert.ok(statuses.includes("no-transcription-address"));

  const recorded = [];
  const recorder = createListener({
    Recognition: null,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({ sttBaseUrl: "https://example.test/v1", sttApiKey: "test-key-not-real" }),
    onStatus: (status) => statuses.push(status),
    recordClip: async () => {
      recorded.push("clip");
      if (recorded.length > 1) recorder.stop();
      return new Blob(["audio"], { type: "audio/mp4" });
    },
    fetchImpl: async () => new Response(JSON.stringify({ text: "clip text" }), { status: 200 }),
  });
  assert.equal(recorder.start(), "recorder");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(recorded.length >= 1);
});

test("status copy keeps the real recognition error instead of the missing-window banner", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /Speech recognition was blocked\. Check that Microphone and Dictation are on, then tap Start listening again\./);
  assert.match(app, /Could not access the microphone\. Wait a moment and tap Start listening again\./);
  assert.match(app, /code === "audio-capture"/);
  assert.match(app, /code === "recognition-start-failed"/);
});

test("syncLanguage aborts the old recognizer and restarts after a settle delay", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const clock = queuedSchedule();
  let language = "en";
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({ speechLanguage: language }),
  });
  assert.equal(listener.start(), "captions");
  const first = FakeRecognition.instances[0];
  language = "ru";
  assert.equal(listener.syncLanguage(), "captions");
  assert.equal(first.aborted, true);
  assert.equal(FakeRecognition.instances.length, 1);
  assert.equal(listener.listening, true);
  assert.equal(clock.queued.length, 1);
  assert.equal(clock.queued[0].ms, 150);
  clock.queued[0].fn();
  assert.equal(FakeRecognition.instances.length, 2);
  assert.equal(FakeRecognition.instances[1].lang, "ru-RU");
  assert.equal(FakeRecognition.instances[1].started, 1);
  listener.stop();
});

test("syncLanguage does nothing when listening is off", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const clock = queuedSchedule();
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({ speechLanguage: "ru" }),
  });
  assert.equal(listener.syncLanguage(), "idle");
  assert.equal(FakeRecognition.instances.length, 0);
  assert.equal(clock.queued.length, 0);
  assert.equal(listener.listening, false);
  assert.equal(listener.start(), "captions");
  assert.equal(FakeRecognition.instances[0].lang, "ru-RU");
  listener.stop();
});

test("a delayed language restart is cancelled when Stop is tapped", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const clock = queuedSchedule();
  let language = "en";
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({ speechLanguage: language }),
  });
  listener.start();
  language = "ru";
  listener.syncLanguage();
  listener.stop();
  assert.equal(listener.listening, false);
  clock.queued[0]?.fn();
  assert.equal(FakeRecognition.instances.length, 1);
  assert.equal(listener.listening, false);
});

test("force start releases a wedged recognizer and Stop always clears listening", () => {
  FakeRecognition.instances = [];
  FakeRecognition.throwOnStart = false;
  const clock = queuedSchedule();
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: clock.schedule,
    clear: clock.clear,
    getSettings: () => ({}),
  });
  assert.equal(listener.start(), "captions");
  assert.equal(listener.start(), "captions");
  assert.equal(FakeRecognition.instances.length, 1);
  assert.equal(listener.start({ force: true }), "captions");
  assert.equal(FakeRecognition.instances[0].aborted, true);
  assert.equal(FakeRecognition.instances.length, 2);
  assert.equal(FakeRecognition.instances[1].started, 1);
  assert.equal(listener.listening, true);
  listener.stop();
  assert.equal(listener.listening, false);
  assert.equal(listener.mode, "idle");
  assert.equal(FakeRecognition.instances[1].aborted, true);
});

test("openPrompts stops an active listener so Start listening can run again", async () => {
  const { readFileSync } = await import("node:fs");
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const openPrompts = app.slice(app.indexOf("function openPrompts()"), app.indexOf("function openPrompts()") + 280);
  assert.match(openPrompts, /listener\.stop\(\)/);
  assert.match(app, /listener\.start\(\{\s*force:\s*true\s*\}\)/);
});

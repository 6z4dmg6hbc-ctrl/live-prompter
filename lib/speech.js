import { createGrokCapture, speechEngine } from "./grok-stt.js";

export const CHUNK_MS = 8000;

const FATAL_RECOGNITION_ERRORS = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "language-not-supported",
]);

export function recognitionConstructor(root = globalThis) {
  return root.SpeechRecognition || root.webkitSpeechRecognition || null;
}

export function isStandaloneDisplay(root = globalThis) {
  if (root.navigator?.standalone === true) return true;
  const query = root.matchMedia?.("(display-mode: standalone)");
  return Boolean(query && query.matches);
}

export function pickRecorderMime(isTypeSupported) {
  const types = ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"];
  for (const type of types) {
    try {
      if (isTypeSupported(type)) return type;
    } catch {
      // Try the next container.
    }
  }
  return "";
}

export function extensionForMime(mime) {
  const value = String(mime || "");
  if (value.includes("webm")) return "webm";
  if (value.includes("wav")) return "wav";
  if (value.includes("aac")) return "aac";
  return "mp4";
}

export function speechLanguage(value) {
  return value === "ru" || value === "both" ? value : "en";
}

export function recognitionLang(language, slot = "en") {
  const chosen = speechLanguage(language);
  if (chosen === "ru") return "ru-RU";
  if (chosen === "both") return slot === "ru" ? "ru-RU" : "en-US";
  return "en-US";
}

export function transcriptionLanguage(language) {
  const chosen = speechLanguage(language);
  if (chosen === "both") return "";
  return chosen;
}

function heardScript(text) {
  const value = String(text || "");
  const cyrillic = (value.match(/\p{Script=Cyrillic}/gu) || []).length;
  const latin = (value.match(/\p{Script=Latin}/gu) || []).length;
  if (cyrillic > latin) return "ru";
  if (latin > cyrillic) return "en";
  return "";
}

export function buildTranscriptionRequest({ baseUrl, apiKey, model, file, filename, language }) {
  const form = new FormData();
  const name = filename || `clip.${extensionForMime(file?.type)}`;
  form.append("file", file, name);
  form.append("model", model || "whisper-1");
  if (language === "en" || language === "ru") form.append("language", language);
  return {
    url: `${String(baseUrl || "").replace(/\/$/, "")}/audio/transcriptions`,
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  };
}

export async function transcribeClip(deps, settings, blob) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const extension = extensionForMime(blob?.type);
  const file = new File([blob], `clip.${extension}`, { type: blob.type || "audio/mp4" });
  const request = buildTranscriptionRequest({
    baseUrl: settings.sttBaseUrl,
    apiKey: settings.sttApiKey || "",
    model: settings.sttModel || "whisper-1",
    file,
    filename: file.name,
    language: transcriptionLanguage(settings.speechLanguage),
  });
  const response = await fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: request.body,
  });
  if (!response.ok) throw new Error(`transcription ${response.status}`);
  const json = await response.json();
  return String(json.text || "").trim();
}

async function recordClip(deps) {
  const root = deps.root || globalThis;
  const getUserMedia = deps.getUserMedia || ((constraints) => root.navigator.mediaDevices.getUserMedia(constraints));
  const MediaRecorderImpl = deps.MediaRecorder || root.MediaRecorder;
  const schedule = deps.schedule || ((fn, ms) => setTimeout(fn, ms));
  const clear = deps.clear || ((id) => clearTimeout(id));
  if (!deps.stream) deps.stream = await getUserMedia({ audio: true });
  const mime = pickRecorderMime((type) => Boolean(MediaRecorderImpl.isTypeSupported?.(type)));
  const recorder = mime ? new MediaRecorderImpl(deps.stream, { mimeType: mime }) : new MediaRecorderImpl(deps.stream);
  const parts = [];
  recorder.addEventListener?.("dataavailable", (event) => {
    if (event.data && event.data.size) parts.push(event.data);
  });
  if (!recorder.addEventListener) {
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) parts.push(event.data);
    };
  }
  const stopped = new Promise((resolve) => {
    const finish = () => resolve();
    if (recorder.addEventListener) recorder.addEventListener("stop", finish, { once: true });
    else recorder.onstop = finish;
  });
  recorder.start();
  let timer = 0;
  await new Promise((resolve) => {
    timer = schedule(() => resolve(), deps.chunkMs || CHUNK_MS);
    deps.stopClip = () => {
      clear(timer);
      resolve();
    };
  });
  deps.stopClip = null;
  if (recorder.state !== "inactive") recorder.stop();
  await stopped;
  const type = recorder.mimeType || mime || "audio/mp4";
  return new Blob(parts, { type });
}

export function createListener(deps) {
  const root = deps.root || globalThis;
  const Recognition = deps.Recognition === undefined ? recognitionConstructor(root) : deps.Recognition;
  const schedule = deps.schedule || ((fn, ms) => setTimeout(fn, ms));
  const clear = deps.clear || ((id) => clearTimeout(id));
  let listening = false;
  let mode = "idle";
  let recognition = null;
  let grokCapture = null;
  let restartTimer = 0;
  let generation = 0;
  let bothSlot = "en";
  let heardInPass = false;
  let passScript = "";
  let russianBlocked = false;
  const LANGUAGE_SETTLE_MS = 150;

  function clearRestartTimer() {
    if (restartTimer) clear(restartTimer);
    restartTimer = 0;
  }

  function releaseRecognition(rec) {
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (typeof rec.abort === "function") rec.abort();
      else rec.stop();
    } catch {
      try {
        rec.stop();
      } catch {
        // The recognition object may already be stopped.
      }
    }
  }

  function releaseCurrentRecognition() {
    const current = recognition;
    recognition = null;
    releaseRecognition(current);
  }

  function stopCaptionsCleanly(status) {
    listening = false;
    clearRestartTimer();
    releaseCurrentRecognition();
    emitMode("idle");
    if (status) deps.onStatus?.(status);
  }

  function failRecognitionStart(options = {}) {
    const settings = deps.getSettings?.() || {};
    if (settings.sttBaseUrl) {
      beginRecorder(options);
      return;
    }
    stopCaptionsCleanly("recognition-start-failed");
  }

  function chosenLanguage() {
    return speechLanguage(deps.getSettings?.().speechLanguage);
  }

  function langForPass() {
    const language = chosenLanguage();
    if (language === "both" && russianBlocked) return "en-US";
    return recognitionLang(language, bothSlot);
  }

  function noteHeard(text) {
    const value = String(text || "").trim();
    if (!value) return;
    heardInPass = true;
    const script = heardScript(value);
    if (script) passScript = script;
  }

  function finishPassLanguage() {
    if (chosenLanguage() !== "both" || russianBlocked) return;
    if (passScript && passScript !== bothSlot) {
      bothSlot = passScript;
      return;
    }
    if (!heardInPass) bothSlot = bothSlot === "en" ? "ru" : "en";
  }

  function emitMode(next) {
    mode = next;
    deps.onMode?.(next, { standalone: isStandaloneDisplay(root) });
  }

  function startRecognition() {
    heardInPass = false;
    passScript = "";
    const rec = new Recognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = deps.lang || langForPass();
    rec.onresult = (event) => {
      if (recognition !== rec) return;
      let interim = "";
      const finals = [];
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const piece = event.results[index][0]?.transcript || "";
        if (event.results[index].isFinal) finals.push(piece);
        else interim += piece;
      }
      const spoken = `${finals.join(" ")} ${interim}`.trim();
      noteHeard(spoken);
      if (finals.length) deps.onFinal?.(finals.join(" ").trim());
      deps.onInterim?.(interim);
      if (chosenLanguage() === "both" && !russianBlocked && passScript && passScript !== bothSlot) {
        bothSlot = passScript;
        try {
          rec.stop();
        } catch {
          // The next onend starts the other language.
        }
      }
    };
    rec.onerror = (event) => {
      if (recognition !== rec) return;
      const code = event?.error || "";
      if (code === "aborted") return;
      if (code === "language-not-supported" && chosenLanguage() === "both" && bothSlot === "ru" && !russianBlocked) {
        russianBlocked = true;
        bothSlot = "en";
        deps.onStatus?.("russian-unavailable");
        return;
      }
      if (code === "network") {
        stopCaptionsCleanly("offline-listening");
        return;
      }
      if (FATAL_RECOGNITION_ERRORS.has(code)) {
        const settings = deps.getSettings?.() || {};
        if (settings.sttBaseUrl) {
          deps.onStatus?.(code);
          // onerror is not a tap, and iOS only allows the microphone from a tap.
          beginRecorder({ fromGesture: false });
          return;
        }
        stopCaptionsCleanly(code);
      }
    };
    rec.onend = () => {
      if (recognition !== rec) return;
      if (!listening || mode !== "captions") return;
      finishPassLanguage();
      clearRestartTimer();
      restartTimer = schedule(() => {
        restartTimer = 0;
        if (!listening || mode !== "captions") return;
        try {
          startRecognition();
        } catch {
          restartTimer = schedule(() => {
            restartTimer = 0;
            if (!listening || mode !== "captions") return;
            try {
              startRecognition();
            } catch {
              failRecognitionStart({ fromGesture: true });
            }
          }, 300);
        }
      }, 300);
    };
    recognition = rec;
    rec.start();
  }

  function beginRecorder(options = {}) {
    clearRestartTimer();
    releaseCurrentRecognition();
    const settings = deps.getSettings?.() || {};
    if (!settings.sttBaseUrl) {
      listening = false;
      emitMode("needs-transcription");
      deps.onStatus?.("no-transcription-address");
      return;
    }
    if (!options.fromGesture) {
      listening = false;
      emitMode("needs-transcription");
      deps.onStatus?.("tap-to-record");
      return;
    }
    emitMode("recorder");
    const token = ++generation;
    const run = async () => {
      if (!listening || mode !== "recorder" || token !== generation) return;
      try {
        const blob = deps.recordClip ? await deps.recordClip() : await recordClip(deps);
        if (!listening || token !== generation || !blob) return;
        const latest = deps.getSettings?.() || {};
        const text = await transcribeClip(deps, latest, blob);
        if (text) deps.onFinal?.(text);
      } catch (error) {
        deps.onStatus?.(error?.message || "transcription-failed");
      }
      if (listening && mode === "recorder" && token === generation) run();
    };
    run();
  }

  function restartCaptionsSoon() {
    clearRestartTimer();
    restartTimer = schedule(() => {
      restartTimer = 0;
      if (!listening || mode !== "captions") return;
      try {
        startRecognition();
      } catch {
        failRecognitionStart({ fromGesture: true });
      }
    }, LANGUAGE_SETTLE_MS);
  }

  function syncLanguage() {
    if (!listening || mode === "grok") return mode;
    if (mode !== "captions") return mode;
    clearRestartTimer();
    releaseCurrentRecognition();
    bothSlot = "en";
    restartCaptionsSoon();
    return mode;
  }

  function stopGrokCapture() {
    const current = grokCapture;
    grokCapture = null;
    if (!current) return;
    try {
      current.stop();
    } catch {
      // A stuck Grok capture stop should not keep the session marked as listening.
    }
  }

  function beginGrok() {
    stopGrokCapture();
    emitMode("grok");
    const capture = (deps.createGrokCapture || createGrokCapture)({
      root,
      getUserMedia: deps.getUserMedia,
      AudioContext: deps.AudioContext,
      fetchImpl: deps.fetchImpl,
      getSettings: deps.getSettings,
      getKeyterms: deps.getKeyterms,
      getPasscode: deps.getPasscode,
      hostname: deps.hostname,
      onFinal: (text) => {
        if (!listening || mode !== "grok") return;
        deps.onFinal?.(text);
      },
      onStatus: (code) => {
        deps.onStatus?.(code);
        if (code === "audio-capture") {
          listening = false;
          stopGrokCapture();
          emitMode("idle");
        }
      },
      onMode: (next) => {
        if (next === "idle" && listening && mode === "grok") return;
      },
    });
    grokCapture = capture;
    Promise.resolve(capture.start()).catch(() => {
      deps.onStatus?.("audio-capture");
    });
  }

  function start(options = {}) {
    const force = options?.force === true;
    const settings = deps.getSettings?.() || {};
    const engine = speechEngine(settings.speechEngine);
    const wedged = listening && (
      engine === "grok"
        ? (!grokCapture || mode !== "grok")
        : (!recognition || (mode !== "captions" && mode !== "recorder"))
    );
    if (listening && !force && !wedged) return mode;
    clearRestartTimer();
    generation += 1;
    deps.stopClip?.();
    releaseCurrentRecognition();
    stopGrokCapture();
    listening = true;
    bothSlot = "en";
    russianBlocked = false;
    if (engine === "grok") {
      beginGrok();
      return mode;
    }
    if (Recognition) {
      emitMode("captions");
      try {
        startRecognition();
        return mode;
      } catch {
        failRecognitionStart({ fromGesture: true });
        return mode;
      }
    }
    beginRecorder({ fromGesture: true });
    return mode;
  }

  function stop() {
    listening = false;
    generation += 1;
    clearRestartTimer();
    try {
      deps.stopClip?.();
    } catch {
      // A stuck clip stop should not keep the session marked as listening.
    }
    releaseCurrentRecognition();
    stopGrokCapture();
    if (deps.stream) {
      for (const track of deps.stream.getTracks?.() || []) {
        try {
          track.stop();
        } catch {
          // The microphone track may already be stopped.
        }
      }
      deps.stream = null;
    }
    emitMode("idle");
  }

  return {
    start,
    stop,
    syncLanguage,
    get mode() {
      return mode;
    },
    get listening() {
      return listening;
    },
    get lang() {
      return recognition?.lang || "";
    },
  };
}

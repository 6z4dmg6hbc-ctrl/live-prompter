import {
  LIVE_APP_URL,
  apiHeaders,
  isStaticPagesHost,
  readPasscode,
} from "./ai.js";

export const TARGET_SAMPLE_RATE = 16000;
export const GROK_STT_MODEL = "grok-voice-transcribe-2.0";
export const MAX_CLIENT_KEYTERMS = 40;
export const MAX_KEYTERM_CHARS = 50;
export const VAD_RMS_THRESHOLD = 0.012;
export const VAD_PAUSE_MS = 400;
export const VAD_MAX_SPEECH_MS = 1700;
export const VAD_MIN_SPEECH_MS = 280;
export const VAD_OVERLAP_MS = 180;
export const GROK_STATIC_HOST_MESSAGE =
  `Grok AI transcription needs the live Vercel app at ${LIVE_APP_URL}. This GitHub Pages copy cannot run /api/stt. Open ${LIVE_APP_URL} and add that page to the Home Screen.`;
export const GROK_OFFLINE_MESSAGE =
  "Grok AI transcription needs an internet connection. Switch Speech engine to Browser to use the phone's dictation offline.";
export const GROK_MISSING_KEY_MESSAGE =
  "Add XAI_API_KEY on Vercel or enter your xAI API key in Settings to use Grok AI transcription.";

const STOP_WORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "your", "have", "will", "into", "about",
  "what", "when", "where", "which", "their", "there", "then", "than", "them", "they", "were",
  "been", "being", "also", "just", "only", "over", "after", "before", "because", "while",
  "shall", "should", "could", "would", "onto", "upon", "each", "some", "more", "most",
]);

export function speechEngine(value) {
  return value === "grok" ? "grok" : "browser";
}

export function grokRequestLanguage(speechLanguage) {
  if (speechLanguage === "en" || speechLanguage === "ru") return speechLanguage;
  return "";
}

export function mixToMono(channelData) {
  const channels = Array.isArray(channelData) ? channelData.filter(Boolean) : [];
  if (!channels.length) return new Float32Array(0);
  if (channels.length === 1) return channels[0] instanceof Float32Array ? channels[0] : Float32Array.from(channels[0]);
  const length = channels[0].length;
  const mixed = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    let sum = 0;
    for (const channel of channels) sum += Number(channel[index] || 0);
    mixed[index] = sum / channels.length;
  }
  return mixed;
}

export function resampleLinear(input, fromRate, toRate = TARGET_SAMPLE_RATE) {
  const source = input instanceof Float32Array ? input : Float32Array.from(input || []);
  const sourceRate = Number(fromRate) || toRate;
  const targetRate = Number(toRate) || TARGET_SAMPLE_RATE;
  if (!source.length) return new Float32Array(0);
  if (sourceRate === targetRate) return source;
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.round(source.length / ratio));
  const output = new Float32Array(outLength);
  for (let index = 0; index < outLength; index += 1) {
    const src = index * ratio;
    const left = Math.floor(src);
    const right = Math.min(source.length - 1, left + 1);
    const frac = src - left;
    output[index] = source[left] * (1 - frac) + source[right] * frac;
  }
  return output;
}

export function floatTo16BitPcm(samples) {
  const input = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
  const pcm = new Int16Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    const clipped = Math.max(-1, Math.min(1, input[index] || 0));
    pcm[index] = clipped < 0 ? Math.round(clipped * 0x8000) : Math.round(clipped * 0x7fff);
  }
  return pcm;
}

function writeAscii(view, offset, text) {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

export function encodeWavPcm16(samples, sampleRate = TARGET_SAMPLE_RATE) {
  const pcm = samples instanceof Int16Array ? samples : floatTo16BitPcm(samples);
  const rate = Number(sampleRate) || TARGET_SAMPLE_RATE;
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, pcm.length * 2, true);
  let offset = 44;
  for (let index = 0; index < pcm.length; index += 1) {
    view.setInt16(offset, pcm[index], true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

export function wavInfo(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (data.length < 44) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (offset, length) => String.fromCharCode(...data.subarray(offset, offset + length));
  if (tag(0, 4) !== "RIFF" || tag(8, 4) !== "WAVE") return null;
  return {
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    bitsPerSample: view.getUint16(34, true),
    dataBytes: view.getUint32(40, true),
  };
}

export function rms(samples) {
  const input = samples || [];
  if (!input.length) return 0;
  let sum = 0;
  for (let index = 0; index < input.length; index += 1) {
    const value = Number(input[index] || 0);
    sum += value * value;
  }
  return Math.sqrt(sum / input.length);
}

export function bytesToBase64(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  if (typeof Buffer !== "undefined") return Buffer.from(data).toString("base64");
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < data.length; index += chunk) {
    binary += String.fromCharCode(...data.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function concatFloat32(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function createVadChunker(options = {}) {
  const sampleRate = Number(options.sampleRate) || TARGET_SAMPLE_RATE;
  const threshold = Number(options.rmsThreshold) || VAD_RMS_THRESHOLD;
  const pauseSamples = Math.round(((Number(options.pauseMs) || VAD_PAUSE_MS) / 1000) * sampleRate);
  const maxSpeechSamples = Math.round(((Number(options.maxSpeechMs) || VAD_MAX_SPEECH_MS) / 1000) * sampleRate);
  const minSpeechSamples = Math.round(((Number(options.minSpeechMs) || VAD_MIN_SPEECH_MS) / 1000) * sampleRate);
  const overlapSamples = Math.round(((Number(options.overlapMs) || VAD_OVERLAP_MS) / 1000) * sampleRate);

  let speaking = false;
  let silence = 0;
  let speech = [];
  let speechSamples = 0;
  let overlap = new Float32Array(0);

  function currentSpeech() {
    return concatFloat32(speech);
  }

  function takeChunk({ force = false } = {}) {
    if (!speechSamples) return null;
    if (!force && speechSamples < minSpeechSamples) {
      speech = [];
      speechSamples = 0;
      speaking = false;
      silence = 0;
      return null;
    }
    const body = currentSpeech();
    const chunk = overlap.length ? concatFloat32([overlap, body]) : body;
    overlap = body.length > overlapSamples ? body.subarray(body.length - overlapSamples) : body;
    speech = [];
    speechSamples = 0;
    speaking = false;
    silence = 0;
    return chunk;
  }

  function push(frame) {
    const samples = frame instanceof Float32Array ? frame : Float32Array.from(frame || []);
    if (!samples.length) return [];
    const chunks = [];
    const voiced = rms(samples) >= threshold;
    if (voiced) {
      speaking = true;
      silence = 0;
      speech.push(samples);
      speechSamples += samples.length;
      if (speechSamples >= maxSpeechSamples) {
        const chunk = takeChunk({ force: true });
        if (chunk) chunks.push(chunk);
        speaking = true;
      }
      return chunks;
    }
    if (!speaking) return chunks;
    speech.push(samples);
    speechSamples += samples.length;
    silence += samples.length;
    if (silence >= pauseSamples || speechSamples >= maxSpeechSamples) {
      const chunk = takeChunk();
      if (chunk) chunks.push(chunk);
    }
    return chunks;
  }

  function flush() {
    const chunk = takeChunk({ force: speechSamples >= minSpeechSamples });
    overlap = new Float32Array(0);
    return chunk;
  }

  return { push, flush };
}

function clipTerm(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_KEYTERM_CHARS);
}

function pushTerm(bucket, seen, value) {
  const term = clipTerm(value);
  if (!term || term.length < 2) return;
  const key = term.toLowerCase();
  if (seen.has(key) || STOP_WORDS.has(key)) return;
  seen.add(key);
  bucket.push(term);
}

export function extractKeyterms(sources = [], limit = MAX_CLIENT_KEYTERMS) {
  const chunks = Array.isArray(sources) ? sources : [];
  const terms = [];
  const seen = new Set();
  const scripture = /\b(?:[1-3]\s*)?(?:Genesis|Exodus|Leviticus|Numbers|Deuteronomy|Joshua|Judges|Ruth|Samuel|Kings|Chronicles|Ezra|Nehemiah|Esther|Job|Psalms?|Proverbs|Ecclesiastes|Song(?: of Songs)?|Isaiah|Jeremiah|Lamentations|Ezekiel|Daniel|Hosea|Joel|Amos|Obadiah|Jonah|Micah|Nahum|Habakkuk|Zephaniah|Haggai|Zechariah|Malachi|Matthew|Mark|Luke|John|Acts|Romans|Corinthians|Galatians|Ephesians|Philippians|Colossians|Thessalonians|Timothy|Titus|Philemon|Hebrews|James|Peter|Jude|Revelation)\s+\d{1,3}(?::\d{1,3}(?:[-–]\d{1,3})?)?/gi;
  const acronym = /\b[A-Z]{2,8}\b/g;
  const proper = /\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3}\b/g;
  const headingLine = /^(?:#{1,6}\s+)?(.{2,50})$/;

  for (const chunk of chunks) {
    const locator = String(chunk?.locator || "").trim();
    if (locator && !/^(text|paragraph \d+|p\. \d+|row \d+|sheet \d+|slide(?: \d+)?|table|comment|unreadable)$/i.test(locator)) {
      pushTerm(terms, seen, locator);
    }
    const fileName = String(chunk?.fileName || "").replace(/\.[A-Za-z0-9]+$/, "");
    if (fileName) pushTerm(terms, seen, fileName);
    const text = String(chunk?.text || chunk || "");
    for (const line of text.split(/\n+/)) {
      const heading = line.match(headingLine);
      if (heading && (/^#{1,6}\s+/.test(line) || line === line.toUpperCase())) {
        pushTerm(terms, seen, heading[1].replace(/^#+\s*/, ""));
      }
    }
    for (const match of text.matchAll(scripture)) pushTerm(terms, seen, match[0]);
    for (const match of text.matchAll(acronym)) pushTerm(terms, seen, match[0]);
    for (const match of text.matchAll(proper)) pushTerm(terms, seen, match[0]);
    if (terms.length >= limit) break;
  }
  return terms.slice(0, limit);
}

export function stitchTranscript(previous, incoming) {
  const prev = String(previous || "").trim();
  const next = String(incoming || "").trim();
  if (!next) return { committed: prev, delta: "" };
  if (!prev) return { committed: next, delta: next };
  if (prev.endsWith(next)) return { committed: prev, delta: "" };
  const prevWords = prev.split(/\s+/);
  const nextWords = next.split(/\s+/);
  let overlap = 0;
  const max = Math.min(prevWords.length, nextWords.length, 8);
  for (let size = max; size > 0; size -= 1) {
    const suffix = prevWords.slice(-size).join(" ").toLowerCase();
    const prefix = nextWords.slice(0, size).join(" ").toLowerCase();
    if (suffix === prefix) {
      overlap = size;
      break;
    }
  }
  const delta = nextWords.slice(overlap).join(" ").trim();
  return { committed: `${prev} ${delta}`.trim(), delta };
}

export function grokFailureMessage({ status, payloadError, hostname, online } = {}) {
  if (online === false) return GROK_OFFLINE_MESSAGE;
  if (Number(status) === 405 || isStaticPagesHost(hostname)) return GROK_STATIC_HOST_MESSAGE;
  if (Number(status) === 400 && /XAI_API_KEY|xAI API key/i.test(String(payloadError || ""))) {
    return payloadError || GROK_MISSING_KEY_MESSAGE;
  }
  return payloadError || `Grok transcription failed (${status || "network"}).`;
}

export async function transcribeGrokChunk({
  audioBase64,
  mimeType = "audio/wav",
  language,
  keyterms,
  apiKey = "",
  passcode = "",
  fetchImpl = fetch,
  hostname = globalThis.location?.hostname || "",
  online = globalThis.navigator?.onLine !== false,
} = {}) {
  if (online === false) {
    const error = new Error(GROK_OFFLINE_MESSAGE);
    error.status = 0;
    throw error;
  }
  if (isStaticPagesHost(hostname)) {
    const error = new Error(GROK_STATIC_HOST_MESSAGE);
    error.status = 405;
    throw error;
  }
  const headers = apiHeaders(passcode || readPasscode());
  if (apiKey) headers["x-xai-api-key"] = apiKey;
  let response;
  try {
    response = await fetchImpl("./api/stt", {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({
        audioBase64,
        mimeType,
        language: grokRequestLanguage(language) || undefined,
        keyterms: Array.isArray(keyterms) ? keyterms : [],
      }),
    });
  } catch {
    const error = new Error(online === false ? GROK_OFFLINE_MESSAGE : "Grok transcription could not be reached.");
    error.status = 0;
    throw error;
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (response.status === 405 || !response.ok || payload.ok === false) {
    const error = new Error(grokFailureMessage({
      status: response.status,
      payloadError: payload.error,
      hostname,
      online,
    }));
    error.status = response.status;
    throw error;
  }
  return {
    text: String(payload.text || "").trim(),
    language: payload.language,
    duration: payload.duration,
  };
}

function stopTracks(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try {
      track.stop();
    } catch {
      // The microphone track may already be stopped.
    }
  }
}

export function createGrokCapture(deps = {}) {
  const root = deps.root || globalThis;
  let listening = false;
  let stream = null;
  let audioContext = null;
  let processor = null;
  let source = null;
  let mute = null;
  let chunker = null;
  let inflight = Promise.resolve();
  let committed = "";
  let generation = 0;

  function emitStatus(code) {
    deps.onStatus?.(code);
  }

  async function sendChunk(samples) {
    if (!listening || !samples?.length) return;
    const wav = encodeWavPcm16(samples, TARGET_SAMPLE_RATE);
    const settings = deps.getSettings?.() || {};
    const keyterms = typeof deps.getKeyterms === "function" ? deps.getKeyterms() : [];
    try {
      const result = await transcribeGrokChunk({
        audioBase64: bytesToBase64(wav),
        mimeType: "audio/wav",
        language: settings.speechLanguage,
        keyterms,
        apiKey: settings.xaiApiKey || "",
        passcode: deps.getPasscode?.() || "",
        fetchImpl: deps.fetchImpl || root.fetch,
        hostname: typeof deps.hostname === "function" ? deps.hostname() : (deps.hostname || root.location?.hostname || ""),
        online: deps.online ?? root.navigator?.onLine !== false,
      });
      if (!listening) return;
      const stitched = stitchTranscript(committed, result.text);
      committed = stitched.committed;
      if (stitched.delta) deps.onFinal?.(stitched.delta);
    } catch (error) {
      emitStatus(error?.message || "grok-transcription-failed");
    }
  }

  function enqueue(samples) {
    inflight = inflight.then(() => sendChunk(samples)).catch(() => {});
  }

  function handleFrame(input, sourceRate) {
    if (!listening || !chunker) return;
    const mono = mixToMono(input);
    const resampled = resampleLinear(mono, sourceRate, TARGET_SAMPLE_RATE);
    const chunks = chunker.push(resampled);
    for (const chunk of chunks) enqueue(chunk);
  }

  async function start() {
    if (listening) return;
    const token = ++generation;
    committed = "";
    const getUserMedia = deps.getUserMedia || ((constraints) => root.navigator.mediaDevices.getUserMedia(constraints));
    const AudioContextImpl = deps.AudioContext || root.AudioContext || root.webkitAudioContext;
    if (!AudioContextImpl) {
      emitStatus("This browser cannot capture microphone audio for Grok transcription.");
      return;
    }
    try {
      stream = await getUserMedia({ audio: true });
    } catch {
      emitStatus("audio-capture");
      return;
    }
    if (token !== generation) {
      stopTracks(stream);
      stream = null;
      return;
    }
    audioContext = new AudioContextImpl();
    if (audioContext.state === "suspended") {
      try {
        await audioContext.resume();
      } catch {
        // iOS may keep the context suspended until the next tap.
      }
    }
    chunker = createVadChunker({ sampleRate: TARGET_SAMPLE_RATE });
    source = audioContext.createMediaStreamSource(stream);
    const createProcessor = deps.createProcessor || ((context) => context.createScriptProcessor(4096, 1, 1));
    processor = createProcessor(audioContext);
    processor.onaudioprocess = (event) => {
      const buffer = event.inputBuffer;
      const channels = [];
      for (let index = 0; index < buffer.numberOfChannels; index += 1) {
        channels.push(buffer.getChannelData(index));
      }
      handleFrame(channels, audioContext.sampleRate || TARGET_SAMPLE_RATE);
    };
    mute = audioContext.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(audioContext.destination);
    listening = true;
    deps.onMode?.("grok");
  }

  async function stop() {
    generation += 1;
    const leftover = chunker?.flush?.();
    chunker = null;
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // The processor may already be disconnected.
      }
      processor = null;
    }
    if (source) {
      try {
        source.disconnect();
      } catch {
        // The source node may already be disconnected.
      }
      source = null;
    }
    if (mute) {
      try {
        mute.disconnect();
      } catch {
        // The mute node may already be disconnected.
      }
      mute = null;
    }
    stopTracks(stream);
    stream = null;
    if (audioContext) {
      try {
        await audioContext.close();
      } catch {
        // The audio context may already be closed.
      }
      audioContext = null;
    }
    if (leftover?.length) await sendChunk(leftover);
    listening = false;
    deps.onMode?.("idle");
  }

  return {
    start,
    stop,
    get listening() {
      return listening;
    },
    handleFrame,
  };
}

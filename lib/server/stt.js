import { clip, envOf, json, readJson, requirePasscode } from "./http.js";

export const XAI_STT_URL = "https://api.x.ai/v1/stt";
export const GROK_STT_MODEL = "grok-voice-transcribe-2.0";
export const MAX_STT_KEYTERMS = 40;
export const MAX_KEYTERM_CHARS = 50;
export const MAX_STT_BODY_BYTES = 400_000;
export const MISSING_XAI_KEY_ERROR =
  "Add XAI_API_KEY on Vercel or enter your xAI API key in Settings to use Grok AI transcription.";

const MAX_AUDIO_BYTES = 280_000;

export function resolveXaiApiKey(request, env = envOf()) {
  const fromEnv = String(env?.XAI_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  return String(request?.headers?.get?.("x-xai-api-key") || "").trim();
}

export function normalizeSttLanguage(value) {
  const language = String(value || "").trim().toLowerCase();
  if (language === "en" || language === "ru") return language;
  return "";
}

export function normalizeKeyterms(input, limit = MAX_STT_KEYTERMS) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const kept = [];
  for (const item of list) {
    const term = clip(item, MAX_KEYTERM_CHARS);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(term);
    if (kept.length >= limit) break;
  }
  return kept;
}

export function decodeAudioBase64(value) {
  const raw = String(value || "").replace(/\s+/g, "");
  if (!raw) return null;
  try {
    const bytes = Buffer.from(raw, "base64");
    if (!bytes.length) return null;
    return bytes;
  } catch {
    return null;
  }
}

export function buildSttFormData({ audioBytes, mimeType = "audio/wav", language, keyterms } = {}) {
  const form = new FormData();
  form.append("model", GROK_STT_MODEL);
  const lang = normalizeSttLanguage(language);
  if (lang) {
    form.append("language", lang);
    form.append("format", "true");
  }
  for (const term of normalizeKeyterms(keyterms)) {
    form.append("keyterm", term);
  }
  const type = String(mimeType || "audio/wav").trim() || "audio/wav";
  const filename = type.includes("wav") ? "chunk.wav" : "chunk.audio";
  form.append("file", new Blob([audioBytes], { type }), filename);
  return form;
}

function sttErrorMessage(status) {
  if (status === 401 || status === 403) return "The xAI API key was rejected. Check XAI_API_KEY on Vercel or the key in Settings.";
  if (status === 429) return "Grok transcription is busy. Wait a moment and keep talking.";
  if (status >= 500) return "Grok transcription is unavailable right now. Try again in a moment.";
  return `Grok transcription failed (${status}).`;
}

function mappedStatus(status) {
  if (status === 401 || status === 403) return 401;
  if (status === 429) return 429;
  if (status >= 500) return 502;
  if (status >= 400) return 400;
  return 502;
}

export async function handleStt(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);

  const parsed = await readJson(request, MAX_STT_BODY_BYTES);
  if (!parsed.ok) return parsed.response;

  const apiKey = resolveXaiApiKey(request, env);
  if (!apiKey) return json({ ok: false, error: MISSING_XAI_KEY_ERROR }, 400);

  const audioBytes = decodeAudioBase64(parsed.body?.audioBase64);
  if (!audioBytes) return json({ ok: false, error: "Send a WAV clip as audioBase64." }, 400);
  if (audioBytes.length > MAX_AUDIO_BYTES) {
    return json({ ok: false, error: "That audio clip is too large." }, 413);
  }

  const language = normalizeSttLanguage(parsed.body?.language);
  const keyterms = normalizeKeyterms(parsed.body?.keyterms);
  const mimeType = clip(parsed.body?.mimeType, 80) || "audio/wav";
  const form = buildSttFormData({ audioBytes, mimeType, language, keyterms });

  const fetchImpl = deps.fetchImpl || fetch;
  let response;
  try {
    response = await fetchImpl(XAI_STT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
  } catch {
    return json({ ok: false, error: "Grok transcription could not be reached." }, 502);
  }

  if (!response.ok) {
    return json({ ok: false, error: sttErrorMessage(response.status) }, mappedStatus(response.status));
  }

  let payload = {};
  try {
    payload = await response.json();
  } catch {
    return json({ ok: false, error: "Grok transcription returned an unreadable response." }, 502);
  }

  return json({
    ok: true,
    text: String(payload?.text || "").trim(),
    language: payload?.language ? String(payload.language) : language || undefined,
    duration: Number.isFinite(Number(payload?.duration)) ? Number(payload.duration) : undefined,
  });
}

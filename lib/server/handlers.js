import { normalizeGuidingQuestions } from "../guiding.js";
import { beatTriggersFromBeats, normalizeBeatTriggers } from "../triggers.js";
import { extractWebpage, normalizeWebpageUrl } from "../webpage.js";
import { clip, envOf, healthPayload, json, readJson, requirePasscode } from "./http.js";
import { assertPublicUrl } from "./ssrf.js";
import { MISSING_XAI_AI_ERROR, chatJson, resolveXaiApiKey } from "./xai.js";

const MAX_PAGE_BYTES = 1_500_000;
const PAGE_TIMEOUT_MS = 10_000;
const MAX_PREP_CHARS = 40_000;
const MAX_CLUE_CHUNKS = 12;
const MAX_SEMANTIC_CHUNKS = 24;

export async function handleHealth(_request, env = envOf()) {
  return json(healthPayload(env));
}

async function readCapped(response, maxBytes) {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (text.length > maxBytes) throw Object.assign(new Error("too-large"), { status: 413 });
    return text;
  }
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // The rest of the page is discarded.
      }
      throw Object.assign(new Error("too-large"), { status: 413 });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function fetchPublicPage(url, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const lookupImpl = deps.lookupImpl;
  let current = url;
  for (let hop = 0; hop < 4; hop += 1) {
    const allowed = await assertPublicUrl(current, lookupImpl);
    if (!allowed.ok) return { ok: false, status: 400, error: allowed.error };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs || PAGE_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(allowed.url, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8" },
      });
    } catch (error) {
      clearTimeout(timer);
      if (error?.name === "AbortError") return { ok: false, status: 504, error: "The webpage took too long to load." };
      return { ok: false, status: 502, error: "The webpage could not be loaded." };
    }
    clearTimeout(timer);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return { ok: false, status: 502, error: "The webpage redirected without a next address." };
      current = new URL(location, allowed.url).href;
      continue;
    }
    if (!response.ok) return { ok: false, status: 502, error: `That webpage returned ${response.status}.` };
    try {
      const html = await readCapped(response, deps.maxBytes || MAX_PAGE_BYTES);
      const extracted = extractWebpage(html, allowed.url);
      if (!extracted.text) return { ok: false, status: 422, error: "That webpage had no readable text." };
      return { ok: true, url: allowed.url, title: extracted.title, text: extracted.text };
    } catch (error) {
      if (error?.status === 413) return { ok: false, status: 413, error: "That webpage is too large to read." };
      return { ok: false, status: 502, error: "The webpage could not be read." };
    }
  }
  return { ok: false, status: 400, error: "That webpage redirected too many times." };
}

export async function handleFetchPage(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
  const parsed = await readJson(request, 8_000);
  if (!parsed.ok) return parsed.response;
  const normalized = normalizeWebpageUrl(parsed.body?.url);
  if (!normalized.ok) return json({ ok: false, error: normalized.message }, 400);
  const result = await fetchPublicPage(normalized.url, deps);
  if (!result.ok) return json({ ok: false, error: result.error }, result.status);
  return json({ ok: true, url: result.url, title: result.title, text: result.text });
}

function languageName(value) {
  if (value === "ru") return "Russian";
  if (value === "both") return "English or Russian, matching the notes";
  return "English";
}

function documentsText(documents) {
  const list = Array.isArray(documents) ? documents : [];
  const parts = [];
  let used = 0;
  for (const doc of list) {
    const name = clip(doc?.name || doc?.fileName || "Notes", 120);
    const text = String(doc?.text || "").trim();
    if (!text) continue;
    used += text.length;
    if (used > MAX_PREP_CHARS) return "";
    parts.push(`## ${name}\n${text}`);
  }
  return parts.join("\n\n");
}

function prepInputTooLong(documents) {
  const list = Array.isArray(documents) ? documents : [];
  const used = list.reduce((sum, doc) => sum + String(doc?.text || "").trim().length, 0);
  return used > MAX_PREP_CHARS;
}

export function beatsToMarkdown(beats) {
  return (beats || [])
    .map((beat) => {
      const heading = clip(beat.heading || beat.title, 160) || "Point";
      const points = (beat.points || []).map((point) => `- ${clip(point, 280)}`).filter((line) => line !== "- ");
      return [`## ${heading}`, ...points].join("\n");
    })
    .join("\n\n");
}

export async function handlePrep(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
  const apiKey = resolveXaiApiKey(request, env);
  if (!apiKey) return json({ ok: false, error: MISSING_XAI_AI_ERROR }, 503);
  const parsed = await readJson(request, 220_000);
  if (!parsed.ok) return parsed.response;
  const goal = clip(parsed.body?.goal, 400);
  const audience = clip(parsed.body?.audience, 400);
  const language = clip(parsed.body?.language, 12) || "en";
  const includeGuidingQuestions = parsed.body?.includeGuidingQuestions === true;
  const includeTriggerKeywords = parsed.body?.includeTriggerKeywords === true;
  if (prepInputTooLong(parsed.body?.documents)) {
    return json({ ok: false, error: "These notes are too long for one organize pass. The app will split them and try again." }, 413);
  }
  const source = documentsText(parsed.body?.documents);
  if (!source) return json({ ok: false, error: "Add Ordered material before organizing it." }, 400);
  try {
    const beatShape = includeTriggerKeywords
      ? "{\"heading\":\"...\",\"points\":[\"...\"],\"triggers\":[\"...\"]}"
      : "{\"heading\":\"...\",\"points\":[\"...\"]}";
    const extras = [];
    if (includeGuidingQuestions) extras.push("\"guidingQuestions\":[{\"beatIndex\":0,\"heading\":\"...\",\"questions\":[\"...\"]}]");
    const triggerHint = includeTriggerKeywords
      ? " For each beat, add a concise triggers array of synonym, paraphrase, and bilingual English/Russian keywords or short phrases the speaker might say. Keep triggers out of the heading and points."
      : "";
    const questionHint = includeGuidingQuestions
      ? " For each beat, add 2-4 guiding questions the speaker can ask the room."
      : "";
    const result = await chatJson({
      env,
      apiKey,
      fetchImpl: deps.fetchImpl || fetch,
      maxTokens: includeGuidingQuestions || includeTriggerKeywords ? 4200 : 1800,
      messages: [
        {
          role: "system",
          content: `You organize talk notes into Ordered speaking beats. Return JSON only: {\"beats\":[${beatShape}]${extras.length ? `,${extras.join(",")}` : ""}}. Keep key numbers and facts. Use short punchy points.${questionHint}${triggerHint} Write in the requested language.`,
        },
        {
          role: "user",
          content: `Language: ${languageName(language)}\nGoal: ${goal || "(none)"}\nAudience: ${audience || "(none)"}\n\nNotes:\n${source}`,
        },
      ],
    });
    const beats = (Array.isArray(result?.beats) ? result.beats : [])
      .map((beat) => {
        const next = {
          heading: clip(beat?.heading || beat?.title, 160),
          points: (Array.isArray(beat?.points) ? beat.points : []).map((point) => clip(point, 280)).filter(Boolean).slice(0, 8),
        };
        if (includeTriggerKeywords) {
          next.triggers = normalizeBeatTriggers([{ heading: next.heading, triggers: beat?.triggers }])[0]?.triggers || [];
        }
        return next;
      })
      .filter((beat) => beat.heading || beat.points.length)
      .slice(0, 24);
    if (!beats.length) return json({ ok: false, error: "Grok did not return speaking beats." }, 502);
    const body = { ok: true, beats, markdown: beatsToMarkdown(beats) };
    if (includeGuidingQuestions) body.guidingQuestions = normalizeGuidingQuestions(result?.guidingQuestions);
    if (includeTriggerKeywords) {
      body.beatTriggers = beatTriggersFromBeats(beats).length
        ? beatTriggersFromBeats(beats)
        : normalizeBeatTriggers(result?.beatTriggers);
    }
    return json(body);
  } catch (error) {
    return json({ ok: false, error: error.message || "Prep AI failed." }, error.status || 502);
  }
}

export async function handleClues(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
  const apiKey = resolveXaiApiKey(request, env);
  if (!apiKey) return json({ ok: false, error: MISSING_XAI_AI_ERROR }, 503);
  const parsed = await readJson(request, 80_000);
  if (!parsed.ok) return parsed.response;
  const chunks = (Array.isArray(parsed.body?.candidateChunks) ? parsed.body.candidateChunks : [])
    .slice(0, MAX_CLUE_CHUNKS)
    .map((chunk) => ({
      id: clip(chunk?.id, 80),
      fileName: clip(chunk?.fileName, 120),
      locator: clip(chunk?.locator, 80),
      text: clip(chunk?.text, 500),
    }))
    .filter((chunk) => chunk.id && chunk.text);
  if (!chunks.length) return json({ ok: false, error: "No candidate notes were sent." }, 400);
  try {
    const result = await chatJson({
      env,
      apiKey,
      fetchImpl: deps.fetchImpl || fetch,
      maxTokens: 700,
      messages: [
        {
          role: "system",
          content:
            "You help a speaker during a live talk. Return JSON only: {\"clues\":[{\"id\":\"chunk-id\",\"excerpt\":\"short quote\"}],\"nudge\":\"1-2 lines\"}. Pick notes by meaning, even if the spoken words differ. Ground the nudge in the notes and goal. Do not invent facts.",
        },
        {
          role: "user",
          content: JSON.stringify({
            goal: clip(parsed.body?.goal, 400),
            audience: clip(parsed.body?.audience, 400),
            language: clip(parsed.body?.language, 12) || "en",
            recentTranscript: clip(parsed.body?.recentTranscript, 1200),
            currentStep: parsed.body?.currentStep || null,
            candidateChunks: chunks,
          }),
        },
      ],
    });
    const allowed = new Set(chunks.map((chunk) => chunk.id));
    const clues = (Array.isArray(result?.clues) ? result.clues : [])
      .map((clue) => ({ id: clip(clue?.id, 80), excerpt: clip(clue?.excerpt, 280) }))
      .filter((clue) => allowed.has(clue.id))
      .slice(0, 6);
    return json({ ok: true, clues, nudge: clip(result?.nudge, 280) });
  } catch (error) {
    return json({ ok: false, error: error.message || "Live AI failed." }, error.status || 502);
  }
}

function clueChunksFromBody(body, limit) {
  return (Array.isArray(body?.candidateChunks) ? body.candidateChunks : [])
    .slice(0, limit)
    .map((chunk) => ({
      id: clip(chunk?.id, 80),
      fileName: clip(chunk?.fileName, 120),
      locator: clip(chunk?.locator, 80),
      text: clip(chunk?.text, 500),
    }))
    .filter((chunk) => chunk.id && chunk.text);
}

export async function handleLiveAssist(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  if (request.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
  const parsed = await readJson(request, 80_000);
  if (!parsed.ok) return parsed.response;
  if (parsed.body?.semanticClues === false) {
    return json({ ok: true, clues: [], semanticClues: false });
  }
  const apiKey = resolveXaiApiKey(request, env);
  if (!apiKey) return json({ ok: false, error: MISSING_XAI_AI_ERROR }, 503);
  const chunks = clueChunksFromBody(parsed.body, MAX_SEMANTIC_CHUNKS);
  if (!chunks.length) return json({ ok: false, error: "No candidate notes were sent." }, 400);
  try {
    const result = await chatJson({
      env,
      apiKey,
      fetchImpl: deps.fetchImpl || fetch,
      maxTokens: 700,
      messages: [
        {
          role: "system",
          content:
            "You match live speech to a speaker's talk notes by meaning. Return JSON only: {\"clues\":[{\"id\":\"chunk-id\",\"excerpt\":\"short quote\"}]}. Pick notes even when the spoken words are a paraphrase, a synonym, or the other language (English or Russian). Do not invent facts.",
        },
        {
          role: "user",
          content: JSON.stringify({
            goal: clip(parsed.body?.goal, 400),
            audience: clip(parsed.body?.audience, 400),
            language: clip(parsed.body?.language, 12) || "en",
            recentTranscript: clip(parsed.body?.recentTranscript, 1200),
            currentStep: parsed.body?.currentStep || null,
            candidateChunks: chunks,
          }),
        },
      ],
    });
    const allowed = new Set(chunks.map((chunk) => chunk.id));
    const clues = (Array.isArray(result?.clues) ? result.clues : [])
      .map((clue) => ({ id: clip(clue?.id, 80), excerpt: clip(clue?.excerpt, 280) }))
      .filter((clue) => allowed.has(clue.id))
      .slice(0, 6);
    return json({ ok: true, clues, semanticClues: true });
  } catch (error) {
    return json({ ok: false, error: error.message || "Live AI failed." }, error.status || 502);
  }
}

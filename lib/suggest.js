import { materialForTranscript, uncoveredOutline } from "./retrieve.js";
import { clampIndex } from "./sequence.js";

const SUGGESTION_KINDS = new Set(["next", "answer", "wording", "transition", "clarification", "warning"]);

function clip(text, max) {
  return String(text || "").slice(0, max);
}

export function buildChatRequest({ baseUrl, apiKey, model, transcript, prep, material, uncovered, mode, step }) {
  const root = String(baseUrl || "").replace(/\/$/, "");
  const ordered = mode === "ordered";
  const system = ordered
    ? [
        "You are a live speaking coach for a talk that follows his notes from start to end.",
        "He can only glance at the screen. Reply with JSON only, no markdown, shaped as {\"suggestions\":[{\"kind\":\"next|answer|wording|transition|clarification|warning\",\"text\":\"...\"}]}.",
        "At most 4 suggestions. Each text is one or two short sentences.",
        "He is on the current step. Offer wording for that step, any key detail from the current step he has not said yet, and a natural transition into the next step.",
        "Do not skip ahead past the next step. Do not invent figures. If a number he just said conflicts with the current step, add a gentle warning.",
      ].join(" ")
    : [
        "You are a live speaking coach in a free-flowing conversation. He can only glance at the screen.",
        "Reply with JSON only, no markdown, shaped as {\"suggestions\":[{\"kind\":\"next|answer|wording|transition|clarification|warning\",\"text\":\"...\"}]}.",
        "At most 4 suggestions. Each text is one or two short sentences.",
        "Ground every fact in the clues. Offer sharp wording, a relevant follow-up angle, a reminder from the clues, and a warning if what he just said conflicts with a clue.",
        "Do not invent figures. next = what to say next. answer = a question just asked. wording = a clearer phrase. transition = how to move on. clarification = a point to make precise. warning = contradiction, filler, or pacing.",
      ].join(" ");
  const recentTranscript = clip(transcript, 4000);
  const user = ordered
    ? {
        mode: "ordered",
        goal: prep?.goal || "",
        audience: prep?.audience || "",
        recentTranscript,
        progress: step ? `Step ${step.index + 1} of ${step.total}` : "",
        currentStep: step?.current
          ? {
              title: step.current.title || "",
              text: clip(step.current.text, 500),
              source: step.current.fileName || "",
              locator: step.current.locator || "",
            }
          : null,
        nextStep: step?.next
          ? {
              title: step.next.title || "",
              text: clip(step.next.text, 500),
              source: step.next.fileName || "",
            }
          : null,
      }
    : {
        mode: "clues",
        goal: prep?.goal || "",
        audience: prep?.audience || "",
        recentTranscript,
        clues: (material || []).map((item) => ({
          text: clip(item.text, 400),
          source: item.fileName || "",
          locator: item.locator || "",
        })),
        notYetCovered: (uncovered || []).map((item) => clip(item.text, 300)),
      };
  return {
    url: `${root}/chat/completions`,
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: {
      model,
      stream: true,
      temperature: 0.3,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: JSON.stringify(user) },
      ],
    },
  };
}

export function prepareSuggestion({ baseUrl, apiKey, model, index, transcript, prep, mode, steps, stepIndex = 0 }) {
  if (mode === "ordered") {
    const list = steps || [];
    const cursor = clampIndex(stepIndex, list.length);
    const current = list[cursor] || null;
    const next = list[cursor + 1] || null;
    const step = { index: cursor, total: list.length, current, next };
    const material = [current, next].filter(Boolean).map((item) => ({
      kind: item === current ? "current" : "upcoming",
      text: item.text,
      fileName: item.fileName,
      locator: item.locator,
    }));
    const request = buildChatRequest({
      baseUrl,
      apiKey,
      model,
      transcript,
      prep,
      material,
      uncovered: [],
      mode: "ordered",
      step,
    });
    return { material, uncovered: [], request, mode: "ordered", stepIndex: cursor };
  }
  const material = materialForTranscript({ index, transcript, prep });
  const uncovered = uncoveredOutline(index?.chunks || [], transcript).slice(0, 5);
  const request = buildChatRequest({
    baseUrl,
    apiKey,
    model,
    transcript,
    prep,
    material: material.filter((item) => item.kind !== "reminder"),
    uncovered,
    mode: "clues",
  });
  return { material, uncovered, request, mode: "clues" };
}

export function createSseParser() {
  let buffer = "";
  let content = "";
  return {
    push(text) {
      buffer += text;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      const deltas = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const json = JSON.parse(data);
          const delta = json.choices?.[0]?.delta?.content || "";
          if (delta) {
            content += delta;
            deltas.push(delta);
          }
        } catch {
          // Keep reading. A partial line is buffered; bad events are skipped.
        }
      }
      return { deltas, content };
    },
    content() {
      return content;
    },
  };
}

export function parseSuggestions(raw) {
  if (!raw) return [];
  let text = String(raw).trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return [];
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : parsed.suggestions;
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && SUGGESTION_KINDS.has(item.kind) && String(item.text || "").trim())
    .slice(0, 4)
    .map((item) => ({ kind: item.kind, text: String(item.text).trim() }));
}

async function sendChat(request, body, fetchImpl, signal) {
  return fetchImpl(request.url, {
    method: "POST",
    headers: request.headers,
    body: JSON.stringify(body),
    signal,
  });
}

async function postChat(request, fetchImpl, signal) {
  let response = await sendChat(request, request.body, fetchImpl, signal);
  if ((response.status === 400 || response.status === 422) && (request.body.response_format || request.body.temperature != null)) {
    await response.text().catch(() => "");
    const simpler = { ...request.body };
    delete simpler.response_format;
    delete simpler.temperature;
    response = await sendChat(request, simpler, fetchImpl, signal);
  }
  return response;
}

export function explainProviderError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.status === 401) return "Grok refused the key. Check the API key in Settings.";
  if (error?.status === 404) {
    return "That connection address or model was not found. Check Settings.";
  }
  if (error?.name === "TypeError") {
    return "Couldn't reach the connection address. Grok's own API allows the browser. If you pointed Settings at another server, it may be blocking Safari. The README has an optional proxy.";
  }
  if (error?.detail) return `Grok didn't answer. ${String(error.detail).slice(0, 180)}`;
  return "Grok didn't answer. Your notes are still here.";
}

export async function requestSuggestions(request, fetchImpl = globalThis.fetch, signal) {
  const response = await postChat(request, fetchImpl, signal);
  if (!response.ok) {
    let detail = "";
    try {
      detail = await response.text();
    } catch {
      detail = "";
    }
    const error = new Error(`Grok request failed (${response.status})`);
    error.status = response.status;
    error.detail = detail.slice(0, 180);
    throw error;
  }
  const type = response.headers.get("content-type") || "";
  if (type.includes("application/json") || !response.body) {
    const json = await response.json();
    const content = json.choices?.[0]?.message?.content || "";
    return parseSuggestions(content);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  return parseSuggestions(parser.content());
}

export function buildProbeRequest({ baseUrl, apiKey, model }) {
  const root = String(baseUrl || "").replace(/\/$/, "");
  return {
    url: `${root}/chat/completions`,
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: {
      model,
      stream: false,
      max_tokens: 16,
      messages: [{ role: "user", content: "Reply with the single word ready." }],
    },
  };
}

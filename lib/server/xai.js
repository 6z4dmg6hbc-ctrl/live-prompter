import { envOf } from "./http.js";

export const DEFAULT_XAI_MODEL = "grok-4.3";
export const XAI_CHAT_URL = "https://api.x.ai/v1/chat/completions";
export const MISSING_XAI_AI_ERROR =
  "Add XAI_API_KEY on Vercel or enter your xAI API key in Settings to use Direct xAI API and live AI assist.";

export function xaiModel(env = envOf()) {
  return String(env.XAI_MODEL || DEFAULT_XAI_MODEL).trim() || DEFAULT_XAI_MODEL;
}

export function resolveXaiApiKey(request, env = envOf()) {
  const fromEnv = String(env?.XAI_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  return String(request?.headers?.get?.("x-xai-api-key") || "").trim();
}

export async function chatJson({ env = envOf(), apiKey, fetchImpl = fetch, messages, maxTokens = 1200 }) {
  const key = String(apiKey || env.XAI_API_KEY || "").trim();
  if (!key) {
    const error = new Error("AI is not configured.");
    error.status = 503;
    throw error;
  }
  const response = await fetchImpl(XAI_CHAT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: xaiModel(env),
      temperature: 0.2,
      reasoning_effort: "none",
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
      messages,
    }),
  });
  if (!response.ok) {
    const error = new Error(`Grok returned ${response.status}.`);
    error.status = 502;
    throw error;
  }
  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content || "";
  try {
    return JSON.parse(content);
  } catch {
    const match = String(content).match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    const error = new Error("Grok did not return usable JSON.");
    error.status = 502;
    throw error;
  }
}

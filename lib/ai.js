export const AI_PASSCODE_KEY = "lp.aiPasscode";
export const WEBHOOK_URL_KEY = "lp.webhookUrl";
export const WEBHOOK_KEY_KEY = "lp.webhookKey";
export const LIVE_AI_INTERVAL_MS = 7000;
export const PREP_JOB_POLL_MS = 3000;
export const PREP_JOB_TIMEOUT_MS = 180_000;
export const LIVE_APP_URL = "https://live-prompter-sandy.vercel.app";

export function isStaticPagesHost(hostname = globalThis.location?.hostname) {
  return String(hostname || "").toLowerCase().endsWith("github.io");
}

export function staticHostApiMessage() {
  return `AI organize and Webpage Link need the live Vercel app at ${LIVE_APP_URL}. This GitHub Pages copy cannot run those server requests. Open ${LIVE_APP_URL} and add that page to the Home Screen.`;
}

export function apiFailureMessage({ status, payloadError, hostname } = {}) {
  if (Number(status) === 405 || isStaticPagesHost(hostname)) return staticHostApiMessage();
  return payloadError || `Request failed (${status})`;
}

function resolveHostname(hostname) {
  if (hostname != null && hostname !== "") return hostname;
  return globalThis.location?.hostname || "";
}

function throwApiError(status, payloadError, hostname) {
  const error = new Error(apiFailureMessage({ status, payloadError, hostname }));
  error.status = status;
  throw error;
}

export function readPasscode(storage = globalThis.localStorage) {
  try {
    return String(storage?.getItem(AI_PASSCODE_KEY) || "");
  } catch {
    return "";
  }
}

export function savePasscode(value, storage = globalThis.localStorage) {
  try {
    storage?.setItem(AI_PASSCODE_KEY, String(value || ""));
  } catch {
    // A private window can refuse storage. AI calls still send the typed value.
  }
}

export function apiHeaders(passcode, xaiApiKey) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  const key = String(xaiApiKey || "").trim();
  if (key) headers["x-xai-api-key"] = key;
  return headers;
}

export function readStoredValue(key, storage = globalThis.localStorage) {
  try {
    return String(storage?.getItem(key) || "");
  } catch {
    return "";
  }
}

export function saveStoredValue(key, value, storage = globalThis.localStorage) {
  try {
    storage?.setItem(key, String(value || ""));
  } catch {
    // A private window can refuse storage. The typed value can still be sent.
  }
}

export function readWebhookUrl(storage = globalThis.localStorage) {
  return readStoredValue(WEBHOOK_URL_KEY, storage).trim();
}

export function readWebhookKey(storage = globalThis.localStorage) {
  return readStoredValue(WEBHOOK_KEY_KEY, storage).trim();
}

export function saveWebhookSettings({ url, key } = {}, storage = globalThis.localStorage) {
  if (url !== undefined) saveStoredValue(WEBHOOK_URL_KEY, String(url || "").trim(), storage);
  if (key !== undefined) saveStoredValue(WEBHOOK_KEY_KEY, String(key || "").trim(), storage);
}

export function deviceXaiApiKey(value) {
  return String(value || "").trim();
}

export function xaiAssistReady({ health, xaiApiKey } = {}) {
  return Boolean(health?.aiConfigured) || Boolean(deviceXaiApiKey(xaiApiKey));
}

export function resolvePrepAiMode({ stored, health, xaiApiKey } = {}) {
  if (stored === "xai" && xaiAssistReady({ health, xaiApiKey })) return "xai";
  return "bot";
}

export function botPrepReady({ health, webhookUrl, webhookKey } = {}) {
  if (health?.botPrepConfigured) return true;
  return Boolean(String(webhookUrl || "").trim() && String(webhookKey || "").trim());
}

export function aiStatusText({ online, health, prepAiMode = "bot", webhookUrl = "", webhookKey = "", xaiApiKey = "" } = {}) {
  if (online === false) return "Offline — using on-device engine";
  if (!health) return "Offline — using on-device engine";
  const mode = resolvePrepAiMode({ stored: prepAiMode, health, xaiApiKey });
  if (mode === "xai" && xaiAssistReady({ health, xaiApiKey })) return "AI ready";
  if (botPrepReady({ health, webhookUrl, webhookKey })) return "Grok Bot prep ready";
  if (health.aiConfigured) return "Direct xAI API is ready. Grok Bot still needs a webhook.";
  if (deviceXaiApiKey(xaiApiKey)) {
    return "Direct xAI API and live AI assist are ready using the xAI API key saved on this device. Grok Bot still needs a webhook.";
  }
  return "Add a Grok Bot webhook to organize beats";
}

export function prepAiXaiNote({ health, xaiApiKey } = {}) {
  if (health?.aiConfigured) return "";
  if (deviceXaiApiKey(xaiApiKey)) {
    return "Direct xAI API and live AI assist are ready using the xAI API key saved on this device.";
  }
  return "Direct xAI API stays unavailable until XAI_API_KEY is added on Vercel or a saved xAI API key is entered on this device.";
}

export function liveAiAssistNote({ health, xaiApiKey } = {}) {
  if (health?.aiConfigured) {
    return "Clues run locally on this device with BM25 keyword search. Live AI clues stay off by default and activate whenever XAI_API_KEY is added on Vercel.";
  }
  if (deviceXaiApiKey(xaiApiKey)) {
    return "Clues run locally on this device with BM25 keyword search. Live AI assist is ready using the xAI API key saved on this device.";
  }
  return "Clues run locally on this device with BM25 keyword search. Live AI clues stay off by default and activate when XAI_API_KEY is added on Vercel or a saved xAI API key is entered on this device.";
}

export async function fetchHealth({ fetchImpl = fetch, online = globalThis.navigator?.onLine } = {}) {
  if (online === false) return { ok: false, offline: true };
  try {
    const response = await fetchImpl("./api/health", { method: "GET", cache: "no-store" });
    if (!response.ok) return { ok: false };
    const body = await response.json();
    return { ok: true, health: body };
  } catch {
    return { ok: false };
  }
}

export async function postApi(path, body, { fetchImpl = fetch, passcode = "", hostname, xaiApiKey = "" } = {}) {
  const host = resolveHostname(hostname);
  if (isStaticPagesHost(host)) throwApiError(405, "", host);
  const sendXaiKey = /\/api\/(?:ai\/|live-assist)/.test(String(path || ""));
  const response = await fetchImpl(path, {
    method: "POST",
    headers: apiHeaders(passcode, sendXaiKey ? xaiApiKey : ""),
    body: JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok || payload.ok === false) {
    throwApiError(response.status, payload.error, host);
  }
  return payload;
}

export function createLiveAiGate({ intervalMs = LIVE_AI_INTERVAL_MS, now = () => Date.now() } = {}) {
  let lastAt = Number.NEGATIVE_INFINITY;
  let lastTranscript = "";
  let inflight = false;
  return {
    shouldRequest(transcript) {
      const text = String(transcript || "").trim();
      if (!text || inflight) return false;
      if (text === lastTranscript) return false;
      if (now() - lastAt < intervalMs) return false;
      return true;
    },
    begin(transcript) {
      inflight = true;
      lastAt = now();
      lastTranscript = String(transcript || "").trim();
    },
    end() {
      inflight = false;
    },
  };
}

export function candidateChunks(chunks, limit = 10) {
  return (chunks || [])
    .filter((chunk) => chunk?.id && chunk.text && chunk.locator !== "unreadable")
    .slice(0, limit)
    .map((chunk) => ({
      id: chunk.id,
      fileName: chunk.fileName,
      locator: chunk.locator,
      text: String(chunk.text).slice(0, 500),
    }));
}

export const SEMANTIC_CLUE_TTL_MS = 16_000;

function recentSpeechTail(transcript, limit = 12) {
  return String(transcript || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(-limit)
    .join(" ")
    .toLowerCase();
}

function speechTokens(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length > 2),
  );
}

export function semanticCluesStillFresh({ now = Date.now(), receivedAt = 0, transcript = "", previousTranscript = "" } = {}) {
  if (!receivedAt) return false;
  if (now - receivedAt > SEMANTIC_CLUE_TTL_MS) return false;
  const current = recentSpeechTail(transcript);
  const previous = recentSpeechTail(previousTranscript);
  if (!previous || !current || current === previous) return true;
  const currentTokens = speechTokens(current);
  const previousTokens = speechTokens(previous);
  if (!currentTokens.size || !previousTokens.size) return true;
  let shared = 0;
  for (const token of currentTokens) {
    if (previousTokens.has(token)) shared += 1;
  }
  const union = new Set([...currentTokens, ...previousTokens]).size;
  return union ? shared / union >= 0.22 : true;
}

function cardChunkKey(card) {
  return `${card?.fileName || ""}|${card?.locator || ""}|${card?.text || ""}`;
}

export function mergeSemanticClues(localCards, semanticClues, chunks, options = {}) {
  const local = Array.isArray(localCards) ? localCards : [];
  if (options.enabled !== true) return local.map((card) => ({ ...card, ai: false }));
  if (
    !semanticCluesStillFresh({
      now: options.now,
      receivedAt: options.receivedAt,
      transcript: options.transcript,
      previousTranscript: options.previousTranscript,
    })
  ) {
    return local;
  }
  const byId = new Map((chunks || []).map((chunk) => [chunk.id, chunk]));
  const boosted = [];
  const used = new Set();
  for (const clue of semanticClues || []) {
    const chunk = byId.get(clue.id);
    if (!chunk) continue;
    const existing = local.find(
      (card) =>
        (card.fileName === chunk.fileName && card.locator === chunk.locator) ||
        card.text === chunk.text ||
        (clue.excerpt && String(card.text || "").includes(clue.excerpt)),
    );
    if (existing) {
      const key = cardChunkKey(existing);
      if (used.has(key)) continue;
      used.add(key);
      boosted.push({ ...existing, ai: true });
      continue;
    }
    const card = {
      id: `semantic-${chunk.id}`,
      kind: "talking_point",
      text: chunk.text,
      fileName: chunk.fileName,
      locator: chunk.locator,
      matches: [],
      ai: true,
    };
    const key = cardChunkKey(card);
    if (used.has(key)) continue;
    used.add(key);
    boosted.push(card);
  }
  const rest = local.filter((card) => !used.has(cardChunkKey(card)));
  return [...boosted, ...rest];
}

export function blendAiClues(localCards, aiClues, chunks) {
  const byId = new Map((chunks || []).map((chunk) => [chunk.id, chunk]));
  const aiCards = [];
  for (const clue of aiClues || []) {
    const chunk = byId.get(clue.id);
    if (!chunk) continue;
    aiCards.push({
      id: `ai-${chunk.id}`,
      kind: "talking_point",
      text: clue.excerpt || chunk.text,
      fileName: chunk.fileName,
      locator: chunk.locator,
      matches: [],
    });
  }
  const seen = new Set(aiCards.map((card) => `${card.fileName}|${card.text}`));
  const rest = (localCards || []).filter((card) => !seen.has(`${card.fileName}|${card.text}`));
  return [...aiCards, ...rest];
}

export async function startPrepJob(body, { fetchImpl = fetch, passcode = "", hostname } = {}) {
  return postApi("./api/prep-jobs", body, { fetchImpl, passcode, hostname });
}

export async function pollPrepJob(jobId, readToken, { fetchImpl = fetch, passcode = "", hostname, intervalMs = PREP_JOB_POLL_MS, timeoutMs = PREP_JOB_TIMEOUT_MS, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  const host = resolveHostname(hostname);
  if (isStaticPagesHost(host)) throwApiError(405, "", host);
  const started = now();
  while (now() - started <= timeoutMs) {
    await sleep(intervalMs);
    const response = await fetchImpl(`./api/prep-jobs?id=${encodeURIComponent(jobId)}&token=${encodeURIComponent(readToken)}`, {
      method: "GET",
      headers: apiHeaders(passcode),
      cache: "no-store",
    });
    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }
    if (!response.ok || payload.ok === false) {
      throwApiError(response.status, payload.error, host);
    }
    if (payload.status === "done") return payload;
    if (payload.status === "error") {
      throw new Error(payload.error || "Grok Bot could not organize the notes.");
    }
  }
  throw new Error("Grok Bot took too long to organize the beats.");
}

export function documentsFromChunks(chunks) {
  const groups = new Map();
  for (const chunk of chunks || []) {
    if (!chunk?.text || chunk.locator === "unreadable") continue;
    const name = chunk.fileName || "Notes";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(chunk.text);
  }
  return [...groups.entries()].map(([name, parts]) => ({ name, text: parts.join("\n\n") }));
}

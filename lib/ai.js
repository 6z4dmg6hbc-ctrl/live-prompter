export const AI_PASSCODE_KEY = "lp.aiPasscode";
export const LIVE_AI_INTERVAL_MS = 7000;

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

export function apiHeaders(passcode) {
  const headers = { "Content-Type": "application/json" };
  if (passcode) headers["x-app-passcode"] = passcode;
  return headers;
}

export function aiStatusText({ online, health, error } = {}) {
  if (online === false) return "Offline — using on-device engine";
  if (!health) return "Offline — using on-device engine";
  if (!health.aiConfigured) return "Add XAI_API_KEY on Vercel to enable AI";
  return "AI ready";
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

export async function postApi(path, body, { fetchImpl = fetch, passcode = "" } = {}) {
  const response = await fetchImpl(path, {
    method: "POST",
    headers: apiHeaders(passcode),
    body: JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok || payload.ok === false) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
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

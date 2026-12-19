export const SETTINGS_KEY = "lp.settings";

export const DEFAULT_SETTINGS = {
  apiKey: "",
  baseUrl: "https://api.x.ai/v1",
  model: "grok-4.7",
  sttBaseUrl: "",
  sttApiKey: "",
  sttModel: "whisper-1",
  frequencySec: 15,
  promptMode: "clues",
  orderedAdvance: "speak",
  orderedSeconds: 45,
  cluesAutoSearch: true,
  cluesFocus: "context",
};

function promptMode(value) {
  return value === "ordered" ? "ordered" : "clues";
}

function orderedAdvance(value) {
  return value === "timed" ? "timed" : "speak";
}

function clampOrderedSeconds(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.orderedSeconds;
  return Math.min(180, Math.max(15, Math.round(number)));
}

function cluesFocus(value) {
  return value === "said" ? "said" : "context";
}

function cluesAutoSearch(value) {
  return value !== false;
}

function clampFrequency(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.frequencySec;
  return Math.min(60, Math.max(8, Math.round(number)));
}

export function loadSettings(storage) {
  let parsed = {};
  try {
    parsed = JSON.parse(storage.getItem(SETTINGS_KEY) || "{}") || {};
  } catch {
    parsed = {};
  }
  return {
    apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
    baseUrl: String(parsed.baseUrl || DEFAULT_SETTINGS.baseUrl).trim() || DEFAULT_SETTINGS.baseUrl,
    model: String(parsed.model || DEFAULT_SETTINGS.model).trim() || DEFAULT_SETTINGS.model,
    sttBaseUrl: String(parsed.sttBaseUrl || "").trim(),
    sttApiKey: typeof parsed.sttApiKey === "string" ? parsed.sttApiKey : "",
    sttModel: String(parsed.sttModel || DEFAULT_SETTINGS.sttModel).trim() || DEFAULT_SETTINGS.sttModel,
    frequencySec: clampFrequency(parsed.frequencySec),
    promptMode: promptMode(parsed.promptMode),
    orderedAdvance: orderedAdvance(parsed.orderedAdvance),
    orderedSeconds: clampOrderedSeconds(parsed.orderedSeconds),
    cluesAutoSearch: cluesAutoSearch(parsed.cluesAutoSearch),
    cluesFocus: cluesFocus(parsed.cluesFocus),
  };
}

export function saveSettings(storage, patch) {
  const next = { ...loadSettings(storage), ...patch };
  const stored = {
    apiKey: String(next.apiKey || ""),
    baseUrl: String(next.baseUrl || DEFAULT_SETTINGS.baseUrl).trim() || DEFAULT_SETTINGS.baseUrl,
    model: String(next.model || DEFAULT_SETTINGS.model).trim() || DEFAULT_SETTINGS.model,
    sttBaseUrl: String(next.sttBaseUrl || "").trim(),
    sttApiKey: String(next.sttApiKey || ""),
    sttModel: String(next.sttModel || DEFAULT_SETTINGS.sttModel).trim() || DEFAULT_SETTINGS.sttModel,
    frequencySec: clampFrequency(next.frequencySec),
    promptMode: promptMode(next.promptMode),
    orderedAdvance: orderedAdvance(next.orderedAdvance),
    orderedSeconds: clampOrderedSeconds(next.orderedSeconds),
    cluesAutoSearch: cluesAutoSearch(next.cluesAutoSearch),
    cluesFocus: cluesFocus(next.cluesFocus),
  };
  storage.setItem(SETTINGS_KEY, JSON.stringify(stored));
  return stored;
}

export function forgetSettings(storage) {
  storage.removeItem(SETTINGS_KEY);
}

export function memoryStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
    keys() {
      return [...map.keys()];
    },
  };
}

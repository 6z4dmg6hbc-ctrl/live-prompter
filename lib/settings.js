export const SETTINGS_KEY = "lp.settings";

export const DEFAULT_SETTINGS = {
  sttBaseUrl: "",
  sttApiKey: "",
  sttModel: "whisper-1",
  orderedAdvance: "speak",
  orderedSeconds: 45,
  cluesAutoSearch: true,
  cluesFocus: "context",
  cluesMaterial: "same",
};

function cluesMaterial(value) {
  return value === "own" ? "own" : "same";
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

function readStored(storage) {
  try {
    return JSON.parse(storage.getItem(SETTINGS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

export function loadSettings(storage) {
  const parsed = readStored(storage);
  return {
    sttBaseUrl: String(parsed.sttBaseUrl || "").trim(),
    sttApiKey: typeof parsed.sttApiKey === "string" ? parsed.sttApiKey : "",
    sttModel: String(parsed.sttModel || DEFAULT_SETTINGS.sttModel).trim() || DEFAULT_SETTINGS.sttModel,
    orderedAdvance: orderedAdvance(parsed.orderedAdvance),
    orderedSeconds: clampOrderedSeconds(parsed.orderedSeconds),
    cluesAutoSearch: cluesAutoSearch(parsed.cluesAutoSearch),
    cluesFocus: cluesFocus(parsed.cluesFocus),
    cluesMaterial: cluesMaterial(parsed.cluesMaterial),
  };
}

export function saveSettings(storage, patch) {
  const previous = readStored(storage);
  const next = { ...loadSettings(storage), ...patch };
  const stored = {
    sttBaseUrl: String(next.sttBaseUrl || "").trim(),
    sttApiKey: String(next.sttApiKey || ""),
    sttModel: String(next.sttModel || DEFAULT_SETTINGS.sttModel).trim() || DEFAULT_SETTINGS.sttModel,
    orderedAdvance: orderedAdvance(next.orderedAdvance),
    orderedSeconds: clampOrderedSeconds(next.orderedSeconds),
    cluesAutoSearch: cluesAutoSearch(next.cluesAutoSearch),
    cluesFocus: cluesFocus(next.cluesFocus),
    cluesMaterial: cluesMaterial(next.cluesMaterial),
  };
  // A key saved by an earlier version stays in storage. Nothing reads it.
  for (const key of ["apiKey", "baseUrl", "model", "frequencySec", "promptMode"]) {
    if (previous[key] !== undefined) stored[key] = previous[key];
  }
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

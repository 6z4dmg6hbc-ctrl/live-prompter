export const SETTINGS_KEY = "lp.settings";

export const DEFAULT_SETTINGS = {
  sttBaseUrl: "",
  sttApiKey: "",
  sttModel: "whisper-1",
  orderedAdvance: "speak",
  orderedSeconds: 45,
  cluesAutoSearch: true,
  cluesSearchHidden: false,
  cluesBeatsOrderedOnly: true,
  cluesFocus: "context",
  cluesMaterial: "same",
  cluesListenWords: 18,
  cluesMinWords: 2,
  cluesCount: 4,
  cluesRelatedForms: true,
  cluesExactPhrases: true,
  cluesStrictness: "balanced",
  cluesUpdateSpeed: "fast",
  cluesOlderWeight: 0.12,
  speechLanguage: "en",
  speechEngine: "browser",
  liveAiAssist: false,
  semanticClues: false,
  includeTriggerKeywords: false,
  useTriggerKeywords: false,
  prepAiMode: "bot",
  includeGuidingQuestions: false,
  setupCollapsed: {
    session: false,
    ordered: false,
    clues: false,
    speech: false,
    ai: false,
    actions: false,
  },
};

export const CLUE_TUNING_DEFAULTS = {
  cluesListenWords: 18,
  cluesMinWords: 2,
  cluesCount: 4,
  cluesRelatedForms: true,
  cluesExactPhrases: true,
  cluesStrictness: "balanced",
  cluesUpdateSpeed: "fast",
  cluesOlderWeight: 0.12,
};

export const CLUE_FAST_FOCUSED = { ...CLUE_TUNING_DEFAULTS };

const SETUP_SECTIONS = ["session", "ordered", "clues", "speech", "ai", "actions"];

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

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function cluesStrictness(value) {
  return value === "loose" || value === "strict" ? value : "balanced";
}

function cluesUpdateSpeed(value) {
  if (value === "fast" || value === "slow" || value === "normal") return value;
  return DEFAULT_SETTINGS.cluesUpdateSpeed;
}

function cluesOlderWeight(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_SETTINGS.cluesOlderWeight;
  return Math.min(1, Math.max(0, Math.round(number * 100) / 100));
}

function speechLanguage(value) {
  return value === "ru" || value === "both" ? value : "en";
}

function speechEngine(value) {
  return value === "grok" ? "grok" : "browser";
}

function prepAiMode(value) {
  return value === "xai" ? "xai" : "bot";
}

function setupCollapsed(value) {
  const source = value && typeof value === "object" ? value : {};
  return Object.fromEntries(SETUP_SECTIONS.map((key) => [key, source[key] === true]));
}

export function clueRefreshDelay(speed, { final = false } = {}) {
  const pace = cluesUpdateSpeed(speed);
  if (pace === "fast") return final ? 0 : 80;
  if (pace === "slow") return final ? 400 : 900;
  return final ? 0 : 280;
}

export function clueTuning(settings) {
  const source = settings || {};
  return {
    listenWords: clampInt(source.cluesListenWords, 5, 100, DEFAULT_SETTINGS.cluesListenWords),
    minWords: clampInt(source.cluesMinWords, 1, 6, DEFAULT_SETTINGS.cluesMinWords),
    clueCount: clampInt(source.cluesCount, 1, 12, DEFAULT_SETTINGS.cluesCount),
    relatedForms: source.cluesRelatedForms !== false,
    exactPhrases: source.cluesExactPhrases !== false,
    strictness: cluesStrictness(source.cluesStrictness),
    olderWeight: cluesOlderWeight(source.cluesOlderWeight),
    useTriggers: source.useTriggerKeywords === true,
  };
}

function readStored(storage) {
  try {
    return JSON.parse(storage.getItem(SETTINGS_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function hasSavedSettings(storage) {
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    return raw != null && raw !== "";
  } catch {
    return false;
  }
}

function cluesBeatsOrderedOnly(value, storage) {
  if (value === true) return true;
  if (value === false) return false;
  // New installs keep AI beats in Ordered only. Existing saved settings keep
  // the earlier Clues behavior until this option is turned on.
  return !hasSavedSettings(storage);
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
    cluesSearchHidden: parsed.cluesSearchHidden === true,
    cluesBeatsOrderedOnly: cluesBeatsOrderedOnly(parsed.cluesBeatsOrderedOnly, storage),
    cluesFocus: cluesFocus(parsed.cluesFocus),
    cluesMaterial: cluesMaterial(parsed.cluesMaterial),
    cluesListenWords: clampInt(parsed.cluesListenWords, 5, 100, DEFAULT_SETTINGS.cluesListenWords),
    cluesMinWords: clampInt(parsed.cluesMinWords, 1, 6, DEFAULT_SETTINGS.cluesMinWords),
    cluesCount: clampInt(parsed.cluesCount, 1, 12, DEFAULT_SETTINGS.cluesCount),
    cluesRelatedForms: parsed.cluesRelatedForms !== false,
    cluesExactPhrases: parsed.cluesExactPhrases !== false,
    cluesStrictness: cluesStrictness(parsed.cluesStrictness),
    cluesUpdateSpeed: cluesUpdateSpeed(parsed.cluesUpdateSpeed),
    cluesOlderWeight: cluesOlderWeight(parsed.cluesOlderWeight),
    speechLanguage: speechLanguage(parsed.speechLanguage),
    speechEngine: speechEngine(parsed.speechEngine),
    liveAiAssist: parsed.liveAiAssist === true,
    semanticClues: parsed.semanticClues === true,
    includeTriggerKeywords: parsed.includeTriggerKeywords === true,
    useTriggerKeywords: parsed.useTriggerKeywords === true,
    prepAiMode: prepAiMode(parsed.prepAiMode),
    includeGuidingQuestions: parsed.includeGuidingQuestions === true,
    setupCollapsed: setupCollapsed(parsed.setupCollapsed),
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
    cluesSearchHidden: next.cluesSearchHidden === true,
    cluesBeatsOrderedOnly: next.cluesBeatsOrderedOnly === true,
    cluesFocus: cluesFocus(next.cluesFocus),
    cluesMaterial: cluesMaterial(next.cluesMaterial),
    cluesListenWords: clampInt(next.cluesListenWords, 5, 100, DEFAULT_SETTINGS.cluesListenWords),
    cluesMinWords: clampInt(next.cluesMinWords, 1, 6, DEFAULT_SETTINGS.cluesMinWords),
    cluesCount: clampInt(next.cluesCount, 1, 12, DEFAULT_SETTINGS.cluesCount),
    cluesRelatedForms: next.cluesRelatedForms !== false,
    cluesExactPhrases: next.cluesExactPhrases !== false,
    cluesStrictness: cluesStrictness(next.cluesStrictness),
    cluesUpdateSpeed: cluesUpdateSpeed(next.cluesUpdateSpeed),
    cluesOlderWeight: cluesOlderWeight(next.cluesOlderWeight),
    speechLanguage: speechLanguage(next.speechLanguage),
    speechEngine: speechEngine(next.speechEngine),
    liveAiAssist: next.liveAiAssist === true,
    semanticClues: next.semanticClues === true,
    includeTriggerKeywords: next.includeTriggerKeywords === true,
    useTriggerKeywords: next.useTriggerKeywords === true,
    prepAiMode: prepAiMode(next.prepAiMode),
    includeGuidingQuestions: next.includeGuidingQuestions === true,
    setupCollapsed: setupCollapsed(next.setupCollapsed),
  };
  // A key saved by an earlier version stays in storage. Nothing reads it.
  for (const key of ["apiKey", "baseUrl", "model", "frequencySec", "promptMode"]) {
    if (previous[key] !== undefined) stored[key] = previous[key];
  }
  storage.setItem(SETTINGS_KEY, JSON.stringify(stored));
  return stored;
}

export function forgetSavedXaiApiKey(storage) {
  const parsed = readStored(storage);
  if (!parsed || typeof parsed !== "object" || !("xaiApiKey" in parsed)) return loadSettings(storage);
  delete parsed.xaiApiKey;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
  } catch {
    // A private window can refuse storage. The unused key is ignored either way.
  }
  return loadSettings(storage);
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

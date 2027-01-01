import {
  LIVE_APP_URL,
  aiStatusText,
  blendAiClues,
  botPrepReady,
  candidateChunks,
  createLiveAiGate,
  mergeSemanticClues,
  fetchHealth,
  isStaticPagesHost,
  pollPrepJob,
  postApi,
  readPasscode,
  readWebhookKey,
  readWebhookUrl,
  liveAiAssistNote,
  prepAiXaiNote,
  resolvePrepAiMode,
  savePasscode,
  saveWebhookSettings,
  startPrepJob,
  staticHostApiMessage,
  xaiAssistReady,
} from "./lib/ai.js";
import { backupFilename, buildLibraryBackup, parseLibraryBackup, restoreLibraryBackup } from "./lib/backup.js";
import { cardId, kindLabel, mergeClueStack } from "./lib/cards.js";
import { splitMarkdownBold } from "./lib/display.js";
import {
  DEFAULT_GUIDING_SPLIT,
  DEFAULT_ORDERED_SPLIT,
  GUIDING_COLLAPSED_KEY,
  GUIDING_SPLIT_KEY,
  GUIDING_SPLIT_MAX,
  GUIDING_SPLIT_MIN,
  ORDERED_SPLIT_KEY,
  ORDERED_SPLIT_MAX,
  ORDERED_SPLIT_MIN,
  fullscreenButtonLabel,
  layoutOrientation,
  readFlag,
  readOrientedSplit,
  readPaneExpand,
  resetOrientedSplit,
  writeFlag,
  writeOrientedSplit,
  writePaneExpand,
} from "./lib/layout.js";
import { createSet, deleteSet, listFiles, listSets, openDb, putSet, saveSession, setLane } from "./lib/db.js";
import {
  hasGuidingQuestions,
  mergeGuidingQuestions,
  normalizeGuidingQuestions,
  rankGuidingBeatsForClues,
  readGuidingPanelOpen,
  writeGuidingPanelOpen,
} from "./lib/guiding.js";
import { AI_BEATS_FILE, clueSourceChunks, hasAiBeats, includedSetIds, includeSelectionLabel, ingestBytes, loadSetsMaterial, orderedChunksForWalk, persistSetFileOrder, removeStoredFile } from "./lib/library.js";
import {
  beatSourceManifest,
  beatsAreStale,
  mergePrepResults,
  prepDocumentsFromChunks,
  sourceNameFromStep,
  splitPrepDocuments,
} from "./lib/prep-sources.js";
import { moveFileId, reorderFileIds, resourceKind, resourceText } from "./lib/resources.js";
import { isOffline, offlineListenNotice } from "./lib/offline.js";
import { clueResults, createIndexCache, search } from "./lib/retrieve.js";
import {
  advanceOrdered,
  applyManualStep,
  buildSequence,
  clampIndex,
  orderedIndicator,
  setupVisibility,
  tickOrderedTimer,
} from "./lib/sequence.js";
import { rememberCard, sessionFilename, sessionToMarkdown } from "./lib/session.js";
import { extractKeyterms, GROK_MISSING_KEY_MESSAGE, speechEngine } from "./lib/grok-stt.js";
import { CLUE_FAST_FOCUSED, CLUE_TUNING_DEFAULTS, clueRefreshDelay, clueTuning, forgetSavedXaiApiKey, loadSettings, saveSettings } from "./lib/settings.js";
import { slidesFilename, slidesToHtml } from "./lib/slides.js";
import {
  attachBeatTriggers,
  beatTriggersFromBeats,
  mergeBeatTriggers,
  normalizeBeatTriggers,
} from "./lib/triggers.js";
import { createListener } from "./lib/speech.js";
import {
  SYNC_DEBOUNCE_MS,
  applySyncedPreferences,
  formatSyncStatus,
  markLibraryDirty,
  runLibrarySync,
} from "./lib/sync.js";
import { APP_VERSION, updateApp } from "./lib/update.js";
import { fetchWebpage } from "./lib/webpage.js";

const $ = (id) => document.getElementById(id);

let forcedApiHostname = "";

function apiHostname() {
  return forcedApiHostname || globalThis.location?.hostname || "";
}

function xaiFeaturesReady() {
  return xaiAssistReady({ health: state.aiHealth });
}

function apiCallOptions() {
  return { passcode: readPasscode(), hostname: apiHostname() };
}

function fillStatusNode(node, text) {
  if (!node) return;
  const message = String(text || "");
  node.replaceChildren();
  const index = message.indexOf(LIVE_APP_URL);
  if (index === -1) {
    node.textContent = message;
    return;
  }
  if (index > 0) node.append(message.slice(0, index));
  const link = document.createElement("a");
  link.href = LIVE_APP_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = LIVE_APP_URL;
  node.append(link);
  const rest = message.slice(index + LIVE_APP_URL.length);
  if (rest) node.append(rest);
}

const state = {
  db: null,
  setId: null,
  cluesSetId: null,
  includedSetIds: [],
  includedCluesSetIds: [],
  sets: [],
  cluesSets: [],
  files: [],
  sequenceFiles: [],
  chunks: [],
  cluesFiles: [],
  cluesSequenceFiles: [],
  cluesChunks: [],
  finalText: "",
  interim: "",
  materialStack: [],
  pins: new Set(readPins()),
  session: null,
  listening: false,
  errors: [],
  statusText: "",
  live: false,
  setupOpen: false,
  settingsOpen: false,
  mode: "idle",
  steps: [],
  stepIndex: 0,
  stepHold: null,
  orderedRemainingMs: null,
  orderedClock: 0,
  clueQuery: "",
  clueTimer: 0,
  saveTimer: 0,
  offlineNotice: false,
  aiHealth: null,
  aiNudge: "",
  aiNudgeHidden: false,
  aiClues: [],
  semanticMatch: null,
  askedQuestions: new Set(),
  syncTimer: 0,
  syncing: false,
  syncStatus: "",
  lastSyncedAt: "",
  fullscreen: false,
  nativeFullscreen: false,
  orderedSplit: DEFAULT_ORDERED_SPLIT,
  guidingSplit: DEFAULT_GUIDING_SPLIT,
  expandedPane: "",
  guidingCollapsed: false,
};

function readPins() {
  try {
    const parsed = JSON.parse(localStorage.getItem("lp.pins") || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readPrep() {
  return { goal: $("goal").value.trim(), audience: $("audience").value.trim() };
}

function persistPrep() {
  localStorage.setItem("lp.prep", JSON.stringify(readPrep()));
  noteLibraryChanged();
}

function loadPrep() {
  try {
    const prep = JSON.parse(localStorage.getItem("lp.prep") || "{}");
    if (prep.goal) $("goal").value = prep.goal;
    if (prep.audience) $("audience").value = prep.audience;
  } catch {
    // A bad saved value should not block the talk.
  }
}

function setStatus(text) {
  state.statusText = text || "";
  renderChrome();
}

function transcriptNow() {
  return `${state.finalText} ${state.interim}`.trim();
}

function ensureSession() {
  if (state.session) return;
  state.session = {
    id: crypto.randomUUID(),
    setId: state.setId,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    prep: readPrep(),
    segments: [],
    ordered: [],
    clues: [],
  };
}

function saveSessionSoon() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    if (!state.db || !state.session) return;
    state.session.prep = readPrep();
    state.session.updatedAt = Date.now();
    state.session.setId = state.setId;
    saveSession(state.db, state.session).catch(() => {});
  }, 400);
}

function rememberShown() {
  ensureSession();
  const step = state.steps[state.stepIndex];
  if (step) {
    rememberCard(state.session.ordered, {
      id: step.id,
      kind: "talking_point",
      text: step.text,
      fileName: step.fileName,
      locator: step.locator,
    });
  }
  for (const card of state.materialStack) {
    rememberCard(state.session.clues, { ...card, id: card.id || cardId(card) });
  }
}

function tail(text, max = 420) {
  if (text.length <= max) return text;
  return `…${text.slice(text.length - max)}`;
}

function renderTranscript() {
  $("transcript-final").textContent = tail(state.finalText);
  $("transcript-interim").textContent = state.interim;
}

function renderChrome() {
  const app = document.querySelector(".app");
  const listeningOff = Boolean(state.live && !state.listening);
  if (!state.live && state.fullscreen) {
    state.fullscreen = false;
    state.nativeFullscreen = false;
    exitNativeFullscreen();
  }
  app.classList.toggle("is-live", Boolean(state.live));
  app.classList.toggle("setup-open", Boolean(state.live && state.setupOpen));
  app.classList.toggle("settings-open", Boolean(state.settingsOpen));
  app.classList.toggle("prompts-quiet", listeningOff);
  app.classList.toggle("is-fullscreen", Boolean(state.fullscreen && state.live));
  const fullscreenOn = Boolean(state.fullscreen && state.live);
  const toggleFullscreen = $("toggle-fullscreen");
  if (toggleFullscreen) {
    toggleFullscreen.textContent = fullscreenButtonLabel(fullscreenOn);
    toggleFullscreen.setAttribute("aria-pressed", String(fullscreenOn));
  }
  const exitFullscreen = $("exit-fullscreen");
  if (exitFullscreen) exitFullscreen.hidden = true;
  const hearingListen = $("hearing-listen");
  if (hearingListen) hearingListen.hidden = Boolean(state.live);
  const settingsPanel = $("settings-panel");
  if (settingsPanel) settingsPanel.hidden = !state.settingsOpen;
  const button = $("listen");
  const listening = state.listening;
  button.setAttribute("aria-pressed", String(listening));
  button.textContent = listening ? "Stop" : "Start listening";
  const labels = {
    idle: "Not listening",
    captions: "Live captions",
    recorder: "Cloud transcription",
    grok: "Grok AI transcription",
    "needs-transcription": "Needs a transcription address",
  };
  $("listen-mode").textContent = listeningOff ? "Listening off" : (labels[state.mode] || "Not listening");
  $("listening-off").hidden = !listeningOff;
  $("transcript").querySelector(".eyebrow").hidden = listeningOff;
  $("transcript-final").hidden = listeningOff;
  $("transcript-interim").hidden = listeningOff;
  const notice = $("offline-listen-notice");
  notice.textContent = state.offlineNotice ? offlineListenNotice() : "";
  notice.hidden = !state.offlineNotice;
  const messages = [state.statusText].filter((text) => text && text !== offlineListenNotice());
  const alert = $("live-alert");
  alert.textContent = messages.join(" ");
  alert.hidden = messages.length === 0;
  $("status").textContent = state.statusText || "";
}

function highlightRanges(source, matches) {
  const words = (matches || []).filter(Boolean);
  if (!words.length) return [];
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[её]/gi, "[еёЕЁ]")).join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  return [...String(source || "").matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]);
}

function appendCardRuns(node, runs, ranges) {
  let offset = 0;
  let rangeIndex = 0;
  for (const run of runs) {
    const parent = run.bold ? document.createElement("strong") : node;
    if (run.bold) node.append(parent);
    let cursor = 0;
    while (cursor < run.text.length) {
      const abs = offset + cursor;
      while (rangeIndex < ranges.length && ranges[rangeIndex][1] <= abs) rangeIndex += 1;
      const range = ranges[rangeIndex];
      if (!range || range[0] >= offset + run.text.length) {
        parent.append(run.text.slice(cursor));
        break;
      }
      if (range[0] > abs) {
        const next = Math.min(run.text.length, range[0] - offset);
        parent.append(run.text.slice(cursor, next));
        cursor = next;
        continue;
      }
      const hitEnd = Math.min(run.text.length, range[1] - offset);
      const mark = document.createElement("mark");
      mark.className = "hit";
      mark.textContent = run.text.slice(cursor, hitEnd);
      parent.append(mark);
      cursor = hitEnd;
    }
    offset += run.text.length;
  }
}

function fillHighlighted(node, text, matches) {
  node.replaceChildren();
  const runs = splitMarkdownBold(text);
  const visible = runs.map((run) => run.text).join("");
  appendCardRuns(node, runs, highlightRanges(visible, matches));
}

function renderCard(card) {
  const article = document.createElement("article");
  const pinned = state.pins.has(card.id);
  article.className = `card ${card.kind}${pinned ? " pinned" : ""}${card.faded ? " faded" : ""}${card.fresh ? " fresh" : ""}`;
  const head = document.createElement("div");
  head.className = "card-head";
  const kind = document.createElement("span");
  kind.className = "kind";
  kind.textContent = kindLabel(card.kind);
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "pin";
  pin.setAttribute("aria-pressed", String(pinned));
  pin.textContent = pinned ? "Pinned" : "Pin";
  pin.addEventListener("click", () => {
    if (state.pins.has(card.id)) state.pins.delete(card.id);
    else state.pins.add(card.id);
    localStorage.setItem("lp.pins", JSON.stringify([...state.pins]));
    renderPanes();
  });
  if (card.ai) {
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "AI";
    head.append(kind, badge, pin);
  } else {
    head.append(kind, pin);
  }
  const body = document.createElement("p");
  body.className = "card-text";
  fillHighlighted(body, card.text, card.matches);
  article.append(head, body);
  if (card.fileName) {
    const source = document.createElement("p");
    source.className = "source";
    source.textContent = card.locator ? `${card.fileName} · ${card.locator}` : card.fileName;
    article.append(source);
  }
  return article;
}

function currentIndicator() {
  const settings = loadSettings(localStorage);
  return orderedIndicator({
    advance: settings.orderedAdvance,
    remainingMs: state.orderedRemainingMs ?? settings.orderedSeconds * 1000,
    listening: state.listening,
    live: state.live,
    lastStep: state.steps.length > 0 && state.stepIndex >= state.steps.length - 1,
  });
}

function renderAdvanceSettings() {
  const settings = loadSettings(localStorage);
  const visibility = setupVisibility({
    orderedAdvance: settings.orderedAdvance,
  });
  $("ordered-settings").hidden = !visibility.orderedSettings;
  $("ordered-seconds-field").hidden = !visibility.orderedSeconds;
  $("advance-speak-note").hidden = !visibility.orderedSpeakNote;
  $("advance-speak").setAttribute("aria-checked", String(settings.orderedAdvance !== "timed"));
  $("advance-timed").setAttribute("aria-checked", String(settings.orderedAdvance === "timed"));
  $("ordered-seconds").value = String(settings.orderedSeconds);
  $("ordered-seconds-value").textContent = `${settings.orderedSeconds}s`;
  $("clues-settings").hidden = !visibility.cluesSettings;
  $("clues-same").setAttribute("aria-checked", String(settings.cluesMaterial !== "own"));
  $("clues-own").setAttribute("aria-checked", String(settings.cluesMaterial === "own"));
  $("clues-sources").hidden = settings.cluesMaterial !== "own";
  $("clues-auto").checked = settings.cluesAutoSearch !== false;
  if ($("ordered-ai-beats-only")) $("ordered-ai-beats-only").checked = settings.orderedAiBeatsOnly !== false;
  if ($("settings-ordered-ai-beats-only")) $("settings-ordered-ai-beats-only").checked = settings.orderedAiBeatsOnly !== false;
  const useTriggers = $("use-trigger-keywords");
  if (useTriggers) useTriggers.checked = settings.useTriggerKeywords === true;
  $("clues-focus-said").setAttribute("aria-checked", String(settings.cluesFocus === "said"));
  $("clues-focus-context").setAttribute("aria-checked", String(settings.cluesFocus !== "said"));
  renderClueTuning(settings);
  applyCollapsedSections(settings);
}

function renderClueTuning(settings) {
  $("clues-listen-words").value = String(settings.cluesListenWords);
  $("clues-listen-words-value").textContent = String(settings.cluesListenWords);
  $("clues-min-words").value = String(settings.cluesMinWords);
  $("clues-min-words-value").textContent = String(settings.cluesMinWords);
  $("clues-count").value = String(settings.cluesCount);
  $("clues-count-value").textContent = String(settings.cluesCount);
  $("clues-related").checked = settings.cluesRelatedForms !== false;
  $("clues-phrases").checked = settings.cluesExactPhrases !== false;
  for (const level of ["loose", "balanced", "strict"]) {
    $(`clues-strict-${level}`).setAttribute("aria-checked", String(settings.cluesStrictness === level));
  }
  for (const speed of ["fast", "normal", "slow"]) {
    $(`clues-speed-${speed}`).setAttribute("aria-checked", String(settings.cluesUpdateSpeed === speed));
  }
  $("clues-older-weight").value = String(settings.cluesOlderWeight);
  $("clues-older-weight-value").textContent = settings.cluesOlderWeight.toFixed(2);
  $("clues-older-field").hidden = settings.cluesFocus === "said";
  renderSpeechLanguage(settings);
}

function renderSpeechLanguage(settings = loadSettings(localStorage)) {
  const language = settings.speechLanguage === "ru" || settings.speechLanguage === "both" ? settings.speechLanguage : "en";
  $("speech-lang-en").setAttribute("aria-checked", String(language === "en"));
  $("speech-lang-ru").setAttribute("aria-checked", String(language === "ru"));
  $("speech-lang-both").setAttribute("aria-checked", String(language === "both"));
  const grok = speechEngine(settings.speechEngine) === "grok";
  $("speech-lang-note").hidden = language !== "both" || grok;
  const grokNote = $("speech-engine-note");
  if (grokNote && grok && language === "both") {
    grokNote.textContent = "Grok AI auto-detects English and Russian and can follow a mid-speech switch. Leave the language on English + Russian so the model is not locked to one language.";
  } else if (grokNote) {
    grokNote.textContent = "Browser uses the phone's dictation. Grok AI captures 16 kHz WAV clips and transcribes them with grok-voice-transcribe-2.0.";
  }
}

function applyCollapsedSections(settings = loadSettings(localStorage)) {
  for (const section of document.querySelectorAll("[data-setup-section]")) {
    const key = section.dataset.setupSection;
    const collapsed = settings.setupCollapsed?.[key] === true;
    section.classList.toggle("is-collapsed", collapsed);
    const toggle = section.querySelector(".setup-toggle");
    toggle?.setAttribute("aria-expanded", String(!collapsed));
  }
}

function setSectionCollapsed(key, collapsed) {
  const settings = loadSettings(localStorage);
  saveSettings(localStorage, {
    setupCollapsed: { ...settings.setupCollapsed, [key]: collapsed },
  });
  applyCollapsedSections();
}

function applyClueTuningLive() {
  applyClueResults();
  renderPanes();
}

function clueSignature(cards) {
  return (cards || []).map((card) => `${card.id || cardId(card)}:${card.ai ? "ai" : ""}:${(card.matches || []).join(",")}`).join("|");
}

const clueIndexCache = createIndexCache();

function currentBeatTriggers() {
  const settings = loadSettings(localStorage);
  if (settings.cluesMaterial === "own") {
    const ids = includedSetIds(state.cluesSetId, state.includedCluesSetIds, state.cluesSets.map((set) => set.id));
    return mergeBeatTriggers(ids.map((id) => state.cluesSets.find((set) => set.id === id)?.beatTriggers));
  }
  const ids = includedSetIds(state.setId, state.includedSetIds, state.sets.map((set) => set.id));
  return mergeBeatTriggers(ids.map((id) => state.sets.find((set) => set.id === id)?.beatTriggers));
}

let attachedClueChunks = null;
let attachedClueSource = null;
let attachedClueTriggerKey = "";

function clueChunksForSearch(settings = loadSettings(localStorage)) {
  const chunks = clueSourceChunks({
    cluesMaterial: settings.cluesMaterial,
    orderedChunks: state.chunks,
    ownChunks: state.cluesChunks,
  });
  if (settings.useTriggerKeywords !== true) return chunks;
  const triggers = currentBeatTriggers();
  const triggerKey = JSON.stringify(triggers);
  if (attachedClueChunks && attachedClueSource === chunks && attachedClueTriggerKey === triggerKey) {
    return attachedClueChunks;
  }
  attachedClueSource = chunks;
  attachedClueTriggerKey = triggerKey;
  attachedClueChunks = attachBeatTriggers(chunks, triggers);
  return attachedClueChunks;
}

function clueIndexFor(chunks, settings) {
  return clueIndexCache.get(chunks, {
    relatedForms: settings.cluesRelatedForms !== false,
    useTriggers: settings.useTriggerKeywords === true,
  });
}

function applyClueResults() {
  const settings = loadSettings(localStorage);
  const chunks = clueChunksForSearch(settings);
  const typed = state.clueQuery.trim();
  if (state.live && !state.listening && !typed) return;
  const incoming = clueResults({
    index: clueIndexFor(chunks, settings),
    transcript: transcriptNow(),
    query: state.clueQuery,
    autoSearch: settings.cluesAutoSearch !== false,
    focus: settings.cluesFocus,
    previous: state.materialStack,
    prep: readPrep(),
    tuning: clueTuning(settings),
  });
  let blended = state.aiClues?.length ? blendAiClues(incoming, state.aiClues, chunks) : incoming;
  if (settings.semanticClues === true && state.semanticMatch?.clues?.length) {
    blended = mergeSemanticClues(blended, state.semanticMatch.clues, chunks, {
      enabled: true,
      now: Date.now(),
      receivedAt: state.semanticMatch.receivedAt,
      transcript: transcriptNow(),
      previousTranscript: state.semanticMatch.transcript,
    });
  }
  state.materialStack = mergeClueStack(state.materialStack, blended, state.pins);
}

const liveAiGate = createLiveAiGate();

function liveAiReady() {
  const settings = loadSettings(localStorage);
  return Boolean(
    settings.liveAiAssist === true &&
      state.listening &&
      navigator.onLine !== false &&
      xaiFeaturesReady(),
  );
}

function scheduleLiveAi() {
  if (!liveAiReady()) return;
  const transcript = transcriptNow();
  if (!liveAiGate.shouldRequest(transcript)) return;
  liveAiGate.begin(transcript);
  runLiveAi(transcript).finally(() => liveAiGate.end());
}

const semanticAiGate = createLiveAiGate();

function semanticCluesReady() {
  const settings = loadSettings(localStorage);
  return Boolean(
    settings.semanticClues === true &&
      state.listening &&
      navigator.onLine !== false &&
      xaiFeaturesReady(),
  );
}

function scheduleSemanticClues() {
  if (!semanticCluesReady()) {
    if (loadSettings(localStorage).semanticClues !== true) state.semanticMatch = null;
    return;
  }
  const transcript = transcriptNow();
  if (!semanticAiGate.shouldRequest(transcript)) return;
  semanticAiGate.begin(transcript);
  runSemanticClues(transcript).finally(() => semanticAiGate.end());
}

async function runSemanticClues(transcript) {
  const settings = loadSettings(localStorage);
  if (settings.semanticClues !== true) {
    state.semanticMatch = null;
    return;
  }
  const chunks = clueChunksForSearch(settings);
  const ranked = search(clueIndexFor(chunks, settings), transcript, 12, clueTuning(settings)).map((item) => item.chunk);
  const pool = [];
  const seen = new Set();
  for (const chunk of [...ranked, ...chunks]) {
    if (!chunk?.id || seen.has(chunk.id) || chunk.locator === "unreadable") continue;
    seen.add(chunk.id);
    pool.push(chunk);
    if (pool.length >= 24) break;
  }
  try {
    const result = await postApi(
      "./api/live-assist",
      {
        goal: readPrep().goal,
        audience: readPrep().audience,
        language: settings.speechLanguage,
        semanticClues: true,
        recentTranscript: transcript.slice(-1200),
        currentStep: state.steps[state.stepIndex] || null,
        candidateChunks: candidateChunks(pool, 24),
      },
      apiCallOptions(),
    );
    if (loadSettings(localStorage).semanticClues !== true) {
      state.semanticMatch = null;
      return;
    }
    state.semanticMatch = {
      clues: result.clues || [],
      receivedAt: Date.now(),
      transcript,
    };
    applyClueResults();
    renderPanes();
  } catch {
    // Local BM25 clues stay on screen if semantic matching is slow or unavailable.
  }
}

async function runLiveAi(transcript) {
  const settings = loadSettings(localStorage);
  const chunks = clueChunksForSearch(settings);
  const ranked = search(clueIndexFor(chunks, settings), transcript, 10, clueTuning(settings)).map((item) => item.chunk);
  const pool = ranked.length ? ranked : chunks;
  try {
    const result = await postApi(
      "./api/ai/clues",
      {
        goal: readPrep().goal,
        audience: readPrep().audience,
        language: settings.speechLanguage,
        recentTranscript: transcript.slice(-1200),
        currentStep: state.steps[state.stepIndex] || null,
        candidateChunks: candidateChunks(pool, 10),
      },
      apiCallOptions(),
    );
    state.aiClues = result.clues || [];
    if (result.nudge) {
      state.aiNudge = result.nudge;
      state.aiNudgeHidden = false;
    }
    applyClueResults();
    renderPanes();
  } catch {
    // Local BM25 clues stay on screen if live AI is slow or unavailable.
  }
}

function currentPrepAiMode() {
  return resolvePrepAiMode({
    stored: loadSettings(localStorage).prepAiMode,
    health: state.aiHealth,
  });
}

function renderPrepAiMode() {
  const mode = currentPrepAiMode();
  const ready = xaiFeaturesReady();
  const bot = $("prep-ai-bot");
  const xai = $("prep-ai-xai");
  if (bot) bot.setAttribute("aria-checked", mode === "bot" ? "true" : "false");
  if (xai) {
    xai.setAttribute("aria-checked", mode === "xai" ? "true" : "false");
    xai.disabled = !ready;
    xai.title = xai.disabled ? "AI isn't set up on the server" : "";
  }
  const xaiNote = $("prep-ai-xai-note");
  if (xaiNote) {
    const note = prepAiXaiNote({ health: state.aiHealth });
    xaiNote.hidden = !note;
    xaiNote.textContent = note;
  }
  const liveNote = $("live-ai-assist-note");
  if (liveNote) liveNote.textContent = liveAiAssistNote({ health: state.aiHealth });
  const liveToggle = $("live-ai-assist");
  if (liveToggle) liveToggle.disabled = !ready;
  const semanticToggle = $("semantic-clues");
  if (semanticToggle) semanticToggle.disabled = !ready;
  const settingsSemantic = $("settings-semantic-clues");
  if (settingsSemantic) settingsSemantic.disabled = !ready;
  const connected = Boolean(state.aiHealth?.botPrepConfigured);
  const panel = $("bot-webhook-panel");
  const badge = $("bot-webhook-connected");
  if (panel) panel.hidden = connected || mode !== "bot";
  if (badge) badge.hidden = !connected || mode !== "bot";
  const url = $("bot-webhook-url");
  const key = $("bot-webhook-key");
  if (url && !url.value) url.value = readWebhookUrl();
  if (key && !key.value) key.value = readWebhookKey();
}

function renderAiStatus() {
  const status = $("ai-status");
  if (!status) return;
  status.textContent = aiStatusText({
    online: navigator.onLine,
    health: state.aiHealth,
    prepAiMode: currentPrepAiMode(),
    webhookUrl: readWebhookUrl(),
    webhookKey: readWebhookKey(),
  });
  const field = $("ai-passcode-field");
  if (field) field.hidden = !state.aiHealth?.passcodeRequired;
  const toggle = $("live-ai-assist");
  if (toggle) toggle.checked = loadSettings(localStorage).liveAiAssist === true;
  const semanticChecked = loadSettings(localStorage).semanticClues === true;
  if ($("semantic-clues")) $("semantic-clues").checked = semanticChecked;
  if ($("settings-semantic-clues")) $("settings-semantic-clues").checked = semanticChecked;
  if ($("settings-use-trigger-keywords")) {
    $("settings-use-trigger-keywords").checked = loadSettings(localStorage).useTriggerKeywords === true;
  }
  const pass = $("ai-passcode");
  if (pass && !pass.value) pass.value = readPasscode();
  renderPrepAiMode();
  renderSpeechEngine();
}

async function refreshAiStatus() {
  const result = await fetchHealth({ online: navigator.onLine });
  state.aiHealth = result.ok ? result.health : null;
  renderAiStatus();
}

async function organizeOrderedWithAi() {
  const status = $("ai-prep-status");
  if (isStaticPagesHost(apiHostname())) {
    fillStatusNode(status, staticHostApiMessage());
    return;
  }
  if ($("paste")?.value.trim()) {
    await addPaste(state.setId, state.files, "paste");
  }
  const documents = prepDocumentsFromChunks(state.chunks);
  if (!documents.length) {
    if (status) status.textContent = "Add Ordered material first.";
    return;
  }
  const mode = currentPrepAiMode();
  const includeGuidingQuestions = loadSettings(localStorage).includeGuidingQuestions === true;
  const includeTriggerKeywords = loadSettings(localStorage).includeTriggerKeywords === true;
  const batches = splitPrepDocuments(documents);
  try {
    const results = [];
    for (let index = 0; index < batches.length; index += 1) {
      const batch = batches[index];
      const sourceName = batch[0]?.name || "Notes";
      if (status) {
        status.textContent = batches.length > 1
          ? `Grok Bot is organizing your beats… ${sourceName} (${index + 1} of ${batches.length})`
          : "Grok Bot is organizing your beats…";
      }
      const body = {
        goal: readPrep().goal,
        audience: readPrep().audience,
        language: loadSettings(localStorage).speechLanguage,
        includeGuidingQuestions,
        includeTriggerKeywords,
        documents: batch.map((doc) => ({ name: doc.name, text: doc.text })),
      };
      try {
        if (mode === "xai") {
          const result = await postApi("./api/ai/prep", body, apiCallOptions());
          results.push({
            sourceName,
            markdown: result.markdown,
            guidingQuestions: result.guidingQuestions,
            beatTriggers: result.beatTriggers || beatTriggersFromBeats(result.beats),
          });
        } else {
          if (!botPrepReady({ health: state.aiHealth, webhookUrl: readWebhookUrl(), webhookKey: readWebhookKey() })) {
            if (status) status.textContent = "Add a Grok Bot webhook URL and key, or set them on Vercel.";
            return;
          }
          if (!state.aiHealth?.botPrepConfigured) {
            body.webhookUrl = readWebhookUrl();
            body.webhookKey = readWebhookKey();
          }
          const started = await startPrepJob(body, apiCallOptions());
          const done = await pollPrepJob(started.jobId, started.readToken, apiCallOptions());
          results.push({
            sourceName,
            markdown: done.markdown,
            guidingQuestions: done.guidingQuestions,
            beatTriggers: done.beatTriggers,
          });
        }
      } catch (error) {
        throw new Error(`${sourceName} could not be organized. ${error.message || "AI organize failed."}`);
      }
    }
    const merged = mergePrepResults(results);
    if (!merged.markdown.trim()) throw new Error("AI organize did not return beats for every resource.");
    await ingestBytes(state.db, state.setId, "AI organized beats.md", new TextEncoder().encode(merged.markdown));
    await saveBeatSources(beatSourceManifest(documents));
    const nextQuestions = normalizeGuidingQuestions(merged.guidingQuestions);
    if (includeGuidingQuestions && nextQuestions.length) await saveGuidingQuestions(nextQuestions);
    const nextTriggers = normalizeBeatTriggers(merged.beatTriggers);
    if (includeTriggerKeywords && nextTriggers.length) await saveBeatTriggers(nextTriggers);
    noteLibraryChanged();
    await reload();
    if (status) {
      status.textContent = includeGuidingQuestions && !nextQuestions.length
        ? "Added AI organized beats. Original documents are still in this set. No guiding questions came back, so any earlier questions were kept."
        : "Added AI organized beats. Original documents are still in this set.";
    }
  } catch (error) {
    fillStatusNode(status, error.message || "AI organize is unavailable. Ordered still uses the original notes.");
  }
}

function scheduleClueSearch(delay = 280) {
  clearTimeout(state.clueTimer);
  state.clueTimer = setTimeout(() => {
    const before = clueSignature(state.materialStack);
    applyClueResults();
    if (clueSignature(state.materialStack) !== before) renderPanes();
  }, delay);
}

function clueSearchBar() {
  let bar = document.getElementById("clue-search");
  if (bar) return bar;
  bar = document.createElement("div");
  bar.id = "clue-search";
  bar.className = "clue-search";
  const input = document.createElement("input");
  input.id = "clue-query";
  input.type = "text";
  input.placeholder = "Search your notes";
  input.autocomplete = "off";
  input.enterKeyHint = "search";
  input.setAttribute("aria-label", "Search your notes");
  bar.classList.toggle("is-primary", Boolean(state.live && !state.listening));
  input.value = state.clueQuery;
  const clear = document.createElement("button");
  clear.type = "button";
  clear.id = "clue-clear";
  clear.setAttribute("aria-label", "Clear search");
  clear.textContent = "×";
  input.addEventListener("input", () => {
    state.clueQuery = input.value;
    applyClueResults();
    renderPanes();
  });
  clear.addEventListener("click", () => {
    state.clueQuery = "";
    input.value = "";
    applyClueResults();
    renderPanes();
    input.focus();
  });
  bar.append(input, clear);
  return bar;
}

function cluesGuidingBadgeCount() {
  return rankGuidingBeatsForClues(currentSetGuidingQuestions()).reduce(
    (count, group) => count + group.questions.length,
    0,
  );
}

function paneExpandButton(pane) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary pane-expand";
  button.dataset.pane = pane;
  const expanded = state.expandedPane === pane;
  button.textContent = expanded ? "Restore" : "Expand";
  button.setAttribute("aria-pressed", String(expanded));
  button.setAttribute("aria-label", expanded ? `Restore ${pane}` : `Expand ${pane}`);
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    togglePaneExpand(pane);
  });
  return button;
}

function bindHeaderExpand(head, pane) {
  if (!head) return;
  let lastTap = 0;
  head.addEventListener("click", (event) => {
    if (event.target.closest("button, a, input")) return;
    const now = Date.now();
    if (now - lastTap < 340) {
      event.preventDefault();
      togglePaneExpand(pane);
    }
    lastTap = now;
  });
}

function renderCluesGuidingPanel() {
  const panel = document.createElement("aside");
  panel.id = "clues-guiding-qs-panel";
  panel.className = "guiding-qs-panel clues-guiding-qs-panel";
  panel.hidden = !guidingPanelOpen();
  panel.classList.toggle("is-collapsed", Boolean(state.guidingCollapsed && guidingPanelOpen()));
  const head = document.createElement("div");
  head.className = "guiding-qs-head";
  const title = document.createElement("h3");
  title.textContent = "Guiding questions";
  const collapse = document.createElement("button");
  collapse.type = "button";
  collapse.id = "clues-guiding-qs-collapse";
  collapse.className = "secondary pane-collapse";
  collapse.textContent = state.guidingCollapsed ? "Show" : "Collapse";
  collapse.setAttribute("aria-expanded", String(!state.guidingCollapsed));
  collapse.addEventListener("click", (event) => {
    event.stopPropagation();
    setGuidingCollapsed(!state.guidingCollapsed);
  });
  head.append(title, collapse, paneExpandButton("guiding"));
  bindHeaderExpand(head, "guiding");
  panel.append(head);
  const body = document.createElement("div");
  body.className = "guiding-qs-body";
  panel.append(body);
  const groups = rankGuidingBeatsForClues(currentSetGuidingQuestions(), {
    cards: state.materialStack,
    speech: transcriptNow() || state.clueQuery,
  });
  if (!groups.length) {
    const empty = document.createElement("p");
    empty.className = "guiding-qs-empty pane-note";
    empty.textContent = "No guiding questions yet. Turn on Include AI guiding questions in Setup, then tap AI organize into beats.";
    body.append(empty);
    const setup = document.createElement("button");
    setup.type = "button";
    setup.className = "secondary";
    setup.id = "clues-guiding-qs-setup";
    setup.textContent = "Open Setup";
    setup.addEventListener("click", () => {
      state.settingsOpen = false;
      state.setupOpen = true;
      renderChrome();
    });
    body.append(setup);
    if (botPrepReady({ health: state.aiHealth, webhookUrl: readWebhookUrl(), webhookKey: readWebhookKey() }) || currentPrepAiMode() === "xai") {
      const generate = document.createElement("button");
      generate.type = "button";
      generate.className = "secondary";
      generate.id = "clues-guiding-qs-generate";
      generate.textContent = "AI organize into beats";
      generate.addEventListener("click", () => {
        saveSettings(localStorage, { includeGuidingQuestions: true });
        const toggle = $("include-guiding-questions");
        if (toggle) toggle.checked = true;
        organizeOrderedWithAi();
      });
      body.append(generate);
    }
    return panel;
  }
  for (const group of groups) {
    const section = document.createElement("section");
    section.className = `guiding-beat${group.relevant ? " is-relevant" : ""}`;
    section.dataset.beatHeading = group.heading || "General";
    const heading = document.createElement("h4");
    heading.textContent = group.heading || "General";
    section.append(heading);
    const list = document.createElement("ol");
    for (const question of group.questions) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "guiding-q";
      const asked = state.askedQuestions.has(askedKey(group.beatIndex, question));
      button.classList.toggle("is-asked", asked);
      button.setAttribute("aria-pressed", String(asked));
      button.textContent = question;
      button.addEventListener("click", () => {
        const key = askedKey(group.beatIndex, question);
        if (state.askedQuestions.has(key)) state.askedQuestions.delete(key);
        else state.askedQuestions.add(key);
        renderPanes();
      });
      item.append(button);
      list.append(item);
    }
    section.append(list);
    body.append(section);
  }
  return panel;
}

function renderClues(pane) {
  const settings = loadSettings(localStorage);
  const searchHidden = settings.cluesSearchHidden === true;
  const bar = searchHidden ? null : clueSearchBar();
  const quiet = Boolean(state.live && !state.listening);
  if (bar) bar.classList.toggle("is-primary", quiet);
  const input = bar?.querySelector("input") || null;
  if (input) input.placeholder = quiet ? "Type a topic" : "Search your notes";
  const focused = Boolean(input && document.activeElement === input);
  const start = input?.selectionStart;
  const end = input?.selectionEnd;
  pane.replaceChildren();
  const head = document.createElement("div");
  head.className = "clues-head";
  const heading = document.createElement("h2");
  heading.textContent = "Clues";
  const searchToggle = document.createElement("button");
  searchToggle.type = "button";
  searchToggle.id = "clues-search-toggle";
  searchToggle.className = "secondary clues-search-toggle";
  searchToggle.setAttribute("aria-pressed", String(!searchHidden));
  searchToggle.setAttribute("aria-label", searchHidden ? "Show search" : "Hide search");
  searchToggle.title = searchHidden ? "Show search" : "Hide search";
  searchToggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16.5 20.5 21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  searchToggle.addEventListener("click", (event) => {
    event.stopPropagation();
    const nextHidden = loadSettings(localStorage).cluesSearchHidden !== true;
    saveSettings(localStorage, { cluesSearchHidden: nextHidden });
    noteLibraryChanged();
    renderPanes();
  });
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "clues-guiding-qs-toggle";
  toggle.className = "secondary guiding-qs-toggle";
  const open = guidingPanelOpen();
  toggle.textContent = open ? "Hide Qs" : "Guiding Qs";
  const badgeCount = cluesGuidingBadgeCount();
  if (badgeCount) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = String(badgeCount);
    toggle.append(badge);
  }
  toggle.addEventListener("click", () => {
    const next = !guidingPanelOpen();
    writeGuidingPanelOpen(localStorage, next);
    if (!next && state.expandedPane === "guiding") {
      state.expandedPane = writePaneExpand(localStorage, "");
    }
    renderPanes();
  });
  head.append(heading, searchToggle, toggle, paneExpandButton("clues"));
  bindHeaderExpand(head, "clues");
  pane.append(head);

  const layout = document.createElement("div");
  layout.className = "clues-layout";
  const main = document.createElement("div");
  main.className = "clues-main";
  const kicker = document.createElement("p");
  kicker.className = "pane-kicker";
  kicker.textContent = state.clueQuery.trim()
    ? "Search results"
    : quiet
      ? "Type a topic to search your notes"
      : "Matched to what you just said";
  if (bar) main.append(bar, kicker);
  if (state.aiNudge && !state.aiNudgeHidden) {
    const nudge = document.createElement("div");
    nudge.className = "ai-nudge";
    nudge.id = "ai-nudge";
    const text = document.createElement("p");
    text.textContent = state.aiNudge;
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.id = "ai-nudge-dismiss";
    dismiss.textContent = "Hide";
    dismiss.addEventListener("click", () => {
      state.aiNudgeHidden = true;
      renderPanes();
    });
    nudge.append(text, dismiss);
    main.append(nudge);
  }
  if (!state.materialStack.length) {
    const note = document.createElement("p");
    note.className = "pane-note";
    note.textContent = state.clueQuery.trim()
      ? "No notes match that search."
      : quiet
        ? "Type a topic to search your notes."
        : settings.cluesAutoSearch === false
          ? "Auto-search is off. Type to search your notes."
          : "Clues from your notes show up here as you talk, with the file name.";
    main.append(note);
  } else {
    const stack = document.createElement("div");
    stack.className = "stack";
    for (const card of state.materialStack) stack.append(renderCard(card));
    main.append(stack);
  }
  const guidingOpen = guidingPanelOpen();
  layout.append(main);
  if (guidingOpen && !state.guidingCollapsed && state.expandedPane !== "clues") {
    layout.append(createGuidingSplitHandle());
  }
  layout.append(renderCluesGuidingPanel());
  applyGuidingSplit(layout);
  pane.append(layout);
  applyPaneExpand();
  if (focused && input) {
    input.focus();
    if (start != null && end != null) input.setSelectionRange(start, end);
  }
}

function armOrderedClock() {
  clearInterval(state.orderedClock);
  state.orderedClock = 0;
  const settings = loadSettings(localStorage);
  if (settings.orderedAdvance !== "timed" || !state.live) return;
  if (state.orderedRemainingMs == null) state.orderedRemainingMs = settings.orderedSeconds * 1000;
  state.orderedClock = setInterval(() => {
    const durationMs = loadSettings(localStorage).orderedSeconds * 1000;
    const moved = tickOrderedTimer({
      index: state.stepIndex,
      length: state.steps.length,
      remainingMs: state.orderedRemainingMs ?? durationMs,
      elapsedMs: 1000,
      running: true,
      durationMs,
    });
    state.orderedRemainingMs = moved.remainingMs;
    if (moved.advanced) {
      state.stepIndex = moved.index;
      renderPanes();
      refresh();
      return;
    }
    const node = document.getElementById("step-indicator");
    if (node) node.textContent = currentIndicator();
  }, 1000);
}

function syncSteps({ preserveStep = false } = {}) {
  const previousSteps = state.steps;
  const previousIndex = state.stepIndex;
  const settings = loadSettings(localStorage);
  const walkChunks = orderedChunksForWalk(state.chunks, { aiBeatsOnly: settings.orderedAiBeatsOnly !== false });
  const steps = buildSequence(walkChunks, state.sequenceFiles.length ? state.sequenceFiles : state.files);
  const same = steps.length === state.steps.length && steps.every((step, index) => step.id === state.steps[index]?.id);
  state.steps = steps;
  if (!same) {
    state.stepIndex = preserveStep ? mapOrderedStep(previousSteps, previousIndex, steps) : 0;
    state.stepHold = null;
  } else {
    state.stepIndex = clampIndex(state.stepIndex, steps.length);
  }
}

function followTalk() {
  if (!state.listening || !state.steps.length) return false;
  if (loadSettings(localStorage).orderedAdvance === "timed") return false;
  const moved = advanceOrdered({
    steps: state.steps,
    index: state.stepIndex,
    transcript: transcriptNow(),
    heldTranscript: state.stepHold,
  });
  const changed = moved.index !== state.stepIndex;
  state.stepIndex = moved.index;
  state.stepHold = moved.hold;
  return changed;
}

function moveStep(delta) {
  const settings = loadSettings(localStorage);
  const moved = applyManualStep({
    steps: state.steps,
    index: state.stepIndex,
    delta,
    transcript: transcriptNow(),
    durationMs: settings.orderedSeconds * 1000,
  });
  state.stepIndex = moved.index;
  state.stepHold = moved.hold;
  state.orderedRemainingMs = moved.remainingMs;
  renderPanes();
  if (state.live) refresh();
}

function currentSetGuidingQuestions() {
  const ids = includedSetIds(state.setId, state.includedSetIds, state.sets.map((set) => set.id));
  return mergeGuidingQuestions(ids.map((id) => state.sets.find((set) => set.id === id)?.guidingQuestions));
}

async function saveGuidingQuestions(questions) {
  const set = state.sets.find((item) => item.id === state.setId);
  if (!set || !state.db) return;
  const record = { ...set, guidingQuestions: normalizeGuidingQuestions(questions) };
  await putSet(state.db, record);
  await refreshSetLists();
  noteLibraryChanged();
}

async function saveBeatTriggers(triggers) {
  const set = state.sets.find((item) => item.id === state.setId);
  if (!set || !state.db) return;
  const record = { ...set, beatTriggers: normalizeBeatTriggers(triggers) };
  await putSet(state.db, record);
  await refreshSetLists();
  noteLibraryChanged();
}

async function saveBeatSources(beatSources) {
  const set = state.sets.find((item) => item.id === state.setId);
  if (!set || !state.db) return;
  const record = { ...set, beatSources };
  await putSet(state.db, record);
  await refreshSetLists();
}

function currentBeatSources() {
  return state.sets.find((item) => item.id === state.setId)?.beatSources;
}

function orderedBeatsStale() {
  return beatsAreStale(currentBeatSources(), prepDocumentsFromChunks(state.chunks), {
    hasBeats: hasAiBeats(state.chunks),
  });
}

function beatsStaleBanner() {
  const banner = document.createElement("div");
  banner.className = "beats-stale";
  banner.id = "beats-stale";
  const text = document.createElement("p");
  text.textContent = "AI beats are out of date";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.id = "beats-reorganize";
  button.textContent = "Re-organize";
  button.addEventListener("click", () => organizeOrderedWithAi());
  banner.append(text, button);
  return banner;
}

function mapOrderedStep(previousSteps, previousIndex, nextSteps) {
  const previous = previousSteps[previousIndex];
  if (!previous || !nextSteps.length) return 0;
  const source = previous.fileName === AI_BEATS_FILE ? sourceNameFromStep(previous) : previous.fileName;
  if (!source) return 0;
  const index = nextSteps.findIndex((step) => step.fileName === source || sourceNameFromStep(step) === source);
  return index >= 0 ? index : 0;
}

function askedKey(index, question) {
  return `${index}::${question}`;
}

function guidingPanelOpen() {
  return readGuidingPanelOpen(localStorage, { hasQuestions: hasGuidingQuestions(currentSetGuidingQuestions()) });
}

function renderOrdered(pane) {
  pane.replaceChildren();
  const head = document.createElement("div");
  head.className = "ordered-head";
  const heading = document.createElement("h2");
  heading.textContent = "Ordered";
  const mode = document.createElement("div");
  mode.className = "ordered-mode";
  mode.setAttribute("role", "group");
  mode.setAttribute("aria-label", "Ordered source");
  const beatsReady = hasAiBeats(state.chunks);
  const beatsOn = loadSettings(localStorage).orderedAiBeatsOnly !== false && beatsReady;
  const beatsButton = document.createElement("button");
  beatsButton.type = "button";
  beatsButton.id = "ordered-mode-beats";
  beatsButton.textContent = "AI beats";
  beatsButton.disabled = !beatsReady;
  beatsButton.setAttribute("aria-pressed", String(beatsOn));
  beatsButton.title = beatsReady ? "Show AI beats" : "Run AI organize to use AI beats";
  beatsButton.addEventListener("click", (event) => {
    event.stopPropagation();
    saveOrderedAiBeatsOnly(true);
    if ($("ordered-ai-beats-only")) $("ordered-ai-beats-only").checked = true;
    if ($("settings-ordered-ai-beats-only")) $("settings-ordered-ai-beats-only").checked = true;
  });
  const originalButton = document.createElement("button");
  originalButton.type = "button";
  originalButton.id = "ordered-mode-original";
  originalButton.textContent = "Original";
  originalButton.setAttribute("aria-pressed", String(!beatsOn));
  originalButton.addEventListener("click", (event) => {
    event.stopPropagation();
    saveOrderedAiBeatsOnly(false);
    if ($("ordered-ai-beats-only")) $("ordered-ai-beats-only").checked = false;
    if ($("settings-ordered-ai-beats-only")) $("settings-ordered-ai-beats-only").checked = false;
  });
  mode.append(beatsButton, originalButton);
  head.append(heading, mode, paneExpandButton("ordered"));
  bindHeaderExpand(head, "ordered");
  pane.append(head);
  if (orderedBeatsStale()) pane.append(beatsStaleBanner());
  if (!state.steps.length) {
    const layout = document.createElement("div");
    layout.className = "ordered-layout";
    const main = document.createElement("div");
    main.className = "ordered-main";
    const note = document.createElement("p");
    note.className = "pane-note";
    note.textContent = "Add your notes. Ordered mode walks them from the first point to the last.";
    main.append(note);
    layout.append(main);
    pane.append(layout);
    return;
  }
  const index = clampIndex(state.stepIndex, state.steps.length);
  const current = state.steps[index];
  const next = state.steps[index + 1] || null;
  const layout = document.createElement("div");
  layout.className = "ordered-layout";
  const main = document.createElement("div");
  main.className = "ordered-main";
  const settings = loadSettings(localStorage);
  if (settings.orderedAiBeatsOnly !== false && !hasAiBeats(state.chunks)) {
    const hint = document.createElement("p");
    hint.className = "pane-note";
    hint.id = "ordered-beats-hint";
    hint.textContent = "No AI beats yet. Run AI organize into beats. Ordered is showing every resource until then.";
    main.append(hint);
  }
  const progress = document.createElement("p");
  progress.className = "step-progress";
  progress.textContent = `Step ${index + 1} of ${state.steps.length} · ${current.fileName}`;
  const indicator = document.createElement("p");
  indicator.className = "step-indicator";
  indicator.id = "step-indicator";
  indicator.textContent = currentIndicator();
  const scroller = document.createElement("div");
  scroller.className = "step-scroll";
  main.append(progress, indicator, scroller);

  const currentCard = document.createElement("article");
  currentCard.className = "step-card current";
  const kicker = document.createElement("p");
  kicker.className = "step-kicker";
  kicker.textContent = "Current";
  const title = document.createElement("h3");
  title.className = "step-title";
  title.textContent = current.title;
  currentCard.append(kicker, title);
  scroller.append(currentCard);
  if (current.points.length) {
    const list = document.createElement("ul");
    list.className = "step-points";
    for (const point of current.points) {
      const item = document.createElement("li");
      item.textContent = point;
      list.append(item);
    }
    currentCard.append(list);
  }

  const upcoming = document.createElement("article");
  upcoming.className = "step-card upcoming";
  const nextKicker = document.createElement("p");
  nextKicker.className = "step-kicker";
  nextKicker.textContent = "Up next";
  const nextTitle = document.createElement("h3");
  nextTitle.className = "step-title";
  nextTitle.textContent = next ? next.title : "That's the last point.";
  upcoming.append(nextKicker, nextTitle);
  if (next?.points?.[0]) {
    const preview = document.createElement("p");
    preview.className = "step-preview";
    preview.textContent = next.points[0];
    upcoming.append(preview);
  }
  scroller.append(upcoming);

  const nav = document.createElement("div");
  nav.className = "step-nav";
  const prev = document.createElement("button");
  prev.type = "button";
  prev.id = "step-prev";
  prev.textContent = "Prev";
  prev.setAttribute("aria-label", "Previous point");
  prev.disabled = index === 0;
  prev.addEventListener("click", () => moveStep(-1));
  const nextButton = document.createElement("button");
  nextButton.type = "button";
  nextButton.id = "step-next";
  nextButton.textContent = "Next";
  nextButton.setAttribute("aria-label", "Next point");
  nextButton.disabled = !next;
  nextButton.addEventListener("click", () => moveStep(1));
  nav.append(prev, nextButton);
  main.append(nav);
  layout.append(main);
  pane.append(layout);
}

function renderPanes() {
  renderOrdered($("pane-ordered"));
  renderClues($("pane-clues"));
  applyOrderedSplit();
  applyPaneExpand();
  renderAdvanceSettings();
  renderChrome();
}

function currentLayoutOrientation() {
  return layoutOrientation(window.innerWidth, window.innerHeight);
}

function currentOrderedSplit() {
  return readOrientedSplit(
    localStorage,
    ORDERED_SPLIT_KEY,
    currentLayoutOrientation(),
    ORDERED_SPLIT_MIN,
    ORDERED_SPLIT_MAX,
    DEFAULT_ORDERED_SPLIT,
  );
}

function currentGuidingSplit() {
  return readOrientedSplit(
    localStorage,
    GUIDING_SPLIT_KEY,
    currentLayoutOrientation(),
    GUIDING_SPLIT_MIN,
    GUIDING_SPLIT_MAX,
    DEFAULT_GUIDING_SPLIT,
  );
}

function applyOrderedSplit(value = currentOrderedSplit()) {
  const next = writeOrientedSplit(
    localStorage,
    ORDERED_SPLIT_KEY,
    currentLayoutOrientation(),
    value,
    ORDERED_SPLIT_MIN,
    ORDERED_SPLIT_MAX,
    DEFAULT_ORDERED_SPLIT,
  );
  state.orderedSplit = next;
  const panes = $("panes");
  if (panes) panes.style.setProperty("--ordered-split", `${next}%`);
  const handle = $("pane-split-ordered");
  if (handle) {
    handle.setAttribute("aria-valuenow", String(next));
    handle.setAttribute("aria-orientation", panesAreStacked() ? "horizontal" : "vertical");
  }
  return next;
}

function applyGuidingSplit(layout = document.querySelector(".clues-layout"), value = currentGuidingSplit()) {
  const next = writeOrientedSplit(
    localStorage,
    GUIDING_SPLIT_KEY,
    currentLayoutOrientation(),
    value,
    GUIDING_SPLIT_MIN,
    GUIDING_SPLIT_MAX,
    DEFAULT_GUIDING_SPLIT,
  );
  state.guidingSplit = next;
  if (layout) layout.style.setProperty("--guiding-split", `${next}%`);
  const handle = document.getElementById("pane-split-guiding");
  if (handle) {
    handle.setAttribute("aria-valuenow", String(next));
    handle.setAttribute("aria-orientation", cluesAreStacked() ? "horizontal" : "vertical");
  }
  return next;
}

function resetOrderedSplit() {
  resetOrientedSplit(localStorage, ORDERED_SPLIT_KEY, currentLayoutOrientation(), DEFAULT_ORDERED_SPLIT);
  applyOrderedSplit(DEFAULT_ORDERED_SPLIT);
}

function resetGuidingSplit() {
  resetOrientedSplit(localStorage, GUIDING_SPLIT_KEY, currentLayoutOrientation(), DEFAULT_GUIDING_SPLIT);
  applyGuidingSplit(document.querySelector(".clues-layout"), DEFAULT_GUIDING_SPLIT);
}

function panesAreStacked() {
  return window.matchMedia("(max-width: 699px) and (orientation: portrait)").matches;
}

function cluesAreStacked() {
  return window.matchMedia("(max-width: 699px)").matches;
}

function handleIsHorizontal(handle) {
  if (!handle) return false;
  const rect = handle.getBoundingClientRect();
  return rect.width > rect.height + 8;
}

function setGuidingCollapsed(on) {
  state.guidingCollapsed = writeFlag(localStorage, GUIDING_COLLAPSED_KEY, on);
  if (state.guidingCollapsed && state.expandedPane === "guiding") {
    state.expandedPane = writePaneExpand(localStorage, "");
  }
  renderPanes();
}

function togglePaneExpand(pane) {
  const next = state.expandedPane === pane ? "" : pane;
  if (next === "guiding") {
    writeGuidingPanelOpen(localStorage, true);
    state.guidingCollapsed = writeFlag(localStorage, GUIDING_COLLAPSED_KEY, false);
  }
  state.expandedPane = writePaneExpand(localStorage, next);
  renderPanes();
}

function applyPaneExpand() {
  const panes = $("panes");
  const app = document.querySelector(".app");
  const expanded = state.expandedPane || "";
  if (panes) panes.dataset.expanded = expanded;
  if (app) app.dataset.expandedPane = expanded;
  const orderedHandle = $("pane-split-ordered");
  if (orderedHandle) orderedHandle.hidden = Boolean(expanded);
}

function createGuidingSplitHandle() {
  const handle = document.createElement("div");
  handle.id = "pane-split-guiding";
  handle.className = "pane-split pane-split-guiding";
  handle.setAttribute("role", "separator");
  handle.tabIndex = 0;
  handle.setAttribute("aria-orientation", cluesAreStacked() ? "horizontal" : "vertical");
  handle.setAttribute("aria-label", "Resize Clues and Guiding questions");
  handle.setAttribute("aria-valuemin", String(GUIDING_SPLIT_MIN));
  handle.setAttribute("aria-valuemax", String(GUIDING_SPLIT_MAX));
  handle.setAttribute("aria-valuenow", String(currentGuidingSplit()));
  bindSplitHandle(handle, {
    onDrag(event) {
      const layout = handle.parentElement;
      if (!layout) return;
      const rect = layout.getBoundingClientRect();
      if (handleIsHorizontal(handle)) {
        if (!rect.height) return;
        const pct = ((rect.bottom - event.clientY) / rect.height) * 100;
        applyGuidingSplit(layout, pct);
        return;
      }
      if (!rect.width) return;
      const pct = ((rect.right - event.clientX) / rect.width) * 100;
      applyGuidingSplit(layout, pct);
    },
    onReset: resetGuidingSplit,
    onNudge(delta) {
      applyGuidingSplit(handle.parentElement, currentGuidingSplit() + delta);
    },
    invertArrows: true,
  });
  return handle;
}

function bindSplitHandle(handle, { onDrag, onReset, onNudge, invertArrows = false }) {
  if (!handle || handle.dataset.splitBound === "1") return;
  handle.dataset.splitBound = "1";
  let dragging = false;
  handle.addEventListener("pointerdown", (event) => {
    if (event.button != null && event.button !== 0) return;
    dragging = true;
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    onDrag(event);
  });
  const stopDrag = () => {
    dragging = false;
  };
  handle.addEventListener("pointerup", stopDrag);
  handle.addEventListener("pointercancel", stopDrag);
  handle.addEventListener("dblclick", (event) => {
    event.preventDefault();
    onReset();
  });
  handle.addEventListener("keydown", (event) => {
    const horizontal = handleIsHorizontal(handle);
    const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    onNudge(invertArrows ? -direction * 2 : direction * 2);
  });
}

async function enterNativeFullscreen() {
  const root = document.documentElement;
  if (!root || typeof root.requestFullscreen !== "function") return;
  try {
    await root.requestFullscreen();
    state.nativeFullscreen = Boolean(document.fullscreenElement);
  } catch {
    state.nativeFullscreen = false;
  }
}

async function exitNativeFullscreen() {
  if (!document.fullscreenElement || typeof document.exitFullscreen !== "function") {
    state.nativeFullscreen = false;
    return;
  }
  try {
    await document.exitFullscreen();
  } catch {
    // CSS full screen still exits even if the native API refuses.
  }
  state.nativeFullscreen = false;
}

function setFullscreen(on) {
  const next = Boolean(on) && Boolean(state.live);
  state.fullscreen = next;
  renderChrome();
  if (next) enterNativeFullscreen();
  else exitNativeFullscreen();
}

function bindPaneLayout() {
  state.orderedSplit = currentOrderedSplit();
  state.guidingSplit = currentGuidingSplit();
  state.guidingCollapsed = readFlag(localStorage, GUIDING_COLLAPSED_KEY, false);
  state.expandedPane = readPaneExpand(localStorage);
  applyOrderedSplit(state.orderedSplit);
  applyPaneExpand();
  const orderedHandle = $("pane-split-ordered");
  bindSplitHandle(orderedHandle, {
    onDrag(event) {
      const panes = $("panes");
      if (!panes) return;
      const rect = panes.getBoundingClientRect();
      if (handleIsHorizontal(orderedHandle)) {
        if (!rect.height) return;
        const pct = ((event.clientY - rect.top) / rect.height) * 100;
        applyOrderedSplit(pct);
        return;
      }
      if (!rect.width) return;
      const pct = ((event.clientX - rect.left) / rect.width) * 100;
      applyOrderedSplit(pct);
    },
    onReset: resetOrderedSplit,
    onNudge(delta) {
      applyOrderedSplit(currentOrderedSplit() + delta);
    },
  });
  const refreshSplits = () => {
    applyOrderedSplit(currentOrderedSplit());
    applyGuidingSplit();
    applyPaneExpand();
  };
  window.addEventListener("resize", refreshSplits);
  window.addEventListener("orientationchange", refreshSplits);
}

function filesForList(list) {
  return list?.id === "clues-file-list" ? state.cluesFiles : state.files;
}

function chunksForList(list) {
  const files = filesForList(list);
  const ids = new Set(files.map((file) => file.id));
  const chunks = list?.id === "clues-file-list" ? state.cluesChunks : state.chunks;
  return chunks.filter((chunk) => ids.has(chunk.fileId));
}

function setIdForList(list) {
  return list?.id === "clues-file-list" ? state.cluesSetId : state.setId;
}

async function saveListOrder(list, files) {
  const setId = setIdForList(list);
  if (!setId || !state.db) return;
  await persistSetFileOrder(state.db, setId, files);
  noteLibraryChanged();
  await reload();
}

function openResource(file, chunks) {
  if (resourceKind(file) === "link" && file.sourceUrl) {
    window.open(file.sourceUrl, "_blank", "noopener,noreferrer");
    return;
  }
  const viewer = $("resource-viewer");
  const title = $("resource-viewer-title");
  const text = $("resource-viewer-text");
  const download = $("resource-viewer-download");
  if (!viewer || !title || !text) return;
  const body = resourceText(file, chunks) || "This resource has no readable text.";
  title.textContent = file.name || "Resource";
  text.textContent = body;
  if (download) {
    const blob = new Blob([body], { type: "text/plain" });
    download.href = URL.createObjectURL(blob);
    download.download = `${String(file.name || "resource").replace(/\.[a-z0-9]+$/i, "")}.txt`;
    download.hidden = false;
  }
  viewer.hidden = false;
}

function closeResourceViewer() {
  const viewer = $("resource-viewer");
  if (viewer) viewer.hidden = true;
}

function fillFileList(list, files, chunks) {
  list.replaceChildren();
  files.forEach((file, index) => {
    const row = document.createElement("li");
    row.dataset.fileId = file.id;
    row.draggable = true;
    const info = document.createElement("div");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "file-open";
    open.textContent = file.name;
    open.addEventListener("click", () => openResource(file, chunks));
    info.append(open);
    if (file.sourceUrl) {
      const link = document.createElement("p");
      link.className = "file-note";
      link.textContent = file.sourceUrl;
      info.append(link);
    }
    const note = chunks.find((chunk) => chunk.fileId === file.id && chunk.locator === "unreadable");
    if (note) {
      const warning = document.createElement("p");
      warning.className = "file-note";
      warning.textContent = note.text;
      info.append(warning);
    }
    const actions = document.createElement("div");
    actions.className = "file-actions";
    const up = document.createElement("button");
    up.type = "button";
    up.className = "secondary file-move";
    up.textContent = "Up";
    up.disabled = index === 0;
    up.setAttribute("aria-label", `Move ${file.name} up`);
    up.addEventListener("click", async (event) => {
      event.stopPropagation();
      const ids = moveFileId(files.map((item) => item.id), file.id, -1);
      await saveListOrder(list, ids.map((id) => files.find((item) => item.id === id)).filter(Boolean));
    });
    const down = document.createElement("button");
    down.type = "button";
    down.className = "secondary file-move";
    down.textContent = "Down";
    down.disabled = index === files.length - 1;
    down.setAttribute("aria-label", `Move ${file.name} down`);
    down.addEventListener("click", async (event) => {
      event.stopPropagation();
      const ids = moveFileId(files.map((item) => item.id), file.id, 1);
      await saveListOrder(list, ids.map((id) => files.find((item) => item.id === id)).filter(Boolean));
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet";
    remove.textContent = "Remove";
    remove.addEventListener("click", async (event) => {
      event.stopPropagation();
      await removeStoredFile(state.db, file.id);
      noteLibraryChanged();
      await reload();
    });
    actions.append(up, down, remove);
    row.append(info, actions);
    row.addEventListener("dragstart", (event) => {
      row.classList.add("is-dragging");
      event.dataTransfer?.setData("text/plain", file.id);
    });
    row.addEventListener("dragend", () => row.classList.remove("is-dragging"));
    row.addEventListener("dragover", (event) => event.preventDefault());
    row.addEventListener("drop", async (event) => {
      event.preventDefault();
      const fromId = event.dataTransfer?.getData("text/plain");
      if (!fromId || fromId === file.id) return;
      const ids = reorderFileIds(files.map((item) => item.id), fromId, file.id);
      await saveListOrder(list, ids.map((id) => files.find((item) => item.id === id)).filter(Boolean));
    });
    list.append(row);
  });
}

function fillSetSelect(select, sets, activeId) {
  select.replaceChildren();
  for (const set of sets) {
    const option = document.createElement("option");
    option.value = set.id;
    option.textContent = set.name;
    if (set.id === activeId) option.selected = true;
    select.append(option);
  }
}

function readIncludedIds(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string" && id) : [];
  } catch {
    return [];
  }
}

function persistIncludedIds(key, ids) {
  localStorage.setItem(key, JSON.stringify(ids || []));
}

function includeDropdownIds(wrapId) {
  const prefix = wrapId.replace(/-include-wrap$/, "");
  return {
    dropdownId: `${prefix}-include-dropdown`,
    summaryId: `${prefix}-include-summary`,
  };
}

function closeIncludeDropdowns(except) {
  for (const details of document.querySelectorAll(".multi-select-dropdown")) {
    if (details !== except) details.open = false;
  }
}

function renderIncludeSets(wrapId, listId, sets, primaryId, extras, onToggle) {
  const wrap = $(wrapId);
  const list = $(listId);
  if (!wrap || !list) return;
  const { dropdownId, summaryId } = includeDropdownIds(wrapId);
  const details = $(dropdownId);
  const summary = $(summaryId);
  const others = (sets || []).filter((set) => set.id !== primaryId);
  const keepOpen = Boolean(details?.open) && others.length > 0;
  wrap.hidden = others.length === 0;
  if (summary) summary.textContent = includeSelectionLabel(sets, extras, primaryId);
  list.replaceChildren();
  const selected = new Set(extras || []);
  for (const set of others) {
    const label = document.createElement("label");
    label.className = "clue-toggle";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = set.id;
    input.checked = selected.has(set.id);
    input.addEventListener("change", () => onToggle(set.id, input.checked));
    const name = document.createElement("span");
    name.textContent = set.name;
    label.append(input, name);
    list.append(label);
  }
  if (details) details.open = keepOpen;
}

function materialSummary(primaryFiles, combinedFiles, sets, ids, primaryId, emptyLabel) {
  const combinedCount = combinedFiles.length;
  if (ids.length > 1) {
    return `${combinedCount} document${combinedCount === 1 ? "" : "s"} in ${ids.length} sets`;
  }
  const set = sets.find((item) => item.id === primaryId);
  const count = primaryFiles.length;
  return count
    ? `${count} document${count === 1 ? "" : "s"} in ${set?.name || "this set"}`
    : emptyLabel;
}

function renderSources() {
  const stale = $("setup-beats-stale");
  if (stale) stale.hidden = !orderedBeatsStale();
  fillSetSelect($("set-select"), state.sets, state.setId);
  fillFileList($("file-list"), state.files, state.chunks.filter((chunk) => chunk.setId === state.setId));
  const orderedIds = includedSetIds(state.setId, state.includedSetIds, state.sets.map((set) => set.id));
  $("sources-summary").textContent = materialSummary(
    state.files,
    state.sequenceFiles,
    state.sets,
    orderedIds,
    state.setId,
    "No documents yet",
  );
  renderIncludeSets(
    "ordered-include-wrap",
    "ordered-include-sets",
    state.sets,
    state.setId,
    state.includedSetIds,
    async (setId, checked) => {
      const next = new Set(state.includedSetIds);
      if (checked) next.add(setId);
      else next.delete(setId);
      state.includedSetIds = [...next];
      persistIncludedIds("lp.includedSets", state.includedSetIds);
      if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
      await reload();
    },
  );
  fillSetSelect($("clues-set-select"), state.cluesSets, state.cluesSetId);
  fillFileList($("clues-file-list"), state.cluesFiles, state.cluesChunks.filter((chunk) => chunk.setId === state.cluesSetId));
  const cluesIds = includedSetIds(state.cluesSetId, state.includedCluesSetIds, state.cluesSets.map((set) => set.id));
  $("clues-sources-summary").textContent = materialSummary(
    state.cluesFiles,
    state.cluesSequenceFiles,
    state.cluesSets,
    cluesIds,
    state.cluesSetId,
    "No documents yet",
  );
  renderIncludeSets(
    "clues-include-wrap",
    "clues-include-sets",
    state.cluesSets,
    state.cluesSetId,
    state.includedCluesSetIds,
    async (setId, checked) => {
      const next = new Set(state.includedCluesSetIds);
      if (checked) next.add(setId);
      else next.delete(setId);
      state.includedCluesSetIds = [...next];
      persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
      state.materialStack = [];
      await reload();
    },
  );
}

async function reload() {
  state.files = await listFiles(state.db, state.setId);
  const orderedIds = includedSetIds(state.setId, state.includedSetIds, state.sets.map((set) => set.id));
  const orderedMaterial = await loadSetsMaterial(state.db, orderedIds);
  state.sequenceFiles = orderedMaterial.files;
  state.chunks = orderedMaterial.chunks;
  const settings = loadSettings(localStorage);
  if (settings.cluesMaterial === "own") await ensureCluesSet();
  if (state.cluesSetId) {
    state.cluesFiles = await listFiles(state.db, state.cluesSetId);
    const cluesIds = includedSetIds(state.cluesSetId, state.includedCluesSetIds, state.cluesSets.map((set) => set.id));
    const cluesMaterial = await loadSetsMaterial(state.db, cluesIds);
    state.cluesSequenceFiles = cluesMaterial.files;
    state.cluesChunks = cluesMaterial.chunks;
  } else {
    state.cluesFiles = [];
    state.cluesSequenceFiles = [];
    state.cluesChunks = [];
  }
  syncSteps();
  applyClueResults();
  renderSources();
  renderPanes();
}

function refresh() {
  syncSteps();
  followTalk();
  applyClueResults();
  rememberShown();
  renderPanes();
  saveSessionSoon();
  scheduleLiveAi();
  scheduleSemanticClues();
}

let wakeLock = null;
async function acquireWake() {
  try {
    if (navigator.wakeLock?.request) wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    // Some phones refuse the lock. Listening still works.
  }
}

function activeSpeechChunks() {
  const settings = loadSettings(localStorage);
  const clues = clueSourceChunks({
    cluesMaterial: settings.cluesMaterial,
    orderedChunks: state.chunks,
    ownChunks: state.cluesChunks,
  });
  return [...(state.chunks || []), ...(clues || [])];
}

function stopGrokIfNeeded() {
  if (speechEngine(loadSettings(localStorage).speechEngine) !== "grok") return;
  if (listener.listening || state.listening) stopListening();
}

const listener = createListener({
  getSettings: () => loadSettings(localStorage),
  getKeyterms: () => extractKeyterms(activeSpeechChunks()),
  getPasscode: () => readPasscode(),
  hostname: () => apiHostname(),
  onFinal(text) {
    const clean = String(text || "").trim();
    if (!clean || state.finalText.endsWith(clean)) return;
    state.finalText = `${state.finalText} ${clean}`.trim();
    state.interim = "";
    ensureSession();
    state.session.segments.push({ text: clean, at: Date.now() });
    renderTranscript();
    saveSessionSoon();
    if (followTalk()) renderPanes();
    scheduleClueSearch(clueRefreshDelay(loadSettings(localStorage).cluesUpdateSpeed, { final: true }));
    scheduleLiveAi();
    scheduleSemanticClues();
  },
  onInterim(text) {
    state.interim = text || "";
    renderTranscript();
    scheduleClueSearch(clueRefreshDelay(loadSettings(localStorage).cluesUpdateSpeed));
  },
  onMode(mode) {
    state.mode = mode;
    state.listening = listener.listening;
    renderChrome();
  },
  onStatus(code) {
    if (code === "no-transcription-address") {
      if (isOffline() || state.offlineNotice) {
        state.offlineNotice = true;
        setStatus("");
      } else {
        setStatus("Live captions aren't available in this window. Add a transcription address in Settings, then tap Start again. Or open Live Prompter in the Safari tab.");
      }
    } else if (code === "tap-to-record") {
      if (isOffline() || state.offlineNotice) {
        state.offlineNotice = true;
        setStatus("");
      } else {
        setStatus("Live captions aren't available in this window. Tap Start listening again to record short clips.");
      }
    } else if (code === "not-allowed" || code === "service-not-allowed") {
      setStatus("Speech recognition was blocked. Check that Microphone and Dictation are on, then tap Start listening again.");
    } else if (code === "audio-capture") {
      setStatus("Could not access the microphone. Wait a moment and tap Start listening again.");
    } else if (code === "recognition-start-failed") {
      setStatus("Could not start speech recognition. Wait a moment and tap Start listening again.");
    } else if (code === "russian-unavailable") {
      setStatus("This phone could not start Russian listening, so English + Russian is listening in English.");
    } else if (code === "offline-listening") {
      state.listening = false;
      state.offlineNotice = true;
      setStatus("");
    } else if (code) {
      setStatus(code);
    }
  },
});

function fillSecretField(id, value) {
  const field = $(id);
  if (!field) return;
  field.value = value || "";
  if (field.type !== "text") field.type = "password";
}

function renderSpeechEngine(settings = loadSettings(localStorage)) {
  const engine = speechEngine(settings.speechEngine);
  const ready = xaiFeaturesReady();
  for (const id of ["speech-engine-browser", "settings-speech-engine-browser"]) {
    $(id)?.setAttribute("aria-checked", String(engine === "browser"));
  }
  for (const id of ["speech-engine-grok", "settings-speech-engine-grok"]) {
    const button = $(id);
    if (!button) continue;
    button.setAttribute("aria-checked", String(engine === "grok"));
    button.disabled = !ready;
  }
  const status = ready ? "" : GROK_MISSING_KEY_MESSAGE;
  if ($("speech-engine-status")) $("speech-engine-status").textContent = status;
  if ($("settings-speech-engine-status")) $("settings-speech-engine-status").textContent = status;
}

function applySettingsToForm() {
  const settings = loadSettings(localStorage);
  $("stt-base-url").value = settings.sttBaseUrl;
  $("stt-key").value = settings.sttApiKey;
  $("stt-model").value = settings.sttModel;
  renderSpeechLanguage(settings);
  renderSpeechEngine(settings);
  const guiding = $("include-guiding-questions");
  if (guiding) guiding.checked = settings.includeGuidingQuestions === true;
  const triggers = $("include-trigger-keywords");
  if (triggers) triggers.checked = settings.includeTriggerKeywords === true;
  if ($("use-trigger-keywords")) $("use-trigger-keywords").checked = settings.useTriggerKeywords === true;
  if ($("settings-use-trigger-keywords")) $("settings-use-trigger-keywords").checked = settings.useTriggerKeywords === true;
  if ($("semantic-clues")) $("semantic-clues").checked = settings.semanticClues === true;
  if ($("settings-semantic-clues")) $("settings-semantic-clues").checked = settings.semanticClues === true;
  if ($("ordered-ai-beats-only")) $("ordered-ai-beats-only").checked = settings.orderedAiBeatsOnly !== false;
  if ($("settings-ordered-ai-beats-only")) $("settings-ordered-ai-beats-only").checked = settings.orderedAiBeatsOnly !== false;
  const stale = $("setup-beats-stale");
  if (stale) stale.hidden = !orderedBeatsStale();
}

function syncListeningState() {
  state.listening = Boolean(listener.listening);
  if (!state.listening && state.mode !== "needs-transcription") state.mode = listener.mode || "idle";
}

function chooseSpeechLanguage(language) {
  saveSettings(localStorage, { speechLanguage: language });
  renderSpeechLanguage();
  listener.syncLanguage();
  syncListeningState();
  renderChrome();
}

function chooseSpeechEngine(engine) {
  if (engine === "grok" && !xaiFeaturesReady()) return;
  saveSettings(localStorage, { speechEngine: engine });
  renderSpeechEngine();
  if (listener.listening) stopListening();
}

function toggleSecretField(inputId, toggleId) {
  const field = $(inputId);
  const toggle = $(toggleId);
  if (!field || !toggle) return;
  const show = field.type !== "text";
  field.type = show ? "text" : "password";
  toggle.textContent = show ? "Hide" : "Show";
}

function collectSettings() {
  return saveSettings(localStorage, {
    sttBaseUrl: $("stt-base-url").value,
    sttApiKey: $("stt-key").value,
    sttModel: $("stt-model").value,
  });
}

function isStandalone() {
  if (navigator.standalone === true) return true;
  return window.matchMedia("(display-mode: standalone)").matches;
}

async function shareOrDownload({ text, filename, type, title, downloaded }) {
  const file = new File([text], filename, { type });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
  }
  try {
    if (navigator.share) {
      await navigator.share({ text, title });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  setStatus(downloaded);
}

async function exportNotes() {
  ensureSession();
  state.session.prep = readPrep();
  state.session.updatedAt = Date.now();
  if (!state.session.segments.length && state.finalText) {
    state.session.segments.push({ text: state.finalText, at: Date.now() });
  }
  const markdown = sessionToMarkdown(state.session);
  await shareOrDownload({
    text: markdown,
    filename: sessionFilename(new Date()),
    type: "text/markdown",
    title: "Live Prompter notes",
    downloaded: "Notes downloaded.",
  });
}

function libraryMetadata() {
  return {
    activeSetId: state.setId,
    activeCluesSetId: state.cluesSetId,
    includedSetIds: state.includedSetIds,
    includedCluesSetIds: state.includedCluesSetIds,
    cluesMaterial: loadSettings(localStorage).cluesMaterial,
    prep: readPrep(),
  };
}

async function exportLibraryBackup() {
  const backup = await buildLibraryBackup(state.db, libraryMetadata());
  await shareOrDownload({
    text: JSON.stringify(backup, null, 2),
    filename: backupFilename(new Date()),
    type: "application/json",
    title: "Live Prompter library backup",
    downloaded: "Library backup downloaded.",
  });
  return backup;
}

async function importLibraryBackup(file) {
  if (!file) return;
  let text = "";
  try {
    text = await file.text();
  } catch {
    setStatus("Couldn't read that backup file.");
    return;
  }
  const parsed = parseLibraryBackup(text);
  if (!parsed.ok) {
    setStatus(parsed.message);
    return;
  }
  const result = await restoreLibraryBackup(state.db, parsed.backup);
  if (!result.ok) {
    setStatus(result.message);
    return;
  }
  const metadata = result.metadata || {};
  if (metadata.prep?.goal) $("goal").value = metadata.prep.goal;
  if (metadata.prep?.audience) $("audience").value = metadata.prep.audience;
  persistPrep();
  if (metadata.cluesMaterial === "own" || metadata.cluesMaterial === "same") {
    saveSettings(localStorage, { cluesMaterial: metadata.cluesMaterial });
  }
  await refreshSetLists();
  if (metadata.activeSetId && state.sets.some((set) => set.id === metadata.activeSetId)) {
    state.setId = metadata.activeSetId;
    localStorage.setItem("lp.activeSet", state.setId);
  } else {
    await ensureOrderedSet();
  }
  if (Array.isArray(metadata.includedSetIds)) {
    state.includedSetIds = metadata.includedSetIds.filter((id) => state.sets.some((set) => set.id === id && set.id !== state.setId));
    persistIncludedIds("lp.includedSets", state.includedSetIds);
  }
  if (loadSettings(localStorage).cluesMaterial === "own") {
    await ensureCluesSet();
    if (metadata.activeCluesSetId && state.cluesSets.some((set) => set.id === metadata.activeCluesSetId)) {
      state.cluesSetId = metadata.activeCluesSetId;
      localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
    }
    if (Array.isArray(metadata.includedCluesSetIds)) {
      state.includedCluesSetIds = metadata.includedCluesSetIds.filter((id) => state.cluesSets.some((set) => set.id === id && set.id !== state.cluesSetId));
      persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
    }
  }
  await reload();
  noteLibraryChanged();
  setStatus(result.message);
}

function completeSlidesHtml() {
  const orderedIds = includedSetIds(state.setId, state.includedSetIds, state.sets.map((set) => set.id));
  const names = orderedIds
    .map((id) => state.sets.find((set) => set.id === id)?.name)
    .filter(Boolean);
  return slidesToHtml({
    title: names.length > 1 ? names.join(" + ") : (names[0] || "Live Prompter"),
    goal: readPrep().goal,
    audience: readPrep().audience,
    steps: state.steps,
  });
}

async function exportCompleteSlides() {
  await shareOrDownload({
    text: completeSlidesHtml(),
    filename: slidesFilename(new Date()),
    type: "text/html",
    title: "Live Prompter slides",
    downloaded: "Complete slides downloaded.",
  });
}

function enterLive() {
  ensureSession();
  state.live = true;
  state.setupOpen = false;
  $("ordered-sources").open = false;
  $("clues-sources").open = false;
  setStatus("");
}

function startListening() {
  enterLive();
  const settings = loadSettings(localStorage);
  if (speechEngine(settings.speechEngine) === "grok") {
    if (isOffline()) {
      state.offlineNotice = true;
      setStatus("Grok AI transcription needs an internet connection. Switch Speech engine to Browser to use the phone's dictation offline.");
      renderChrome();
      return;
    }
    if (!state.aiHealth?.aiConfigured && isStaticPagesHost(apiHostname())) {
      setStatus(`Grok AI transcription needs the live Vercel app at ${LIVE_APP_URL}. This GitHub Pages copy cannot run /api/stt. Open ${LIVE_APP_URL} and add that page to the Home Screen.`);
      renderChrome();
      return;
    }
  }
  state.offlineNotice = isOffline();
  const mode = listener.start({ force: true });
  state.mode = mode;
  state.listening = listener.listening;
  if (!state.listening && (isOffline() || state.offlineNotice)) {
    state.offlineNotice = true;
    setStatus(offlineListenNotice());
  }
  renderChrome();
  if (state.listening) {
    acquireWake();
    armOrderedClock();
    refresh();
  } else {
    armOrderedClock();
    refresh();
  }
}

function stopListening() {
  listener.stop();
  state.listening = false;
  state.mode = "idle";
  if (!isOffline()) state.offlineNotice = false;
  armOrderedClock();
  renderChrome();
  refresh();
}

function openPrompts() {
  if (listener.listening || state.listening) listener.stop();
  enterLive();
  state.listening = false;
  state.mode = "idle";
  acquireWake();
  armOrderedClock();
  renderChrome();
  refresh();
}

$("listen").addEventListener("click", () => {
  if (state.listening || listener.listening) {
    stopListening();
    return;
  }
  startListening();
});

$("hearing-listen").addEventListener("click", () => {
  if (!state.listening) startListening();
});

$("open-prompts").addEventListener("click", () => {
  openPrompts();
});

$("toggle-fullscreen")?.addEventListener("click", () => {
  setFullscreen(!state.fullscreen);
});

$("exit-fullscreen")?.addEventListener("click", () => {
  setFullscreen(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.fullscreen) {
    event.preventDefault();
    setFullscreen(false);
  }
});

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && state.nativeFullscreen) {
    state.nativeFullscreen = false;
    if (state.fullscreen) {
      state.fullscreen = false;
      renderChrome();
    }
  }
});

$("goal").addEventListener("input", persistPrep);
$("audience").addEventListener("input", persistPrep);
$("setup-export").addEventListener("click", () => exportNotes());
$("setup-export-slides").addEventListener("click", () => exportCompleteSlides());
$("export-library").addEventListener("click", () => exportLibraryBackup());
$("import-library").addEventListener("click", () => $("import-library-file").click());
$("import-library-file").addEventListener("change", () => {
  const file = $("import-library-file").files?.[0];
  $("import-library-file").value = "";
  if (file) importLibraryBackup(file);
});

let fileQueue = Promise.resolve();

async function addFiles(setId, files) {
  for (const file of files) {
    try {
      setStatus(`Reading ${file.name}…`);
      const stored = await ingestBytes(state.db, setId, file.name, new Uint8Array(await file.arrayBuffer()));
      const note = stored.chunks.find((chunk) => chunk.locator === "unreadable");
      setStatus(note ? note.text : `Added ${file.name}.`);
    } catch (error) {
      state.errors.push(`${file.name}: ${error.message}`);
      setStatus(`Couldn't read ${file.name}. ${error.message}`);
    }
  }
  noteLibraryChanged();
  await reload();
}

function webpageStatusId(field) {
  return field === "clues-webpage-url" ? "clues-webpage-status" : "webpage-status";
}

function setWebpageStatus(field, text) {
  const node = $(webpageStatusId(field));
  fillStatusNode(node, text);
  setStatus(text);
  node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

async function addWebpage(setId, field) {
  if (!setId) return;
  if (isStaticPagesHost(apiHostname())) {
    setWebpageStatus(field, staticHostApiMessage());
    return;
  }
  setWebpageStatus(field, "Loading webpage…");
  try {
    const page = await fetchWebpage($(field).value, {
      online: navigator.onLine,
      serverFetch: async (url) => {
        if (navigator.onLine === false) return null;
        try {
          return await postApi("./api/fetch-page", { url }, apiCallOptions());
        } catch (error) {
          if (error?.status === 405 || isStaticPagesHost(apiHostname())) throw error;
          return null;
        }
      },
    });
    if (!page.ok) {
      setWebpageStatus(field, page.message);
      return;
    }
    await ingestBytes(state.db, setId, page.fileName, new TextEncoder().encode(page.text), { sourceUrl: page.sourceUrl });
    $(field).value = "";
    setWebpageStatus(field, `Added ${page.fileName}.`);
    noteLibraryChanged();
    await reload();
  } catch (error) {
    setWebpageStatus(field, error.message || staticHostApiMessage());
  }
}

async function addPaste(setId, files, field) {
  const text = $(field).value.trim();
  if (!text || !setId) return;
  const count = files.filter((file) => file.name.startsWith("Pasted notes")).length;
  const name = count ? `Pasted notes ${count + 1}.txt` : "Pasted notes.txt";
  await ingestBytes(state.db, setId, name, new TextEncoder().encode(text));
  $(field).value = "";
  setPasteExpanded($(field), false);
  growPaste($(field));
  setStatus(`Added ${name}.`);
  noteLibraryChanged();
  await reload();
}

const PASTE_MIN_HEIGHT = 76;

function pasteAutoMax() {
  return Math.round(Math.min((window.visualViewport?.height || window.innerHeight) * 0.34, 260));
}

function pasteExpandedHeight() {
  const visible = window.visualViewport?.height || window.innerHeight;
  // Leave the Collapse button and Add pasted notes above the keyboard.
  const reserve = visible < 500 ? 128 : 236;
  return Math.max(160, Math.round(visible - reserve));
}

function growPaste(textarea) {
  if (!textarea) return;
  if (textarea.dataset.expanded === "1") {
    textarea.style.height = `${pasteExpandedHeight()}px`;
    textarea.style.overflowY = "auto";
    return;
  }
  textarea.style.height = "auto";
  const cap = pasteAutoMax();
  const next = Math.min(Math.max(textarea.scrollHeight, PASTE_MIN_HEIGHT), cap);
  textarea.style.height = `${next}px`;
  textarea.style.overflowY = textarea.scrollHeight > cap ? "auto" : "hidden";
}

function setPasteExpanded(textarea, expanded) {
  if (!textarea) return;
  textarea.dataset.expanded = expanded ? "1" : "0";
  textarea.classList.toggle("is-expanded", expanded);
  const button = document.querySelector(`[data-paste-toggle="${textarea.id}"]`);
  if (button) {
    button.textContent = expanded ? "Collapse" : "Expand";
    button.setAttribute("aria-expanded", String(expanded));
  }
  growPaste(textarea);
}

function revealPasteControls(textarea) {
  const box = textarea.closest(".paste-box");
  const actions = box?.nextElementSibling;
  (actions || box)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function bindPasteBox(id) {
  const textarea = $(id);
  const button = document.querySelector(`[data-paste-toggle="${id}"]`);
  growPaste(textarea);
  textarea.addEventListener("input", () => growPaste(textarea));
  textarea.addEventListener("focus", () => {
    growPaste(textarea);
    revealPasteControls(textarea);
    setTimeout(() => revealPasteControls(textarea), 300);
  });
  button?.addEventListener("click", () => {
    const expanded = textarea.dataset.expanded !== "1";
    setPasteExpanded(textarea, expanded);
    revealPasteControls(textarea);
    if (expanded) textarea.focus();
  });
}

function syncPasteBoxes() {
  for (const id of ["paste", "clues-paste"]) {
    const textarea = $(id);
    if (textarea) growPaste(textarea);
    if (textarea && document.activeElement === textarea) revealPasteControls(textarea);
  }
}

async function refreshSetLists() {
  const all = await listSets(state.db);
  state.sets = all.filter((set) => setLane(set) === "ordered");
  state.cluesSets = all.filter((set) => setLane(set) === "clues");
}

async function ensureOrderedSet() {
  await refreshSetLists();
  if (!state.sets.length) state.sets = [await createSet(state.db, "This talk", "ordered")];
  const saved = localStorage.getItem("lp.activeSet");
  state.setId = state.sets.some((set) => set.id === saved) ? saved : state.sets[0].id;
  localStorage.setItem("lp.activeSet", state.setId);
  state.includedSetIds = includedSetIds(state.setId, readIncludedIds("lp.includedSets"), state.sets.map((set) => set.id)).filter((id) => id !== state.setId);
  persistIncludedIds("lp.includedSets", state.includedSetIds);
}

async function ensureCluesSet() {
  await refreshSetLists();
  if (!state.cluesSets.length) state.cluesSets = [await createSet(state.db, "Clues", "clues")];
  const saved = localStorage.getItem("lp.activeCluesSet");
  state.cluesSetId = state.cluesSets.some((set) => set.id === saved) ? saved : state.cluesSets[0].id;
  localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
  state.includedCluesSetIds = includedSetIds(state.cluesSetId, readIncludedIds("lp.includedCluesSets"), state.cluesSets.map((set) => set.id)).filter((id) => id !== state.cluesSetId);
  persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
}

$("documents").addEventListener("change", () => {
  const files = [...$("documents").files];
  $("documents").value = "";
  if (!files.length) return;
  fileQueue = fileQueue.then(() => addFiles(state.setId, files));
});

$("clues-documents").addEventListener("change", () => {
  const files = [...$("clues-documents").files];
  $("clues-documents").value = "";
  if (!files.length) return;
  fileQueue = fileQueue.then(async () => {
    await ensureCluesSet();
    await addFiles(state.cluesSetId, files);
  });
});

bindPasteBox("paste");
bindPasteBox("clues-paste");
window.visualViewport?.addEventListener("resize", syncPasteBoxes);
window.addEventListener("resize", syncPasteBoxes);

$("add-paste").addEventListener("click", () => addPaste(state.setId, state.files, "paste"));
$("add-webpage").addEventListener("click", () => addWebpage(state.setId, "webpage-url"));

$("clues-add-paste").addEventListener("click", async () => {
  await ensureCluesSet();
  await addPaste(state.cluesSetId, state.cluesFiles, "clues-paste");
});

$("clues-add-webpage").addEventListener("click", async () => {
  await ensureCluesSet();
  await addWebpage(state.cluesSetId, "clues-webpage-url");
});

$("add-set").addEventListener("click", async () => {
  const name = $("set-name").value.trim();
  if (!name) return;
  const created = await createSet(state.db, name, "ordered");
  await refreshSetLists();
  state.setId = created.id;
  localStorage.setItem("lp.activeSet", created.id);
  $("set-name").value = "";
  if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("clues-add-set").addEventListener("click", async () => {
  const name = $("clues-set-name").value.trim();
  if (!name) return;
  const created = await createSet(state.db, name, "clues");
  await refreshSetLists();
  state.cluesSetId = created.id;
  localStorage.setItem("lp.activeCluesSet", created.id);
  $("clues-set-name").value = "";
  state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("set-select").addEventListener("change", async () => {
  state.setId = $("set-select").value;
  localStorage.setItem("lp.activeSet", state.setId);
  state.includedSetIds = state.includedSetIds.filter((id) => id !== state.setId);
  persistIncludedIds("lp.includedSets", state.includedSetIds);
  if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("clues-set-select").addEventListener("change", async () => {
  state.cluesSetId = $("clues-set-select").value;
  localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
  state.includedCluesSetIds = state.includedCluesSetIds.filter((id) => id !== state.cluesSetId);
  persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
  state.materialStack = [];
  await reload();
});

$("delete-set").addEventListener("click", async () => {
  const removed = state.setId;
  await deleteSet(state.db, state.setId);
  state.includedSetIds = state.includedSetIds.filter((id) => id !== removed);
  persistIncludedIds("lp.includedSets", state.includedSetIds);
  await ensureOrderedSet();
  if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("clues-delete-set").addEventListener("click", async () => {
  const removed = state.cluesSetId;
  if (state.cluesSetId) await deleteSet(state.db, state.cluesSetId);
  state.includedCluesSetIds = state.includedCluesSetIds.filter((id) => id !== removed);
  persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
  await ensureCluesSet();
  state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("clues-same").addEventListener("click", async () => {
  saveSettings(localStorage, { cluesMaterial: "same" });
  state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

$("clues-own").addEventListener("click", async () => {
  saveSettings(localStorage, { cluesMaterial: "own" });
  await ensureCluesSet();
  state.materialStack = [];
  noteLibraryChanged();
  await reload();
});

function clearPasteBox(id) {
  const textarea = $(id);
  if (!textarea) return;
  textarea.value = "";
  setPasteExpanded(textarea, false);
  growPaste(textarea);
}

$("new-session").addEventListener("click", async () => {
  listener.stop();
  state.listening = false;
  state.mode = "idle";
  state.askedQuestions = new Set();
  state.finalText = "";
  state.interim = "";
  state.session = null;
  state.stepIndex = 0;
  state.stepHold = null;
  state.orderedRemainingMs = null;
  clearInterval(state.orderedClock);
  state.orderedClock = 0;
  state.materialStack = [];
  state.aiClues = [];
  state.semanticMatch = null;
  state.aiNudge = "";
  state.aiNudgeHidden = false;
  state.clueQuery = "";
  clearTimeout(state.clueTimer);
  clearTimeout(state.saveTimer);
  state.live = false;
  state.setupOpen = false;
  state.offlineNotice = false;
  $("goal").value = "";
  $("audience").value = "";
  persistPrep();
  clearPasteBox("paste");
  clearPasteBox("clues-paste");
  if ($("webpage-url")) $("webpage-url").value = "";
  if ($("clues-webpage-url")) $("clues-webpage-url").value = "";
  if ($("webpage-status")) $("webpage-status").textContent = "";
  if ($("clues-webpage-status")) $("clues-webpage-status").textContent = "";
  if ($("ai-prep-status")) $("ai-prep-status").textContent = "";
  renderTranscript();
  await reload();
  const message = "Started a fresh session.";
  if ($("session-status")) $("session-status").textContent = message;
  setStatus(message);
  renderChrome();
  $("listen-mode").textContent = message;
  $("session-status")?.scrollIntoView({ block: "center", inline: "nearest" });
});

function settingsScroller() {
  if (state.live && state.setupOpen) return $("setup-panel");
  return $("stage");
}

function openSpeechSettings() {
  state.settingsOpen = false;
  applySettingsToForm();
  setSectionCollapsed("speech", false);
  if (state.live) {
    state.setupOpen = true;
  }
  renderChrome();
  const scroller = settingsScroller();
  const target = $("speech-settings");
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  scroller.scrollTop = Math.max(0, top - 8);
}

function webhookFieldValue(id) {
  return String($(id)?.value || "").trim();
}

function setCopyEnabled(button, value) {
  if (!button) return;
  button.disabled = !String(value || "").trim();
}

function renderSettingsWebhook() {
  const url = $("settings-webhook-url");
  const key = $("settings-webhook-key");
  if (url) url.value = readWebhookUrl();
  if (key) {
    key.value = readWebhookKey();
    if (key.type !== "text") key.type = "password";
  }
  const toggle = $("settings-webhook-key-toggle");
  if (toggle) toggle.textContent = key?.type === "text" ? "Hide" : "Show";
  setCopyEnabled($("settings-webhook-url-copy"), url?.value);
  setCopyEnabled($("settings-webhook-key-copy"), key?.value);
}

function flashCopied(button) {
  if (!button) return;
  const original = button.dataset.label || "Copy";
  button.dataset.label = original;
  button.textContent = "Copied";
  clearTimeout(button._copiedTimer);
  button._copiedTimer = setTimeout(() => {
    button.textContent = original;
  }, 1400);
}

async function copyWebhookValue(button, value) {
  const text = String(value || "").trim();
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.left = "-9999px";
    document.body.append(field);
    field.select();
    document.execCommand("copy");
    field.remove();
  }
  flashCopied(button);
}

function saveSettingsWebhookUrl() {
  const value = $("settings-webhook-url")?.value || "";
  saveWebhookSettings({ url: value });
  const setup = $("bot-webhook-url");
  if (setup) setup.value = value;
  setCopyEnabled($("settings-webhook-url-copy"), value);
  renderAiStatus();
}

function saveSettingsWebhookKey() {
  const value = $("settings-webhook-key")?.value || "";
  saveWebhookSettings({ key: value });
  const setup = $("bot-webhook-key");
  if (setup) setup.value = value;
  setCopyEnabled($("settings-webhook-key-copy"), value);
  renderAiStatus();
}

function renderCloudSyncStatus(text = state.syncStatus) {
  const node = $("cloud-sync-status");
  if (!node) return;
  const message = text || (isStaticPagesHost(apiHostname())
    ? formatSyncStatus({ state: "static" })
    : navigator.onLine === false
      ? formatSyncStatus({ state: "offline" })
      : formatSyncStatus({ state: "synced", updatedAt: state.lastSyncedAt }));
  node.textContent = message;
}

function noteLibraryChanged() {
  markLibraryDirty(localStorage);
  scheduleLibrarySync();
}

function scheduleLibrarySync({ immediate = false, force = false } = {}) {
  clearTimeout(state.syncTimer);
  const delay = immediate ? 0 : SYNC_DEBOUNCE_MS;
  state.syncTimer = setTimeout(() => {
    runCloudSync({ force }).catch(() => {});
  }, delay);
}

async function applyPulledLibrary(result) {
  const metadata = result.metadata || result.snapshot?.metadata || {};
  if (metadata.prep?.goal) $("goal").value = metadata.prep.goal;
  if (metadata.prep?.audience) $("audience").value = metadata.prep.audience;
  localStorage.setItem("lp.prep", JSON.stringify(readPrep()));
  if (result.preferences) applySyncedPreferences(localStorage, result.preferences);
  if (metadata.cluesMaterial === "own" || metadata.cluesMaterial === "same") {
    saveSettings(localStorage, { cluesMaterial: metadata.cluesMaterial });
  }
  await refreshSetLists();
  await ensureOrderedSet();
  if (metadata.activeSetId && state.sets.some((set) => set.id === metadata.activeSetId)) {
    state.setId = metadata.activeSetId;
    localStorage.setItem("lp.activeSet", state.setId);
  }
  if (Array.isArray(metadata.includedSetIds)) {
    state.includedSetIds = metadata.includedSetIds.filter((id) => state.sets.some((set) => set.id === id && set.id !== state.setId));
    persistIncludedIds("lp.includedSets", state.includedSetIds);
  }
  if (loadSettings(localStorage).cluesMaterial === "own") {
    await ensureCluesSet();
    if (metadata.activeCluesSetId && state.cluesSets.some((set) => set.id === metadata.activeCluesSetId)) {
      state.cluesSetId = metadata.activeCluesSetId;
      localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
    }
    if (Array.isArray(metadata.includedCluesSetIds)) {
      state.includedCluesSetIds = metadata.includedCluesSetIds.filter((id) => state.cluesSets.some((set) => set.id === id && set.id !== state.cluesSetId));
      persistIncludedIds("lp.includedCluesSets", state.includedCluesSetIds);
    }
  }
  await reload();
}

async function runCloudSync({ force = false } = {}) {
  if (!state.db || state.syncing) return;
  if (isStaticPagesHost(apiHostname())) {
    state.syncStatus = formatSyncStatus({ state: "static" });
    renderCloudSyncStatus();
    return;
  }
  if (navigator.onLine === false) {
    state.syncStatus = formatSyncStatus({ state: "offline" });
    renderCloudSyncStatus();
    return;
  }
  state.syncing = true;
  state.syncStatus = formatSyncStatus({ state: "syncing" });
  renderCloudSyncStatus();
  try {
    const result = await runLibrarySync({
      db: state.db,
      storage: localStorage,
      hostname: apiHostname(),
      online: navigator.onLine !== false,
      passcode: readPasscode(),
      metadata: libraryMetadata(),
      settings: loadSettings(localStorage),
      force,
    });
    if (result.pulled) await applyPulledLibrary(result);
    if (result.updatedAt) state.lastSyncedAt = result.updatedAt;
    state.syncStatus = result.status || formatSyncStatus({ state: result.ok ? "synced" : "unavailable", updatedAt: result.updatedAt });
  } catch {
    state.syncStatus = navigator.onLine === false
      ? formatSyncStatus({ state: "offline" })
      : formatSyncStatus({ state: "unavailable" });
  } finally {
    state.syncing = false;
    renderCloudSyncStatus();
  }
}

function openSettingsPanel() {
  stopGrokIfNeeded();
  state.settingsOpen = true;
  $("app-version").textContent = APP_VERSION;
  $("update-status").textContent = "";
  renderSettingsWebhook();
  renderSpeechEngine();
  renderCloudSyncStatus();
  syncListeningState();
  renderChrome();
}

function closeSettingsPanel() {
  state.settingsOpen = false;
  syncListeningState();
  renderChrome();
}

async function runAppUpdate() {
  const button = $("update-app");
  const status = $("update-status");
  button.disabled = true;
  status.textContent = "Updating…";
  try {
    const result = await updateApp({
      navigator,
      caches: globalThis.caches,
      reload: () => window.location.reload(),
    });
    if (!result.ok) {
      status.textContent = result.message;
      button.disabled = false;
    }
  } catch (error) {
    status.textContent = error.message || "Live Prompter couldn't update. Try again when you're online.";
    button.disabled = false;
  }
}

$("open-settings").addEventListener("click", () => {
  openSettingsPanel();
});

$("close-settings").addEventListener("click", () => {
  closeSettingsPanel();
});

$("settings-speech").addEventListener("click", () => {
  openSpeechSettings();
});

$("update-app").addEventListener("click", () => {
  runAppUpdate();
});

$("sync-now")?.addEventListener("click", () => {
  runCloudSync({ force: true });
});

for (const id of ["stt-base-url", "stt-key", "stt-model"]) {
  $(id).addEventListener("change", () => {
    collectSettings();
    syncListeningState();
  });
}

$("include-guiding-questions")?.addEventListener("change", () => {
  saveSettings(localStorage, { includeGuidingQuestions: $("include-guiding-questions").checked });
});

$("include-trigger-keywords")?.addEventListener("change", () => {
  saveSettings(localStorage, { includeTriggerKeywords: $("include-trigger-keywords").checked });
});

function saveUseTriggerKeywords(checked) {
  saveSettings(localStorage, { useTriggerKeywords: checked === true });
  applyClueTuningLive();
}

$("use-trigger-keywords")?.addEventListener("change", () => {
  saveUseTriggerKeywords($("use-trigger-keywords").checked);
  if ($("settings-use-trigger-keywords")) $("settings-use-trigger-keywords").checked = $("use-trigger-keywords").checked;
});

$("settings-use-trigger-keywords")?.addEventListener("change", () => {
  saveUseTriggerKeywords($("settings-use-trigger-keywords").checked);
  if ($("use-trigger-keywords")) $("use-trigger-keywords").checked = $("settings-use-trigger-keywords").checked;
});

function saveSemanticClues(checked) {
  saveSettings(localStorage, { semanticClues: checked === true });
  if (checked !== true) state.semanticMatch = null;
  applyClueResults();
  renderPanes();
}

$("semantic-clues")?.addEventListener("change", () => {
  saveSemanticClues($("semantic-clues").checked);
  if ($("settings-semantic-clues")) $("settings-semantic-clues").checked = $("semantic-clues").checked;
});

$("settings-semantic-clues")?.addEventListener("change", () => {
  saveSemanticClues($("settings-semantic-clues").checked);
  if ($("semantic-clues")) $("semantic-clues").checked = $("settings-semantic-clues").checked;
});

$("speech-lang-en").addEventListener("click", () => chooseSpeechLanguage("en"));
$("speech-lang-ru").addEventListener("click", () => chooseSpeechLanguage("ru"));
$("speech-lang-both").addEventListener("click", () => chooseSpeechLanguage("both"));
$("speech-engine-browser")?.addEventListener("click", () => chooseSpeechEngine("browser"));
$("speech-engine-grok")?.addEventListener("click", () => chooseSpeechEngine("grok"));
$("settings-speech-engine-browser")?.addEventListener("click", () => chooseSpeechEngine("browser"));
$("settings-speech-engine-grok")?.addEventListener("click", () => chooseSpeechEngine("grok"));

$("resource-viewer-close")?.addEventListener("click", () => closeResourceViewer());

$("open-setup").addEventListener("click", () => {
  stopGrokIfNeeded();
  state.settingsOpen = false;
  state.setupOpen = true;
  applySettingsToForm();
  syncListeningState();
  renderChrome();
});

$("close-setup").addEventListener("click", () => {
  state.setupOpen = false;
  $("ordered-sources").open = false;
  $("clues-sources").open = false;
  syncListeningState();
  renderChrome();
});

$("dismiss-hint").addEventListener("click", () => {
  localStorage.setItem("lp.installHint", "1");
  $("install-hint").hidden = true;
});

document.addEventListener("visibilitychange", () => {
  syncListeningState();
  if (document.visibilityState === "visible" && state.listening) acquireWake();
  if (document.visibilityState === "visible") scheduleLibrarySync({ immediate: true });
  renderChrome();
});

window.__prompter = {
  ready: false,
  fileCount: () => state.files.length,
  errors: () => state.errors.slice(),
  setTranscript(text) {
    state.finalText = text;
    state.interim = "";
    ensureSession();
    state.session.segments = [{ text, at: Date.now() }];
    renderTranscript();
  },
  setPrep(goal, audience) {
    $("goal").value = goal;
    $("audience").value = audience;
    persistPrep();
  },
  refresh: () => refresh(),
  exportLibraryBackup: () => buildLibraryBackup(state.db, libraryMetadata()),
  syncNow: () => runCloudSync({ force: true }),
  syncStatus: () => $("cloud-sync-status")?.textContent || state.syncStatus,
  completeSlidesHtml: () => completeSlidesHtml(),
  orderedStepTitles: () => state.steps.map((step) => step.title),
  listeningState: () => ({ app: state.listening, listener: listener.listening, mode: listener.mode }),
  openPrompts: () => openPrompts(),
  async setGuidingQuestions(questions) {
    await saveGuidingQuestions(questions);
    renderPanes();
  },
  forceApiHostname(hostname) {
    forcedApiHostname = String(hostname || "");
  },
  aiStatus: () => $("ai-status")?.textContent || "",
  aiNudge: () => state.aiNudge,
  collapseSources() {
    $("ordered-sources").open = false;
    $("clues-sources").open = false;
  },
  snapshot() {
    return {
      ordered: $("pane-ordered").innerText,
      clues: $("pane-clues").innerText,
      material: $("pane-clues").innerText,
      files: state.files.map((file) => file.name),
      cluesFiles: state.cluesFiles.map((file) => file.name),
      cluesMaterial: loadSettings(localStorage).cluesMaterial,
      errors: state.errors.slice(),
      mode: state.mode,
      step: state.steps.length ? `Step ${state.stepIndex + 1} of ${state.steps.length}` : "",
      live: document.querySelector(".app").classList.contains("is-live"),
      alert: $("live-alert").textContent,
      listenLabel: $("listen").textContent,
    };
  },
};

$("advance-speak").addEventListener("click", () => {
  saveSettings(localStorage, { orderedAdvance: "speak" });
  armOrderedClock();
  renderPanes();
});

$("advance-timed").addEventListener("click", () => {
  const settings = saveSettings(localStorage, { orderedAdvance: "timed" });
  state.orderedRemainingMs = settings.orderedSeconds * 1000;
  armOrderedClock();
  renderPanes();
});

$("clues-auto").addEventListener("change", () => {
  saveSettings(localStorage, { cluesAutoSearch: $("clues-auto").checked });
  applyClueResults();
  renderPanes();
});

function saveOrderedAiBeatsOnly(checked) {
  if (checked && !hasAiBeats(state.chunks)) return;
  saveSettings(localStorage, { orderedAiBeatsOnly: checked !== false });
  noteLibraryChanged();
  syncSteps({ preserveStep: true });
  renderPanes();
}

$("ordered-ai-beats-only")?.addEventListener("change", () => {
  saveOrderedAiBeatsOnly($("ordered-ai-beats-only").checked);
  if ($("settings-ordered-ai-beats-only")) $("settings-ordered-ai-beats-only").checked = $("ordered-ai-beats-only").checked;
});

$("settings-ordered-ai-beats-only")?.addEventListener("change", () => {
  saveOrderedAiBeatsOnly($("settings-ordered-ai-beats-only").checked);
  if ($("ordered-ai-beats-only")) $("ordered-ai-beats-only").checked = $("settings-ordered-ai-beats-only").checked;
});

$("setup-beats-reorganize")?.addEventListener("click", () => {
  organizeOrderedWithAi();
});

$("clues-focus-said").addEventListener("click", () => {
  saveSettings(localStorage, { cluesFocus: "said" });
  applyClueResults();
  renderPanes();
});

$("clues-focus-context").addEventListener("click", () => {
  saveSettings(localStorage, { cluesFocus: "context" });
  applyClueResults();
  renderPanes();
});

for (const toggle of document.querySelectorAll(".setup-toggle")) {
  toggle.addEventListener("click", () => {
    const section = toggle.closest("[data-setup-section]");
    const key = section?.dataset.setupSection;
    if (!key) return;
    setSectionCollapsed(key, toggle.getAttribute("aria-expanded") === "true");
  });
}

function bindTuneSlider(id, key, format) {
  $(id).addEventListener("input", () => {
    const settings = saveSettings(localStorage, { [key]: Number($(id).value) });
    $(`${id}-value`).textContent = format(settings[key]);
    applyClueTuningLive();
  });
}

bindTuneSlider("clues-listen-words", "cluesListenWords", (value) => String(value));
bindTuneSlider("clues-min-words", "cluesMinWords", (value) => String(value));
bindTuneSlider("clues-count", "cluesCount", (value) => String(value));
bindTuneSlider("clues-older-weight", "cluesOlderWeight", (value) => Number(value).toFixed(2));

$("clues-related").addEventListener("change", () => {
  saveSettings(localStorage, { cluesRelatedForms: $("clues-related").checked });
  applyClueTuningLive();
});

$("clues-phrases").addEventListener("change", () => {
  saveSettings(localStorage, { cluesExactPhrases: $("clues-phrases").checked });
  applyClueTuningLive();
});

for (const level of ["loose", "balanced", "strict"]) {
  $(`clues-strict-${level}`).addEventListener("click", () => {
    saveSettings(localStorage, { cluesStrictness: level });
    applyClueTuningLive();
  });
}

for (const speed of ["fast", "normal", "slow"]) {
  $(`clues-speed-${speed}`).addEventListener("click", () => {
    saveSettings(localStorage, { cluesUpdateSpeed: speed });
    renderAdvanceSettings();
  });
}

$("ai-organize")?.addEventListener("click", () => organizeOrderedWithAi());
$("live-ai-assist")?.addEventListener("change", () => {
  saveSettings(localStorage, { liveAiAssist: $("live-ai-assist").checked });
});
$("prep-ai-bot")?.addEventListener("click", () => {
  saveSettings(localStorage, { prepAiMode: "bot" });
  renderAiStatus();
});
$("prep-ai-xai")?.addEventListener("click", () => {
  if (!xaiFeaturesReady()) return;
  saveSettings(localStorage, { prepAiMode: "xai" });
  renderAiStatus();
});
function saveWebhookUrlField() {
  saveWebhookSettings({ url: $("bot-webhook-url").value });
  const settingsUrl = $("settings-webhook-url");
  if (settingsUrl) settingsUrl.value = $("bot-webhook-url").value;
  setCopyEnabled($("settings-webhook-url-copy"), $("bot-webhook-url").value);
  renderAiStatus();
}
function saveWebhookKeyField() {
  saveWebhookSettings({ key: $("bot-webhook-key").value });
  const settingsKey = $("settings-webhook-key");
  if (settingsKey) settingsKey.value = $("bot-webhook-key").value;
  setCopyEnabled($("settings-webhook-key-copy"), $("bot-webhook-key").value);
  renderAiStatus();
}
$("bot-webhook-url")?.addEventListener("input", saveWebhookUrlField);
$("bot-webhook-url")?.addEventListener("change", saveWebhookUrlField);
$("bot-webhook-key")?.addEventListener("input", saveWebhookKeyField);
$("bot-webhook-key")?.addEventListener("change", saveWebhookKeyField);
$("settings-webhook-url")?.addEventListener("input", saveSettingsWebhookUrl);
$("settings-webhook-url")?.addEventListener("change", saveSettingsWebhookUrl);
$("settings-webhook-key")?.addEventListener("input", saveSettingsWebhookKey);
$("settings-webhook-key")?.addEventListener("change", saveSettingsWebhookKey);
$("settings-webhook-url-copy")?.addEventListener("click", () => {
  copyWebhookValue($("settings-webhook-url-copy"), webhookFieldValue("settings-webhook-url") || readWebhookUrl());
});
$("settings-webhook-key-copy")?.addEventListener("click", () => {
  copyWebhookValue($("settings-webhook-key-copy"), webhookFieldValue("settings-webhook-key") || readWebhookKey());
});
$("settings-webhook-key-toggle")?.addEventListener("click", () => {
  const key = $("settings-webhook-key");
  const toggle = $("settings-webhook-key-toggle");
  if (!key || !toggle) return;
  const show = key.type !== "text";
  key.type = show ? "text" : "password";
  toggle.textContent = show ? "Hide" : "Show";
});
$("ai-passcode")?.addEventListener("change", () => savePasscode($("ai-passcode").value));
document.addEventListener("pointerdown", (event) => {
  const open = [...document.querySelectorAll(".multi-select-dropdown[open]")];
  if (!open.length) return;
  if (open.some((details) => details.contains(event.target))) return;
  closeIncludeDropdowns();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeIncludeDropdowns();
});
window.addEventListener("online", () => {
  refreshAiStatus();
  scheduleLibrarySync({ immediate: true });
});
window.addEventListener("offline", () => {
  state.aiHealth = null;
  renderAiStatus();
  state.syncStatus = formatSyncStatus({ state: "offline" });
  renderCloudSyncStatus();
});

$("clues-tune-fast")?.addEventListener("click", () => {
  saveSettings(localStorage, { ...CLUE_FAST_FOCUSED });
  applyClueTuningLive();
});

$("clues-tune-reset").addEventListener("click", () => {
  saveSettings(localStorage, { ...CLUE_TUNING_DEFAULTS });
  applyClueTuningLive();
});

$("ordered-seconds").addEventListener("input", () => {
  const settings = saveSettings(localStorage, { orderedSeconds: Number($("ordered-seconds").value) });
  state.orderedRemainingMs = settings.orderedSeconds * 1000;
  $("ordered-seconds-value").textContent = `${settings.orderedSeconds}s`;
  const node = document.getElementById("step-indicator");
  if (node) node.textContent = currentIndicator();
});

async function init() {
  forgetSavedXaiApiKey(localStorage);
  loadPrep();
  applySettingsToForm();
  $("app-version").textContent = APP_VERSION;
  if (!isStandalone() && localStorage.getItem("lp.installHint") !== "1") {
    $("install-hint").hidden = false;
  }
  bindPaneLayout();
  renderChrome();
  renderPanes();
  state.db = await openDb();
  await ensureOrderedSet();
  if (loadSettings(localStorage).cluesMaterial === "own" || localStorage.getItem("lp.activeCluesSet")) {
    await ensureCluesSet();
  }
  await reload();
  await refreshAiStatus();
  renderCloudSyncStatus();
  window.__prompter.ready = true;
  scheduleLibrarySync({ immediate: true });
}

init().catch((error) => {
  setStatus(error.message || "Live Prompter couldn't open its notes.");
});

if ("serviceWorker" in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    window.location.reload();
  });
  navigator.serviceWorker
    .register("./sw.js", { scope: "./", updateViaCache: "none" })
    .then((registration) => registration.update())
    .catch(() => {});
}

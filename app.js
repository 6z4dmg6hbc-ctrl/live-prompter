import {
  aiStatusText,
  blendAiClues,
  botPrepReady,
  candidateChunks,
  createLiveAiGate,
  documentsFromChunks,
  fetchHealth,
  pollPrepJob,
  postApi,
  readPasscode,
  readWebhookKey,
  readWebhookUrl,
  resolvePrepAiMode,
  savePasscode,
  saveWebhookSettings,
  startPrepJob,
} from "./lib/ai.js";
import { backupFilename, buildLibraryBackup, parseLibraryBackup, restoreLibraryBackup } from "./lib/backup.js";
import { cardId, kindLabel, mergeClueStack } from "./lib/cards.js";
import { createSet, deleteSet, listFiles, listSets, openDb, saveSession, setLane } from "./lib/db.js";
import { chunksForSet, clueSourceChunks, ingestBytes, removeStoredFile } from "./lib/library.js";
import { isOffline, offlineListenNotice } from "./lib/offline.js";
import { buildIndex, clueResults, search } from "./lib/retrieve.js";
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
import { CLUE_TUNING_DEFAULTS, clueRefreshDelay, clueTuning, loadSettings, saveSettings } from "./lib/settings.js";
import { slidesFilename, slidesToHtml } from "./lib/slides.js";
import { createListener } from "./lib/speech.js";
import { APP_VERSION, updateApp } from "./lib/update.js";
import { fetchWebpage } from "./lib/webpage.js";

const $ = (id) => document.getElementById(id);

const state = {
  db: null,
  setId: null,
  cluesSetId: null,
  sets: [],
  cluesSets: [],
  files: [],
  chunks: [],
  cluesFiles: [],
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
  app.classList.toggle("is-live", Boolean(state.live));
  app.classList.toggle("setup-open", Boolean(state.live && state.setupOpen));
  app.classList.toggle("settings-open", Boolean(state.settingsOpen));
  app.classList.toggle("prompts-quiet", listeningOff);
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

function fillHighlighted(node, text, matches) {
  const words = (matches || []).filter(Boolean);
  if (!words.length) {
    node.textContent = text;
    return;
  }
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[её]/gi, "[еёЕЁ]")).join("|")})(?![\\p{L}\\p{N}])`,
    "giu",
  );
  const source = String(text || "");
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > last) node.append(source.slice(last, match.index));
    const mark = document.createElement("mark");
    mark.className = "hit";
    mark.textContent = match[0];
    node.append(mark);
    last = match.index + match[0].length;
  }
  if (last < source.length) node.append(source.slice(last));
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
  head.append(kind, pin);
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
  $("speech-lang-note").hidden = language !== "both";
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
  return (cards || []).map((card) => `${card.id || cardId(card)}:${(card.matches || []).join(",")}`).join("|");
}

function applyClueResults() {
  const settings = loadSettings(localStorage);
  const chunks = clueSourceChunks({
    cluesMaterial: settings.cluesMaterial,
    orderedChunks: state.chunks,
    ownChunks: state.cluesChunks,
  });
  const typed = state.clueQuery.trim();
  if (state.live && !state.listening && !typed) return;
  const incoming = clueResults({
    index: buildIndex(chunks),
    transcript: transcriptNow(),
    query: state.clueQuery,
    autoSearch: settings.cluesAutoSearch !== false,
    focus: settings.cluesFocus,
    previous: state.materialStack,
    prep: readPrep(),
    tuning: clueTuning(settings),
  });
  const blended = state.aiClues?.length ? blendAiClues(incoming, state.aiClues, chunks) : incoming;
  state.materialStack = mergeClueStack(state.materialStack, blended, state.pins);
}

const liveAiGate = createLiveAiGate();

function liveAiReady() {
  const settings = loadSettings(localStorage);
  return Boolean(
    settings.liveAiAssist === true &&
      state.listening &&
      navigator.onLine !== false &&
      state.aiHealth?.aiConfigured,
  );
}

function scheduleLiveAi() {
  if (!liveAiReady()) return;
  const transcript = transcriptNow();
  if (!liveAiGate.shouldRequest(transcript)) return;
  liveAiGate.begin(transcript);
  runLiveAi(transcript).finally(() => liveAiGate.end());
}

async function runLiveAi(transcript) {
  const settings = loadSettings(localStorage);
  const chunks = clueSourceChunks({
    cluesMaterial: settings.cluesMaterial,
    orderedChunks: state.chunks,
    ownChunks: state.cluesChunks,
  });
  const ranked = search(buildIndex(chunks), transcript, 10, clueTuning(settings)).map((item) => item.chunk);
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
      { passcode: readPasscode() },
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
  const bot = $("prep-ai-bot");
  const xai = $("prep-ai-xai");
  if (bot) bot.setAttribute("aria-checked", mode === "bot" ? "true" : "false");
  if (xai) {
    xai.setAttribute("aria-checked", mode === "xai" ? "true" : "false");
    xai.disabled = !state.aiHealth?.aiConfigured;
    xai.title = xai.disabled ? "Add XAI_API_KEY on Vercel to use Direct xAI API." : "";
  }
  const xaiNote = $("prep-ai-xai-note");
  if (xaiNote) xaiNote.hidden = Boolean(state.aiHealth?.aiConfigured);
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
  const pass = $("ai-passcode");
  if (pass && !pass.value) pass.value = readPasscode();
  renderPrepAiMode();
}

async function refreshAiStatus() {
  const result = await fetchHealth({ online: navigator.onLine });
  state.aiHealth = result.ok ? result.health : null;
  renderAiStatus();
}

async function organizeOrderedWithAi() {
  const status = $("ai-prep-status");
  const documents = documentsFromChunks(state.chunks);
  if (!documents.length) {
    if (status) status.textContent = "Add Ordered material first.";
    return;
  }
  const mode = currentPrepAiMode();
  const body = {
    goal: readPrep().goal,
    audience: readPrep().audience,
    language: loadSettings(localStorage).speechLanguage,
    documents,
  };
  try {
    let markdown = "";
    if (mode === "xai") {
      if (status) status.textContent = "Organizing notes into speaking beats…";
      const result = await postApi("./api/ai/prep", body, { passcode: readPasscode() });
      markdown = result.markdown;
    } else {
      if (!botPrepReady({ health: state.aiHealth, webhookUrl: readWebhookUrl(), webhookKey: readWebhookKey() })) {
        if (status) status.textContent = "Add a Grok Bot webhook URL and key, or set them on Vercel.";
        return;
      }
      if (status) status.textContent = "Grok Bot is organizing your beats…";
      if (!state.aiHealth?.botPrepConfigured) {
        body.webhookUrl = readWebhookUrl();
        body.webhookKey = readWebhookKey();
      }
      const started = await startPrepJob(body, { passcode: readPasscode() });
      const done = await pollPrepJob(started.jobId, started.readToken, { passcode: readPasscode() });
      markdown = done.markdown;
    }
    await ingestBytes(state.db, state.setId, "AI organized beats.md", new TextEncoder().encode(markdown));
    await reload();
    if (status) status.textContent = "Added AI organized beats. Original documents are still in this set.";
  } catch (error) {
    if (status) status.textContent = error.message || "AI organize is unavailable. Ordered still uses the original notes.";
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

function renderClues(pane) {
  const bar = clueSearchBar();
  const quiet = Boolean(state.live && !state.listening);
  bar.classList.toggle("is-primary", quiet);
  const input = bar.querySelector("input");
  input.placeholder = quiet ? "Type a topic" : "Search your notes";
  const focused = document.activeElement === input;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  pane.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "Clues";
  const kicker = document.createElement("p");
  kicker.className = "pane-kicker";
  kicker.textContent = state.clueQuery.trim()
    ? "Search results"
    : quiet
      ? "Type a topic to search your notes"
      : "Matched to what you just said";
  pane.append(heading, bar, kicker);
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
    pane.append(nudge);
  }
  if (!state.materialStack.length) {
    const note = document.createElement("p");
    note.className = "pane-note";
    const settings = loadSettings(localStorage);
    note.textContent = state.clueQuery.trim()
      ? "No notes match that search."
      : quiet
        ? "Type a topic to search your notes."
        : settings.cluesAutoSearch === false
          ? "Auto-search is off. Type to search your notes."
          : "Clues from your notes show up here as you talk, with the file name.";
    pane.append(note);
  } else {
    const stack = document.createElement("div");
    stack.className = "stack";
    for (const card of state.materialStack) stack.append(renderCard(card));
    pane.append(stack);
  }
  if (focused) {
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

function syncSteps() {
  const steps = buildSequence(state.chunks, state.files);
  const same = steps.length === state.steps.length && steps.every((step, index) => step.id === state.steps[index]?.id);
  state.steps = steps;
  if (!same) {
    state.stepIndex = 0;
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

function renderOrdered(pane) {
  pane.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "Ordered";
  pane.append(heading);
  if (!state.steps.length) {
    const note = document.createElement("p");
    note.className = "pane-note";
    note.textContent = "Add your notes. Ordered mode walks them from the first point to the last.";
    pane.append(note);
    return;
  }
  const index = clampIndex(state.stepIndex, state.steps.length);
  const current = state.steps[index];
  const next = state.steps[index + 1] || null;
  const progress = document.createElement("p");
  progress.className = "step-progress";
  progress.textContent = `Step ${index + 1} of ${state.steps.length} · ${current.fileName}`;
  const indicator = document.createElement("p");
  indicator.className = "step-indicator";
  indicator.id = "step-indicator";
  indicator.textContent = currentIndicator();
  const scroller = document.createElement("div");
  scroller.className = "step-scroll";
  pane.append(progress, indicator, scroller);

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
  pane.append(nav);
}

function renderPanes() {
  renderOrdered($("pane-ordered"));
  renderClues($("pane-clues"));
  renderAdvanceSettings();
  renderChrome();
}

function fillFileList(list, files, chunks) {
  list.replaceChildren();
  for (const file of files) {
    const row = document.createElement("li");
    const info = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = file.name;
    info.append(name);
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
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      await removeStoredFile(state.db, file.id);
      await reload();
    });
    row.append(info, remove);
    list.append(row);
  }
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

function renderSources() {
  fillSetSelect($("set-select"), state.sets, state.setId);
  fillFileList($("file-list"), state.files, state.chunks);
  const set = state.sets.find((item) => item.id === state.setId);
  const count = state.files.length;
  $("sources-summary").textContent = count
    ? `${count} document${count === 1 ? "" : "s"} in ${set?.name || "this set"}`
    : "No documents yet";
  fillSetSelect($("clues-set-select"), state.cluesSets, state.cluesSetId);
  fillFileList($("clues-file-list"), state.cluesFiles, state.cluesChunks);
  const cluesSet = state.cluesSets.find((item) => item.id === state.cluesSetId);
  const cluesCount = state.cluesFiles.length;
  $("clues-sources-summary").textContent = cluesCount
    ? `${cluesCount} document${cluesCount === 1 ? "" : "s"} in ${cluesSet?.name || "this set"}`
    : "No documents yet";
}

async function reload() {
  state.files = await listFiles(state.db, state.setId);
  state.chunks = await chunksForSet(state.db, state.setId);
  const settings = loadSettings(localStorage);
  if (settings.cluesMaterial === "own") await ensureCluesSet();
  if (state.cluesSetId) {
    state.cluesFiles = await listFiles(state.db, state.cluesSetId);
    state.cluesChunks = await chunksForSet(state.db, state.cluesSetId);
  } else {
    state.cluesFiles = [];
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
}

let wakeLock = null;
async function acquireWake() {
  try {
    if (navigator.wakeLock?.request) wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    // Some phones refuse the lock. Listening still works.
  }
}

const listener = createListener({
  getSettings: () => loadSettings(localStorage),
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
      setStatus("Speech recognition was blocked. Check that Dictation or Siri is on, or add a transcription address.");
    } else if (code === "russian-unavailable") {
      setStatus("This phone could not start Russian listening, so English + Russian is listening in English.");
    } else if (code === "offline-listening") {
      state.listening = false;
      state.offlineNotice = true;
      setStatus("");
    }
  },
});

function applySettingsToForm() {
  const settings = loadSettings(localStorage);
  $("stt-base-url").value = settings.sttBaseUrl;
  $("stt-key").value = settings.sttApiKey;
  $("stt-model").value = settings.sttModel;
  renderSpeechLanguage(settings);
}

function chooseSpeechLanguage(language) {
  saveSettings(localStorage, { speechLanguage: language });
  renderSpeechLanguage();
  listener.syncLanguage();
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
  if (loadSettings(localStorage).cluesMaterial === "own") {
    await ensureCluesSet();
    if (metadata.activeCluesSetId && state.cluesSets.some((set) => set.id === metadata.activeCluesSetId)) {
      state.cluesSetId = metadata.activeCluesSetId;
      localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
    }
  }
  await reload();
  setStatus(result.message);
}

function completeSlidesHtml() {
  const set = state.sets.find((item) => item.id === state.setId);
  return slidesToHtml({
    title: set?.name || "Live Prompter",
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
  state.offlineNotice = isOffline();
  const mode = listener.start();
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
  enterLive();
  state.listening = false;
  state.mode = "idle";
  acquireWake();
  armOrderedClock();
  renderChrome();
  refresh();
}

$("listen").addEventListener("click", () => {
  if (state.listening) {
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

$("goal").addEventListener("input", persistPrep);
$("audience").addEventListener("input", persistPrep);
$("export").addEventListener("click", () => exportNotes());
$("setup-export").addEventListener("click", () => exportNotes());
$("export-slides").addEventListener("click", () => exportCompleteSlides());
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
  await reload();
}

function webpageStatusId(field) {
  return field === "clues-webpage-url" ? "clues-webpage-status" : "webpage-status";
}

function setWebpageStatus(field, text) {
  const node = $(webpageStatusId(field));
  if (node) node.textContent = text || "";
  setStatus(text);
  node?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

async function addWebpage(setId, field) {
  if (!setId) return;
  setWebpageStatus(field, "Loading webpage…");
  const page = await fetchWebpage($(field).value, {
    online: navigator.onLine,
    serverFetch: async (url) => {
      if (navigator.onLine === false) return null;
      try {
        return await postApi("./api/fetch-page", { url }, { passcode: readPasscode() });
      } catch {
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
  await reload();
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
}

async function ensureCluesSet() {
  await refreshSetLists();
  if (!state.cluesSets.length) state.cluesSets = [await createSet(state.db, "Clues", "clues")];
  const saved = localStorage.getItem("lp.activeCluesSet");
  state.cluesSetId = state.cluesSets.some((set) => set.id === saved) ? saved : state.cluesSets[0].id;
  localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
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
  await reload();
});

$("set-select").addEventListener("change", async () => {
  state.setId = $("set-select").value;
  localStorage.setItem("lp.activeSet", state.setId);
  if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
  await reload();
});

$("clues-set-select").addEventListener("change", async () => {
  state.cluesSetId = $("clues-set-select").value;
  localStorage.setItem("lp.activeCluesSet", state.cluesSetId);
  state.materialStack = [];
  await reload();
});

$("delete-set").addEventListener("click", async () => {
  await deleteSet(state.db, state.setId);
  await ensureOrderedSet();
  if (loadSettings(localStorage).cluesMaterial !== "own") state.materialStack = [];
  await reload();
});

$("clues-delete-set").addEventListener("click", async () => {
  if (state.cluesSetId) await deleteSet(state.db, state.cluesSetId);
  await ensureCluesSet();
  state.materialStack = [];
  await reload();
});

$("clues-same").addEventListener("click", async () => {
  saveSettings(localStorage, { cluesMaterial: "same" });
  state.materialStack = [];
  await reload();
});

$("clues-own").addEventListener("click", async () => {
  saveSettings(localStorage, { cluesMaterial: "own" });
  await ensureCluesSet();
  state.materialStack = [];
  await reload();
});

$("new-session").addEventListener("click", async () => {
  if (state.listening) {
    listener.stop();
    state.listening = false;
    state.mode = "idle";
  }
  state.finalText = "";
  state.interim = "";
  state.session = null;
  state.stepIndex = 0;
  state.stepHold = null;
  state.orderedRemainingMs = null;
  clearInterval(state.orderedClock);
  state.orderedClock = 0;
  state.materialStack = [];
  state.clueQuery = "";
  clearTimeout(state.clueTimer);
  state.live = false;
  state.setupOpen = false;
  state.statusText = "";
  renderTranscript();
  renderChrome();
  await reload();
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

function openSettingsPanel() {
  state.settingsOpen = true;
  $("app-version").textContent = APP_VERSION;
  $("update-status").textContent = "";
  renderChrome();
}

function closeSettingsPanel() {
  state.settingsOpen = false;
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

for (const id of ["stt-base-url", "stt-key", "stt-model"]) {
  $(id).addEventListener("change", collectSettings);
}

$("speech-lang-en").addEventListener("click", () => chooseSpeechLanguage("en"));
$("speech-lang-ru").addEventListener("click", () => chooseSpeechLanguage("ru"));
$("speech-lang-both").addEventListener("click", () => chooseSpeechLanguage("both"));

$("open-setup").addEventListener("click", () => {
  state.settingsOpen = false;
  state.setupOpen = true;
  renderChrome();
});

$("close-setup").addEventListener("click", () => {
  state.setupOpen = false;
  $("ordered-sources").open = false;
  $("clues-sources").open = false;
  renderChrome();
});

$("dismiss-hint").addEventListener("click", () => {
  localStorage.setItem("lp.installHint", "1");
  $("install-hint").hidden = true;
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.listening) acquireWake();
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
  completeSlidesHtml: () => completeSlidesHtml(),
  orderedStepTitles: () => state.steps.map((step) => step.title),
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
  if (!state.aiHealth?.aiConfigured) return;
  saveSettings(localStorage, { prepAiMode: "xai" });
  renderAiStatus();
});
$("bot-webhook-url")?.addEventListener("change", () => {
  saveWebhookSettings({ url: $("bot-webhook-url").value });
  renderAiStatus();
});
$("bot-webhook-key")?.addEventListener("change", () => {
  saveWebhookSettings({ key: $("bot-webhook-key").value });
  renderAiStatus();
});
$("ai-passcode")?.addEventListener("change", () => savePasscode($("ai-passcode").value));
window.addEventListener("online", () => refreshAiStatus());
window.addEventListener("offline", () => {
  state.aiHealth = null;
  renderAiStatus();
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
  loadPrep();
  applySettingsToForm();
  $("app-version").textContent = APP_VERSION;
  if (!isStandalone() && localStorage.getItem("lp.installHint") !== "1") {
    $("install-hint").hidden = false;
  }
  renderChrome();
  renderPanes();
  state.db = await openDb();
  await ensureOrderedSet();
  if (loadSettings(localStorage).cluesMaterial === "own" || localStorage.getItem("lp.activeCluesSet")) {
    await ensureCluesSet();
  }
  await reload();
  await refreshAiStatus();
  window.__prompter.ready = true;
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

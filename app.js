import { cardId, kindLabel, mergeClueStack, mergeStack, suggestionDelayMs } from "./lib/cards.js";
import { createSet, deleteSet, listFiles, listSets, openDb, saveSession } from "./lib/db.js";
import { chunksForSet, ingestBytes, removeStoredFile } from "./lib/library.js";
import { buildIndex, clueResults, materialForTranscript } from "./lib/retrieve.js";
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
import { forgetSettings, loadSettings, saveSettings } from "./lib/settings.js";
import { createListener } from "./lib/speech.js";
import { buildProbeRequest, explainProviderError, prepareSuggestion, requestSuggestions } from "./lib/suggest.js";

const $ = (id) => document.getElementById(id);

const state = {
  db: null,
  setId: null,
  sets: [],
  files: [],
  chunks: [],
  finalText: "",
  interim: "",
  materialStack: [],
  suggestionStack: [],
  pins: new Set(readPins()),
  session: null,
  listening: false,
  hasShown: false,
  lastSig: "",
  timer: 0,
  inflight: null,
  errors: [],
  suggestionError: "",
  statusText: "",
  live: false,
  setupOpen: false,
  mode: "idle",
  promptMode: "clues",
  steps: [],
  stepIndex: 0,
  stepHold: null,
  orderedRemainingMs: null,
  orderedClock: 0,
  clueQuery: "",
  clueTimer: 0,
  saveTimer: 0,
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
    material: [],
    suggestions: [],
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

function rememberShown(material, suggestions) {
  ensureSession();
  for (const card of material) rememberCard(state.session.material, { ...card, id: card.id || cardId(card) });
  for (const card of suggestions) rememberCard(state.session.suggestions, { ...card, id: card.id || cardId(card) });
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
  app.classList.toggle("is-live", Boolean(state.live));
  app.classList.toggle("setup-open", Boolean(state.live && state.setupOpen));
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
  $("listen-mode").textContent = labels[state.mode] || "Not listening";
  const messages = [state.statusText, state.suggestionError].filter(Boolean);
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
  const pattern = new RegExp(`\\b(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "gi");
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
  article.className = `card ${card.kind}${card.faded ? " faded" : ""}${card.fresh ? " fresh" : ""}`;
  const head = document.createElement("div");
  head.className = "card-head";
  const kind = document.createElement("span");
  kind.className = "kind";
  kind.textContent = kindLabel(card.kind);
  const pin = document.createElement("button");
  pin.type = "button";
  pin.className = "pin";
  const pinned = state.pins.has(card.id);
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

function fillPane(pane, title, cards, emptyText) {
  pane.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = title;
  pane.append(heading);
  if (pane.id === "pane-suggestions" && state.suggestionError) {
    const note = document.createElement("p");
    note.className = "pane-note";
    note.textContent = state.suggestionError;
    pane.append(note);
  }
  if (!cards.length) {
    if (!(pane.id === "pane-suggestions" && state.suggestionError)) {
      const note = document.createElement("p");
      note.className = "pane-note";
      note.textContent = emptyText;
      pane.append(note);
    }
    return;
  }
  const stack = document.createElement("div");
  stack.className = "stack";
  for (const card of cards) stack.append(renderCard(card));
  pane.append(stack);
}

function currentIndicator() {
  const settings = loadSettings(localStorage);
  return orderedIndicator({
    advance: settings.orderedAdvance,
    remainingMs: state.orderedRemainingMs ?? settings.orderedSeconds * 1000,
    listening: state.listening,
    lastStep: state.steps.length > 0 && state.stepIndex >= state.steps.length - 1,
  });
}

function renderAdvanceSettings() {
  const settings = loadSettings(localStorage);
  const visibility = setupVisibility({
    promptMode: state.promptMode,
    orderedAdvance: settings.orderedAdvance,
  });
  $("ordered-settings").hidden = !visibility.orderedSettings;
  $("ordered-seconds-field").hidden = !visibility.orderedSeconds;
  $("advance-speak-note").hidden = !visibility.orderedSpeakNote;
  $("advance-speak").setAttribute("aria-checked", String(settings.orderedAdvance !== "timed"));
  $("advance-timed").setAttribute("aria-checked", String(settings.orderedAdvance === "timed"));
  $("ordered-seconds").value = String(settings.orderedSeconds);
  $("ordered-seconds-value").textContent = `${settings.orderedSeconds}s`;
  $("mode-ordered").setAttribute("aria-checked", String(state.promptMode === "ordered"));
  $("mode-clues").setAttribute("aria-checked", String(state.promptMode !== "ordered"));
  $("clues-settings").hidden = !visibility.cluesSettings;
  $("clues-auto").checked = settings.cluesAutoSearch !== false;
  $("clues-focus-said").setAttribute("aria-checked", String(settings.cluesFocus === "said"));
  $("clues-focus-context").setAttribute("aria-checked", String(settings.cluesFocus !== "said"));
}

function clueSignature(cards) {
  return (cards || []).map((card) => `${card.id || cardId(card)}:${(card.matches || []).join(",")}`).join("|");
}

function applyClueResults() {
  const settings = loadSettings(localStorage);
  const incoming = clueResults({
    index: buildIndex(state.chunks),
    transcript: transcriptNow(),
    query: state.clueQuery,
    autoSearch: settings.cluesAutoSearch !== false,
    focus: settings.cluesFocus,
    previous: state.materialStack,
    prep: readPrep(),
  });
  state.materialStack = mergeClueStack(state.materialStack, incoming, state.pins);
}

function scheduleClueSearch(delay = 280) {
  if (state.promptMode === "ordered") return;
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
  const input = bar.querySelector("input");
  const focused = document.activeElement === input;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  pane.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "From your material";
  const kicker = document.createElement("p");
  kicker.className = "pane-kicker";
  kicker.textContent = state.clueQuery.trim() ? "Search results" : "Matched to what you just said";
  pane.append(heading, bar, kicker);
  if (!state.materialStack.length) {
    const note = document.createElement("p");
    note.className = "pane-note";
    const settings = loadSettings(localStorage);
    note.textContent = state.clueQuery.trim()
      ? "No notes match that search."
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
  if (state.promptMode !== "ordered" || settings.orderedAdvance !== "timed" || !state.listening) return;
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
      state.lastSig = "";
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
  if (state.promptMode !== "ordered" || !state.steps.length) return false;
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
  state.lastSig = "";
  renderPanes();
  if (state.live) refresh();
}

function setPromptMode(mode) {
  const next = mode === "ordered" ? "ordered" : "clues";
  if (next === state.promptMode) return;
  state.promptMode = next;
  saveSettings(localStorage, { promptMode: next });
  state.lastSig = "";
  if (next === "ordered") {
    syncSteps();
    followTalk();
  } else {
    applyClueResults();
  }
  armOrderedClock();
  renderPanes();
  if (state.live) refresh();
}

function renderOrdered(pane) {
  pane.replaceChildren();
  const heading = document.createElement("h2");
  heading.textContent = "From your material";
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
  const material = $("pane-material");
  if (state.promptMode === "ordered") {
    renderOrdered(material);
  } else {
    renderClues(material);
  }
  fillPane(
    $("pane-suggestions"),
    "Grok suggestions",
    state.suggestionStack,
    "Grok's notes show up here after you start talking. They need an internet connection.",
  );
  renderAdvanceSettings();
  renderChrome();
}

function renderSources() {
  const select = $("set-select");
  select.replaceChildren();
  for (const set of state.sets) {
    const option = document.createElement("option");
    option.value = set.id;
    option.textContent = set.name;
    if (set.id === state.setId) option.selected = true;
    select.append(option);
  }
  const list = $("file-list");
  list.replaceChildren();
  for (const file of state.files) {
    const row = document.createElement("li");
    const info = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = file.name;
    info.append(name);
    const note = state.chunks.find((chunk) => chunk.fileId === file.id && chunk.locator === "unreadable");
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
  const set = state.sets.find((item) => item.id === state.setId);
  const count = state.files.length;
  $("sources-summary").textContent = count
    ? `${count} document${count === 1 ? "" : "s"} in ${set?.name || "this set"}`
    : "No documents yet";
}

async function reload() {
  state.files = await listFiles(state.db, state.setId);
  state.chunks = await chunksForSet(state.db, state.setId);
  syncSteps();
  if (state.promptMode !== "ordered") applyClueResults();
  renderSources();
  renderPanes();
}

function showPane(name) {
  const material = name !== "suggestions";
  $("pane-material").classList.toggle("active", material);
  $("pane-suggestions").classList.toggle("active", !material);
  $("tab-material").setAttribute("aria-selected", String(material));
  $("tab-suggestions").setAttribute("aria-selected", String(!material));
}

function splitLayout() {
  return window.matchMedia("(min-width: 768px) and (min-height: 700px)").matches;
}

function suggestionSignature(transcript) {
  if (state.promptMode === "ordered") return `ordered:${state.stepIndex}:${transcript}`;
  return transcript;
}

async function refresh() {
  const prep = readPrep();
  const transcript = transcriptNow();
  syncSteps();
  if (state.promptMode === "ordered") followTalk();
  const index = buildIndex(state.chunks);
  const material = materialForTranscript({
    index,
    transcript,
    prep,
    focus: loadSettings(localStorage).cluesFocus,
  });
  if (state.promptMode !== "ordered") applyClueResults();
  if (!transcript) {
    if (!navigator.onLine) {
      state.suggestionError = "You're offline. Your notes still work. Grok suggestions need the internet.";
    }
    renderPanes();
    return;
  }
  if (!navigator.onLine) {
    state.suggestionError = "You're offline. Your notes still work. Grok suggestions need the internet.";
    rememberShown(state.promptMode === "ordered" ? [] : material, []);
    renderPanes();
    saveSessionSoon();
    return;
  }
  const settings = loadSettings(localStorage);
  if (!settings.apiKey) {
    state.suggestionError = "Add your Grok API key in Settings to get suggestions.";
    renderPanes();
    return;
  }
  const signature = suggestionSignature(transcript);
  if (signature === state.lastSig && state.suggestionStack.some((card) => !card.faded)) {
    renderPanes();
    return;
  }
  const controller = new AbortController();
  state.inflight?.abort();
  state.inflight = controller;
  try {
    const prepared = prepareSuggestion({
      baseUrl: settings.baseUrl,
      apiKey: settings.apiKey,
      model: settings.model,
      index,
      transcript,
      prep,
      mode: state.promptMode,
      steps: state.steps,
      stepIndex: state.stepIndex,
    });
    const suggestions = await requestSuggestions(prepared.request, fetch, controller.signal);
    if (controller.signal.aborted) return;
    state.lastSig = signature;
    state.hasShown = true;
    state.suggestionError = "";
    state.suggestionStack = mergeStack(state.suggestionStack, suggestions, state.pins);
    rememberShown(prepared.material, state.suggestionStack.filter((card) => !card.faded));
  } catch (error) {
    if (error?.name === "AbortError") return;
    state.suggestionError = explainProviderError(error);
  }
  renderPanes();
  saveSessionSoon();
}

function armTimer() {
  clearTimeout(state.timer);
  if (!state.listening) return;
  const settings = loadSettings(localStorage);
  const delay = suggestionDelayMs(settings.frequencySec, state.hasShown);
  state.timer = setTimeout(async () => {
    await refresh();
    armTimer();
  }, delay);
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
    if (state.promptMode === "ordered" && followTalk()) {
      state.lastSig = "";
      renderPanes();
      refresh();
    } else {
      scheduleClueSearch(0);
    }
  },
  onInterim(text) {
    state.interim = text || "";
    renderTranscript();
    scheduleClueSearch(280);
  },
  onMode(mode) {
    state.mode = mode;
    state.listening = listener.listening;
    renderChrome();
  },
  onStatus(code) {
    if (code === "no-transcription-address") {
      setStatus("Live captions aren't available in this window. Add a transcription address in Settings, then tap Start again. Or open Live Prompter in the Safari tab.");
    } else if (code === "tap-to-record") {
      setStatus("Live captions aren't available in this window. Tap Start listening again to record short clips.");
    } else if (code === "not-allowed" || code === "service-not-allowed") {
      setStatus("Speech recognition was blocked. Check that Dictation or Siri is on, or add a transcription address.");
    }
  },
});

function applySettingsToForm() {
  const settings = loadSettings(localStorage);
  $("api-key").value = settings.apiKey;
  $("base-url").value = settings.baseUrl;
  $("model").value = settings.model;
  $("stt-base-url").value = settings.sttBaseUrl;
  $("stt-key").value = settings.sttApiKey;
  $("stt-model").value = settings.sttModel;
  $("frequency").value = String(settings.frequencySec);
  $("frequency-value").textContent = `${settings.frequencySec}s`;
}

function collectSettings() {
  return saveSettings(localStorage, {
    apiKey: $("api-key").value,
    baseUrl: $("base-url").value,
    model: $("model").value,
    sttBaseUrl: $("stt-base-url").value,
    sttApiKey: $("stt-key").value,
    sttModel: $("stt-model").value,
    frequencySec: Number($("frequency").value),
  });
}

function isStandalone() {
  if (navigator.standalone === true) return true;
  return window.matchMedia("(display-mode: standalone)").matches;
}

async function exportNotes() {
  ensureSession();
  state.session.prep = readPrep();
  state.session.updatedAt = Date.now();
  if (!state.session.segments.length && state.finalText) {
    state.session.segments.push({ text: state.finalText, at: Date.now() });
  }
  const markdown = sessionToMarkdown(state.session);
  const filename = sessionFilename(new Date());
  const file = new File([markdown], filename, { type: "text/markdown" });
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "Live Prompter notes" });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
  }
  try {
    if (navigator.share) {
      await navigator.share({ text: markdown, title: "Live Prompter notes" });
      return;
    }
  } catch (error) {
    if (error?.name === "AbortError") return;
  }
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
  setStatus("Notes downloaded.");
}

$("listen").addEventListener("click", () => {
  if (state.listening) {
    listener.stop();
    state.listening = false;
    state.mode = "idle";
    clearTimeout(state.timer);
    armOrderedClock();
    wakeLock?.release?.().catch(() => {});
    wakeLock = null;
    renderChrome();
    refresh();
    return;
  }
  ensureSession();
  state.live = true;
  state.setupOpen = false;
  $("sources").open = false;
  setStatus("");
  const mode = listener.start();
  state.mode = mode;
  state.listening = listener.listening;
  renderChrome();
  if (state.listening) {
    acquireWake();
    armTimer();
    armOrderedClock();
  }
});

$("update-now").addEventListener("click", () => {
  state.lastSig = "";
  refresh();
});

$("frequency").addEventListener("input", () => {
  const value = Number($("frequency").value);
  $("frequency-value").textContent = `${value}s`;
  saveSettings(localStorage, { frequencySec: value });
  if (state.listening) armTimer();
});

$("goal").addEventListener("input", persistPrep);
$("audience").addEventListener("input", persistPrep);
$("export").addEventListener("click", () => exportNotes());

$("tab-material").addEventListener("click", () => showPane("material"));
$("tab-suggestions").addEventListener("click", () => showPane("suggestions"));

let touchX = 0;
let touchY = 0;
$("panes").addEventListener("touchstart", (event) => {
  touchX = event.changedTouches[0].clientX;
  touchY = event.changedTouches[0].clientY;
}, { passive: true });
$("panes").addEventListener("touchend", (event) => {
  if (splitLayout()) return;
  const dx = event.changedTouches[0].clientX - touchX;
  const dy = event.changedTouches[0].clientY - touchY;
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy)) return;
  showPane(dx < 0 ? "suggestions" : "material");
}, { passive: true });

let fileQueue = Promise.resolve();

$("documents").addEventListener("change", () => {
  const files = [...$("documents").files];
  $("documents").value = "";
  if (!files.length) return;
  fileQueue = fileQueue.then(async () => {
    for (const file of files) {
      try {
        setStatus(`Reading ${file.name}…`);
        const stored = await ingestBytes(state.db, state.setId, file.name, new Uint8Array(await file.arrayBuffer()));
        const note = stored.chunks.find((chunk) => chunk.locator === "unreadable");
        setStatus(note ? note.text : `Added ${file.name}.`);
      } catch (error) {
        state.errors.push(`${file.name}: ${error.message}`);
        setStatus(`Couldn't read ${file.name}. ${error.message}`);
      }
    }
    await reload();
  });
});

$("add-paste").addEventListener("click", async () => {
  const text = $("paste").value.trim();
  if (!text) return;
  const count = state.files.filter((file) => file.name.startsWith("Pasted notes")).length;
  const name = count ? `Pasted notes ${count + 1}.txt` : "Pasted notes.txt";
  await ingestBytes(state.db, state.setId, name, new TextEncoder().encode(text));
  $("paste").value = "";
  setStatus(`Added ${name}.`);
  await reload();
});

$("add-set").addEventListener("click", async () => {
  const name = $("set-name").value.trim();
  if (!name) return;
  const created = await createSet(state.db, name);
  state.sets = await listSets(state.db);
  state.setId = created.id;
  localStorage.setItem("lp.activeSet", created.id);
  $("set-name").value = "";
  state.materialStack = [];
  state.suggestionStack = [];
  await reload();
});

$("set-select").addEventListener("change", async () => {
  state.setId = $("set-select").value;
  localStorage.setItem("lp.activeSet", state.setId);
  state.materialStack = [];
  state.suggestionStack = [];
  state.lastSig = "";
  await reload();
});

$("delete-set").addEventListener("click", async () => {
  await deleteSet(state.db, state.setId);
  state.sets = await listSets(state.db);
  if (!state.sets.length) state.sets = [await createSet(state.db, "This talk")];
  state.setId = state.sets[0].id;
  localStorage.setItem("lp.activeSet", state.setId);
  state.materialStack = [];
  state.suggestionStack = [];
  await reload();
});

$("new-session").addEventListener("click", async () => {
  if (state.listening) {
    listener.stop();
    state.listening = false;
    state.mode = "idle";
    clearTimeout(state.timer);
  }
  state.finalText = "";
  state.interim = "";
  state.session = null;
  state.hasShown = false;
  state.lastSig = "";
  state.stepIndex = 0;
  state.stepHold = null;
  state.orderedRemainingMs = null;
  clearInterval(state.orderedClock);
  state.orderedClock = 0;
  state.materialStack = [];
  state.clueQuery = "";
  clearTimeout(state.clueTimer);
  state.suggestionStack = [];
  state.suggestionError = "";
  state.live = false;
  state.setupOpen = false;
  state.statusText = "";
  renderTranscript();
  renderChrome();
  await reload();
});

$("open-settings").addEventListener("click", () => {
  applySettingsToForm();
  $("settings").hidden = false;
  $("stage").hidden = true;
});

$("close-settings").addEventListener("click", () => {
  collectSettings();
  $("settings").hidden = true;
  $("stage").hidden = false;
});

for (const id of ["api-key", "base-url", "model", "stt-base-url", "stt-key", "stt-model"]) {
  $(id).addEventListener("change", collectSettings);
}

$("test-connection").addEventListener("click", async () => {
  const settings = collectSettings();
  if (!settings.apiKey) {
    $("settings-status").textContent = "Paste the API key first.";
    return;
  }
  $("settings-status").textContent = "Asking Grok…";
  try {
    const probe = buildProbeRequest(settings);
    const response = await fetch(probe.url, {
      method: "POST",
      headers: probe.headers,
      body: JSON.stringify(probe.body),
    });
    if (!response.ok) {
      const error = new Error("probe");
      error.status = response.status;
      error.detail = (await response.text()).slice(0, 160);
      $("settings-status").textContent = explainProviderError(error);
      return;
    }
    $("settings-status").textContent = "Grok answered. You're set.";
  } catch (error) {
    $("settings-status").textContent = explainProviderError(error);
  }
});

$("forget-settings").addEventListener("click", () => {
  forgetSettings(localStorage);
  applySettingsToForm();
  $("settings-status").textContent = "The key is gone from this device.";
});

$("open-setup").addEventListener("click", () => {
  state.setupOpen = true;
  renderChrome();
});

$("close-setup").addEventListener("click", () => {
  state.setupOpen = false;
  $("sources").open = false;
  renderChrome();
});

$("dismiss-hint").addEventListener("click", () => {
  localStorage.setItem("lp.installHint", "1");
  $("install-hint").hidden = true;
});

window.addEventListener("offline", () => {
  state.suggestionError = "You're offline. Your notes still work. Grok suggestions need the internet.";
  renderPanes();
});

window.addEventListener("online", () => {
  if (state.suggestionError.startsWith("You're offline")) state.suggestionError = "";
  renderPanes();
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
  showPane,
  collapseSources() {
    $("sources").open = false;
  },
  snapshot() {
    return {
      material: $("pane-material").innerText,
      suggestions: $("pane-suggestions").innerText,
      files: state.files.map((file) => file.name),
      errors: state.errors.slice(),
      mode: state.mode,
      promptMode: state.promptMode,
      step: state.steps.length ? `Step ${state.stepIndex + 1} of ${state.steps.length}` : "",
      live: document.querySelector(".app").classList.contains("is-live"),
      alert: $("live-alert").textContent,
      listenLabel: $("listen").textContent,
    };
  },
};

for (const [id, mode] of [
  ["mode-ordered", "ordered"],
  ["mode-clues", "clues"],
]) {
  $(id).addEventListener("click", () => setPromptMode(mode));
}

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

$("ordered-seconds").addEventListener("input", () => {
  const settings = saveSettings(localStorage, { orderedSeconds: Number($("ordered-seconds").value) });
  state.orderedRemainingMs = settings.orderedSeconds * 1000;
  $("ordered-seconds-value").textContent = `${settings.orderedSeconds}s`;
  const node = document.getElementById("step-indicator");
  if (node) node.textContent = currentIndicator();
});

async function init() {
  loadPrep();
  state.promptMode = loadSettings(localStorage).promptMode;
  applySettingsToForm();
  if (!isStandalone() && localStorage.getItem("lp.installHint") !== "1") {
    $("install-hint").hidden = false;
  }
  renderChrome();
  renderPanes();
  state.db = await openDb();
  state.sets = await listSets(state.db);
  if (!state.sets.length) state.sets = [await createSet(state.db, "This talk")];
  const saved = localStorage.getItem("lp.activeSet");
  state.setId = state.sets.some((set) => set.id === saved) ? saved : state.sets[0].id;
  localStorage.setItem("lp.activeSet", state.setId);
  await reload();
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

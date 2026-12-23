import assert from "node:assert/strict";
import test from "node:test";
import { CLUE_TUNING_DEFAULTS, clueRefreshDelay, clueTuning, loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import { buildIndex, materialForTranscript, search } from "../lib/retrieve.js";

const defaults = clueTuning(CLUE_TUNING_DEFAULTS);

test("Clues tuning defaults match the previous search behavior", () => {
  const storage = memoryStorage();
  const settings = loadSettings(storage);
  assert.equal(settings.cluesListenWords, 18);
  assert.equal(settings.cluesMinWords, 2);
  assert.equal(settings.cluesCount, 4);
  assert.equal(settings.cluesRelatedForms, true);
  assert.equal(settings.cluesExactPhrases, true);
  assert.equal(settings.cluesStrictness, "balanced");
  assert.equal(settings.cluesUpdateSpeed, "fast");
  assert.equal(settings.cluesOlderWeight, 0.12);
  assert.deepEqual(settings.setupCollapsed, {
    session: false,
    ordered: false,
    clues: false,
    speech: false,
    ai: false,
    actions: false,
  });
  assert.equal(clueRefreshDelay("fast"), 80);
  assert.equal(clueRefreshDelay("fast", { final: true }), 0);
  assert.equal(clueRefreshDelay("normal"), 280);
  assert.equal(clueRefreshDelay("normal", { final: true }), 0);

  const index = buildIndex([
    { fileName: "loading-notes.txt", locator: "paragraph 1", text: "Last July the Riverside tie reached 112 MVA.", isOutline: false },
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
  ]);
  const transcript = "Last July the Riverside tie reached 112 MVA.";
  const plain = materialForTranscript({ index, transcript, prep: {}, focus: "context" });
  const tuned = materialForTranscript({ index, transcript, prep: {}, focus: "context", tuning: defaults });
  assert.deepEqual(tuned, plain);
});

test("each Clues tuning control changes matching as intended", () => {
  const relatedIndex = buildIndex([
    { fileName: "grid.txt", locator: "text", text: "The feeder connection needs a crew.", isOutline: false },
  ]);
  assert.equal(search(relatedIndex, "connect", 1).length, 1);
  assert.equal(search(relatedIndex, "connect", 1, { relatedForms: false }).length, 0);

  const phraseIndex = buildIndex([
    { fileName: "phrase.txt", locator: "text", text: "The Riverside tie reached the summer limit.", isOutline: false },
    { fileName: "split.txt", locator: "text", text: "The tie at the Riverside station reached the summer limit.", isOutline: false },
  ]);
  const withPhrase = search(phraseIndex, "Riverside tie", 2, { exactPhrases: true });
  const withoutPhrase = search(phraseIndex, "Riverside tie", 2, { exactPhrases: false });
  assert.equal(withPhrase[0].chunk.fileName, "phrase.txt");
  assert.ok(withPhrase[0].score > withoutPhrase.find((hit) => hit.chunk.fileName === "phrase.txt").score);

  const strictIndex = buildIndex([
    { fileName: "one.txt", locator: "text", text: "Riverside only.", isOutline: false },
    { fileName: "both.txt", locator: "text", text: "The Riverside tie is loaded.", isOutline: false },
  ]);
  const balanced = search(strictIndex, "Riverside tie reached", 4, { strictness: "balanced" });
  const strict = search(strictIndex, "Riverside tie reached", 4, { strictness: "strict" });
  assert.equal(balanced.some((hit) => hit.chunk.fileName === "one.txt"), true);
  assert.equal(strict.some((hit) => hit.chunk.fileName === "one.txt"), false);
  assert.equal(strict.some((hit) => hit.chunk.fileName === "both.txt"), true);

  const looseIndex = buildIndex([
    { fileName: "yard.txt", locator: "text", text: "The substation yard is closed.", isOutline: false },
  ]);
  assert.equal(search(looseIndex, "sub", 1, { strictness: "balanced" }).length, 0);
  assert.equal(search(looseIndex, "sub", 1, { strictness: "loose" }).length, 1);

  const windowIndex = buildIndex([
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
    { fileName: "loading-notes.txt", locator: "text", text: "The Riverside tie reached 112 MVA.", isOutline: false },
  ]);
  const earlier = "The downtown fence paint code is purple and the crew already left the yard.";
  const later = "Now the Riverside tie reached 112 MVA and the neighborhood load is the point.";
  const shortWindow = materialForTranscript({
    index: windowIndex,
    transcript: `${earlier} ${later}`,
    prep: {},
    focus: "said",
    tuning: { ...defaults, listenWords: 8 },
  });
  const longWindow = materialForTranscript({
    index: windowIndex,
    transcript: `${earlier} ${later}`,
    prep: {},
    focus: "said",
    tuning: { ...defaults, listenWords: 40 },
  });
  assert.equal(shortWindow.some((card) => card.fileName === "paint.txt"), false);
  assert.equal(longWindow.some((card) => card.fileName === "paint.txt"), true);

  const minIndex = buildIndex([
    { fileName: "loading-notes.txt", locator: "text", text: "The Riverside tie reached 112 MVA.", isOutline: false },
  ]);
  const waiting = materialForTranscript({ index: minIndex, transcript: "Riverside", prep: {}, tuning: defaults });
  const early = materialForTranscript({
    index: minIndex,
    transcript: "Riverside",
    prep: {},
    tuning: { ...defaults, minWords: 1 },
  });
  assert.equal(waiting.length, 0);
  assert.equal(early[0].fileName, "loading-notes.txt");

  const many = buildIndex(Array.from({ length: 6 }, (_, index) => ({
    fileName: `note-${index}.txt`,
    locator: "text",
    text: `The Riverside tie note ${index} reached the summer limit.`,
    isOutline: false,
  })));
  const four = materialForTranscript({
    index: many,
    transcript: "Riverside tie reached the summer limit",
    prep: {},
    tuning: defaults,
  });
  const one = materialForTranscript({
    index: many,
    transcript: "Riverside tie reached the summer limit",
    prep: {},
    tuning: { ...defaults, clueCount: 1 },
  });
  assert.equal(four.length, 4);
  assert.equal(one.length, 1);

  const olderIndex = buildIndex([
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
    { fileName: "loading-notes.txt", locator: "text", text: "The Riverside tie reached 112 MVA.", isOutline: false },
  ]);
  const spoken = `${earlier} ${"We will come back to the loading later. ".repeat(8)} Now the Riverside tie reached 112 MVA.`;
  const weighted = materialForTranscript({
    index: olderIndex,
    transcript: spoken,
    prep: {},
    focus: "context",
    tuning: { ...defaults, olderWeight: 0.22 },
  });
  const ignored = materialForTranscript({
    index: olderIndex,
    transcript: spoken,
    prep: {},
    focus: "context",
    tuning: { ...defaults, olderWeight: 0 },
  });
  assert.equal(weighted.some((card) => card.fileName === "paint.txt"), true);
  assert.equal(ignored.some((card) => card.fileName === "paint.txt"), false);

  assert.equal(clueRefreshDelay("fast"), 80);
  assert.equal(clueRefreshDelay("slow"), 900);
  assert.equal(clueRefreshDelay("slow", { final: true }), 400);
});

test("collapsed Setup sections persist in lp.settings", () => {
  const storage = memoryStorage();
  saveSettings(storage, { setupCollapsed: { session: true, clues: true } });
  const saved = loadSettings(storage);
  assert.equal(saved.setupCollapsed.session, true);
  assert.equal(saved.setupCollapsed.clues, true);
  assert.equal(saved.setupCollapsed.ordered, false);
  saveSettings(storage, { cluesFocus: "said" });
  assert.equal(loadSettings(storage).setupCollapsed.session, true);
  assert.equal(loadSettings(storage).cluesFocus, "said");
});

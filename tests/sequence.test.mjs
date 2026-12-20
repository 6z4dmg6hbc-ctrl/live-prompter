import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";
import {
  advanceOrdered,
  applyManualStep,
  buildSequence,
  manualStep,
  orderedIndicator,
  setupVisibility,
  stepSpokenThrough,
  tickOrderedTimer,
} from "../lib/sequence.js";

const files = [
  { id: "figures", addedAt: 1 },
  { id: "outline", addedAt: 2 },
  { id: "notes", addedAt: 3 },
  { id: "pasted", addedAt: 4 },
];

test("the ordered sequence puts pasted notes and the outline first, in document order", () => {
  const steps = buildSequence(
    [
      { id: "fig", fileId: "figures", fileName: "figures.csv", locator: "row 2", text: "Nameplate is 130 MVA.", order: 1 },
      { id: "bad", fileId: "figures", fileName: "figures.csv", locator: "unreadable", text: "Could not read this file.", order: 0 },
      { id: "title", fileId: "outline", fileName: "talk-outline.md", locator: "Riverside summer briefing", text: "Riverside summer briefing.", order: -1 },
      { id: "out-2", fileId: "outline", fileName: "talk-outline.md", locator: "Spare transformer", text: "The spare transformer lead time is 16 months.", order: 1 },
      { id: "out-0", fileId: "outline", fileName: "talk-outline.md", locator: "Why summer peak matters", text: "The Riverside tie carries the neighborhood.", order: 0 },
      { id: "load", fileId: "notes", fileName: "loading-notes.txt", locator: "paragraph 1", text: "Keep loading at or below 80 percent of nameplate.", order: 0 },
      { id: "paste", fileId: "pasted", fileName: "Pasted notes.txt", locator: "text", text: "Open with the summer peak.", order: 0 },
    ],
    files,
  );
  assert.deepEqual(
    steps.map((step) => step.id),
    ["paste", "out-0", "out-2", "load", "fig"],
  );
  assert.equal(steps[1].title, "Why summer peak matters");
  assert.equal(steps[0].title, "Open with the summer peak.");
});

test("automatic advancement stays sequential, and Prev or Next holds until new speech", () => {
  const steps = [
    { text: "The spare transformer lead time is 16 months." },
    { text: "Mention the NERC reliability standard for the planned work." },
    { text: "The paint code for the downtown fence is purple." },
  ];
  const coveringLater = "The spare transformer lead time is 16 months and the paint code for the downtown fence is purple.";
  const jumped = advanceOrdered({ steps, index: 0, transcript: coveringLater });
  assert.equal(jumped.index, 1);
  assert.equal(jumped.hold, null);

  const held = manualStep({ steps, index: 0, delta: 1, transcript: coveringLater });
  assert.equal(held.index, 1);
  const stayed = advanceOrdered({
    steps,
    index: held.index,
    transcript: coveringLater,
    heldTranscript: held.hold,
  });
  assert.equal(stayed.index, 1);

  const spoken = `${coveringLater} Mention the NERC reliability standard for the planned work and the paint code is purple.`;
  const once = advanceOrdered({
    steps,
    index: stayed.index,
    transcript: spoken,
    heldTranscript: stayed.hold,
  });
  assert.equal(once.index, 2);
  const again = advanceOrdered({
    steps,
    index: once.index,
    transcript: spoken,
    heldTranscript: once.hold,
  });
  assert.equal(again.index, 2);

  const back = manualStep({ steps, index: 2, delta: -1, transcript: spoken });
  assert.equal(back.index, 1);
  const blocked = advanceOrdered({
    steps,
    index: back.index,
    transcript: spoken,
    heldTranscript: back.hold,
  });
  assert.equal(blocked.index, 1);
  assert.equal(manualStep({ steps, index: 0, delta: -1, transcript: "" }).index, 0);
});

test("clues retrieval ranks the live topic and keeps an unrelated note out", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
    },
    {
      fileName: "paint.txt",
      locator: "text",
      text: "The paint code for the downtown fence is PURPLE-SUBSTATION-PAINT-CODE.",
    },
  ]);
  const cards = materialForTranscript({
    index,
    transcript: "Last July the Riverside tie reached one hundred twelve MVA.",
    prep: { goal: "Outage window" },
  });
  assert.equal(cards[0].fileName, "loading-notes.txt");
  assert.match(cards[0].locator, /paragraph/);
  assert.equal(cards.some((card) => /PURPLE-SUBSTATION-PAINT-CODE/.test(card.text)), false);
});

test("headings stay with their bullets, and short lines in one section become one beat", () => {
  const steps = buildSequence([
    { id: "title", fileName: "outline.md", locator: "Riverside briefing", text: "Riverside briefing", order: 0 },
    { id: "safety", fileName: "outline.md", locator: "Safety", text: "Safety", order: 1 },
    { id: "b1", fileName: "outline.md", locator: "paragraph 1", text: "- Wear insulated gloves.", order: 2 },
    { id: "b2", fileName: "outline.md", locator: "paragraph 2", text: "- Call dispatch before you open the cabinet.", order: 3 },
    { id: "b3", fileName: "outline.md", locator: "paragraph 3", text: "- Keep the spare transformer timeline in the notes.", order: 4 },
    { id: "loading", fileName: "outline.md", locator: "Tie line loading", text: "Tie line loading\nState last July's peak in MVA.\nThen name the 80 percent limit.", order: 5 },
  ]);
  assert.equal(steps.some((step) => step.text.trim() === "Riverside briefing" || step.text.trim() === "Safety"), false);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].title, "Safety");
  assert.equal(steps[0].points.length, 3);
  assert.match(steps[0].points[0], /insulated gloves/);
  assert.match(steps[0].points[1], /dispatch/);
  assert.match(steps[0].points[2], /spare transformer/);
  assert.equal(steps[1].title, "Tie line loading");
  assert.equal(steps[1].points.length, 2);
  assert.match(steps[1].text, /80 percent/);
});

test("short prose paragraphs merge, and a long section splits on paragraph boundaries", () => {
  const notes = Array.from({ length: 6 }, (_, index) => ({
    id: `n${index}`,
    fileName: "book-notes.txt",
    locator: `paragraph ${index + 1}`,
    text: `Note ${index} remembers the Riverside feeder and the summer peak.`,
    order: index,
  }));
  const merged = buildSequence(notes);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].points.length >= 5, true);
  assert.match(merged[0].text, /Note 0/);
  assert.match(merged[0].text, /Note 5/);

  const paragraphs = Array.from({ length: 8 }, (_, index) => ({
    id: `p${index}`,
    fileName: "chapter.docx",
    locator: index === 0 ? "Loading study" : `paragraph ${index + 1}`,
    text: index === 0
      ? "Loading study"
      : Array.from({ length: 40 }, (_, word) => `p${index}w${word}`).join(" "),
    order: index,
  }));
  const split = buildSequence(paragraphs);
  assert.ok(split.length >= 3);
  assert.equal(split[0].title, "Loading study");
  assert.equal(split.some((step) => step.points.length === 0 && step.text.trim() === "Loading study"), false);
  for (const step of split) {
    const words = step.text.trim().split(/\s+/).length;
    assert.ok(words <= 210, `beat too long: ${words}`);
    assert.match(step.text, /p\d+w0/);
  }
  assert.match(split[0].text, /p1w0/);
  assert.doesNotMatch(split[0].text, /p4w0/);
  assert.match(split.at(-1).text, /p7w39/);
});

test("a single shared word does not advance, and talking through the point does", () => {
  const steps = [
    { text: "The spare transformer lead time is 16 months and the crew needs a written plan." },
    { text: "Mention the NERC reliability standard for the planned work before the outage." },
  ];
  assert.equal(stepSpokenThrough(steps[0], "transformer"), false);
  const early = advanceOrdered({ steps, index: 0, transcript: "The riverside transformer is ready." });
  assert.equal(early.index, 0);
  const covered = advanceOrdered({
    steps,
    index: 0,
    transcript: "The spare transformer lead time is 16 months and the crew needs a written plan.",
  });
  assert.equal(covered.index, 1);
});

test("timed advance ticks, pauses, and manual Prev or Next resets the countdown", () => {
  const durationMs = 45000;
  const ticking = tickOrderedTimer({
    index: 1,
    length: 4,
    remainingMs: 5000,
    elapsedMs: 1000,
    running: true,
    durationMs,
  });
  assert.equal(ticking.index, 1);
  assert.equal(ticking.remainingMs, 4000);
  assert.equal(ticking.advanced, false);

  const paused = tickOrderedTimer({
    index: 1,
    length: 4,
    remainingMs: 5000,
    elapsedMs: 5000,
    running: false,
    durationMs,
  });
  assert.equal(paused.index, 1);
  assert.equal(paused.remainingMs, 5000);
  assert.equal(paused.advanced, false);

  const advanced = tickOrderedTimer({
    index: 1,
    length: 4,
    remainingMs: 800,
    elapsedMs: 1000,
    running: true,
    durationMs,
  });
  assert.equal(advanced.index, 2);
  assert.equal(advanced.remainingMs, durationMs);
  assert.equal(advanced.advanced, true);

  const ended = tickOrderedTimer({
    index: 3,
    length: 4,
    remainingMs: 200,
    elapsedMs: 1000,
    running: true,
    durationMs,
  });
  assert.equal(ended.index, 3);
  assert.equal(ended.advanced, false);

  const manual = applyManualStep({
    steps: [{}, {}, {}, {}],
    index: 2,
    delta: -1,
    transcript: "already said",
    durationMs,
  });
  assert.equal(manual.index, 1);
  assert.equal(manual.remainingMs, durationMs);
  assert.equal(orderedIndicator({ advance: "speak", remainingMs: 1000, listening: true }), "Advances when you talk through this");
  assert.equal(orderedIndicator({ advance: "speak", remainingMs: 1000, listening: false, live: true }), "Listening is off. Use Prev or Next.");
  assert.match(orderedIndicator({ advance: "timed", remainingMs: 44000, listening: true }), /^Next in 0:44$/);
  assert.match(orderedIndicator({ advance: "timed", remainingMs: 44000, listening: false }), /^Paused · 0:44$/);
  assert.match(orderedIndicator({ advance: "timed", remainingMs: 44000, listening: false, live: true }), /^Next in 0:44$/);
});

test("setup keeps Ordered and Clues controls, and shows the timer only for timed advance", () => {
  const speak = setupVisibility({ orderedAdvance: "speak" });
  assert.equal(speak.modeSelector, false);
  assert.equal(speak.liveModeToggle, false);
  assert.equal(speak.orderedSettings, true);
  assert.equal(speak.cluesSettings, true);
  assert.equal(speak.orderedSeconds, false);
  assert.equal(speak.orderedSpeakNote, true);

  const timed = setupVisibility({ orderedAdvance: "timed" });
  assert.equal(timed.orderedSettings, true);
  assert.equal(timed.cluesSettings, true);
  assert.equal(timed.orderedSeconds, true);
  assert.equal(timed.orderedSpeakNote, false);
});

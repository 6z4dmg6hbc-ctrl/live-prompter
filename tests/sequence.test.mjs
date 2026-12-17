import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex, materialForTranscript } from "../lib/retrieve.js";
import { advanceOrdered, buildSequence, manualStep } from "../lib/sequence.js";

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

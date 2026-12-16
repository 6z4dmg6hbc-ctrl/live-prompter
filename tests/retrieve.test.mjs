import assert from "node:assert/strict";
import test from "node:test";
import { expandNumberWords } from "../lib/numbers.js";
import { buildIndex, materialForTranscript, search, tokens } from "../lib/retrieve.js";

test("spoken numbers become digits the notes can match", () => {
  assert.match(expandNumberWords("one hundred twelve MVA"), /\b112\b/);
  assert.match(expandNumberWords("ninety five percent"), /\b95\b/);
  assert.match(expandNumberWords("eighty percent"), /\b80\b/);
  assert.match(expandNumberWords("sixteen months"), /\b16\b/);
  assert.match(expandNumberWords("two thousand sixteen"), /\b2016\b/);
  assert.equal(expandNumberWords("one of the transformers"), "one of the transformers");
});

test("search ranks the Riverside loading note above an unrelated note", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: false,
    },
    {
      fileName: "harbor.txt",
      locator: "text",
      text: "The harbor feeder peaked at 40 MVA.",
      isOutline: false,
    },
    {
      fileName: "paint.txt",
      locator: "text",
      text: "The paint code for the downtown fence is PURPLE-SUBSTATION-PAINT-CODE.",
      isOutline: false,
    },
  ]);
  const hits = search(index, "the Riverside tie reached one hundred twelve MVA", 3);
  assert.equal(hits[0].chunk.fileName, "loading-notes.txt");
  assert.equal(hits.some((hit) => hit.chunk.fileName === "paint.txt"), false);
  assert.ok(tokens("one hundred twelve").includes("112"));
});

test("material cards cite the file and remind him of outline points he has not said", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: true,
    },
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 2",
      text: "Keep continuous transformer loading at or below 80 percent of nameplate.",
      isOutline: true,
    },
    {
      fileName: "talk-outline.md",
      locator: "NERC reminder",
      text: "Mention the NERC reliability standard for the planned work.",
      isOutline: true,
    },
    {
      fileName: "paint.txt",
      locator: "text",
      text: "The paint code for the downtown fence is PURPLE-SUBSTATION-PAINT-CODE.",
      isOutline: false,
    },
  ]);
  const cards = materialForTranscript({
    index,
    transcript:
      "Good morning. Last July the Riverside tie reached one hundred twelve MVA. I plan to run the transformer at ninety five percent of nameplate.",
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
  });
  const cited = cards.find((card) => card.fileName === "loading-notes.txt" && /112/.test(card.text));
  assert.ok(cited);
  assert.equal(cited.kind, "figure");
  assert.equal(cited.locator, "paragraph 1");
  assert.ok(cards.some((card) => card.kind === "reminder" && /NERC/.test(card.text)));
  assert.equal(cards.some((card) => /PURPLE-SUBSTATION-PAINT-CODE/.test(card.text)), false);
});

test("before he speaks, uncovered outline points are the material", () => {
  const index = buildIndex([
    {
      fileName: "talk-outline.md",
      locator: "Spare transformer",
      text: "The spare transformer lead time is 16 months.",
      isOutline: true,
    },
  ]);
  const cards = materialForTranscript({ index, transcript: "", prep: {} });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, "reminder");
  assert.equal(cards[0].fileName, "talk-outline.md");
});

import assert from "node:assert/strict";
import test from "node:test";
import { expandNumberWords } from "../lib/numbers.js";
import { buildIndex, clueResults, materialForTranscript, search, stem, tokens } from "../lib/retrieve.js";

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
  assert.ok(cards.some((card) => /NERC/.test(card.text)));
  assert.equal(cards.some((card) => /PURPLE-SUBSTATION-PAINT-CODE/.test(card.text)), false);
});

test("two or three spoken words are enough to pull the matching note", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: false,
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
    transcript: "Riverside tie",
    prep: {},
  });
  assert.equal(cards[0].fileName, "loading-notes.txt");
  assert.ok(cards[0].matches.some((word) => /riverside/i.test(word)));
  assert.equal(cards.some((card) => /PURPLE-SUBSTATION-PAINT-CODE/.test(card.text)), false);
});

test("a new spoken topic outranks an earlier one", () => {
  const index = buildIndex([
    {
      fileName: "paint.txt",
      locator: "text",
      text: "The paint code for the downtown fence is purple.",
      isOutline: false,
    },
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: false,
    },
  ]);
  const earlier = Array.from({ length: 8 }, () => "The downtown fence paint code is purple and the crew already left.").join(" ");
  const latest = "Now the Riverside tie reached 112 MVA last July. The neighborhood load on that tie is the point for this part of the briefing, and the summer peak is what we came to discuss.";
  const cards = materialForTranscript({
    index,
    transcript: `${earlier} ${latest}`,
    prep: {},
    focus: "context",
  });
  assert.equal(cards[0].fileName, "loading-notes.txt");
  const said = materialForTranscript({
    index,
    transcript: `${earlier} ${latest}`,
    prep: {},
    focus: "said",
  });
  assert.equal(said[0].fileName, "loading-notes.txt");
  assert.equal(said.some((card) => card.fileName === "paint.txt"), false);
});

test("related word forms match through stemming and prefixes", () => {
  assert.equal(stem("connection"), stem("connect"));
  assert.equal(stem("management"), stem("manage"));
  assert.equal(stem("delightful"), stem("delight"));
  const index = buildIndex([
    { fileName: "grid.txt", locator: "text", text: "The feeder connection needs a crew.", isOutline: false },
    { fileName: "ops.txt", locator: "text", text: "Outage management starts with the spare transformer.", isOutline: false },
    { fileName: "tone.txt", locator: "text", text: "Keep the briefing delightful and short.", isOutline: false },
  ]);
  assert.equal(search(index, "connect the feeder", 1)[0].chunk.fileName, "grid.txt");
  assert.equal(search(index, "manage the outage", 1)[0].chunk.fileName, "ops.txt");
  assert.equal(search(index, "delight the room", 1)[0].chunk.fileName, "tone.txt");
});

test("a typed search wins, and clearing it returns to live speech", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: false,
    },
    {
      fileName: "paint.txt",
      locator: "text",
      text: "The paint code for the downtown fence is PURPLE-SUBSTATION-PAINT-CODE.",
      isOutline: false,
    },
  ]);
  const spoken = "Last July the Riverside tie reached 112 MVA.";
  const typed = clueResults({ index, transcript: spoken, query: "paint code", autoSearch: true });
  assert.equal(typed[0].fileName, "paint.txt");
  const cleared = clueResults({ index, transcript: spoken, query: "", autoSearch: true });
  assert.equal(cleared[0].fileName, "loading-notes.txt");
});

test("with auto-search off, speech leaves the cards already on screen", () => {
  const index = buildIndex([
    {
      fileName: "loading-notes.txt",
      locator: "paragraph 1",
      text: "Last July the Riverside tie reached 112 MVA.",
      isOutline: false,
    },
  ]);
  const previous = [{ fileName: "paint.txt", text: "The paint code for the downtown fence is purple." }];
  const held = clueResults({
    index,
    transcript: "Last July the Riverside tie reached 112 MVA.",
    query: "",
    autoSearch: false,
    previous,
  });
  assert.equal(held, previous);
  const manual = clueResults({
    index,
    transcript: "The paint code is purple.",
    query: "Riverside tie",
    autoSearch: false,
    previous,
  });
  assert.equal(manual[0].fileName, "loading-notes.txt");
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

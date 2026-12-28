import assert from "node:assert/strict";
import test from "node:test";
import { expandNumberWords } from "../lib/numbers.js";
import { buildIndex, clueResults, createIndexCache, materialForTranscript, search, stem, tokens } from "../lib/retrieve.js";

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
  const latest = "The neighborhood load is the point for this part of the briefing. Now the Riverside tie reached 112 MVA last July.";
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

test("the latest spoken clause outranks earlier words in the same listen window", () => {
  const index = buildIndex([
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
    { fileName: "loading-notes.txt", locator: "text", text: "The Riverside tie reached 112 MVA last July.", isOutline: false },
  ]);
  const earlier = "The downtown fence paint code is purple and the crew already left the yard this morning.";
  const latest = "Now the Riverside tie reached 112 MVA.";
  const cards = materialForTranscript({
    index,
    transcript: `${earlier} ${latest}`,
    prep: {},
    focus: "said",
    tuning: { listenWords: 18, minWords: 2, clueCount: 4, relatedForms: true, olderWeight: 0.12 },
  });
  assert.equal(cards[0].fileName, "loading-notes.txt");
});

test("one-edit dictation slips still match longer names and terms", () => {
  const index = buildIndex([
    { fileName: "campus.txt", locator: "text", text: "Sproul Hall hosts the evening lecture.", isOutline: false },
    { fileName: "ideas.txt", locator: "text", text: "Christian ontology says all things were made to glorify God.", isOutline: false },
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
  ]);
  assert.equal(search(index, "Sprowl Hall lecture", 1)[0].chunk.fileName, "campus.txt");
  assert.equal(search(index, "Christian antology glorify", 1)[0].chunk.fileName, "ideas.txt");
  assert.equal(search(index, "harbor crane inspection", 3).some((hit) => hit.chunk.fileName === "campus.txt"), false);
  assert.equal(search(index, "Christian antology", 1, { strictness: "strict" }).length, 0);
});

test("uncovered talking points outrank already covered notes and bare citations", () => {
  const index = buildIndex([
    {
      fileName: "talk-outline.md",
      locator: "Spare transformer",
      text: "The spare transformer lead time is 16 months.",
      isOutline: true,
    },
    {
      fileName: "talk-outline.md",
      locator: "NERC reminder",
      text: "Mention the NERC reliability standard for the planned outage.",
      isOutline: true,
    },
    {
      fileName: "sources.txt",
      locator: "References",
      text: "Smith et al. 2019. doi:10.1000/nerc. https://example.com/nerc",
      isOutline: false,
    },
  ]);
  const cards = materialForTranscript({
    index,
    transcript: "The spare transformer lead time is 16 months. Now mention the NERC reliability standard for the planned outage.",
    prep: {},
    focus: "said",
  });
  assert.equal(cards[0].fileName, "talk-outline.md");
  assert.match(cards[0].text, /NERC/);
  assert.equal(cards.some((card) => /doi:10.1000\/nerc/.test(card.text) && card === cards[0]), false);
});

test("nearly tied live clues stay stable until a stronger match arrives", () => {
  const index = buildIndex([
    { fileName: "alpha.txt", locator: "text", text: "The Riverside tie reached the summer peak.", isOutline: false },
    { fileName: "beta.txt", locator: "text", text: "The Riverside tie reached the summer load.", isOutline: false },
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
  ]);
  const first = materialForTranscript({
    index,
    transcript: "The Riverside tie reached the summer",
    prep: {},
    focus: "said",
  });
  const held = clueResults({
    index,
    transcript: "The Riverside tie reached the summer",
    query: "",
    autoSearch: true,
    previous: first,
  });
  assert.equal(held[0].fileName, first[0].fileName);
  const pivoted = clueResults({
    index,
    transcript: "The downtown fence paint code is purple.",
    query: "",
    autoSearch: true,
    previous: held,
  });
  assert.equal(pivoted[0].fileName, "paint.txt");
});

test("a cached BM25 index is reused for later speech updates", () => {
  const chunks = [
    { fileName: "loading-notes.txt", locator: "paragraph 1", text: "Last July the Riverside tie reached 112 MVA.", isOutline: false },
    { fileName: "paint.txt", locator: "text", text: "The paint code for the downtown fence is purple.", isOutline: false },
  ];
  const cache = createIndexCache();
  const first = cache.get(chunks, { relatedForms: true });
  const second = cache.get(chunks, { relatedForms: true });
  assert.equal(first, second);
  assert.equal(cache.builds, 1);
  const started = performance.now();
  for (let i = 0; i < 40; i += 1) {
    materialForTranscript({
      index: cache.get(chunks, { relatedForms: true }),
      transcript: "Last July the Riverside tie reached 112 MVA.",
      prep: {},
    });
  }
  assert.ok(performance.now() - started < 400);
  cache.get(chunks, { relatedForms: false });
  assert.equal(cache.builds, 2);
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

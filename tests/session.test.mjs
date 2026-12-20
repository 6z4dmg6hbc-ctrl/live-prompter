import assert from "node:assert/strict";
import test from "node:test";
import { rememberCard, sessionFilename, sessionToMarkdown } from "../lib/session.js";

test("a session exports the transcript and both material panes as markdown", () => {
  const ordered = [];
  const clues = [];
  rememberCard(ordered, { id: "m1", kind: "figure", text: "Reached 112 MVA.", fileName: "loading-notes.txt", locator: "paragraph 1" });
  rememberCard(ordered, { id: "m1", kind: "figure", text: "Reached 112 MVA.", fileName: "loading-notes.txt", locator: "paragraph 1" });
  rememberCard(clues, { id: "c1", kind: "talking_point", text: "Ask for the outage window.", fileName: "clues-notes.txt", locator: "paragraph 1" });
  const markdown = sessionToMarkdown({
    updatedAt: Date.UTC(2026, 6, 4, 15, 0),
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
    segments: [{ text: "The Riverside tie reached one hundred twelve MVA." }],
    ordered,
    clues,
  });
  assert.match(markdown, /Decide the outage window/);
  assert.match(markdown, /Ops managers/);
  assert.match(markdown, /one hundred twelve MVA/);
  assert.match(markdown, /loading-notes\.txt · paragraph 1/);
  assert.match(markdown, /## Ordered/);
  assert.match(markdown, /## Clues/);
  assert.match(markdown, /Ask for the outage window/);
  assert.doesNotMatch(markdown, /Grok/);
  assert.equal(markdown.split("Reached 112 MVA.").length, 2);
  assert.match(sessionFilename(new Date(2026, 6, 4, 9, 5)), /live-prompter-2026-07-04-0905\.md/);
});

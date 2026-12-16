import assert from "node:assert/strict";
import test from "node:test";
import { rememberCard, sessionFilename, sessionToMarkdown } from "../lib/session.js";

test("a session exports the transcript and both panes as markdown", () => {
  const material = [];
  const suggestions = [];
  rememberCard(material, { id: "m1", kind: "figure", text: "Reached 112 MVA.", fileName: "loading-notes.txt", locator: "paragraph 1" });
  rememberCard(material, { id: "m1", kind: "figure", text: "Reached 112 MVA.", fileName: "loading-notes.txt", locator: "paragraph 1" });
  rememberCard(suggestions, { id: "s1", kind: "warning", text: "Your notes say 80 percent." });
  const markdown = sessionToMarkdown({
    updatedAt: Date.UTC(2026, 6, 4, 15, 0),
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
    segments: [{ text: "The Riverside tie reached one hundred twelve MVA." }],
    material,
    suggestions,
  });
  assert.match(markdown, /Decide the outage window/);
  assert.match(markdown, /Ops managers/);
  assert.match(markdown, /one hundred twelve MVA/);
  assert.match(markdown, /loading-notes\.txt · paragraph 1/);
  assert.match(markdown, /80 percent/);
  assert.equal(markdown.split("Reached 112 MVA.").length, 2);
  assert.match(sessionFilename(new Date(2026, 6, 4, 9, 5)), /live-prompter-2026-07-04-0905\.md/);
});

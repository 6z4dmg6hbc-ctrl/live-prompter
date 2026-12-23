import assert from "node:assert/strict";
import test from "node:test";
import { buildSequence } from "../lib/sequence.js";
import { slidesFilename, slidesToHtml } from "../lib/slides.js";

test("complete slides export includes every Ordered step, not only the ones shown", () => {
  const chunks = [
    { id: "c1", fileId: "f1", fileName: "talk-outline.md", locator: "Opening", text: "State last July's peak.", isOutline: true, order: 0 },
    { id: "c2", fileId: "f1", fileName: "talk-outline.md", locator: "Loading limit", text: "Name the 80 percent limit.", isOutline: true, order: 1 },
    { id: "c3", fileId: "f1", fileName: "talk-outline.md", locator: "Outage window", text: "Ask for the outage window.", isOutline: true, order: 2 },
  ];
  const files = [{ id: "f1", name: "talk-outline.md", addedAt: 1 }];
  const steps = buildSequence(chunks, files);
  assert.ok(steps.length >= 2);
  const html = slidesToHtml({
    title: "Riverside briefing",
    goal: "Decide the outage window",
    audience: "Ops managers",
    steps,
  });
  assert.match(html, /<!DOCTYPE html>/i);
  assert.match(html, /Decide the outage window/);
  assert.match(html, /Ops managers/);
  for (const step of steps) {
    assert.match(html, new RegExp(step.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.match(html, /Ask for the outage window/);
  assert.match(html, /ArrowRight|keydown/);
  assert.match(html, /@media print/);
  assert.match(html, /page-break|break-after/);
  assert.doesNotMatch(html, /<script[^>]+src=/);
  assert.doesNotMatch(html, /https?:\/\/cdn/);
  assert.match(slidesFilename(new Date(2026, 11, 22, 9, 5)), /live-prompter-slides-2026-12-22-0905\.html/);
});

test("an empty Ordered deck still exports a readable slide file", () => {
  const html = slidesToHtml({ title: "Live Prompter", steps: [] });
  assert.match(html, /No Ordered points/);
  assert.match(html, /<!DOCTYPE html>/i);
});

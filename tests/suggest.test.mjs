import assert from "node:assert/strict";
import test from "node:test";
import { buildIndex } from "../lib/retrieve.js";
import {
  buildChatRequest,
  buildProbeRequest,
  createSseParser,
  explainProviderError,
  parseSuggestions,
  prepareSuggestion,
  requestSuggestions,
} from "../lib/suggest.js";

const index = buildIndex([
  {
    fileName: "loading-notes.txt",
    locator: "paragraph 2",
    text: "Keep continuous transformer loading at or below 80 percent of nameplate.",
    isOutline: true,
  },
  {
    fileName: "talk-outline.md",
    locator: "Outage window",
    text: "The decision we need today is a two-week outage window in September.",
    isOutline: true,
  },
  {
    fileName: "paint.txt",
    locator: "text",
    text: "The paint code for the downtown fence is PURPLE-SUBSTATION-PAINT-CODE.",
    isOutline: false,
  },
]);

const transcript =
  "I plan to run the transformer at ninety five percent of nameplate through August. Should we approve the outage window?";

test("the Grok request streams, cites only retrieved notes, and keeps the unused file out", () => {
  const prepared = prepareSuggestion({
    baseUrl: "https://api.x.ai/v1/",
    apiKey: "test-key-not-real",
    model: "grok-4.7",
    index,
    transcript,
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
  });
  assert.equal(prepared.request.url, "https://api.x.ai/v1/chat/completions");
  assert.equal(prepared.request.headers.Authorization, "Bearer test-key-not-real");
  assert.equal(prepared.request.body.stream, true);
  assert.equal(prepared.request.body.model, "grok-4.7");
  const body = JSON.stringify(prepared.request.body);
  assert.match(body, /80 percent/);
  assert.match(body, /ninety five|95/);
  assert.match(body, /outage window/);
  assert.doesNotMatch(body, /PURPLE-SUBSTATION-PAINT-CODE/);
  assert.equal(prepared.material.some((card) => card.fileName === "loading-notes.txt"), true);
});

test("suggestion JSON is parsed from a fenced or messy reply", () => {
  const cards = parseSuggestions(
    'Sure.\n```json\n{"suggestions":[{"kind":"warning","text":"Your notes say 80 percent."},{"kind":"nope","text":"skip"},{"kind":"answer","text":""}]}\n```',
  );
  assert.deepEqual(cards, [{ kind: "warning", text: "Your notes say 80 percent." }]);
});

test("a split event stream becomes suggestion cards", async () => {
  const payload = JSON.stringify({
    suggestions: [
      { kind: "warning", text: "Your notes cap loading at 80 percent." },
      { kind: "next", text: "Mention the spare transformer." },
    ],
  });
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}\n\ndata: [DONE]\n\n`;
  const parser = createSseParser();
  parser.push(sse.slice(0, 18));
  parser.push(sse.slice(18));
  assert.equal(parseSuggestions(parser.content())[0].kind, "warning");

  const request = buildChatRequest({
    baseUrl: "https://api.x.ai/v1",
    apiKey: "test-key-not-real",
    model: "grok-4.7",
    transcript,
    prep: {},
    material: [],
    uncovered: [],
  });
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls += 1;
    const sent = JSON.parse(options.body);
    if (calls === 1) {
      assert.ok(sent.response_format);
      return new Response("bad format", { status: 400, headers: { "Content-Type": "text/plain" } });
    }
    assert.equal(sent.response_format, undefined);
    assert.equal(sent.temperature, undefined);
    assert.equal(sent.stream, true);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sse));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  const cards = await requestSuggestions(request, fetchImpl);
  assert.equal(calls, 2);
  assert.equal(cards[1].kind, "next");
});

test("ordered and clues prompts ask for different live help", () => {
  const steps = [
    { title: "Transformer limit", text: "Keep continuous loading at or below 80 percent of nameplate.", fileName: "talk-outline.md", locator: "Transformer limit" },
    { title: "Spare transformer", text: "The spare transformer lead time is 16 months.", fileName: "talk-outline.md", locator: "Spare transformer" },
    { title: "Paint", text: "The paint code is PURPLE-LATER-STEP.", fileName: "paint.txt", locator: "text" },
  ];
  const ordered = prepareSuggestion({
    baseUrl: "https://api.x.ai/v1",
    apiKey: "test-key-not-real",
    model: "grok-4.7",
    index,
    transcript,
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
    mode: "ordered",
    steps,
    stepIndex: 0,
  });
  const orderedBody = JSON.stringify(ordered.request.body);
  assert.match(orderedBody, /80 percent of nameplate/);
  assert.match(orderedBody, /16 months/);
  assert.match(orderedBody, /ninety five|95/);
  assert.match(orderedBody, /current step/);
  assert.match(orderedBody, /transition/);
  assert.doesNotMatch(orderedBody, /PURPLE-LATER-STEP/);
  assert.equal(ordered.mode, "ordered");

  const clues = prepareSuggestion({
    baseUrl: "https://api.x.ai/v1",
    apiKey: "test-key-not-real",
    model: "grok-4.7",
    index,
    transcript,
    prep: { goal: "Decide the outage window", audience: "Ops managers" },
    mode: "clues",
  });
  const cluesBody = JSON.stringify(clues.request.body);
  const cluesUser = JSON.parse(clues.request.body.messages[1].content);
  assert.equal(cluesUser.mode, "clues");
  assert.ok(cluesUser.clues.length > 0);
  assert.match(cluesBody, /follow-up/);
  assert.match(cluesBody, /80 percent/);
  assert.doesNotMatch(cluesBody, /PURPLE-SUBSTATION-PAINT-CODE/);
  assert.equal(clues.mode, "clues");
});

test("provider errors stay plain and a probe uses the saved connection", () => {
  const denied = new Error("no");
  denied.status = 401;
  assert.match(explainProviderError(denied), /API key/);
  const blocked = new TypeError("Failed to fetch");
  assert.match(explainProviderError(blocked), /proxy/);
  const probe = buildProbeRequest({ baseUrl: "https://api.x.ai/v1", apiKey: "test-key-not-real", model: "grok-4.7" });
  assert.equal(probe.url, "https://api.x.ai/v1/chat/completions");
  assert.equal(probe.body.stream, false);
});

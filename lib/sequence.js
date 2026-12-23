import { formsMatch, tokens } from "./retrieve.js";

const MIN_BEAT_WORDS = 50;
const MAX_BEAT_WORDS = 150;
const MAX_BEAT_CHARS = 900;

function fileRank(name) {
  const value = String(name || "");
  if (/pasted notes/i.test(value)) return 0;
  if (/outline|agenda/i.test(value)) return 1;
  if (/\bnotes\b/i.test(value)) return 2;
  return 3;
}

function wordCount(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function isHeadingLocator(locator) {
  return Boolean(locator) && !/^(text|paragraph \d+|p\. \d+|row \d+|sheet \d+|slide(?: \d+)?|table|comment)$/i.test(locator);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripHeading(text, heading) {
  const raw = String(text || "").trim();
  const title = String(heading || "").trim();
  if (!title) return raw;
  return raw.replace(new RegExp(`^${escapeRegExp(title)}[\\s.!:;—–-]*`, "i"), "").trim();
}

function linesOf(text) {
  return String(text || "")
    .split(/\n+/)
    .map((line) => line.replace(/^[-*•]\s+/, "").trim())
    .filter(Boolean);
}

function openingPhrase(line) {
  const sentence = String(line || "").split(/(?<=[.!?])\s+/)[0] || String(line || "");
  return sentence.length > 80 ? `${sentence.slice(0, 77)}…` : sentence;
}

function joinUnique(existing, addition) {
  const next = String(addition || "").trim();
  if (!next) return existing || "";
  const prior = String(existing || "").trim();
  if (!prior) return next;
  if (prior.includes(next)) return prior;
  const max = Math.min(prior.length, next.length, 180);
  for (let size = max; size >= 12; size -= 1) {
    if (prior.slice(-size).toLowerCase() === next.slice(0, size).toLowerCase()) {
      return `${prior}${next.slice(size)}`.trim();
    }
  }
  return `${prior}\n${next}`;
}

function splitSentences(text) {
  const parts = String(text || "").split(/(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
  return parts.length ? parts : [String(text || "").trim()].filter(Boolean);
}

/**
 * Which setup controls belong on screen. The live view never shows the
 * other mode's toggle or controls.
 */
export function setupVisibility({ orderedAdvance } = {}) {
  const timed = orderedAdvance === "timed";
  return {
    modeSelector: false,
    liveModeToggle: false,
    orderedSettings: true,
    cluesSettings: true,
    orderedSeconds: timed,
    orderedSpeakNote: !timed,
  };
}

export function stepSpokenThrough(step, transcript) {
  const words = [...new Set(tokens(step?.text || "").filter((word) => word.length > 3))];
  if (!words.length) return false;
  const said = new Set(tokens(transcript));
  const hits = words.filter((word) => said.has(word) || (/[а-я]/.test(word) && [...said].some((term) => formsMatch(word, term)))).length;
  if (words.length > 1 && hits < 2) return false;
  const need = words.length < 4 ? words.length : Math.ceil(words.length * 0.72);
  return hits >= need;
}

function packPieces(pieces, title, meta) {
  const steps = [];
  let bucket = [];
  const flush = () => {
    if (!bucket.length) return;
    const stepTitle = title || openingPhrase(bucket[0]);
    const points = bucket.filter((line) => line.trim() !== stepTitle.trim());
    const text = [stepTitle, ...points].filter(Boolean).join("\n");
    steps.push({
      index: 0,
      id: steps.length ? `${meta.id}:${steps.length}` : meta.id,
      text,
      fileName: meta.fileName || "",
      locator: meta.locator || stepTitle,
      title: stepTitle || "Point",
      points: points.length ? points : (title ? [] : []),
    });
    bucket = [];
  };
  const bucketWords = () => wordCount(bucket.join(" "));
  const bucketChars = () => bucket.join("\n").length;
  const pushPiece = (piece) => {
    if (!piece) return;
    const nextWords = bucketWords() + wordCount(piece);
    const nextChars = bucketChars() + piece.length + 1;
    const over = nextWords > MAX_BEAT_WORDS || nextChars > MAX_BEAT_CHARS;
    const stillShort = bucketWords() > 0 && bucketWords() < MIN_BEAT_WORDS && nextWords <= MAX_BEAT_WORDS + MIN_BEAT_WORDS && nextChars <= MAX_BEAT_CHARS + 200;
    if (bucket.length && over && !stillShort) flush();
    bucket.push(piece);
  };
  for (const piece of pieces) {
    if (wordCount(piece) > MAX_BEAT_WORDS || piece.length > MAX_BEAT_CHARS) {
      flush();
      for (const sentence of splitSentences(piece)) pushPiece(sentence);
      continue;
    }
    pushPiece(piece);
  }
  flush();
  return steps;
}

function packSection(section) {
  const lines = linesOf(section.body);
  if (!lines.length) return [];
  const titled = Boolean(section.title);
  return packPieces(lines, titled ? section.title : "", {
    id: section.id,
    fileName: section.fileName,
    locator: section.locator || section.title,
  });
}

function groupFile(items) {
  const sections = [];
  let section = null;
  const close = () => {
    if (!section) return;
    if (linesOf(section.body).length) sections.push(section);
    section = null;
  };
  for (const chunk of items) {
    const heading = isHeadingLocator(chunk.locator);
    if (heading) {
      const body = stripHeading(chunk.text, chunk.locator);
      if (section?.heading && section.locator === chunk.locator) {
        section.body = joinUnique(section.body, body);
        continue;
      }
      close();
      section = {
        heading: true,
        title: chunk.locator,
        body,
        id: chunk.id || `${chunk.fileName}|${chunk.locator}`,
        fileName: chunk.fileName || "",
        locator: chunk.locator,
      };
      continue;
    }
    const body = String(chunk.text || "").trim();
    if (!body) continue;
    if (!section || !section.heading) {
      if (!section) {
        section = {
          heading: false,
          title: "",
          body: "",
          id: chunk.id || `${chunk.fileName}|${chunk.locator}|${chunk.order}`,
          fileName: chunk.fileName || "",
          locator: chunk.locator || "text",
        };
      }
    }
    section.body = joinUnique(section.body, body);
  }
  close();
  return sections.flatMap(packSection);
}

/**
 * Walk the source set from start to end.
 * Headings stay with the lines that follow them. Short lines in the same
 * section merge into one speaking beat, and a long section splits on
 * paragraph or sentence boundaries.
 */
export function buildSequence(chunks, files = []) {
  const usable = (chunks || []).filter((chunk) => chunk && chunk.text && chunk.locator !== "unreadable");
  const added = new Map((files || []).map((file) => [file.id, file.addedAt || 0]));
  const groups = new Map();
  for (const chunk of usable) {
    const key = chunk.fileId || chunk.fileName || "notes";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(chunk);
  }
  const keys = [...groups.keys()].sort((a, b) => {
    const left = groups.get(a)[0];
    const right = groups.get(b)[0];
    const setRank = (Number(left.setOrder) || 0) - (Number(right.setOrder) || 0);
    if (setRank) return setRank;
    const rank = fileRank(left.fileName) - fileRank(right.fileName);
    if (rank) return rank;
    const time = (added.get(left.fileId) || 0) - (added.get(right.fileId) || 0);
    if (time) return time;
    return String(left.fileName || "").localeCompare(String(right.fileName || ""));
  });
  const steps = [];
  for (const key of keys) {
    const items = groups.get(key).slice().sort((a, b) => {
      const ao = Number.isFinite(Number(a.order)) ? Number(a.order) : 0;
      const bo = Number.isFinite(Number(b.order)) ? Number(b.order) : 0;
      return ao - bo;
    });
    for (const step of groupFile(items)) {
      steps.push({ ...step, index: steps.length });
    }
  }
  return steps;
}

export function clampIndex(index, length) {
  if (!length) return 0;
  const number = Number(index);
  const value = Number.isFinite(number) ? number : 0;
  return Math.min(length - 1, Math.max(0, value));
}

export function manualStep({ steps, index, delta, transcript }) {
  return {
    index: clampIndex((Number(index) || 0) + delta, steps?.length || 0),
    hold: String(transcript ?? ""),
  };
}

export function applyManualStep({ steps, index, delta, transcript, durationMs }) {
  return {
    ...manualStep({ steps, index, delta, transcript }),
    remainingMs: durationMs,
  };
}

/**
 * Speak-through advance. One shared word is not enough, and a later point
 * mentioned early cannot skip the step in front of it. After Prev or Next,
 * stay put until new speech covers the step he landed on.
 */
export function advanceOrdered({ steps, index, transcript, heldTranscript = null }) {
  const list = steps || [];
  const cursor = clampIndex(index, list.length);
  if (!list.length) return { index: 0, hold: null };
  const spoken = String(transcript || "");
  if (heldTranscript != null) {
    const fresh = spoken.slice(String(heldTranscript).length);
    if (!stepSpokenThrough(list[cursor], fresh)) return { index: cursor, hold: heldTranscript };
    if (cursor >= list.length - 1) return { index: cursor, hold: null };
    return { index: cursor + 1, hold: spoken };
  }
  let next = cursor;
  while (next < list.length - 1 && stepSpokenThrough(list[next], spoken)) next += 1;
  return { index: next, hold: null };
}

export function tickOrderedTimer({ index, length, remainingMs, elapsedMs, running, durationMs }) {
  const duration = Math.max(1000, Number(durationMs) || 45000);
  const cursor = clampIndex(index, length);
  const remaining = Number.isFinite(Number(remainingMs)) ? Number(remainingMs) : duration;
  if (!running || !length) return { index: cursor, remainingMs: remaining, advanced: false };
  const left = remaining - Number(elapsedMs || 0);
  if (left > 0) return { index: cursor, remainingMs: left, advanced: false };
  if (cursor >= length - 1) return { index: cursor, remainingMs: 0, advanced: false };
  return { index: cursor + 1, remainingMs: duration, advanced: true };
}

export function formatCountdown(remainingMs) {
  const total = Math.max(0, Math.ceil(Number(remainingMs || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function orderedIndicator({ advance, remainingMs, listening, lastStep, live = false }) {
  if (advance !== "timed") {
    if (live && !listening) return "Listening is off. Use Prev or Next.";
    return "Advances when you talk through this";
  }
  if (lastStep && remainingMs <= 0) return "Last step";
  const clock = formatCountdown(remainingMs);
  if (!listening && !live) return `Paused · ${clock}`;
  return `Next in ${clock}`;
}

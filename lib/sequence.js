import { isCovered } from "./retrieve.js";

function fileRank(name) {
  const value = String(name || "");
  if (/pasted notes/i.test(value)) return 0;
  if (/outline|agenda/i.test(value)) return 1;
  if (/\bnotes\b/i.test(value)) return 2;
  return 3;
}

function bareHeading(chunk) {
  const details = stepDetails(chunk);
  const bare = String(chunk.text || "").trim().replace(/[.!?]+$/, "");
  return details.points.length === 0 && details.title === chunk.locator && bare === details.title;
}

function stepTitle(chunk) {
  const locator = String(chunk.locator || "");
  if (locator && !/^(text|paragraph \d+|p\. \d+|row \d+|sheet \d+|slide(?: \d+)?|table|comment)$/i.test(locator)) {
    return locator;
  }
  const sentence = String(chunk.text || "").split(/(?<=[.!?])\s+/)[0] || "";
  return sentence.length > 80 ? `${sentence.slice(0, 77)}…` : sentence;
}

export function stepDetails(step) {
  const text = String(step?.text || "").trim();
  const title = stepTitle(step || {});
  let body = text;
  if (title && text.toLowerCase().startsWith(title.toLowerCase())) {
    body = text.slice(title.length).replace(/^[.\s]+/, "");
  }
  const points = body
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part && part !== title)
    .slice(0, 4);
  return { title: title || "Point", points, text };
}

/**
 * Walk the source set from start to end.
 * Pasted notes and outlines come first, then the other files in the order
 * they were added. Inside a file, chunks stay in document order.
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
    if (items.length > 1 && bareHeading(items[0])) items.shift();
    for (const chunk of items) {
      const details = stepDetails(chunk);
      steps.push({
        index: steps.length,
        id: chunk.id || `${chunk.fileName}|${chunk.locator}|${steps.length}`,
        text: chunk.text,
        fileName: chunk.fileName || "",
        locator: chunk.locator || "",
        title: details.title,
        points: details.points,
      });
    }
  }
  return steps;
}

export function manualStep({ steps, index, delta, transcript }) {
  return {
    index: clampIndex((Number(index) || 0) + delta, steps?.length || 0),
    hold: String(transcript ?? ""),
  };
}

export function clampIndex(index, length) {
  if (!length) return 0;
  const number = Number(index);
  const value = Number.isFinite(number) ? number : 0;
  return Math.min(length - 1, Math.max(0, value));
}

/**
 * Move forward one covered step at a time. A later point that happens to
 * match the transcript does not skip an unfinished step in between.
 * After Prev or Next, stay put until new speech covers the step he landed on,
 * then advance only one step.
 */
export function advanceOrdered({ steps, index, transcript, heldTranscript = null }) {
  const list = steps || [];
  const cursor = clampIndex(index, list.length);
  if (!list.length) return { index: 0, hold: null };
  const spoken = String(transcript || "");
  if (heldTranscript != null) {
    const fresh = spoken.slice(String(heldTranscript).length);
    if (!isCovered(list[cursor], fresh)) return { index: cursor, hold: heldTranscript };
    if (cursor >= list.length - 1) return { index: cursor, hold: null };
    return { index: cursor + 1, hold: spoken };
  }
  let next = cursor;
  while (next < list.length - 1 && isCovered(list[next], spoken)) next += 1;
  return { index: next, hold: null };
}

import { AI_BEATS_FILE, isAiBeatsChunk } from "./library.js";

export const PREP_CHUNK_CHARS = 12_000;

export function contentHash(text) {
  const source = String(text || "");
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function prepDocumentsFromChunks(chunks) {
  const ordered = [...(chunks || [])]
    .filter((chunk) => chunk?.text && chunk.locator !== "unreadable" && !isAiBeatsChunk(chunk))
    .sort((left, right) => {
      const setRank = (Number(left.setOrder) || 0) - (Number(right.setOrder) || 0);
      if (setRank) return setRank;
      const fileRank = (Number(left.fileOrder) || 0) - (Number(right.fileOrder) || 0);
      if (fileRank) return fileRank;
      return (Number(left.order) || 0) - (Number(right.order) || 0);
    });
  const groups = new Map();
  for (const chunk of ordered) {
    const key = chunk.fileId || chunk.fileName || "Notes";
    if (!groups.has(key)) {
      groups.set(key, {
        fileId: chunk.fileId || "",
        name: chunk.fileName || "Notes",
        fileOrder: Number(chunk.fileOrder) || 0,
        parts: [],
      });
    }
    groups.get(key).parts.push(chunk.text);
  }
  return [...groups.values()].map((group) => {
    const text = group.parts.join("\n\n");
    return {
      fileId: group.fileId,
      name: group.name,
      fileOrder: group.fileOrder,
      text,
      hash: contentHash(text),
    };
  });
}

export function beatSourceManifest(documents) {
  return (documents || []).map((doc, index) => ({
    fileId: doc.fileId || "",
    name: doc.name,
    hash: doc.hash || contentHash(doc.text),
    order: index,
  }));
}

export function beatsAreStale(manifest, documents, { hasBeats = false } = {}) {
  if (!hasBeats) return false;
  if (!Array.isArray(manifest) || !manifest.length) return true;
  const current = beatSourceManifest(documents);
  if (current.length !== manifest.length) return true;
  return current.some((doc, index) => {
    const saved = manifest[index] || {};
    return saved.name !== doc.name || saved.hash !== doc.hash || Number(saved.order) !== index;
  });
}

export function splitPrepDocuments(documents, limit = PREP_CHUNK_CHARS) {
  const batches = [];
  for (const doc of documents || []) {
    const text = String(doc.text || "");
    if (!text) continue;
    if (text.length <= limit) {
      batches.push([doc]);
      continue;
    }
    for (let start = 0; start < text.length; start += limit) {
      batches.push([{ ...doc, text: text.slice(start, start + limit) }]);
    }
  }
  return batches;
}

export function tagBeatMarkdown(markdown, sourceName) {
  const source = String(sourceName || "").trim();
  const text = String(markdown || "").trim();
  if (!source || !text) return text;
  return text.replace(/^## .+$/gm, (heading) => `${heading}\nSource: ${source}`);
}

export function mergePrepResults(results) {
  const markdown = [];
  const guidingQuestions = [];
  const beatTriggers = [];
  let beatOffset = 0;
  for (const result of results || []) {
    const tagged = tagBeatMarkdown(result.markdown, result.sourceName);
    if (tagged) markdown.push(tagged);
    const beatCount = (tagged.match(/^## /gm) || []).length;
    for (const group of result.guidingQuestions || []) {
      guidingQuestions.push({
        ...group,
        beatIndex: Number.isInteger(group.beatIndex) ? group.beatIndex + beatOffset : beatOffset,
      });
    }
    for (const group of result.beatTriggers || []) {
      beatTriggers.push({
        ...group,
        beatIndex: Number.isInteger(group.beatIndex) ? group.beatIndex + beatOffset : beatOffset,
      });
    }
    beatOffset += beatCount;
  }
  return {
    markdown: markdown.join("\n\n"),
    guidingQuestions,
    beatTriggers,
  };
}

export function sourceNameFromStep(step) {
  const match = String(step?.text || step?.body || "").match(/^Source:\s*(.+)$/m);
  return match ? match[1].trim() : "";
}

export { AI_BEATS_FILE };

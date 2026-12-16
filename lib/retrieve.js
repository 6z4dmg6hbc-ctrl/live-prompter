import { expandNumberWords } from "./numbers.js";

const STOP = new Set(
  "a an the and or to of for in on at by from with as is are was were be been being it this that these those you your we our they i he she them his her not but if so than then too very just about into over after before during can will would should could may might do does did done have has had my me our us".split(
    " ",
  ),
);

function stem(token) {
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function tokens(text) {
  const expanded = expandNumberWords(text);
  return expanded
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOP.has(token))
    .map(stem);
}

function indexedText(chunk) {
  const base = String(chunk.fileName || "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+/g, " ");
  return `${chunk.text || ""} ${base} ${chunk.locator || ""}`;
}

export function buildIndex(chunks) {
  const list = chunks || [];
  const tfs = list.map((chunk) => {
    const terms = tokens(indexedText(chunk));
    const tf = new Map();
    for (const term of terms) tf.set(term, (tf.get(term) || 0) + 1);
    return { tf, len: terms.length, terms };
  });
  const df = new Map();
  for (const doc of tfs) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) || 0) + 1);
  }
  const n = list.length;
  const avg = n ? tfs.reduce((sum, doc) => sum + doc.len, 0) / n : 0;
  return { chunks: list, df, tfs, n, avg, k1: 1.2, b: 0.75 };
}

export function search(index, query, limit = 5) {
  if (!index || !index.n) return [];
  const queryTokens = tokens(query);
  if (!queryTokens.length) return [];
  const unique = [...new Set(queryTokens)];
  const scored = index.chunks.map((chunk, docIndex) => {
    const doc = index.tfs[docIndex];
    let score = 0;
    for (const term of unique) {
      const freq = doc.tf.get(term) || 0;
      if (!freq) continue;
      const docsWithTerm = index.df.get(term) || 0;
      const idf = Math.log(1 + (index.n - docsWithTerm + 0.5) / (docsWithTerm + 0.5));
      const denom = freq + index.k1 * (1 - index.b + index.b * (doc.len / (index.avg || 1)));
      score += (idf * (freq * (index.k1 + 1))) / denom;
    }
    if (unique.length > 1 && doc.terms.join(" ").includes(unique.join(" "))) score += 0.75;
    return { chunk, score };
  });
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function classify(text) {
  const value = String(text || "");
  if (/[“”"]/.test(value)) return "quote";
  if (/\b\d+(?:\.\d+)?\s*(?:%|percent|mva|kv|mw|months?)\b/i.test(value)) return "figure";
  return "talking_point";
}

export function isCovered(chunk, transcript) {
  const words = [...new Set(tokens(chunk.text).filter((word) => word.length > 3))];
  if (!words.length) return false;
  const said = new Set(tokens(transcript));
  const hits = words.filter((word) => said.has(word)).length;
  const need = words.length < 3 ? words.length : Math.ceil(words.length * 0.45);
  return hits >= need;
}

export function uncoveredOutline(chunks, transcript) {
  return (chunks || []).filter((chunk) => chunk.isOutline && !isCovered(chunk, transcript));
}

export function materialForTranscript({ index, transcript, prep, limit = 4 }) {
  const transcriptText = String(transcript || "").trim();
  const reminders = uncoveredOutline(index?.chunks || [], transcriptText)
    .slice(0, 3)
    .map((chunk) => ({
      kind: "reminder",
      text: chunk.text,
      fileName: chunk.fileName,
      locator: chunk.locator,
    }));
  const wordCount = transcriptText ? transcriptText.split(/\s+/).length : 0;
  if (wordCount < 8) return reminders;
  const hits = search(index, `${transcriptText}\n${prep?.goal || ""}`, limit).map(({ chunk }) => ({
    kind: classify(chunk.text),
    text: chunk.text,
    fileName: chunk.fileName,
    locator: chunk.locator,
  }));
  const seen = new Set(hits.map((hit) => hit.text));
  return [...hits, ...reminders.filter((item) => !seen.has(item.text)).slice(0, 2)];
}

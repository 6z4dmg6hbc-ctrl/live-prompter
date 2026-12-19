import { expandNumberWords } from "./numbers.js";

const STOP = new Set(
  "a an the and or to of for in on at by from with as is are was were be been being it this that these those you your we our they i he she them his her not but if so than then too very just about into over after before during can will would should could may might do does did done have has had my me our us".split(
    " ",
  ),
);

const SUFFIXES = [
  "ational",
  "tional",
  "ization",
  "iveness",
  "fulness",
  "ousness",
  "ments",
  "ment",
  "ness",
  "able",
  "ible",
  "ful",
  "less",
  "ingly",
  "edly",
  "ing",
  "ied",
  "ies",
  "ed",
  "ly",
  "ion",
  "es",
  "s",
];

export function stem(token) {
  let word = String(token || "").toLowerCase();
  if (word.length <= 3 || /^\d+$/.test(word)) return word;
  if (word.length > 4 && word.endsWith("ies")) word = `${word.slice(0, -3)}y`;
  else if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) {
    word = word.slice(0, -1);
  }
  for (const suffix of SUFFIXES) {
    if (suffix === "s" || suffix === "ies") continue;
    if (word.length - suffix.length >= 3 && word.endsWith(suffix)) {
      word = word.slice(0, -suffix.length);
      break;
    }
  }
  if (word.length > 4 && /([b-df-hj-np-tv-z])\1$/.test(word)) word = word.slice(0, -1);
  return word;
}

export function tokens(text) {
  const expanded = expandNumberWords(text);
  return expanded
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1 && !STOP.has(token))
    .map(stem);
}

export function meaningfulCount(text) {
  return tokens(text).length;
}

export function recentSpeech(transcript, limit = 30) {
  const words = String(transcript || "").trim().split(/\s+/).filter(Boolean);
  return words.slice(-Math.max(1, limit)).join(" ");
}

function olderSpeech(transcript, limit = 30) {
  const words = String(transcript || "").trim().split(/\s+/).filter(Boolean);
  if (words.length <= limit) return "";
  return words.slice(0, words.length - limit).join(" ");
}

function related(left, right) {
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length < 4 || right.length < 4) return false;
  return left.startsWith(right) || right.startsWith(left);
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

function termHit(doc, queryTerm) {
  const exact = doc.tf.get(queryTerm) || 0;
  if (exact) return { freq: exact, weight: 1, dfTerm: queryTerm };
  if (queryTerm.length < 4) return { freq: 0, weight: 0, dfTerm: queryTerm };
  let freq = 0;
  let dfTerm = queryTerm;
  for (const [term, count] of doc.tf) {
    if (!related(queryTerm, term)) continue;
    freq += count;
    dfTerm = term;
  }
  return { freq, weight: freq ? 0.84 : 0, dfTerm };
}

function bigrams(terms) {
  const pairs = [];
  for (let index = 0; index < terms.length - 1; index += 1) pairs.push(`${terms[index]} ${terms[index + 1]}`);
  return pairs;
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
      const hit = termHit(doc, term);
      if (!hit.freq) continue;
      const docsWithTerm = index.df.get(hit.dfTerm) || 1;
      const idf = Math.log(1 + (index.n - docsWithTerm + 0.5) / (docsWithTerm + 0.5));
      const denom = hit.freq + index.k1 * (1 - index.b + index.b * (doc.len / (index.avg || 1)));
      score += hit.weight * ((idf * (hit.freq * (index.k1 + 1))) / denom);
    }
    const phrase = ` ${doc.terms.join(" ")} `;
    for (const pair of bigrams(queryTokens)) {
      if (phrase.includes(` ${pair} `)) score += 0.55;
    }
    if (unique.length > 1 && phrase.includes(` ${unique.join(" ")} `)) score += 0.8;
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

export function matchedTerms(text, query) {
  const queryTokens = tokens(query);
  if (!queryTokens.length) return [];
  const found = [];
  const seen = new Set();
  const pattern = /[A-Za-z0-9]+(?:\.[0-9]+)?/g;
  const source = String(text || "");
  let match = pattern.exec(source);
  while (match) {
    const surface = match[0];
    const forms = tokens(surface);
    const hit = forms.some((form) => queryTokens.some((term) => related(term, form)));
    const key = surface.toLowerCase();
    if (hit && !seen.has(key)) {
      seen.add(key);
      found.push(surface);
    }
    match = pattern.exec(source);
  }
  return found;
}

function cardFromChunk(chunk, query) {
  return {
    kind: classify(chunk.text),
    text: chunk.text,
    fileName: chunk.fileName,
    locator: chunk.locator,
    matches: matchedTerms(chunk.text, query),
  };
}

export function isCovered(chunk, transcript) {
  const words = [...new Set(tokens(chunk.text).filter((word) => word.length > 3))];
  if (!words.length) return false;
  const said = new Set(tokens(transcript));
  const hits = words.filter((word) => said.has(word) || [...said].some((term) => related(word, term))).length;
  const need = words.length < 3 ? words.length : Math.ceil(words.length * 0.45);
  return hits >= need;
}

export function uncoveredOutline(chunks, transcript) {
  return (chunks || []).filter((chunk) => chunk.isOutline && !isCovered(chunk, transcript));
}

function scoreMap(index, query) {
  const scores = new Map();
  if (!query || !index?.n) return scores;
  for (const hit of search(index, query, index.n)) scores.set(hit.chunk, hit.score);
  return scores;
}

function remindersFor(index, transcript) {
  return uncoveredOutline(index?.chunks || [], transcript)
    .slice(0, 3)
    .map((chunk) => ({
      kind: "reminder",
      text: chunk.text,
      fileName: chunk.fileName,
      locator: chunk.locator,
      matches: matchedTerms(chunk.text, transcript),
    }));
}

export function materialForQuery({ index, query, limit = 6 }) {
  const typed = String(query || "").trim();
  if (!typed) return [];
  return search(index, typed, limit).map(({ chunk }) => cardFromChunk(chunk, typed));
}

/**
 * Live clues follow the words he is saying now.
 * Two meaningful words are enough to search. The latest stretch of speech
 * outweighs older transcript, so a new topic rises above an earlier one.
 */
export function materialForTranscript({ index, transcript, prep, limit = 4, focus = "context" }) {
  const transcriptText = String(transcript || "").trim();
  const reminders = remindersFor(index, transcriptText);
  if (meaningfulCount(transcriptText) < 2) return reminders;
  const recent = recentSpeech(transcriptText, 30);
  const older = focus === "said" ? "" : olderSpeech(transcriptText, 30);
  const recentScores = scoreMap(index, recent);
  const olderScores = scoreMap(index, older);
  const goalScores = scoreMap(index, prep?.goal || "");
  const ranked = (index?.chunks || [])
    .map((chunk) => {
      const score = (recentScores.get(chunk) || 0) * 3.4
        + (olderScores.get(chunk) || 0) * 0.22
        + (goalScores.get(chunk) || 0) * 0.12;
      return { chunk, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const highlight = focus === "said" ? recent : `${older} ${recent}`.trim();
  const hits = ranked.map(({ chunk }) => cardFromChunk(chunk, highlight || transcriptText));
  const seen = new Set(hits.map((hit) => hit.text));
  return [...hits, ...reminders.filter((item) => !seen.has(item.text)).slice(0, 2)];
}

/**
 * Manual search wins while the box has text. Clearing it returns to speech,
 * unless Auto-search is off, in which case the cards already on screen stay.
 */
export function clueResults({
  index,
  transcript,
  query,
  autoSearch = true,
  focus = "context",
  previous = [],
  prep,
  limit = 4,
}) {
  const typed = String(query || "").trim();
  if (typed) return materialForQuery({ index, query: typed, limit: Math.max(limit, 6) });
  if (!autoSearch) return previous || [];
  return materialForTranscript({ index, transcript, prep, limit, focus });
}

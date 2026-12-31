import { expandNumberWords } from "./numbers.js";

const STOP = new Set(
  "a an the and or to of for in on at by from with as is are was were be been being it this that these those you your we our they i he she them his her not but if so than then too very just about into over after before during can will would should could may might do does did done have has had my me our us".split(
    " ",
  ),
);

const RU_STOP = new Set(
  "и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между".split(
    " ",
  ),
);

const CYRILLIC = /[а-я]/;

const RU_SUFFIXES = [
  "ившись",
  "ывшись",
  "вшись",
  "ениями",
  "ениях",
  "ениям",
  "ением",
  "ению",
  "ения",
  "ение",
  "ений",
  "овать",
  "евать",
  "ивать",
  "ывать",
  "ться",
  "тся",
  "ами",
  "ями",
  "ого",
  "его",
  "ому",
  "ему",
  "ыми",
  "ими",
  "ить",
  "ать",
  "ять",
  "еть",
  "уть",
  "ыть",
  "ешь",
  "ишь",
  "ала",
  "яла",
  "ила",
  "ела",
  "али",
  "яли",
  "или",
  "ели",
  "ает",
  "яет",
  "ует",
  "ают",
  "яют",
  "ый",
  "ий",
  "ой",
  "ая",
  "яя",
  "ое",
  "ее",
  "ые",
  "ие",
  "ов",
  "ев",
  "ей",
  "ам",
  "ям",
  "ом",
  "ем",
  "ах",
  "ях",
  "ую",
  "юю",
  "ал",
  "ял",
  "ил",
  "ел",
  "ол",
  "ла",
  "ло",
  "ли",
  "ет",
  "ит",
  "ут",
  "ют",
  "ат",
  "ят",
  "ть",
  "а",
  "я",
  "о",
  "е",
  "у",
  "ю",
  "ы",
  "и",
  "ь",
].sort((left, right) => right.length - left.length);

function foldYo(text) {
  return String(text || "").replace(/ё/g, "е").replace(/Ё/g, "Е");
}

function stemRussian(token) {
  const word = foldYo(token).toLowerCase();
  if (word.length <= 3) return word;
  for (const suffix of RU_SUFFIXES) {
    if (word.length - suffix.length >= 4 && word.endsWith(suffix)) return word.slice(0, -suffix.length);
  }
  return word;
}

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
  let word = foldYo(token).toLowerCase();
  if (CYRILLIC.test(word)) return stemRussian(word);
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

export function tokens(text, { relatedForms = true } = {}) {
  const expanded = expandNumberWords(text);
  return foldYo(expanded)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 1 && !STOP.has(token) && !RU_STOP.has(token))
    .map((token) => (relatedForms ? stem(token) : token));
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

function withinOneEdit(left, right) {
  if (left === right) return true;
  const a = left.length;
  const b = right.length;
  if (Math.abs(a - b) > 1) return false;
  if (a === b) {
    const diffs = [];
    for (let index = 0; index < a; index += 1) {
      if (left[index] !== right[index]) diffs.push(index);
    }
    if (diffs.length === 1) return true;
    return diffs.length === 2
      && diffs[1] === diffs[0] + 1
      && left[diffs[0]] === right[diffs[1]]
      && left[diffs[1]] === right[diffs[0]];
  }
  const longer = a > b ? left : right;
  const shorter = a > b ? right : left;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < longer.length && j < shorter.length) {
    if (longer[i] === shorter[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (skipped) return false;
    skipped = true;
    i += 1;
  }
  return true;
}

function asrSlip(left, right, { relatedForms = true, strictness = "balanced" } = {}) {
  if (!relatedForms || strictness === "strict") return false;
  if (!left || !right || left.length < 6 || right.length < 6) return false;
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left[0] !== right[0] && (left.length < 6 || right.length < 6)) return false;
  return withinOneEdit(left, right);
}

function related(left, right, { relatedForms = true, strictness = "balanced" } = {}) {
  if (!left || !right) return false;
  if (left === right) return true;
  if (!relatedForms) return false;
  const min = strictness === "loose" ? 3 : 4;
  if (left.length < min || right.length < min) return false;
  if (left.startsWith(right) || right.startsWith(left)) return true;
  if (asrSlip(left, right, { relatedForms, strictness })) return true;
  if (!CYRILLIC.test(left) || !CYRILLIC.test(right)) return false;
  let shared = 0;
  const limit = Math.min(left.length, right.length);
  while (shared < limit && left[shared] === right[shared]) shared += 1;
  const shorter = Math.min(left.length, right.length);
  return shared >= Math.max(min, shorter - 2);
}

export function formsMatch(left, right, options = {}) {
  return related(left, right, options);
}

function tuningOf(options = {}) {
  return {
    relatedForms: options.relatedForms !== false,
    exactPhrases: options.exactPhrases !== false,
    strictness: options.strictness === "loose" || options.strictness === "strict" ? options.strictness : "balanced",
    listenWords: Number.isFinite(Number(options.listenWords)) ? Number(options.listenWords) : 18,
    minWords: Number.isFinite(Number(options.minWords)) ? Number(options.minWords) : 2,
    clueCount: Number.isFinite(Number(options.clueCount)) ? Number(options.clueCount) : 4,
    olderWeight: Number.isFinite(Number(options.olderWeight)) ? Number(options.olderWeight) : 0.12,
    useTriggers: options.useTriggers === true,
  };
}

function indexedText(chunk) {
  const base = String(chunk.fileName || "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+/g, " ");
  return `${chunk.text || ""} ${base} ${chunk.locator || ""}`;
}

const TRIGGER_TERM_WEIGHT = 0.55;

export function buildIndex(chunks, options = {}) {
  const tuning = tuningOf(options);
  const list = chunks || [];
  const tfs = list.map((chunk) => {
    const terms = tokens(indexedText(chunk), tuning);
    const tf = new Map();
    for (const term of terms) tf.set(term, (tf.get(term) || 0) + 1);
    if (tuning.useTriggers && Array.isArray(chunk.triggers) && chunk.triggers.length) {
      const triggerTerms = tokens(chunk.triggers.join(" "), tuning);
      for (const term of triggerTerms) tf.set(term, (tf.get(term) || 0) + TRIGGER_TERM_WEIGHT);
      return { tf, len: terms.length + triggerTerms.length * TRIGGER_TERM_WEIGHT, terms: [...terms, ...triggerTerms] };
    }
    return { tf, len: terms.length, terms };
  });
  const df = new Map();
  for (const doc of tfs) {
    for (const term of doc.tf.keys()) df.set(term, (df.get(term) || 0) + 1);
  }
  const n = list.length;
  const avg = n ? tfs.reduce((sum, doc) => sum + doc.len, 0) / n : 0;
  return { chunks: list, df, tfs, n, avg, k1: 1.2, b: 0.75, relatedForms: tuning.relatedForms, useTriggers: tuning.useTriggers };
}

export function createIndexCache() {
  let chunksRef = null;
  let relatedForms = null;
  let useTriggers = null;
  let index = null;
  let builds = 0;
  return {
    get(chunks, options = {}) {
      const related = options.relatedForms !== false;
      const triggers = options.useTriggers === true;
      if (index && chunksRef === chunks && relatedForms === related && useTriggers === triggers) return index;
      chunksRef = chunks;
      relatedForms = related;
      useTriggers = triggers;
      index = buildIndex(chunks, options);
      builds += 1;
      return index;
    },
    get builds() {
      return builds;
    },
  };
}

function termHit(doc, queryTerm, tuning) {
  const exact = doc.tf.get(queryTerm) || 0;
  if (exact) return { freq: exact, weight: 1, dfTerm: queryTerm };
  if (!tuning.relatedForms) return { freq: 0, weight: 0, dfTerm: queryTerm };
  const min = tuning.strictness === "loose" ? 3 : 4;
  if (queryTerm.length < min) return { freq: 0, weight: 0, dfTerm: queryTerm };
  let freq = 0;
  let slipFreq = 0;
  let dfTerm = queryTerm;
  let slipTerm = queryTerm;
  for (const [term, count] of doc.tf) {
    if (related(queryTerm, term, tuning) && !asrSlip(queryTerm, term, tuning)) {
      freq += count;
      dfTerm = term;
      continue;
    }
    if (asrSlip(queryTerm, term, tuning)) {
      slipFreq += count;
      slipTerm = term;
    }
  }
  if (freq) return { freq, weight: 0.84, dfTerm };
  if (slipFreq) return { freq: slipFreq, weight: 0.72, dfTerm: slipTerm };
  return { freq: 0, weight: 0, dfTerm: queryTerm };
}

function headingLeadText(chunk) {
  const first = String(chunk.text || "").split(/\n/)[0] || "";
  return `${chunk.locator || ""} ${first}`;
}

function citationLike(chunk) {
  const locator = String(chunk.locator || "");
  const text = String(chunk.text || "");
  if (/bibliograph|references|works cited|citation/i.test(locator)) return true;
  if (/\b(et al\.|doi:|isbn)\b/i.test(text) && text.length < 320) return true;
  return /^\s*(\[\d+\]|https?:\/\/)/.test(text) && text.length < 280;
}

function leadHit(chunk, queryTokens, tuning) {
  const lead = new Set(tokens(headingLeadText(chunk), tuning));
  return queryTokens.some((term) => [...lead].some((item) => item === term || related(term, item, tuning)));
}

function bigrams(terms) {
  const pairs = [];
  for (let index = 0; index < terms.length - 1; index += 1) pairs.push(`${terms[index]} ${terms[index + 1]}`);
  return pairs;
}

export function search(index, query, limit = 5, options = {}) {
  if (!index || !index.n) return [];
  const tuning = tuningOf(options);
  const source =
    index.relatedForms === tuning.relatedForms && index.useTriggers === tuning.useTriggers
      ? index
      : buildIndex(index.chunks, tuning);
  const queryTokens = tokens(query, tuning);
  if (!queryTokens.length) return [];
  const unique = [...new Set(queryTokens)];
  const scored = source.chunks.map((chunk, docIndex) => {
    const doc = source.tfs[docIndex];
    let score = 0;
    let matched = 0;
    for (const term of unique) {
      const hit = termHit(doc, term, tuning);
      if (!hit.freq) continue;
      matched += 1;
      const docsWithTerm = source.df.get(hit.dfTerm) || 1;
      const idf = Math.log(1 + (source.n - docsWithTerm + 0.5) / (docsWithTerm + 0.5));
      const denom = hit.freq + source.k1 * (1 - source.b + source.b * (doc.len / (source.avg || 1)));
      score += hit.weight * ((idf * (hit.freq * (source.k1 + 1))) / denom);
    }
    if (tuning.strictness === "strict") {
      const need = unique.length <= 1 ? 1 : Math.max(2, Math.ceil(unique.length * 0.5));
      if (matched < need) return { chunk, score: 0 };
    }
    if (tuning.exactPhrases) {
      const phrase = ` ${doc.terms.join(" ")} `;
      for (const pair of bigrams(queryTokens)) {
        if (phrase.includes(` ${pair} `)) score += 0.55;
      }
      if (unique.length > 1 && phrase.includes(` ${unique.join(" ")} `)) score += 0.8;
    }
    if (score > 0 && leadHit(chunk, unique, tuning)) score *= 1.2;
    if (score > 0 && citationLike(chunk) && !leadHit(chunk, unique, tuning)) score *= 0.55;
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

export function matchedTerms(text, query, options = {}) {
  const tuning = tuningOf(options);
  const queryTokens = tokens(query, tuning);
  if (!queryTokens.length) return [];
  const found = [];
  const seen = new Set();
  const pattern = /[\p{L}\p{N}]+(?:\.[0-9]+)?/gu;
  const source = String(text || "");
  let match = pattern.exec(source);
  while (match) {
    const surface = match[0];
    const forms = tokens(surface, tuning);
    const hit = forms.some((form) => queryTokens.some((term) => related(term, form, tuning)));
    const key = surface.toLowerCase();
    if (hit && !seen.has(key)) {
      seen.add(key);
      found.push(surface);
    }
    match = pattern.exec(source);
  }
  return found;
}

function cardFromChunk(chunk, query, options = {}) {
  return {
    kind: classify(chunk.text),
    text: chunk.text,
    fileName: chunk.fileName,
    locator: chunk.locator,
    matches: matchedTerms(chunk.text, query, options),
  };
}

export function isCovered(chunk, transcript, options = {}) {
  const tuning = tuningOf(options);
  const words = [...new Set(tokens(chunk.text, tuning).filter((word) => word.length > 3))];
  if (!words.length) return false;
  const said = new Set(tokens(transcript, tuning));
  const hits = words.filter((word) => said.has(word) || [...said].some((term) => related(word, term, tuning))).length;
  const need = words.length < 3 ? words.length : Math.ceil(words.length * 0.45);
  return hits >= need;
}

export function uncoveredOutline(chunks, transcript, options = {}) {
  return (chunks || []).filter((chunk) => chunk.isOutline && !isCovered(chunk, transcript, options));
}

function scoreMap(index, query, options = {}) {
  const scores = new Map();
  if (!query || !index?.n) return scores;
  for (const hit of search(index, query, index.n, options)) scores.set(hit.chunk, hit.score);
  return scores;
}

function remindersFor(index, transcript, options = {}) {
  return uncoveredOutline(index?.chunks || [], transcript, options)
    .slice(0, 3)
    .map((chunk) => ({
      kind: "reminder",
      text: chunk.text,
      fileName: chunk.fileName,
      locator: chunk.locator,
      matches: matchedTerms(chunk.text, transcript, options),
    }));
}

export function materialForQuery({ index, query, limit = 6, tuning }) {
  const typed = String(query || "").trim();
  if (!typed) return [];
  const options = tuningOf(tuning);
  return search(index, typed, limit, options).map(({ chunk }) => cardFromChunk(chunk, typed, options));
}

/**
 * Live clues follow the words he is saying now.
 * Two meaningful words are enough to search. The latest stretch of speech
 * outweighs older transcript, so a new topic rises above an earlier one.
 */
function previousCardKey(card) {
  return `${card?.fileName || ""}|${card?.text || ""}`;
}

export function materialForTranscript({ index, transcript, prep, limit, focus = "context", tuning, previous = [] }) {
  const options = tuningOf(tuning);
  const count = limit == null ? options.clueCount : limit;
  const transcriptText = String(transcript || "").trim();
  const reminders = remindersFor(index, transcriptText, options);
  if (tokens(transcriptText, options).length < options.minWords) return reminders;
  const words = transcriptText.split(/\s+/).filter(Boolean);
  const window = words.slice(-Math.max(1, options.listenWords));
  const latestCount = Math.min(9, window.length);
  const latest = window.slice(-latestCount).join(" ");
  const earlierRecent = window.slice(0, Math.max(0, window.length - latestCount)).join(" ");
  const recent = window.join(" ");
  const older = focus === "said" ? "" : olderSpeech(transcriptText, options.listenWords);
  const latestScores = scoreMap(index, latest, options);
  const earlierScores = scoreMap(index, earlierRecent, options);
  const olderScores = scoreMap(index, older, options);
  const goalScores = scoreMap(index, prep?.goal || "", options);
  const held = new Set(
    (previous || [])
      .filter((card) => card?.kind !== "reminder")
      .map((card) => previousCardKey(card)),
  );
  const ranked = (index?.chunks || [])
    .map((chunk) => {
      let score = ((latestScores.get(chunk) || 0) * 2 + (earlierScores.get(chunk) || 0)) * 3.4
        + (olderScores.get(chunk) || 0) * options.olderWeight
        + (goalScores.get(chunk) || 0) * 0.12;
      const covered = isCovered(chunk, transcriptText, options);
      if (covered) score *= 0.62;
      if (!covered && held.has(`${chunk.fileName || ""}|${chunk.text || ""}`)) score *= 1.12;
      if (score > 0 && Number.isFinite(Number(chunk.fileOrder))) {
        score *= 1 + Math.max(0, 0.08 - Number(chunk.fileOrder) * 0.012);
      }
      return { chunk, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
  const highlight = focus === "said" ? recent : `${older} ${recent}`.trim();
  const hits = ranked.map(({ chunk }) => cardFromChunk(chunk, highlight || transcriptText, options));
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
  limit,
  tuning,
}) {
  const options = tuningOf(tuning);
  const typed = String(query || "").trim();
  if (typed) {
    const typedLimit = tuning == null && limit == null ? 6 : Math.max(options.clueCount, options.clueCount === 4 ? 6 : options.clueCount);
    return materialForQuery({ index, query: typed, limit: limit == null ? typedLimit : Math.max(limit, typedLimit), tuning: options });
  }
  if (!autoSearch) return previous || [];
  return materialForTranscript({
    index,
    transcript,
    prep,
    limit: limit == null ? options.clueCount : limit,
    focus,
    tuning: options,
    previous,
  });
}

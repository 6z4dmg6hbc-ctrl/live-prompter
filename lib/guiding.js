export const GUIDING_QS_OPEN_KEY = "lp.guidingQsOpen";

function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function asQuestions(value) {
  const list = Array.isArray(value) ? value : [];
  const kept = [];
  for (const item of list) {
    const text = clip(item, 240);
    if (text) kept.push(text);
    if (kept.length >= 6) break;
  }
  return kept;
}

export function normalizeGuidingQuestions(input) {
  const list = Array.isArray(input) ? input : [];
  const kept = [];
  for (const item of list.slice(0, 32)) {
    const questions = asQuestions(item?.questions);
    if (!questions.length) continue;
    const heading = clip(item?.heading || item?.title, 160);
    const rawIndex = Number(item?.beatIndex);
    const beatIndex = Number.isInteger(rawIndex) ? rawIndex : heading ? kept.length : -1;
    kept.push({ beatIndex, heading, questions });
  }
  return kept;
}

function headingKey(value) {
  return clip(value, 160).toLowerCase();
}

function isGeneral(entry) {
  return entry.beatIndex < 0 || (!entry.heading && entry.beatIndex == null);
}

export function questionsForBeat(entries, { index = 0, heading = "" } = {}) {
  const list = normalizeGuidingQuestions(entries);
  const wanted = headingKey(heading);
  const headingMatches = [];
  const indexMatches = [];
  const general = [];
  const storedHeadings = list.some((entry) => headingKey(entry.heading));
  for (const entry of list) {
    if (isGeneral(entry) && !entry.heading) {
      general.push(...entry.questions);
      continue;
    }
    if (wanted && headingKey(entry.heading) === wanted) headingMatches.push(...entry.questions);
  }
  // Original notes stay in the set after AI organize, so a later beat index
  // must not attach questions to a differently headed Ordered step.
  if (!headingMatches.length && (!storedHeadings || !wanted)) {
    for (const entry of list) {
      if (isGeneral(entry) && !entry.heading) continue;
      if (entry.beatIndex === index) indexMatches.push(...entry.questions);
    }
  }
  const matched = headingMatches.length ? headingMatches : indexMatches;
  const seen = new Set();
  const result = [];
  for (const question of [...matched, ...general]) {
    const key = question.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(question);
  }
  return result;
}

export function hasGuidingQuestions(entries) {
  return normalizeGuidingQuestions(entries).some((entry) => entry.questions.length);
}

const CLUE_STOP_WORDS = new Set([
  "that", "this", "with", "from", "what", "when", "which", "should", "does", "have",
  "will", "your", "about", "into", "than", "then", "them", "they", "were", "been",
]);

function clueWords(value) {
  return (String(value || "").toLowerCase().match(/[a-z0-9]+/g) || []).filter(
    (word) => word.length >= 4 && !CLUE_STOP_WORDS.has(word),
  );
}

function groupedGuidingBeats(entries) {
  const groups = [];
  const general = [];
  for (const entry of normalizeGuidingQuestions(entries)) {
    if (!entry.heading && (entry.beatIndex < 0 || entry.beatIndex == null)) {
      general.push(...entry.questions);
      continue;
    }
    groups.push({
      beatIndex: entry.beatIndex,
      heading: entry.heading,
      questions: [...entry.questions],
      relevant: false,
      score: 0,
    });
  }
  if (general.length) {
    groups.push({
      beatIndex: -1,
      heading: "",
      questions: general,
      relevant: false,
      score: 0,
    });
  }
  return groups;
}

export function rankGuidingBeatsForClues(entries, { cards = [], speech = "" } = {}) {
  const groups = groupedGuidingBeats(entries);
  const speechWords = new Set(clueWords(speech));
  const cardWords = new Set(
    clueWords((cards || []).flatMap((card) => [card?.text, card?.fileName, card?.locator]).join(" ")),
  );
  const live = speechWords.size > 0 || cardWords.size > 0;
  const speechText = String(speech || "").toLowerCase();
  if (live) {
    for (const group of groups) {
      let score = 0;
      for (const word of clueWords(`${group.heading} ${group.questions.join(" ")}`)) {
        if (speechWords.has(word)) score += 2;
        else if (cardWords.has(word)) score += 1;
      }
      const heading = headingKey(group.heading);
      if (heading && speechText.includes(heading)) score += 6;
      for (const card of cards || []) {
        const cardText = String(card?.text || "").toLowerCase();
        if (heading && cardText.includes(heading)) score += 2;
      }
      group.score = score;
      group.relevant = score > 0;
    }
  }
  return groups
    .map((group, index) => ({ ...group, index }))
    .sort((left, right) => {
      if (left.relevant !== right.relevant) return left.relevant ? -1 : 1;
      if (left.score !== right.score) return right.score - left.score;
      return left.index - right.index;
    })
    .map(({ index, ...group }) => group);
}

export function mergeGuidingQuestions(groups) {
  const merged = [];
  for (const group of groups || []) {
    merged.push(...normalizeGuidingQuestions(group));
  }
  return merged;
}

export function readGuidingPanelOpen(storage, { hasQuestions = false } = {}) {
  try {
    const stored = storage?.getItem(GUIDING_QS_OPEN_KEY);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // A private window can refuse storage. The panel stays closed until tapped.
  }
  return false;
}

export function writeGuidingPanelOpen(storage, open) {
  try {
    storage?.setItem(GUIDING_QS_OPEN_KEY, open ? "1" : "0");
  } catch {
    // The toggle still works for this session if storage is blocked.
  }
}

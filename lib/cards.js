const KIND_LABELS = {
  fact: "Fact",
  figure: "Figure",
  quote: "Quote",
  talking_point: "Talking point",
  reminder: "Not yet covered",
  next: "Next",
  answer: "Answer",
  wording: "Wording",
  transition: "Transition",
  clarification: "Clarification",
  warning: "Warning",
};

export function kindLabel(kind) {
  return KIND_LABELS[kind] || "Note";
}

export function cardId(card) {
  const raw = `${card.kind}|${card.fileName || ""}|${card.locator || ""}|${card.text || ""}`;
  let hash = 2166136261;
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= raw.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `c${(hash >>> 0).toString(16)}`;
}

export function suggestionDelayMs(frequencySec, hasShownOnce) {
  const interval = Math.min(60, Math.max(8, Number(frequencySec) || 15)) * 1000;
  if (!hasShownOnce) return Math.min(3000, interval);
  return interval;
}

export function mergeClueStack(previous, incoming, pins) {
  const pinSet = pins instanceof Set ? pins : new Set(pins || []);
  const prior = previous || [];
  const prevIds = new Set(prior.map((card) => card.id));
  const next = (incoming || []).map((card) => {
    const id = card.id || cardId(card);
    return { ...card, id, fresh: !prevIds.has(id), faded: false };
  });
  const nextIds = new Set(next.map((card) => card.id));
  const pinnedKept = prior
    .filter((card) => pinSet.has(card.id) && !nextIds.has(card.id))
    .map((card) => ({ ...card, fresh: false, faded: false }));
  return [...next, ...pinnedKept].slice(0, 8);
}

export function mergeStack(previous, incoming, pins) {
  const pinSet = pins instanceof Set ? pins : new Set(pins || []);
  const prior = previous || [];
  const prevIds = new Set(prior.map((card) => card.id));
  const next = (incoming || []).map((card) => {
    const id = card.id || cardId(card);
    return { ...card, id, fresh: !prevIds.has(id), faded: false };
  });
  const nextIds = new Set(next.map((card) => card.id));
  const pinnedKept = prior
    .filter((card) => pinSet.has(card.id) && !nextIds.has(card.id))
    .map((card) => ({ ...card, fresh: false }));
  const faded = prior
    .filter((card) => !pinSet.has(card.id) && !nextIds.has(card.id) && !card.faded)
    .slice(0, 2)
    .map((card) => ({ ...card, fresh: false, faded: true }));
  const pinned = [];
  const rest = [];
  for (const card of [...pinnedKept, ...next, ...faded]) {
    if (pinSet.has(card.id)) pinned.push(card);
    else rest.push(card);
  }
  return [...pinned, ...rest].slice(0, 8);
}

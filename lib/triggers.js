function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function headingKey(value) {
  return clip(value, 160).toLowerCase();
}

function asTriggers(value) {
  const list = Array.isArray(value) ? value : [];
  const kept = [];
  const seen = new Set();
  for (const item of list) {
    const text = clip(item, 80);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(text);
    if (kept.length >= 8) break;
  }
  return kept;
}

export function normalizeBeatTriggers(input) {
  const list = Array.isArray(input) ? input : [];
  const kept = [];
  for (const item of list.slice(0, 32)) {
    const triggers = asTriggers(item?.triggers);
    if (!triggers.length) continue;
    const heading = clip(item?.heading || item?.title, 160);
    const rawIndex = Number(item?.beatIndex);
    const beatIndex = Number.isInteger(rawIndex) ? rawIndex : heading ? kept.length : -1;
    kept.push({ beatIndex, heading, triggers });
  }
  return kept;
}

export function beatTriggersFromBeats(beats) {
  return normalizeBeatTriggers(
    (Array.isArray(beats) ? beats : []).map((beat, index) => ({
      beatIndex: index,
      heading: beat?.heading || beat?.title,
      triggers: beat?.triggers,
    })),
  );
}

export function mergeBeatTriggers(groups) {
  const merged = [];
  for (const group of groups || []) merged.push(...normalizeBeatTriggers(group));
  return merged;
}

export function triggersForChunk(entries, chunk) {
  const list = normalizeBeatTriggers(entries);
  const locator = headingKey(chunk?.locator);
  const firstLine = headingKey(String(chunk?.text || "").split(/\n/)[0] || "");
  for (const entry of list) {
    const heading = headingKey(entry.heading);
    if (!heading) continue;
    if (locator === heading || firstLine === heading) return entry.triggers;
  }
  return [];
}

export function attachBeatTriggers(chunks, entries) {
  const list = normalizeBeatTriggers(entries);
  return (chunks || []).map((chunk) => {
    const triggers = triggersForChunk(list, chunk);
    if (!triggers.length) {
      if (!chunk?.triggers) return chunk;
      const next = { ...chunk };
      delete next.triggers;
      return next;
    }
    return { ...chunk, triggers };
  });
}

export function beatTriggersFromCallback(body) {
  if (Array.isArray(body?.beatTriggers) && body.beatTriggers.length) {
    return normalizeBeatTriggers(body.beatTriggers);
  }
  return beatTriggersFromBeats(body?.beats);
}

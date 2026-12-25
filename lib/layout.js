export const ORDERED_SPLIT_KEY = "lp.orderedSplit";
export const GUIDING_SPLIT_KEY = "lp.guidingSplit";

export const DEFAULT_ORDERED_SPLIT = 50;
export const DEFAULT_GUIDING_SPLIT = 38;

export const ORDERED_SPLIT_MIN = 22;
export const ORDERED_SPLIT_MAX = 78;
export const GUIDING_SPLIT_MIN = 24;
export const GUIDING_SPLIT_MAX = 60;

export function clampSplit(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function readSplit(storage, key, min, max, fallback) {
  try {
    const stored = storage?.getItem(key);
    if (stored == null || stored === "") return fallback;
    return clampSplit(stored, min, max, fallback);
  } catch {
    return fallback;
  }
}

export function writeSplit(storage, key, value, min, max, fallback) {
  const next = clampSplit(value, min, max, fallback);
  try {
    storage?.setItem(key, String(next));
  } catch {
    // The split still applies for this session if storage is blocked.
  }
  return next;
}

export function resetSplit(storage, key, fallback) {
  try {
    storage?.setItem(key, String(fallback));
  } catch {
    // Reset still applies for this session if storage is blocked.
  }
  return fallback;
}

export function fullscreenButtonLabel(on) {
  return on ? "Exit full screen" : "Full screen";
}

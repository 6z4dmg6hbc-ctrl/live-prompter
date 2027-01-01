export const ORDERED_SPLIT_KEY = "lp.orderedSplit";
export const GUIDING_SPLIT_KEY = "lp.guidingSplit";
export const GUIDING_COLLAPSED_KEY = "lp.guidingCollapsed";
export const PANE_EXPAND_KEY = "lp.paneExpand";

export const DEFAULT_ORDERED_SPLIT = 50;
export const DEFAULT_GUIDING_SPLIT = 38;

export const ORDERED_SPLIT_MIN = 22;
export const ORDERED_SPLIT_MAX = 78;
export const GUIDING_SPLIT_MIN = 24;
export const GUIDING_SPLIT_MAX = 60;

export const PANE_IDS = ["ordered", "clues", "guiding"];

export function clampSplit(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function layoutOrientation(width = 0, height = 0) {
  return Number(height) >= Number(width) ? "portrait" : "landscape";
}

export function splitStorageKey(base, orientation) {
  return `${base}.${orientation === "landscape" ? "landscape" : "portrait"}`;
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

export function readOrientedSplit(storage, base, orientation, min, max, fallback) {
  const key = splitStorageKey(base, orientation);
  try {
    const stored = storage?.getItem(key);
    if (stored != null && stored !== "") return clampSplit(stored, min, max, fallback);
  } catch {
    // Fall through to the older shared key.
  }
  return readSplit(storage, base, min, max, fallback);
}

export function writeOrientedSplit(storage, base, orientation, value, min, max, fallback) {
  const next = writeSplit(storage, splitStorageKey(base, orientation), value, min, max, fallback);
  writeSplit(storage, base, next, min, max, fallback);
  return next;
}

export function resetOrientedSplit(storage, base, orientation, fallback) {
  resetSplit(storage, splitStorageKey(base, orientation), fallback);
  resetSplit(storage, base, fallback);
  return fallback;
}

export function readFlag(storage, key, fallback = false) {
  try {
    const stored = storage?.getItem(key);
    if (stored === "1") return true;
    if (stored === "0") return false;
  } catch {
    // Keep the fallback when storage is blocked.
  }
  return fallback;
}

export function writeFlag(storage, key, on) {
  try {
    storage?.setItem(key, on ? "1" : "0");
  } catch {
    // The flag still applies for this session if storage is blocked.
  }
  return Boolean(on);
}

export function readPaneExpand(storage) {
  try {
    const stored = storage?.getItem(PANE_EXPAND_KEY);
    return PANE_IDS.includes(stored) ? stored : "";
  } catch {
    return "";
  }
}

export function writePaneExpand(storage, pane) {
  const next = PANE_IDS.includes(pane) ? pane : "";
  try {
    if (next) storage?.setItem(PANE_EXPAND_KEY, next);
    else storage?.removeItem(PANE_EXPAND_KEY);
  } catch {
    // Expand still applies for this session if storage is blocked.
  }
  return next;
}

export function fullscreenButtonLabel(on) {
  return on ? "Exit full screen" : "Full screen";
}

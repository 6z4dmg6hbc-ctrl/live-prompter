import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_GUIDING_SPLIT,
  DEFAULT_ORDERED_SPLIT,
  GUIDING_SPLIT_KEY,
  GUIDING_SPLIT_MAX,
  GUIDING_SPLIT_MIN,
  ORDERED_SPLIT_KEY,
  ORDERED_SPLIT_MAX,
  ORDERED_SPLIT_MIN,
  clampSplit,
  layoutOrientation,
  readOrientedSplit,
  readPaneExpand,
  readSplit,
  resetOrientedSplit,
  resetSplit,
  splitStorageKey,
  writeOrientedSplit,
  writePaneExpand,
  writeSplit,
} from "../lib/layout.js";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test("Ordered and Clues split clamps to 22–78 percent", () => {
  assert.equal(ORDERED_SPLIT_MIN, 22);
  assert.equal(ORDERED_SPLIT_MAX, 78);
  assert.equal(DEFAULT_ORDERED_SPLIT, 50);
  assert.equal(clampSplit(10, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 22);
  assert.equal(clampSplit(90, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 78);
  assert.equal(clampSplit(63.4, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 63);
  assert.equal(clampSplit("nope", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 50);
});

test("Guiding Qs split clamps to 24–60 percent", () => {
  assert.equal(GUIDING_SPLIT_MIN, 24);
  assert.equal(GUIDING_SPLIT_MAX, 60);
  assert.equal(DEFAULT_GUIDING_SPLIT, 38);
  assert.equal(clampSplit(12, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 24);
  assert.equal(clampSplit(80, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 60);
  assert.equal(clampSplit(41, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 41);
});

test("custom pane splits persist in localStorage and reset to defaults", () => {
  const storage = memoryStorage();
  assert.equal(readSplit(storage, ORDERED_SPLIT_KEY, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 50);
  assert.equal(writeSplit(storage, ORDERED_SPLIT_KEY, 68, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 68);
  assert.equal(storage.getItem(ORDERED_SPLIT_KEY), "68");
  assert.equal(readSplit(storage, ORDERED_SPLIT_KEY, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 68);

  assert.equal(writeSplit(storage, GUIDING_SPLIT_KEY, 12, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 24);
  assert.equal(readSplit(storage, GUIDING_SPLIT_KEY, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 24);

  assert.equal(resetSplit(storage, ORDERED_SPLIT_KEY, DEFAULT_ORDERED_SPLIT), 50);
  assert.equal(readSplit(storage, ORDERED_SPLIT_KEY, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT), 50);
  assert.equal(resetSplit(storage, GUIDING_SPLIT_KEY, DEFAULT_GUIDING_SPLIT), 38);
  assert.equal(readSplit(storage, GUIDING_SPLIT_KEY, GUIDING_SPLIT_MIN, GUIDING_SPLIT_MAX, DEFAULT_GUIDING_SPLIT), 38);
});

test("split sizes persist separately for portrait and landscape", () => {
  const storage = memoryStorage();
  assert.equal(layoutOrientation(390, 844), "portrait");
  assert.equal(layoutOrientation(844, 390), "landscape");
  assert.equal(splitStorageKey(ORDERED_SPLIT_KEY, "portrait"), "lp.orderedSplit.portrait");

  writeOrientedSplit(storage, ORDERED_SPLIT_KEY, "portrait", 64, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT);
  writeOrientedSplit(storage, ORDERED_SPLIT_KEY, "landscape", 40, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT);

  assert.equal(
    readOrientedSplit(storage, ORDERED_SPLIT_KEY, "portrait", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT),
    64,
  );
  assert.equal(
    readOrientedSplit(storage, ORDERED_SPLIT_KEY, "landscape", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT),
    40,
  );

  resetOrientedSplit(storage, ORDERED_SPLIT_KEY, "portrait", DEFAULT_ORDERED_SPLIT);
  assert.equal(
    readOrientedSplit(storage, ORDERED_SPLIT_KEY, "portrait", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT),
    50,
  );
  assert.equal(
    readOrientedSplit(storage, ORDERED_SPLIT_KEY, "landscape", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT),
    40,
  );

  const fresh = memoryStorage();
  writeOrientedSplit(fresh, ORDERED_SPLIT_KEY, "landscape", 40, ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT);
  assert.equal(fresh.getItem(ORDERED_SPLIT_KEY), null);
  assert.equal(
    readOrientedSplit(fresh, ORDERED_SPLIT_KEY, "portrait", ORDERED_SPLIT_MIN, ORDERED_SPLIT_MAX, DEFAULT_ORDERED_SPLIT),
    50,
  );
});

test("pane expand state stores only a known pane id", () => {
  const storage = memoryStorage();
  assert.equal(readPaneExpand(storage), "");
  assert.equal(writePaneExpand(storage, "guiding"), "guiding");
  assert.equal(readPaneExpand(storage), "guiding");
  assert.equal(writePaneExpand(storage, "nope"), "");
  assert.equal(readPaneExpand(storage), "");
});

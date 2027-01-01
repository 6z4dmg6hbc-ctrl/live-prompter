import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_SETTINGS, forgetSettings, loadSettings, memoryStorage, saveSettings, SETTINGS_KEY } from "../lib/settings.js";

test("settings live in one localStorage value and keep Clues material choice", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).orderedAdvance, "speak");
  assert.equal(loadSettings(storage).orderedSeconds, 45);
  assert.equal(loadSettings(storage).cluesAutoSearch, true);
  assert.equal(loadSettings(storage).cluesSearchHidden, false);
  assert.equal(loadSettings(storage).cluesBeatsOrderedOnly, true);
  assert.equal(loadSettings(storage).cluesFocus, "context");
  assert.equal(loadSettings(storage).cluesMaterial, "same");
  assert.equal(loadSettings(storage).liveAiAssist, false);
  assert.equal(loadSettings(storage).prepAiMode, "bot");
  assert.equal(loadSettings(storage).speechEngine, "browser");
  assert.equal(loadSettings(storage).xaiApiKey, undefined);
  assert.equal(loadSettings(storage).apiKey, undefined);
  saveSettings(storage, { cluesAutoSearch: false, cluesFocus: "said", cluesMaterial: "own" });
  assert.equal(loadSettings(storage).cluesAutoSearch, false);
  assert.equal(loadSettings(storage).cluesFocus, "said");
  assert.equal(loadSettings(storage).cluesMaterial, "own");
  saveSettings(storage, { orderedAdvance: "timed", orderedSeconds: 10 });
  assert.equal(loadSettings(storage).orderedAdvance, "timed");
  assert.equal(loadSettings(storage).orderedSeconds, 15);
  saveSettings(storage, { orderedSeconds: 400, orderedAdvance: "later", cluesMaterial: "elsewhere" });
  assert.equal(loadSettings(storage).orderedSeconds, 180);
  assert.equal(loadSettings(storage).orderedAdvance, "speak");
  assert.equal(loadSettings(storage).cluesMaterial, "same");
  storage.setItem(SETTINGS_KEY, JSON.stringify({ apiKey: "secret-value-for-test", sttModel: "whisper-1" }));
  saveSettings(storage, { sttBaseUrl: "https://speech.example/v1" });
  assert.equal(loadSettings(storage).apiKey, undefined);
  assert.match(storage.getItem(SETTINGS_KEY), /secret-value-for-test/);
  assert.equal(loadSettings(storage).sttBaseUrl, "https://speech.example/v1");
  assert.deepEqual(storage.keys(), [SETTINGS_KEY]);
  forgetSettings(storage);
  assert.equal(loadSettings(storage).sttModel, DEFAULT_SETTINGS.sttModel);
});

test("the settings module does not persist the key anywhere but the storage it is given", () => {
  const source = readFileSync(new URL("../lib/settings.js", import.meta.url), "utf8");
  assert.match(source, /localStorage|storage\.setItem/);
  assert.doesNotMatch(source, /document\.cookie|sessionStorage|indexedDB|writeFile/);
  assert.doesNotMatch(source, /api\.x\.ai/);
});

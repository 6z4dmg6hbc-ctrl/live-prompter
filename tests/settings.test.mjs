import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_SETTINGS, forgetSettings, loadSettings, memoryStorage, saveSettings, SETTINGS_KEY } from "../lib/settings.js";

test("settings live in one localStorage value and default to Grok", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).baseUrl, "https://api.x.ai/v1");
  assert.equal(loadSettings(storage).model, "grok-4.7");
  assert.equal(loadSettings(storage).promptMode, "clues");
  saveSettings(storage, { promptMode: "ordered" });
  assert.equal(loadSettings(storage).promptMode, "ordered");
  saveSettings(storage, { promptMode: "sideways" });
  assert.equal(loadSettings(storage).promptMode, "clues");
  const saved = saveSettings(storage, { apiKey: "secret-value-for-test", frequencySec: 4, baseUrl: "http://127.0.0.1:11434/v1" });
  assert.equal(saved.frequencySec, 8);
  assert.equal(saved.baseUrl, "http://127.0.0.1:11434/v1");
  assert.deepEqual(storage.keys(), [SETTINGS_KEY]);
  assert.match(storage.getItem(SETTINGS_KEY), /secret-value-for-test/);
  assert.equal(loadSettings(storage).apiKey, "secret-value-for-test");
  forgetSettings(storage);
  assert.equal(loadSettings(storage).apiKey, "");
  assert.equal(loadSettings(storage).model, DEFAULT_SETTINGS.model);
});

test("the settings module does not persist the key anywhere but the storage it is given", () => {
  const source = readFileSync(new URL("../lib/settings.js", import.meta.url), "utf8");
  assert.match(source, /localStorage|storage\.setItem/);
  assert.doesNotMatch(source, /document\.cookie|sessionStorage|indexedDB|writeFile/);
  assert.match(source, /https:\/\/api\.x\.ai\/v1/);
});

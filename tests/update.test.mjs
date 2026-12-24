import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  APP_VERSION,
  CACHE_PREFIX,
  OFFLINE_UPDATE_MESSAGE,
  clearAppCaches,
  updateApp,
} from "../lib/update.js";

function memoryCaches(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async keys() {
      return [...store.keys()];
    },
    async delete(key) {
      return store.delete(key);
    },
  };
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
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

test("the current app version is v22", () => {
  assert.equal(APP_VERSION, "v22");
  assert.equal(CACHE_PREFIX, "live-prompter-");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /CACHE_VERSION = "live-prompter-v22"/);
  assert.match(sw, /SKIP_WAITING/);
});

test("online update checks the service worker, activates a waiting worker, clears app caches, and reloads", async () => {
  const caches = memoryCaches({
    "live-prompter-v15": "old-shell",
    "live-prompter-v22": "current-shell",
    "other-app-cache": "keep-me",
  });
  const localStorage = memoryStorage({
    "lp.settings": JSON.stringify({ speechLanguage: "en", sttApiKey: "keep-secret" }),
    "lp.webhookUrl": "https://hooks.example/prep",
    "lp.webhookKey": "keep-webhook",
  });
  const indexedDB = { name: "live-prompter-notes", untouched: true };
  const messages = [];
  let updated = 0;
  let reloaded = 0;
  const waiting = {
    postMessage(message) {
      messages.push(message);
    },
  };
  const registration = {
    waiting,
    installing: null,
    async update() {
      updated += 1;
      return registration;
    },
  };

  const result = await updateApp({
    navigator: {
      onLine: true,
      serviceWorker: {
        async getRegistration() {
          return registration;
        },
      },
    },
    caches,
    localStorage,
    indexedDB,
    reload() {
      reloaded += 1;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.reloaded, true);
  assert.equal(updated, 1);
  assert.deepEqual(messages, [{ type: "SKIP_WAITING" }]);
  assert.deepEqual(await caches.keys(), ["other-app-cache"]);
  assert.equal(reloaded, 1);
  assert.equal(localStorage.getItem("lp.settings"), JSON.stringify({ speechLanguage: "en", sttApiKey: "keep-secret" }));
  assert.equal(localStorage.getItem("lp.webhookUrl"), "https://hooks.example/prep");
  assert.equal(localStorage.getItem("lp.webhookKey"), "keep-webhook");
  assert.equal(indexedDB.untouched, true);
});

test("offline update shows a clear message and leaves caches, storage, and the page alone", async () => {
  const caches = memoryCaches({
    "live-prompter-v22": "current-shell",
  });
  let updated = 0;
  let reloaded = 0;
  const result = await updateApp({
    navigator: {
      onLine: false,
      serviceWorker: {
        async getRegistration() {
          updated += 1;
          return {
            async update() {
              updated += 1;
            },
          };
        },
      },
    },
    caches,
    reload() {
      reloaded += 1;
    },
  });

  assert.equal(result.ok, false);
  assert.equal(result.offline, true);
  assert.equal(result.message, "You're offline — connect to the internet to update.");
  assert.equal(result.message, OFFLINE_UPDATE_MESSAGE);
  assert.equal(updated, 0);
  assert.equal(reloaded, 0);
  assert.deepEqual(await caches.keys(), ["live-prompter-v22"]);
});

test("update still reloads when service worker and cache APIs are missing", async () => {
  let reloaded = 0;
  const result = await updateApp({
    navigator: { onLine: true },
    reload() {
      reloaded += 1;
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.reloaded, true);
  assert.equal(reloaded, 1);
});

test("clearAppCaches deletes only Live Prompter cache names", async () => {
  const caches = memoryCaches({
    "live-prompter-v14": "older",
    "live-prompter-v22": "current",
    "workbox-precache": "other",
  });
  const deleted = await clearAppCaches(caches);
  assert.deepEqual(deleted.sort(), ["live-prompter-v14", "live-prompter-v22"]);
  assert.deepEqual(await caches.keys(), ["workbox-precache"]);
});

test("a waiting worker is activated even when registration.update is missing", async () => {
  const messages = [];
  let reloaded = 0;
  const result = await updateApp({
    navigator: {
      onLine: true,
      serviceWorker: {
        async getRegistration() {
          return {
            waiting: {
              postMessage(message) {
                messages.push(message);
              },
            },
          };
        },
      },
    },
    caches: memoryCaches({ "live-prompter-v22": "shell" }),
    reload() {
      reloaded += 1;
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(messages, [{ type: "SKIP_WAITING" }]);
  assert.equal(reloaded, 1);
});

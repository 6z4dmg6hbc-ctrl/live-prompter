import assert from "node:assert/strict";
import test from "node:test";
import { OFFLINE_LISTEN_NOTICE, isOffline, offlineListenNotice } from "../lib/offline.js";
import { createListener } from "../lib/speech.js";

test("the offline listening notice says listening needs a connection and Ordered and Clues still work", () => {
  const notice = offlineListenNotice();
  assert.equal(notice, OFFLINE_LISTEN_NOTICE);
  assert.match(notice, /connection|internet|offline/i);
  assert.match(notice, /Ordered/);
  assert.match(notice, /Prev|Next|Timed/);
  assert.match(notice, /Clues/);
  assert.match(notice, /search/i);
  assert.equal(isOffline({ onLine: false }), true);
  assert.equal(isOffline({ onLine: true }), false);
});

class FakeRecognition {
  static instances = [];
  constructor() {
    this.continuous = false;
    this.interimResults = false;
    this.lang = "";
    FakeRecognition.instances.push(this);
  }
  start() {}
  stop() {
    this.stopped = true;
  }
}

test("a network speech error reports that live listening needs a connection", () => {
  FakeRecognition.instances = [];
  const statuses = [];
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule: (fn) => fn,
    clear() {},
    getSettings: () => ({}),
    onStatus: (status) => statuses.push(status),
  });
  listener.start();
  FakeRecognition.instances[0].onerror({ error: "network" });
  assert.ok(statuses.includes("offline-listening"));
  assert.equal(listener.listening, false);
});

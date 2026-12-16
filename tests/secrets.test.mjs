import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const skip = new Set(["node_modules", ".git", "vendor"]);
const text = /\.(js|mjs|css|html|md|json|webmanifest|py|txt|csv)$/;
const secret = /(?:sk-|xai-|sk-ant-)[A-Za-z0-9_-]{12,}/;

function walk(dir, found = []) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const full = path.join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, found);
    else if (text.test(name)) found.push(full);
  }
  return found;
}

test("the repo does not contain an API key", () => {
  const hits = [];
  for (const file of walk(root)) {
    const source = readFileSync(file, "utf8");
    if (secret.test(source)) hits.push(path.relative(root, file));
  }
  assert.deepEqual(hits, []);
});

test("the app stores the key only through the settings helper", () => {
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const settings = readFileSync(new URL("../lib/settings.js", import.meta.url), "utf8");
  assert.match(app, /loadSettings\(localStorage\)/);
  assert.match(app, /saveSettings\(localStorage/);
  assert.match(settings, /setItem\(SETTINGS_KEY/);
  assert.doesNotMatch(app, /apiKey["']?\s*[:=]\s*["'](?!test-key)[A-Za-z0-9]{8,}["']/);
});

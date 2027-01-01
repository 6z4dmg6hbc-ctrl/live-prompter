import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("../manifest.webmanifest", import.meta.url), "utf8"));

function assetList() {
  const match = sw.match(/const ASSETS = \[([\s\S]*?)\];/);
  return [...match[1].matchAll(/"(\.\/[^"]*)"/g)].map((item) => item[1]);
}

function resolveSpecifier(fromFile, specifier) {
  const base = path.posix.dirname(fromFile);
  const url = new URL(specifier, `http://local${base.endsWith("/") ? base : `${base}/`}`);
  return `.${url.pathname}`;
}

test("manifest can be installed to a home screen", () => {
  assert.equal(manifest.name, "Live Prompter");
  assert.equal(manifest.short_name, "Prompter");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.id, "./");
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);
  const sizes = new Set(manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`));
  assert.ok(sizes.has("192x192:any"));
  assert.ok(sizes.has("512x512:any"));
  assert.ok(sizes.has("512x512:maskable"));
  for (const icon of manifest.icons) {
    assert.equal(icon.src.startsWith("./"), true);
    assert.equal(existsSync(new URL(`../${icon.src}`, import.meta.url)), true, icon.src);
  }
});

test("page has the Apple web app tags, light type, and safe-area layout", () => {
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="apple-mobile-web-app-status-bar-style" content="default"/);
  assert.match(html, /name="theme-color" content="#f6f7f4"/);
  assert.match(html, /name="color-scheme" content="light"/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Live Prompter"/);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /For the app window: Share › Add to Home Screen/);
  assert.match(css, /env\(safe-area-inset-top\)/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /env\(safe-area-inset-left\)/);
  assert.match(css, /env\(safe-area-inset-right\)/);
  assert.match(css, /color-scheme:\s*light/);
  assert.match(css, /#f6f7f4/);
  assert.equal(manifest.theme_color, "#f6f7f4");
  assert.equal(manifest.background_color, "#f6f7f4");
  assert.equal(existsSync(new URL("../.nojekyll", import.meta.url)), true);
});

test("service worker precaches the shell and never caches API calls", () => {
  const assets = assetList();
  const refs = [...html.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
  for (const ref of refs) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) continue;
    assert.ok(assets.includes(ref), `missing from precache: ${ref}`);
  }
  const queue = ["./app.js"];
  const seen = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const match of source.matchAll(/from "(\.[^"]+)"/g)) {
      queue.push(resolveSpecifier(file, match[1]));
    }
    for (const match of source.matchAll(/import\("(\.[^"]+)"\)/g)) {
      queue.push(resolveSpecifier(file, match[1]));
    }
  }
  for (const file of seen) assert.ok(assets.includes(file), file);
  for (const asset of assets) {
    if (asset === "./") continue;
    assert.equal(asset.startsWith("./"), true, asset);
    assert.equal(existsSync(path.join(root, asset)), true, asset);
  }
  const speech = readFileSync(new URL("../lib/speech.js", import.meta.url), "utf8");
  assert.match(app, /register\("\.\/sw\.js", \{ scope: "\.\/"/);
  assert.match(speech, /webkitSpeechRecognition/);
  assert.match(app, /createListener/);
  assert.match(app, /openDb/);
  assert.match(app, /localStorage/);
  assert.match(app, /wakeLock/);
  assert.match(app, /navigator\.share/);
  assert.doesNotMatch(html, /(?:href|src)="\//);
  assert.match(sw, /CACHE_VERSION = "live-prompter-v32"/);
  assert.match(sw, /SKIP_WAITING/);
  assert.match(html, /id="settings-panel"/);
  assert.match(html, /id="update-app"/);
  assert.match(html, /Update app/);
  assert.match(html, /id="app-version"/);
  assert.match(html, /id="update-status"/);
  assert.match(app, /from "\.\/lib\/update\.js"/);
  assert.match(app, /updateApp/);
  assert.match(html, /id="ai-organize"/);
  assert.match(html, /id="ai-status"/);
  assert.match(html, /id="live-ai-assist"/);
  assert.match(html, /id="prep-ai-bot"/);
  assert.match(html, /id="prep-ai-xai"/);
  assert.match(html, /id="bot-webhook-url"/);
  assert.match(html, /id="bot-webhook-key"/);
  assert.match(html, /Grok Bot \(default, no API key\)/);
  assert.match(html, /Direct xAI API/);
  assert.match(html, /id="prep-ai-xai-note"/);
  assert.doesNotMatch(html, /id="live-ai-assist"[^>]*checked/);
  assert.doesNotMatch(html, /id="xai-key"/);
  assert.doesNotMatch(html, /id="settings-xai-key"/);
  assert.match(html, /AI organize into beats/);
  const aiClient = readFileSync(new URL("../lib/ai.js", import.meta.url), "utf8");
  assert.match(aiClient, /api\/prep-jobs/);
  assert.match(app, /Grok Bot is organizing your beats/);
  assert.match(app, /startPrepJob/);
  assert.match(sw, /\/api\//);
  assert.match(html, /id="export-library"/);
  assert.match(html, /id="import-library"/);
  assert.match(html, /id="setup-export"/);
  assert.match(html, /id="setup-export-slides"/);
  assert.doesNotMatch(html, /id="export"/);
  assert.doesNotMatch(html, /id="export-slides"/);
  assert.match(html, /id="webpage-url"/);
  assert.match(html, /id="clues-webpage-url"/);
  assert.match(html, /id="webpage-status"/);
  assert.match(html, /id="clues-webpage-status"/);
  assert.match(html, /id="offline-listen-notice"/);
  assert.match(html, /id="speech-lang-both"/);
  assert.match(html, /English \+ Russian/);
  assert.match(html, /class="setup-toggle"/);
  assert.match(html, /id="clues-tune"/);
  assert.match(html, /Reset Clues tuning to defaults/);
  assert.match(html, /Fast &amp; Focused|Fast & Focused/);
  assert.match(html, /id="clues-listen-words"/);
  assert.match(app, /setSectionCollapsed/);
  assert.match(html, /id="open-prompts"/);
  assert.match(html, /Open prompts without listening/);
  assert.match(html, /id="listening-off"/);
  assert.match(html, /id="hearing-listen"/);
  assert.match(html, /Listening off/);
  assert.match(app, /openPrompts/);
  assert.match(css, /\.app\.is-live #open-prompts/);
  assert.match(html, /id="session-heading"/);
  assert.match(html, /id="ordered-heading"/);
  assert.match(html, /id="clues-heading"/);
  assert.match(html, /id="speech-heading"/);
  assert.match(html, /id="actions-heading"/);
  assert.match(html, /id="speech-settings"/);
  assert.match(css, /\.stage \{[\s\S]*overflow-y:\s*auto/);
  assert.match(css, /\.app\.is-live\.setup-open #setup-panel \{[\s\S]*overflow-y:\s*auto/);
  assert.match(html, /AI assistant \(Grok\)/);
  assert.doesNotMatch(html, /Grok suggestions/);
  assert.doesNotMatch(manifest.description, /Grok/);
  assert.match(html, /data-paste-toggle="paste"/);
  assert.match(html, /data-paste-toggle="clues-paste"/);
  assert.match(css, /resize:\s*vertical/);
  assert.match(css, /--ordered-panel:/);
  assert.match(css, /--clues-panel:/);
  assert.match(css, /--hearing-panel:/);
  assert.match(app, /setPasteExpanded/);
  assert.match(app, /growPaste/);
  assert.doesNotMatch(html, /id="mode-ordered"/);
  assert.doesNotMatch(html, /id="mode-clues"/);
  assert.match(html, /id="pane-ordered"/);
  assert.match(html, /id="pane-clues"/);
  assert.match(html, /id="ordered-sources"/);
  assert.match(html, /id="clues-sources"/);
  assert.match(html, /id="clues-same"/);
  assert.match(html, /id="clues-own"/);
  assert.match(html, /id="clues-documents"/);
  assert.doesNotMatch(html, /Grok suggestions/);
  assert.doesNotMatch(html, /id="pane-suggestions"/);
  assert.doesNotMatch(html, /id="api-key"/);
  assert.doesNotMatch(html, /id="update-now"/);
  assert.doesNotMatch(html, /id="frequency"/);
  assert.doesNotMatch(app, /prepareSuggestion|requestSuggestions|pane-suggestions/);
  assert.match(app, /clueSourceChunks/);
  assert.match(app, /renderOrdered\(\$\("pane-ordered"\)\)/);
  assert.match(app, /renderClues\(\$\("pane-clues"\)\)/);
  assert.doesNotMatch(app, /\bapiKey\b|\bpromptMode\b|\bfrequencySec\b|settings\.baseUrl/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*var\(--ordered-split/);
  assert.match(css, /@media \(max-width: 699px\) and \(orientation: portrait\)/);
  assert.match(css, /grid-template-rows:\s*minmax\(0, var\(--ordered-split/);
  assert.match(html, /id="ordered-settings"/);
  assert.match(html, /id="advance-speak"/);
  assert.match(html, /id="advance-timed"/);
  assert.match(html, /id="ordered-seconds"/);
  assert.match(html, /id="clues-settings"/);
  assert.match(html, /id="clues-auto"/);
  assert.match(html, /id="clues-focus-said"/);
  assert.match(html, /id="clues-focus-context"/);
  assert.match(app, /clue-query/);
  assert.match(app, /scheduleClueSearch/);
  assert.doesNotMatch(html, /id="live-mode-ordered"/);
  assert.doesNotMatch(html, /id="live-mode-clues"/);
  assert.doesNotMatch(css, /\.app\.is-live \.live-mode/);
  assert.match(app, /controllerchange/);
  assert.match(app, /registration\.update\(\)/);
  assert.match(html, /id="live-alert"/);
  assert.match(html, /id="open-setup"/);
  assert.match(html, /id="close-setup"/);
  assert.doesNotMatch(html, /id="documents"[^>]*\baccept=/);
  assert.match(app, /textContent = listening \? "Stop"/);
  assert.match(css, /\.app\.is-live:not\(\.setup-open\) #setup-panel \{\s*display:\s*none/);
  assert.match(css, /\.app\.is-live \.panes/);
  assert.match(sw, /if \(request\.method !== "GET"\) return;/);
  assert.doesNotMatch(sw, /cache\.put/);
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /caches\.delete/);
  assert.equal(existsSync(new URL("../icons/apple-touch-icon.png", import.meta.url)), true);
});

test("scripts and proxy stay out of the precache", () => {
  const assets = assetList().join("\n");
  assert.doesNotMatch(assets, /sw\.js/);
  assert.doesNotMatch(assets, /proxy\//);
  assert.equal(statSync(new URL("../proxy/worker.js", import.meta.url)).isFile(), true);
  assert.ok(readdirSync(new URL("../samples", import.meta.url)).includes("talk-outline.md"));
});

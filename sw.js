/**
 * Precache the app shell. Bump CACHE_VERSION when any cached file changes
 * so installed copies drop the old cache and pick up the new files.
 */
const CACHE_VERSION = "live-prompter-v32";

const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./lib/numbers.js",
  "./lib/zip.js",
  "./lib/chunk.js",
  "./lib/cards.js",
  "./lib/retrieve.js",
  "./lib/sequence.js",
  "./lib/parse.js",
  "./lib/snappy.js",
  "./lib/iwa.js",
  "./lib/settings.js",
  "./lib/session.js",
  "./lib/speech.js",
  "./lib/grok-stt.js",
  "./lib/db.js",
  "./lib/library.js",
  "./lib/prep-sources.js",
  "./lib/backup.js",
  "./lib/slides.js",
  "./lib/webpage.js",
  "./lib/offline.js",
  "./lib/ai.js",
  "./lib/guiding.js",
  "./lib/triggers.js",
  "./lib/resources.js",
  "./lib/display.js",
  "./lib/layout.js",
  "./lib/sync.js",
  "./lib/update.js",
  "./vendor/pdfjs/pdf.min.js",
  "./vendor/pdfjs/pdf.worker.min.js",
  "./vendor/pdfjs/standard_fonts/FoxitDingbats.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitFixed.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitSerif.pfb",
  "./vendor/pdfjs/standard_fonts/FoxitSymbol.pfb",
  "./vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf",
  "./vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf",
  "./vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf",
  "./vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf",
  "./icons/favicon-32.png",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING" || event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  // Never cache POST (or any non-GET). Transcription requests must reach the network.
  if (request.method !== "GET") return;
  // API routes stay network-only, including GET /api/health.

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;
  // Keep /api/* on the network. GitHub Pages has no functions, and a cached
  // shell response would hide the 405 that the app turns into a Vercel link.
  if (url.pathname.includes("/api/") || url.pathname.endsWith("/api")) return;

  event.respondWith(fromCache(request));
});

async function fromCache(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  try {
    return await fetch(request);
  } catch (error) {
    if (request.mode === "navigate") {
      const fallback = await cache.match("./index.html", { ignoreSearch: true });
      if (fallback) return fallback;
    }
    throw error;
  }
}

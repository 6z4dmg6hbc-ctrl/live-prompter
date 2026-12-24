const UNSAFE_SCHEMES = /^(javascript|file|data|blob|about|vbscript):/i;

export function corsBlockedMessage(url) {
  const target = url ? ` (${url})` : "";
  return `This website blocked Live Prompter from reading the page${target}. Live Prompter is a website, and many sites do not allow another site to load their pages. Copy the text and paste it, or save the page as a PDF and add that file.`;
}

export function normalizeWebpageUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return { ok: false, message: "Enter a webpage link." };
  if (UNSAFE_SCHEMES.test(raw)) {
    return { ok: false, message: "Use an http or https webpage link." };
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, message: "That webpage link is not valid." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: "Use an http or https webpage link." };
  }
  return { ok: true, url: parsed.href };
}

function decodeEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function attr(tag, name) {
  const match = String(tag).match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? decodeEntities(match[2] || match[3] || match[4] || "") : "";
}

export function htmlToReadableText(source) {
  return decodeEntities(
    String(source || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h\d|div|li|tr|section|article|header|footer)>/gi, "\n\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function extractWebpage(html, sourceUrl) {
  const source = String(html || "");
  const og = source.match(/<meta\b[^>]*>/gi) || [];
  let title = "";
  for (const tag of og) {
    const property = attr(tag, "property") || attr(tag, "name");
    if (/^(og:title|twitter:title)$/i.test(property)) {
      title = attr(tag, "content").trim();
      if (title) break;
    }
  }
  if (!title) {
    const match = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    title = htmlToReadableText(match?.[1] || "").trim();
  }
  if (!title) {
    try {
      title = new URL(sourceUrl).hostname;
    } catch {
      title = "Webpage";
    }
  }
  const text = htmlToReadableText(source);
  return { title, text, sourceUrl };
}

export function webpageFileName(title) {
  const clean = String(title || "Webpage")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "Webpage";
  return `${clean}.txt`;
}

export async function fetchWebpage(value, options = {}) {
  const normalized = normalizeWebpageUrl(value);
  if (!normalized.ok) return normalized;
  const online = options.online ?? globalThis.navigator?.onLine;
  if (online === false) {
    return {
      ok: false,
      reason: "offline",
      message: "You're offline, so Live Prompter cannot load that webpage. Connect to the internet, or paste the text.",
    };
  }
  if (typeof options.serverFetch === "function") {
    try {
      const remote = await options.serverFetch(normalized.url);
      if (remote?.ok && remote.text) {
        return {
          ok: true,
          title: remote.title || "Webpage",
          text: remote.text,
          sourceUrl: remote.url || normalized.url,
          fileName: webpageFileName(remote.title || "Webpage"),
        };
      }
    } catch (error) {
      if (error?.status === 405) throw error;
      // Fall through to a direct browser fetch when the server helper is missing.
    }
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  let response;
  try {
    response = await fetchImpl(normalized.url, {
      method: "GET",
      redirect: "follow",
      credentials: "omit",
      headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8" },
    });
  } catch {
    return { ok: false, reason: "cors", url: normalized.url, message: corsBlockedMessage(normalized.url) };
  }
  if (!response?.ok) {
    return {
      ok: false,
      reason: "http",
      message: `That webpage returned ${response?.status || "an error"}. Copy the text and paste it, or save the page as a PDF and add that file.`,
    };
  }
  const html = await response.text();
  const extracted = extractWebpage(html, normalized.url);
  if (!extracted.text) {
    return {
      ok: false,
      reason: "empty",
      message: "That webpage had no readable text. Copy the text and paste it, or save the page as a PDF and add that file.",
    };
  }
  return { ok: true, ...extracted, fileName: webpageFileName(extracted.title) };
}

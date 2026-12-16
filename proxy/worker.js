/**
 * Optional CORS proxy. Live Prompter does not require this for Grok.
 * Checked 16 Dec 2026: https://api.x.ai already answers browsers with
 * Access-Control-Allow-Origin: *.
 *
 * Deploy this on your own Cloudflare account only if you point Settings at a
 * server that blocks the browser. Set the app's connection address to
 * https://YOUR-WORKER.workers.dev/v1
 *
 * The worker forwards the Authorization header, so it can see the API key.
 * Use your own worker. Do not send the key through someone else's.
 */
const UPSTREAM = "https://api.x.ai";
const ALLOWED_ORIGIN = "*";

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
    };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST" && request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: cors });
    }
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, UPSTREAM);
    const headers = new Headers(request.headers);
    headers.delete("host");
    const response = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === "GET" ? undefined : request.body,
    });
    const out = new Headers(response.headers);
    for (const [key, value] of Object.entries(cors)) out.set(key, value);
    return new Response(response.body, { status: response.status, headers: out });
  },
};

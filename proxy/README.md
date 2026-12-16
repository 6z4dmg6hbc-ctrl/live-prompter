# Optional proxy

You do not need this for Grok. On 16 December 2026, `https://api.x.ai/v1/chat/completions` answered a browser-style request with `Access-Control-Allow-Origin: *`. Safari can call Grok directly. Leave the connection address as `https://api.x.ai/v1`.

Use this only if you point Live Prompter at some other address that blocks the phone, or if Grok later stops allowing browsers.

The worker forwards your key. Deploy your own. Do not use a proxy you did not set up.

## Deploy on Cloudflare

1. Create a free account at [https://dash.cloudflare.com](https://dash.cloudflare.com).
2. Open **Workers & Pages**, then **Create**, then **Start with Hello World** (or any empty worker).
3. Replace the worker code with the contents of `worker.js` in this folder.
4. Deploy. Cloudflare gives you an address like `https://live-prompter-proxy.YOURNAME.workers.dev`.
5. In Live Prompter, open Settings and set **Connection address** to `https://live-prompter-proxy.YOURNAME.workers.dev/v1`.
6. Leave the model as `grok-4.7` and keep your Grok key in **Grok API key**.
7. Tap **Test Grok**.

To limit the proxy to your page, change `ALLOWED_ORIGIN` in `worker.js` from `"*"` to `https://YOURNAME.github.io` before you deploy.

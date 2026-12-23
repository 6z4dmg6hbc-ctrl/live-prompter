export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function envOf(env) {
  return env || globalThis.process?.env || {};
}

export function healthPayload(env = envOf()) {
  return {
    ok: true,
    aiConfigured: Boolean(env.XAI_API_KEY),
    botPrepConfigured: Boolean(env.PROMPTER_WEBHOOK_URL && env.PROMPTER_WEBHOOK_KEY),
    blobConfigured: Boolean(env.BLOB_READ_WRITE_TOKEN),
    passcodeRequired: Boolean(env.APP_PASSCODE),
  };
}

export function requirePasscode(request, env = envOf()) {
  const expected = String(env.APP_PASSCODE || "");
  if (!expected) return null;
  const got = request.headers.get("x-app-passcode") || "";
  if (got !== expected) {
    return json({ ok: false, error: "Passcode required." }, 401);
  }
  return null;
}

export async function readJson(request, maxBytes = 200_000) {
  const raw = await request.text();
  if (raw.length > maxBytes) {
    return { ok: false, response: json({ ok: false, error: "Request is too large." }, 413) };
  }
  if (!raw.trim()) return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(raw) };
  } catch {
    return { ok: false, response: json({ ok: false, error: "Send JSON." }, 400) };
  }
}

export function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

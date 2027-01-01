import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { normalizeGuidingQuestions } from "../guiding.js";
import { beatTriggersFromCallback } from "../triggers.js";
import { clip, envOf, json, readJson, requirePasscode } from "./http.js";
import { isMissingBlobError, createPrepStore } from "./prep-store.js";
import { assertPublicUrl } from "./ssrf.js";

const MAX_PREP_CHARS = 40_000;
const MAX_BODY_BYTES = 220_000;
const MAX_MARKDOWN_CHARS = 80_000;

export { isMissingBlobError };

function hashToken(token) {
  return createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function tokensMatch(got, expectedHash) {
  const left = Buffer.from(hashToken(got), "hex");
  const right = Buffer.from(String(expectedHash || ""), "hex");
  if (!expectedHash || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function newId(bytes = 16) {
  return randomBytes(bytes).toString("hex");
}

function requestOrigin(request) {
  const url = new URL(request.url);
  const proto = String(request.headers.get("x-forwarded-proto") || url.protocol.replace(/:$/, "")).split(",")[0].trim();
  const host = String(request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host)
    .split(",")[0]
    .trim();
  return `${proto}://${host}`;
}

function jobKeys(jobId) {
  return {
    state: `prep-jobs/${jobId}/state.json`,
    payload: `prep-jobs/${jobId}/payload.json`,
  };
}

function safeJobId(value) {
  const id = String(value || "").trim();
  return /^[a-f0-9]{16,64}$/i.test(id) ? id : "";
}

function documentsPayload(documents) {
  const list = Array.isArray(documents) ? documents : [];
  const kept = [];
  let used = 0;
  for (const doc of list) {
    const name = clip(doc?.name || doc?.fileName || "Notes", 120);
    const text = String(doc?.text || "").trim();
    if (!text) continue;
    used += text.length;
    if (used > MAX_PREP_CHARS) return null;
    kept.push({ name, text });
  }
  return kept;
}

function normalizeWebhookUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return "";
    return url.href;
  } catch {
    return "";
  }
}

export const WEBHOOK_401_ERROR =
  "The Grok Bot webhook returned 401 — check your Webhook key in Settings, or switch Prep AI mode to Direct xAI API.";

function webhookFailureMessage(status) {
  if (Number(status) === 401) return WEBHOOK_401_ERROR;
  return `The Grok Bot webhook returned ${status}.`;
}

async function readStoredJson(store, key) {
  try {
    const raw = await store.get(key);
    if (raw == null) return null;
    return JSON.parse(raw);
  } catch (error) {
    if (isMissingBlobError(error)) return null;
    throw error;
  }
}

async function loadJob(store, jobId) {
  if (!jobId) return { missing: true };
  const keys = jobKeys(jobId);
  const state = await readStoredJson(store, keys.state);
  if (!state) return { missing: true };
  return { keys, state };
}

function storeOf(deps, env) {
  return deps.store || createPrepStore({ env, tmpDir: deps.tmpDir, blobImpl: deps.blobImpl });
}

async function createJob(request, deps, env) {
  const denied = requirePasscode(request, env);
  if (denied) return denied;
  const parsed = await readJson(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;

  const documents = documentsPayload(parsed.body?.documents);
  if (documents == null) {
    return json({ ok: false, error: "These notes are too long for one organize pass. The app will split them and try again." }, 413);
  }
  if (!documents.length) return json({ ok: false, error: "Add Ordered material before organizing it." }, 400);

  const rawWebhookUrl = String(env.PROMPTER_WEBHOOK_URL || "").trim() || String(parsed.body?.webhookUrl || "").trim();
  const webhookUrl = normalizeWebhookUrl(rawWebhookUrl);
  const webhookKey = String(env.PROMPTER_WEBHOOK_KEY || "").trim() || String(parsed.body?.webhookKey || "").trim();
  const trimmedWebhookKey = webhookKey.slice(0, 400);
  if (rawWebhookUrl && !webhookUrl) {
    return json({ ok: false, error: "Use an https Grok Bot webhook URL." }, 400);
  }
  if (!webhookUrl || !trimmedWebhookKey) {
    return json({ ok: false, error: "Add a Grok Bot webhook URL and key, or set them on Vercel." }, 503);
  }
  const allowed = await assertPublicUrl(webhookUrl, deps.lookupImpl);
  if (!allowed.ok) return json({ ok: false, error: "Use an https Grok Bot webhook URL." }, 400);

  const jobId = newId(16);
  const callbackToken = newId(24);
  const readToken = newId(24);
  const createdAt = new Date().toISOString();
  const payload = {
    goal: clip(parsed.body?.goal, 400),
    audience: clip(parsed.body?.audience, 400),
    language: clip(parsed.body?.language, 12) || "en",
    includeGuidingQuestions: parsed.body?.includeGuidingQuestions === true,
    includeTriggerKeywords: parsed.body?.includeTriggerKeywords === true,
    documents,
  };
  const state = {
    id: jobId,
    status: "processing",
    createdAt,
    readTokenHash: hashToken(readToken),
    callbackTokenHash: hashToken(callbackToken),
  };
  const store = storeOf(deps, env);
  const keys = jobKeys(jobId);
  await store.put(keys.payload, JSON.stringify(payload));
  await store.put(keys.state, JSON.stringify(state));

  const origin = requestOrigin(request);
  const payloadUrl = `${origin}/api/prep-jobs?id=${jobId}&action=payload&token=${callbackToken}`;
  const callbackUrl = `${origin}/api/prep-jobs?id=${jobId}&action=callback`;
  const bridge = { bridge: true, jobId, payloadUrl, callbackUrl, callbackToken };
  const bridgeBody = JSON.stringify(bridge);
  if (Buffer.byteLength(bridgeBody, "utf8") >= 2048) {
    return json({ ok: false, error: "The Grok Bot bridge payload was too large." }, 500);
  }

  const fetchImpl = deps.fetchImpl || fetch;
  let webhookResponse;
  try {
    webhookResponse = await fetchImpl(allowed.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${trimmedWebhookKey}`,
        "Content-Type": "application/json",
      },
      body: bridgeBody,
    });
  } catch {
    await store.put(keys.state, JSON.stringify({ ...state, status: "error", error: "The Grok Bot webhook could not be reached." }));
    return json({ ok: false, error: "The Grok Bot webhook could not be reached." }, 502);
  }
  if (!webhookResponse.ok) {
    const error = webhookFailureMessage(webhookResponse.status);
    await store.put(keys.state, JSON.stringify({ ...state, status: "error", error }));
    return json({ ok: false, error }, 502);
  }

  return json({ ok: true, jobId, readToken, status: "processing" });
}

async function pollJob(request, deps, env) {
  const url = new URL(request.url);
  const jobId = safeJobId(url.searchParams.get("id"));
  const token = url.searchParams.get("token") || "";
  const store = storeOf(deps, env);
  const loaded = await loadJob(store, jobId);
  if (loaded.missing) return json({ ok: false, error: "Prep job not found." }, 404);
  if (!tokensMatch(token, loaded.state.readTokenHash)) return json({ ok: false, error: "Read token required." }, 401);
  const body = { ok: true, jobId, status: loaded.state.status };
  if (loaded.state.title) body.title = loaded.state.title;
  if (loaded.state.markdown) body.markdown = loaded.state.markdown;
  if (Array.isArray(loaded.state.guidingQuestions)) body.guidingQuestions = loaded.state.guidingQuestions;
  if (Array.isArray(loaded.state.beatTriggers)) body.beatTriggers = loaded.state.beatTriggers;
  if (loaded.state.error) body.error = loaded.state.error;
  return json(body);
}

async function downloadPayload(request, deps, env) {
  const url = new URL(request.url);
  const jobId = safeJobId(url.searchParams.get("id"));
  const token = url.searchParams.get("token") || "";
  const store = storeOf(deps, env);
  const loaded = await loadJob(store, jobId);
  if (loaded.missing) return json({ ok: false, error: "Prep job not found." }, 404);
  if (!tokensMatch(token, loaded.state.callbackTokenHash)) {
    return json({ ok: false, error: "Callback token required." }, 401);
  }
  const payload = await readStoredJson(store, loaded.keys.payload);
  if (!payload) return json({ ok: false, error: "Prep job not found." }, 404);
  return json(payload);
}

async function finishJob(request, deps, env) {
  const url = new URL(request.url);
  const jobId = safeJobId(url.searchParams.get("id"));
  const header = request.headers.get("authorization") || "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  const store = storeOf(deps, env);
  const loaded = await loadJob(store, jobId);
  if (loaded.missing) return json({ ok: false, error: "Prep job not found." }, 404);
  if (!tokensMatch(token, loaded.state.callbackTokenHash)) {
    return json({ ok: false, error: "Callback token required." }, 401);
  }
  const parsed = await readJson(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const errorText = clip(parsed.body?.error, 400);
  const next = errorText
    ? { ...loaded.state, status: "error", error: errorText }
    : {
        ...loaded.state,
        status: "done",
        title: clip(parsed.body?.title, 160) || "AI organized beats",
        markdown: clip(parsed.body?.markdown, MAX_MARKDOWN_CHARS),
        guidingQuestions: normalizeGuidingQuestions(parsed.body?.guidingQuestions),
        beatTriggers: beatTriggersFromCallback(parsed.body),
      };
  if (next.status === "done" && !next.markdown) {
    return json({ ok: false, error: "Send markdown or an error." }, 400);
  }
  await store.put(loaded.keys.state, JSON.stringify(next));
  return json({ ok: true });
}

export async function handlePrepJobs(request, deps = {}) {
  const env = envOf(deps.env);
  try {
    const url = new URL(request.url);
    const action = url.searchParams.get("action") || "";
    if (request.method === "POST" && action === "callback") return finishJob(request, deps, env);
    if (request.method === "POST" && !action) return createJob(request, deps, env);
    if (request.method === "GET" && action === "payload") return downloadPayload(request, deps, env);
    if (request.method === "GET" && !action) return pollJob(request, deps, env);
    return json({ ok: false, error: "Use GET or POST." }, 405);
  } catch (error) {
    if (isMissingBlobError(error)) return json({ ok: false, error: "Prep job not found." }, 404);
    return json({ ok: false, error: error.message || "Prep job failed." }, error.status || 500);
  }
}

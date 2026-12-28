import { parseLibraryBackup } from "../backup.js";
import { clip, envOf, json, readJson, requirePasscode } from "./http.js";
import { createPrepStore } from "./prep-store.js";

export const LIBRARY_BLOB_KEY = "library/snapshot.json";
const MAX_LIBRARY_BYTES = 8_000_000;
const SECRET_KEYS = new Set([
  "sttApiKey",
  "xaiApiKey",
  "apiKey",
  "XAI_API_KEY",
  "webhookKey",
  "webhookUrl",
  "passcode",
  "aiPasscode",
  "appPasscode",
  "APP_PASSCODE",
  "PROMPTER_WEBHOOK_KEY",
  "BLOB_READ_WRITE_TOKEN",
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function stripSnapshotSecrets(value) {
  if (Array.isArray(value)) return value.map((item) => stripSnapshotSecrets(item));
  if (!isPlainObject(value)) return value;
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) continue;
    next[key] = stripSnapshotSecrets(item);
  }
  return next;
}

function snapshotFromBody(body) {
  if (isPlainObject(body?.snapshot)) return body.snapshot;
  if (isPlainObject(body) && (body.format || body.sets || body.files || body.chunks)) return body;
  return null;
}

function sanitizePreferences(preferences) {
  if (!isPlainObject(preferences)) return undefined;
  const clean = stripSnapshotSecrets(preferences);
  const next = {};
  for (const [key, value] of Object.entries(clean)) {
    if (typeof value === "string") next[key] = clip(value, 400);
    else if (typeof value === "number" || typeof value === "boolean") next[key] = value;
    else if (isPlainObject(value)) next[key] = stripSnapshotSecrets(value);
  }
  return next;
}

export function validateLibrarySnapshot(input) {
  const parsed = parseLibraryBackup(input);
  if (!parsed.ok) return parsed;
  const snapshot = stripSnapshotSecrets(parsed.backup);
  if (snapshot.preferences) snapshot.preferences = sanitizePreferences(snapshot.preferences);
  return { ok: true, snapshot };
}

function storeOf(deps, env) {
  if (deps.store) return deps.store;
  if (!env.BLOB_READ_WRITE_TOKEN) return null;
  return createPrepStore({ env, tmpDir: deps.tmpDir, blobImpl: deps.blobImpl });
}

async function readStoredSnapshot(store) {
  const raw = await store.get(LIBRARY_BLOB_KEY);
  if (raw == null || raw === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function handleLibrary(request, deps = {}) {
  const env = envOf(deps.env);
  const denied = requirePasscode(request, env);
  if (denied) return denied;

  if (request.method !== "GET" && request.method !== "PUT" && request.method !== "POST") {
    return json({ ok: false, error: "Use GET or PUT." }, 405);
  }

  const store = storeOf(deps, env);
  if (!store) return json({ ok: true, available: false });

  if (request.method === "GET") {
    const stored = await readStoredSnapshot(store);
    if (!stored?.snapshot) {
      return json({ ok: true, available: true, snapshot: null, updatedAt: null });
    }
    return json({
      ok: true,
      available: true,
      snapshot: stripSnapshotSecrets(stored.snapshot),
      updatedAt: stored.updatedAt || null,
    });
  }

  const parsed = await readJson(request, MAX_LIBRARY_BYTES);
  if (!parsed.ok) return parsed.response;
  const incoming = snapshotFromBody(parsed.body);
  const validated = validateLibrarySnapshot(incoming);
  if (!validated.ok) return json({ ok: false, error: validated.message }, 400);

  const updatedAt = new Date().toISOString();
  const record = {
    updatedAt,
    snapshot: validated.snapshot,
  };
  await store.put(LIBRARY_BLOB_KEY, JSON.stringify(record));
  return json({ ok: true, updatedAt });
}

import { isStaticPagesHost, apiHeaders } from "./ai.js";
import { BACKUP_FORMAT, BACKUP_VERSION, buildLibraryBackup, parseLibraryBackup, restoreLibraryBackup } from "./backup.js";
import { listAllFiles, listSets, loadChunks, putSet, replaceFile, setLane } from "./db.js";
import { loadSettings, saveSettings } from "./settings.js";

export const SYNC_UPDATED_AT_KEY = "lp.syncUpdatedAt";
export const SYNC_DIRTY_KEY = "lp.syncDirty";
export const SYNC_DEBOUNCE_MS = 800;

const SECRET_SETTING_KEYS = new Set(["sttApiKey", "xaiApiKey", "apiKey", "webhookKey", "passcode", "aiPasscode"]);

function laneOf(set) {
  return setLane(set);
}

function stampOf(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function setStamp(set, files = []) {
  const fileTimes = files.filter((file) => file.setId === set.id).map((file) => stampOf(file.addedAt));
  return Math.max(stampOf(set.updatedAt), stampOf(set.createdAt), ...fileTimes, 0);
}

function isDefaultEmptySet(set) {
  const name = String(set?.name || "").trim();
  if (laneOf(set) === "clues") return !name || name === "Clues";
  return !name || name === "This talk";
}

export function libraryHasContent(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return false;
  if (Array.isArray(snapshot.files) && snapshot.files.length) return true;
  if (Array.isArray(snapshot.chunks) && snapshot.chunks.length) return true;
  const sets = Array.isArray(snapshot.sets) ? snapshot.sets : [];
  if (sets.some((set) => Array.isArray(set.guidingQuestions) && set.guidingQuestions.length)) return true;
  if (sets.some((set) => Array.isArray(set.beatTriggers) && set.beatTriggers.length)) return true;
  if (sets.some((set) => !isDefaultEmptySet(set))) return true;
  return false;
}

export function planLibrarySync({ localEmpty, cloudEmpty, dirty, lastSyncedAt, cloudUpdatedAt } = {}) {
  if (localEmpty && !cloudEmpty) return "pull";
  if (!localEmpty && cloudEmpty) return "push";
  if (localEmpty && cloudEmpty) return "none";
  const cloudChanged = Boolean(cloudUpdatedAt) && cloudUpdatedAt !== lastSyncedAt;
  if (dirty && cloudChanged) return "merge";
  if (dirty) return "push";
  if (cloudChanged) return "pull";
  if (!lastSyncedAt && !localEmpty && !cloudEmpty) return "merge";
  return "none";
}

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function findMatchingSet(sets, incoming) {
  const byId = sets.find((set) => set.id === incoming.id);
  if (byId) return byId;
  return sets.find((set) => set.name === incoming.name && laneOf(set) === laneOf(incoming)) || null;
}

export function mergeLibrarySnapshots(localInput, cloudInput) {
  const local = localInput && typeof localInput === "object" ? localInput : snapshotEmpty();
  const cloud = cloudInput && typeof cloudInput === "object" ? cloudInput : snapshotEmpty();
  const sets = [];
  const files = [];
  const chunks = [];
  const setMap = new Map();

  function takeSet(incoming, incomingFiles, preferIncoming) {
    const match = findMatchingSet(sets, incoming);
    if (!match) {
      const record = clone(incoming);
      sets.push(record);
      setMap.set(incoming.id, record.id);
      return record;
    }
    setMap.set(incoming.id, match.id);
    const matchStamp = setStamp(match, files);
    const incomingStamp = setStamp(incoming, incomingFiles);
    if (preferIncoming || incomingStamp > matchStamp) {
      match.name = incoming.name || match.name;
      match.lane = laneOf(incoming);
      match.updatedAt = Math.max(stampOf(match.updatedAt), stampOf(incoming.updatedAt), incomingStamp);
      if (Array.isArray(incoming.guidingQuestions) && incoming.guidingQuestions.length) {
        match.guidingQuestions = clone(incoming.guidingQuestions);
      }
      if (Array.isArray(incoming.beatTriggers) && incoming.beatTriggers.length) {
        match.beatTriggers = clone(incoming.beatTriggers);
      }
      if (Array.isArray(incoming.beatSources) && incoming.beatSources.length) {
        match.beatSources = clone(incoming.beatSources);
      }
    } else {
      if (
        Array.isArray(incoming.guidingQuestions) &&
        incoming.guidingQuestions.length &&
        !(Array.isArray(match.guidingQuestions) && match.guidingQuestions.length)
      ) {
        match.guidingQuestions = clone(incoming.guidingQuestions);
      }
      if (
        Array.isArray(incoming.beatTriggers) &&
        incoming.beatTriggers.length &&
        !(Array.isArray(match.beatTriggers) && match.beatTriggers.length)
      ) {
        match.beatTriggers = clone(incoming.beatTriggers);
      }
      if (
        Array.isArray(incoming.beatSources) &&
        incoming.beatSources.length &&
        !(Array.isArray(match.beatSources) && match.beatSources.length)
      ) {
        match.beatSources = clone(incoming.beatSources);
      }
    }
    return match;
  }

  for (const set of local.sets || []) takeSet(set, local.files || [], false);
  for (const set of cloud.sets || []) {
    const localMatch = findMatchingSet(local.sets || [], set);
    const preferCloud = localMatch ? setStamp(set, cloud.files || []) > setStamp(localMatch, local.files || []) : true;
    takeSet(set, cloud.files || [], preferCloud);
  }

  function takeFiles(source) {
    for (const incoming of source.files || []) {
      const targetSetId = setMap.get(incoming.setId) || incoming.setId;
      const existing = files.find((file) => file.setId === targetSetId && (file.id === incoming.id || file.name === incoming.name));
      const incomingChunks = (source.chunks || []).filter((chunk) => chunk.fileId === incoming.id);
      if (!existing) {
        const fileId = incoming.id;
        files.push({ ...clone(incoming), id: fileId, setId: targetSetId });
        for (const chunk of incomingChunks) chunks.push({ ...clone(chunk), setId: targetSetId, fileId });
        continue;
      }
      if (stampOf(incoming.addedAt) > stampOf(existing.addedAt)) {
        existing.addedAt = incoming.addedAt;
        existing.sourceUrl = incoming.sourceUrl || existing.sourceUrl;
        if (Number.isFinite(Number(incoming.priority))) existing.priority = Number(incoming.priority);
        for (let index = chunks.length - 1; index >= 0; index -= 1) {
          if (chunks[index].fileId === existing.id) chunks.splice(index, 1);
        }
        for (const chunk of incomingChunks) chunks.push({ ...clone(chunk), setId: targetSetId, fileId: existing.id });
      }
    }
  }

  takeFiles(local);
  takeFiles(cloud);

  const newer = stampOf(Date.parse(cloud.exportedAt)) >= stampOf(Date.parse(local.exportedAt)) ? cloud : local;
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    metadata: clone(newer.metadata || local.metadata || cloud.metadata || {}),
    preferences: clone(newer.preferences || local.preferences || cloud.preferences || undefined),
    sets,
    files,
    chunks,
  };
}

function snapshotEmpty() {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    metadata: {},
    sets: [],
    files: [],
    chunks: [],
  };
}

export function nonSecretPreferences(settings = {}) {
  const next = {};
  for (const [key, value] of Object.entries(settings || {})) {
    if (SECRET_SETTING_KEYS.has(key)) continue;
    next[key] = value;
  }
  return next;
}

export async function buildSyncSnapshot(db, metadata = {}, settings = {}) {
  const backup = await buildLibraryBackup(db, metadata);
  backup.preferences = nonSecretPreferences(settings);
  return backup;
}

export async function applyLibrarySnapshot(db, snapshot) {
  const parsed = snapshot?.format === BACKUP_FORMAT ? { ok: true, backup: snapshot } : parseLibraryBackup(snapshot);
  if (!parsed.ok) return parsed;
  const backup = parsed.backup;
  const restored = await restoreLibraryBackup(db, backup);
  if (!restored.ok) return restored;

  const localSets = await listSets(db);
  const localFiles = await listAllFiles(db);
  for (const incoming of backup.sets || []) {
    const match = findMatchingSet(localSets, incoming);
    if (!match) continue;
    const incomingStamp = setStamp(incoming, backup.files || []);
    const localStamp = setStamp(match, localFiles);
    let changed = false;
    if (incomingStamp >= localStamp && Array.isArray(incoming.guidingQuestions) && incoming.guidingQuestions.length) {
      match.guidingQuestions = incoming.guidingQuestions;
      changed = true;
    }
    if (incomingStamp >= localStamp && Array.isArray(incoming.beatTriggers) && incoming.beatTriggers.length) {
      match.beatTriggers = incoming.beatTriggers;
      changed = true;
    }
    if (incoming.updatedAt && stampOf(incoming.updatedAt) >= stampOf(match.updatedAt)) {
      match.updatedAt = incoming.updatedAt;
      changed = true;
    }
    if (changed) await putSet(db, match);
  }

  const filesBySetName = new Map(localFiles.map((file) => [`${file.setId}::${file.name}`, file]));
  const setIdMap = new Map();
  for (const incoming of backup.sets || []) {
    const match = findMatchingSet(await listSets(db), incoming);
    if (match) setIdMap.set(incoming.id, match.id);
  }
  for (const incoming of backup.files || []) {
    const targetSetId = setIdMap.get(incoming.setId);
    if (!targetSetId) continue;
    const local = filesBySetName.get(`${targetSetId}::${incoming.name}`);
    if (!local || stampOf(incoming.addedAt) <= stampOf(local.addedAt)) continue;
    const chunks = (backup.chunks || [])
      .filter((chunk) => chunk.fileId === incoming.id)
      .map((chunk) => ({ ...chunk, setId: targetSetId, fileId: local.id }));
    await replaceFile(db, {
      ...local,
      addedAt: incoming.addedAt,
      sourceUrl: incoming.sourceUrl || local.sourceUrl,
      priority: Number.isFinite(Number(incoming.priority)) ? Number(incoming.priority) : local.priority,
    }, chunks);
  }

  return { ...restored, metadata: backup.metadata || {}, preferences: backup.preferences || null };
}

export function markLibraryDirty(storage = globalThis.localStorage) {
  try {
    storage?.setItem(SYNC_DIRTY_KEY, "1");
  } catch {
    // A private window can refuse storage. Local notes still save.
  }
}

export function clearLibraryDirty(storage = globalThis.localStorage) {
  try {
    storage?.removeItem(SYNC_DIRTY_KEY);
  } catch {
    // Ignore storage failures after a successful sync.
  }
}

export function readSyncUpdatedAt(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(SYNC_UPDATED_AT_KEY) || null;
  } catch {
    return null;
  }
}

export function writeSyncUpdatedAt(storage, updatedAt) {
  try {
    if (updatedAt) storage?.setItem(SYNC_UPDATED_AT_KEY, String(updatedAt));
  } catch {
    // Ignore storage failures after a successful sync.
  }
}

export function isLibraryDirty(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(SYNC_DIRTY_KEY) === "1";
  } catch {
    return false;
  }
}

export function formatSyncStatus({ state, updatedAt, now = Date.now() } = {}) {
  if (state === "syncing") return "Syncing...";
  if (state === "offline") return "Offline — saved locally";
  if (state === "static") return "Unavailable on static host";
  if (state === "unavailable") return "Cloud sync unavailable";
  if (state === "synced") {
    const then = Date.parse(updatedAt);
    if (!Number.isFinite(then) || now - then < 45_000) return "Synced · Just now";
    const minutes = Math.round((now - then) / 60_000);
    if (minutes < 60) return `Synced · ${minutes} min ago`;
    return "Synced";
  }
  return "Cloud sync";
}

async function readJsonResponse(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export async function runLibrarySync({
  db,
  storage = globalThis.localStorage,
  hostname = globalThis.location?.hostname || "",
  online = globalThis.navigator?.onLine !== false,
  fetchImpl = fetch,
  passcode = "",
  metadata = {},
  settings,
  force = false,
} = {}) {
  if (isStaticPagesHost(hostname)) {
    return { ok: true, skipped: true, action: "skip", status: formatSyncStatus({ state: "static" }) };
  }
  if (online === false) {
    return { ok: true, skipped: true, action: "skip", status: formatSyncStatus({ state: "offline" }) };
  }

  const headers = apiHeaders(passcode);
  let cloud;
  try {
    const response = await fetchImpl("./api/library", { method: "GET", headers, cache: "no-store" });
    if (response.status === 404 || response.status === 405) {
      return { ok: true, skipped: true, action: "skip", status: formatSyncStatus({ state: "unavailable" }) };
    }
    cloud = await readJsonResponse(response);
    if (!response.ok || cloud.ok === false) {
      return { ok: false, skipped: true, action: "skip", status: formatSyncStatus({ state: "unavailable" }) };
    }
  } catch {
    return { ok: true, skipped: true, action: "skip", status: formatSyncStatus({ state: online ? "unavailable" : "offline" }) };
  }

  if (cloud.available === false) {
    return { ok: true, skipped: true, action: "skip", status: formatSyncStatus({ state: "unavailable" }) };
  }

  const localSnapshot = await buildSyncSnapshot(db, metadata, settings || loadSettings(storage));
  const localEmpty = !libraryHasContent(localSnapshot);
  const cloudEmpty = !cloud.snapshot || !libraryHasContent(cloud.snapshot);
  const dirty = force ? isLibraryDirty(storage) || !localEmpty : isLibraryDirty(storage);
  const action = planLibrarySync({
    localEmpty,
    cloudEmpty,
    dirty: force && !localEmpty && cloudEmpty ? true : dirty,
    lastSyncedAt: readSyncUpdatedAt(storage),
    cloudUpdatedAt: cloud.updatedAt || null,
  });

  if (action === "none") {
    if (cloud.updatedAt) writeSyncUpdatedAt(storage, cloud.updatedAt);
    clearLibraryDirty(storage);
    return {
      ok: true,
      action,
      snapshot: localSnapshot,
      updatedAt: cloud.updatedAt || readSyncUpdatedAt(storage),
      status: formatSyncStatus({ state: "synced", updatedAt: cloud.updatedAt || new Date().toISOString() }),
    };
  }

  let nextSnapshot = localSnapshot;
  let pulled = false;
  if (action === "pull") {
    const applied = await applyLibrarySnapshot(db, cloud.snapshot);
    if (!applied.ok) return { ok: false, action, status: applied.message };
    nextSnapshot = cloud.snapshot;
    pulled = true;
  } else if (action === "merge") {
    nextSnapshot = mergeLibrarySnapshots(localSnapshot, cloud.snapshot);
    const applied = await applyLibrarySnapshot(db, nextSnapshot);
    if (!applied.ok) return { ok: false, action, status: applied.message };
    nextSnapshot = await buildSyncSnapshot(db, metadata, settings || loadSettings(storage));
    pulled = true;
  }

  let updatedAt = cloud.updatedAt || null;
  if (action === "push" || action === "merge") {
    const payload = action === "merge" ? nextSnapshot : await buildSyncSnapshot(db, metadata, settings || loadSettings(storage));
    try {
      const response = await fetchImpl("./api/library", {
        method: "PUT",
        headers,
        cache: "no-store",
        body: JSON.stringify({ snapshot: payload }),
      });
      const body = await readJsonResponse(response);
      if (!response.ok || body.ok === false) {
        return { ok: false, action, status: formatSyncStatus({ state: "unavailable" }) };
      }
      updatedAt = body.updatedAt || new Date().toISOString();
    } catch {
      return { ok: false, action, status: formatSyncStatus({ state: "offline" }) };
    }
  }

  if (updatedAt) writeSyncUpdatedAt(storage, updatedAt);
  clearLibraryDirty(storage);
  return {
    ok: true,
    action,
    pulled,
    snapshot: nextSnapshot,
    metadata: nextSnapshot?.metadata || cloud.snapshot?.metadata || {},
    preferences: nextSnapshot?.preferences || cloud.snapshot?.preferences || null,
    updatedAt,
    status: formatSyncStatus({ state: "synced", updatedAt: updatedAt || new Date().toISOString() }),
  };
}

export function applySyncedPreferences(storage, preferences) {
  if (!preferences || typeof preferences !== "object") return loadSettings(storage);
  const patch = nonSecretPreferences(preferences);
  return saveSettings(storage, patch);
}

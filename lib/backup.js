import { insertFile, listAllChunks, listAllFiles, listSets, putSet } from "./db.js";

export const BACKUP_FORMAT = "live-prompter-library";
export const BACKUP_VERSION = 1;

function pad(value) {
  return String(value).padStart(2, "0");
}

export function backupFilename(date = new Date()) {
  return `live-prompter-library-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.json`;
}

export async function buildLibraryBackup(db, metadata = {}) {
  const sets = await listSets(db);
  const files = await listAllFiles(db);
  const chunks = await listAllChunks(db);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    metadata: {
      activeSetId: metadata.activeSetId || null,
      activeCluesSetId: metadata.activeCluesSetId || null,
      includedSetIds: Array.isArray(metadata.includedSetIds) ? metadata.includedSetIds.filter(Boolean) : [],
      includedCluesSetIds: Array.isArray(metadata.includedCluesSetIds) ? metadata.includedCluesSetIds.filter(Boolean) : [],
      cluesMaterial: metadata.cluesMaterial === "own" ? "own" : "same",
      prep: {
        goal: String(metadata.prep?.goal || ""),
        audience: String(metadata.prep?.audience || ""),
      },
    },
    sets,
    files,
    chunks,
  };
}

function asBackup(input) {
  if (input && typeof input === "object" && !Array.isArray(input)) return input;
  if (typeof input !== "string") return null;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

export function parseLibraryBackup(input) {
  const data = asBackup(input);
  if (!data) {
    return { ok: false, message: "That file is not a Live Prompter library backup." };
  }
  if (data.format !== BACKUP_FORMAT) {
    return { ok: false, message: "That file is not a Live Prompter library backup." };
  }
  if (Number(data.version) !== BACKUP_VERSION) {
    return { ok: false, message: "This backup version is not supported." };
  }
  if (!Array.isArray(data.sets) || !Array.isArray(data.files) || !Array.isArray(data.chunks)) {
    return { ok: false, message: "That backup is missing sets, documents, or notes." };
  }
  return { ok: true, backup: data };
}

function laneOf(set) {
  return set?.lane === "clues" ? "clues" : "ordered";
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export async function restoreLibraryBackup(db, input) {
  const parsed = input?.format === BACKUP_FORMAT ? { ok: true, backup: input } : parseLibraryBackup(input);
  if (!parsed.ok) return parsed;
  const backup = parsed.backup;
  const existingSets = await listSets(db);
  const existingFiles = await listAllFiles(db);
  const existingChunks = await listAllChunks(db);
  const usedSetIds = new Set(existingSets.map((set) => set.id));
  const usedFileIds = new Set(existingFiles.map((file) => file.id));
  const usedChunkIds = new Set(existingChunks.map((chunk) => chunk.id));
  const setMap = new Map();
  let setsAdded = 0;
  let setsMerged = 0;
  let filesAdded = 0;
  let filesSkipped = 0;

  for (const incoming of backup.sets) {
    if (!incoming?.id) continue;
    const lane = laneOf(incoming);
    const byId = existingSets.find((set) => set.id === incoming.id);
    const byName = existingSets.find((set) => set.name === incoming.name && laneOf(set) === lane);
    const match = byId || byName;
    if (match) {
      setMap.set(incoming.id, match.id);
      setsMerged += 1;
      let changed = false;
      if (
        Array.isArray(incoming.guidingQuestions) &&
        incoming.guidingQuestions.length &&
        !(Array.isArray(match.guidingQuestions) && match.guidingQuestions.length)
      ) {
        match.guidingQuestions = incoming.guidingQuestions;
        changed = true;
      }
      if (
        Array.isArray(incoming.beatTriggers) &&
        incoming.beatTriggers.length &&
        !(Array.isArray(match.beatTriggers) && match.beatTriggers.length)
      ) {
        match.beatTriggers = incoming.beatTriggers;
        changed = true;
      }
      if (
        Array.isArray(incoming.beatSources) &&
        incoming.beatSources.length &&
        !(Array.isArray(match.beatSources) && match.beatSources.length)
      ) {
        match.beatSources = incoming.beatSources;
        changed = true;
      }
      if (changed) await putSet(db, match);
      continue;
    }
    const id = usedSetIds.has(incoming.id) ? crypto.randomUUID() : incoming.id;
    const record = {
      id,
      name: String(incoming.name || "").trim() || (lane === "clues" ? "Clues" : "This talk"),
      lane,
      createdAt: Number(incoming.createdAt) || Date.now(),
    };
    if (Array.isArray(incoming.guidingQuestions) && incoming.guidingQuestions.length) {
      record.guidingQuestions = incoming.guidingQuestions;
    }
    if (Array.isArray(incoming.beatTriggers) && incoming.beatTriggers.length) {
      record.beatTriggers = incoming.beatTriggers;
    }
    if (Array.isArray(incoming.beatSources) && incoming.beatSources.length) {
      record.beatSources = incoming.beatSources;
    }
    await putSet(db, record);
    usedSetIds.add(id);
    existingSets.push(record);
    setMap.set(incoming.id, id);
    setsAdded += 1;
  }

  const filesBySet = new Map();
  for (const file of existingFiles) {
    if (!filesBySet.has(file.setId)) filesBySet.set(file.setId, new Set());
    filesBySet.get(file.setId).add(file.name);
  }

  for (const incoming of backup.files) {
    const targetSetId = setMap.get(incoming.setId);
    if (!targetSetId || !incoming?.name) continue;
    const names = filesBySet.get(targetSetId) || new Set();
    if (names.has(incoming.name)) {
      filesSkipped += 1;
      continue;
    }
    const fileId = usedFileIds.has(incoming.id) ? crypto.randomUUID() : incoming.id || crypto.randomUUID();
    const record = {
      id: fileId,
      setId: targetSetId,
      name: incoming.name,
      addedAt: Number(incoming.addedAt) || Date.now(),
    };
    if (incoming.sourceUrl) record.sourceUrl = String(incoming.sourceUrl);
    if (Number.isFinite(Number(incoming.priority))) record.priority = Number(incoming.priority);
    const chunks = backup.chunks
      .filter((chunk) => chunk.fileId === incoming.id)
      .map((chunk) => {
        const id = usedChunkIds.has(chunk.id) ? crypto.randomUUID() : chunk.id || crypto.randomUUID();
        usedChunkIds.add(id);
        return { ...chunk, id, setId: targetSetId, fileId };
      });
    await insertFile(db, record, chunks);
    usedFileIds.add(fileId);
    names.add(incoming.name);
    filesBySet.set(targetSetId, names);
    filesAdded += 1;
  }

  const parts = [`Restored ${plural(setsAdded, "set")} and ${plural(filesAdded, "document")}`];
  if (setsMerged) parts.push(`merged into ${plural(setsMerged, "existing set")}`);
  if (filesSkipped) parts.push(`skipped ${plural(filesSkipped, "duplicate document")}`);
  return {
    ok: true,
    setsAdded,
    setsMerged,
    filesAdded,
    filesSkipped,
    metadata: backup.metadata || {},
    message: `${parts.join(". ")}.`,
  };
}

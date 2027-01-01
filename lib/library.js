import { chunkBlocks } from "./chunk.js";
import { deleteFile, listFiles, loadChunks, putFile, replaceFile } from "./db.js";
import { parseDocument } from "./parse.js";
import {
  attachFileOrder,
  nextFilePriority,
  orderFilesForSet,
  readResourceOrder,
  stampFilePriorities,
  writeResourceOrder,
} from "./resources.js";

export async function ingestBytes(db, setId, fileName, data, extra = {}) {
  const blocks = await parseDocument(fileName, data);
  const pieces = chunkBlocks(blocks);
  const fileId = crypto.randomUUID();
  const chunks = pieces.map((piece, index) => ({
    id: crypto.randomUUID(),
    setId,
    fileId,
    fileName: piece.fileName,
    locator: piece.locator,
    text: piece.text,
    isOutline: Boolean(piece.isOutline),
    order: index,
  }));
  const existing = await listFiles(db, setId);
  const record = { id: fileId, setId, name: fileName, addedAt: Date.now(), priority: nextFilePriority(existing) };
  if (extra?.sourceUrl) record.sourceUrl = String(extra.sourceUrl);
  await replaceFile(db, record, chunks);
  return { fileId, chunks };
}

export async function persistSetFileOrder(db, setId, files, storage = globalThis.localStorage) {
  const ordered = (files || []).map((file, index) => ({ ...file, priority: index }));
  for (const file of ordered) await putFile(db, file);
  writeResourceOrder(storage, setId, ordered.map((file) => file.id));
  return ordered;
}

export async function orderedFilesForSet(db, setId, storage = globalThis.localStorage) {
  const files = await listFiles(db, setId);
  const stored = readResourceOrder(storage)[setId];
  const ordered = orderFilesForSet(files, stored);
  if (files.some((file, index) => file.id !== ordered[index]?.id || file.priority !== ordered[index]?.priority)) {
    await persistSetFileOrder(db, setId, ordered, storage);
  }
  return ordered;
}

export async function removeStoredFile(db, fileId) {
  await deleteFile(db, fileId);
}

export async function chunksForSet(db, setId) {
  return loadChunks(db, setId);
}

export function includedSetIds(primaryId, extraIds, availableIds) {
  const available = new Set(availableIds || []);
  const extras = [...new Set(extraIds || [])].filter((id) => id && id !== primaryId && available.has(id));
  const ids = [];
  if (primaryId && available.has(primaryId)) ids.push(primaryId);
  for (const id of extras) ids.push(id);
  return ids;
}

export function includeSelectionLabel(sets, extraIds, primaryId) {
  const selectedIds = new Set(extraIds || []);
  const selected = (sets || []).filter((set) => set.id !== primaryId && selectedIds.has(set.id));
  if (!selected.length) return "None";
  if (selected.length <= 2) return selected.map((set) => set.name).join(", ");
  return `${selected.length} sets selected`;
}

export async function loadSetsMaterial(db, setIds) {
  const files = [];
  const chunks = [];
  const ids = setIds || [];
  for (let index = 0; index < ids.length; index += 1) {
    const setId = ids[index];
    const setFiles = await orderedFilesForSet(db, setId);
    const setChunks = attachFileOrder(await loadChunks(db, setId), setFiles);
    files.push(...setFiles);
    for (const chunk of setChunks) chunks.push({ ...chunk, setOrder: index });
  }
  return { files, chunks };
}

export const AI_BEATS_FILE = "AI organized beats.md";

export function isAiBeatsChunk(chunk) {
  return String(chunk?.fileName || "") === AI_BEATS_FILE;
}

export function clueSourceChunks({ cluesMaterial, orderedChunks, ownChunks }) {
  return cluesMaterial === "own" ? ownChunks || [] : orderedChunks || [];
}

export function orderedChunksForWalk(chunks, { aiBeatsOnly = false } = {}) {
  const list = chunks || [];
  if (!aiBeatsOnly) return list;
  const beats = list.filter((chunk) => isAiBeatsChunk(chunk));
  return beats.length ? beats : list;
}

export function hasAiBeats(chunks) {
  return (chunks || []).some((chunk) => isAiBeatsChunk(chunk) && chunk.text && chunk.locator !== "unreadable");
}

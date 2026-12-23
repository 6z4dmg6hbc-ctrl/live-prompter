import { chunkBlocks } from "./chunk.js";
import { deleteFile, listFiles, loadChunks, replaceFile } from "./db.js";
import { parseDocument } from "./parse.js";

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
  const record = { id: fileId, setId, name: fileName, addedAt: Date.now() };
  if (extra?.sourceUrl) record.sourceUrl = String(extra.sourceUrl);
  await replaceFile(db, record, chunks);
  return { fileId, chunks };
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
    const setFiles = await listFiles(db, setId);
    const setChunks = await loadChunks(db, setId);
    files.push(...setFiles);
    for (const chunk of setChunks) chunks.push({ ...chunk, setOrder: index });
  }
  return { files, chunks };
}

export function clueSourceChunks({ cluesMaterial, orderedChunks, ownChunks }) {
  return cluesMaterial === "own" ? ownChunks || [] : orderedChunks || [];
}

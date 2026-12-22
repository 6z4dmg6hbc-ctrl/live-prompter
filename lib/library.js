import { chunkBlocks } from "./chunk.js";
import { deleteFile, loadChunks, replaceFile } from "./db.js";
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

export function clueSourceChunks({ cluesMaterial, orderedChunks, ownChunks }) {
  return cluesMaterial === "own" ? ownChunks || [] : orderedChunks || [];
}

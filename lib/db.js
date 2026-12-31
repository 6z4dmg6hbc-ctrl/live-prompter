export const DB_NAME = "live-prompter";
export const DB_VERSION = 2;

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("The save was interrupted."));
  });
}

export function openDb(factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("sets")) db.createObjectStore("sets", { keyPath: "id" });
      if (!db.objectStoreNames.contains("files")) {
        const files = db.createObjectStore("files", { keyPath: "id" });
        files.createIndex("setId", "setId", { unique: false });
      }
      if (!db.objectStoreNames.contains("chunks")) {
        const chunks = db.createObjectStore("chunks", { keyPath: "id" });
        chunks.createIndex("setId", "setId", { unique: false });
        chunks.createIndex("fileId", "fileId", { unique: false });
      }
      if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getAll(db, storeName, indexName, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const source = indexName ? tx.objectStore(storeName).index(indexName) : tx.objectStore(storeName);
    const request = value === undefined ? source.getAll() : source.getAll(value);
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

export function setLane(set) {
  return set?.lane === "clues" ? "clues" : "ordered";
}

export function createSet(db, name, lane = "ordered") {
  const record = {
    id: crypto.randomUUID(),
    name: String(name || "").trim() || (lane === "clues" ? "Clues" : "This talk"),
    lane: lane === "clues" ? "clues" : "ordered",
    createdAt: Date.now(),
  };
  const tx = db.transaction("sets", "readwrite");
  tx.objectStore("sets").put(record);
  return transactionDone(tx).then(() => record);
}

export async function listSets(db) {
  const result = await getAll(db, "sets");
  return result.sort((a, b) => a.createdAt - b.createdAt);
}

export function putSet(db, record) {
  const tx = db.transaction("sets", "readwrite");
  tx.objectStore("sets").put(record);
  return transactionDone(tx).then(() => record);
}

function sortStoredFiles(files) {
  return [...(files || [])].sort((left, right) => {
    const leftPriority = Number.isFinite(Number(left.priority)) ? Number(left.priority) : Number(left.addedAt) || 0;
    const rightPriority = Number.isFinite(Number(right.priority)) ? Number(right.priority) : Number(right.addedAt) || 0;
    if (leftPriority !== rightPriority) return leftPriority - rightPriority;
    return (Number(left.addedAt) || 0) - (Number(right.addedAt) || 0);
  });
}

export async function listAllFiles(db) {
  const files = await getAll(db, "files");
  return sortStoredFiles(files);
}

export function listAllChunks(db) {
  return getAll(db, "chunks");
}

export async function listFiles(db, setId) {
  const files = await getAll(db, "files", "setId", setId);
  return sortStoredFiles(files);
}

export async function putFile(db, record) {
  const tx = db.transaction("files", "readwrite");
  tx.objectStore("files").put(record);
  return transactionDone(tx).then(() => record);
}

export function loadChunks(db, setId) {
  return getAll(db, "chunks", "setId", setId);
}

export async function insertFile(db, record, chunks) {
  const tx = db.transaction(["files", "chunks"], "readwrite");
  tx.objectStore("files").put(record);
  for (const chunk of chunks) tx.objectStore("chunks").put(chunk);
  await transactionDone(tx);
}

export async function replaceFile(db, record, chunks) {
  const existing = (await listFiles(db, record.setId)).filter((file) => file.name === record.name);
  const oldChunks = [];
  for (const file of existing) oldChunks.push(...(await getAll(db, "chunks", "fileId", file.id)));
  const tx = db.transaction(["files", "chunks"], "readwrite");
  const files = tx.objectStore("files");
  const chunkStore = tx.objectStore("chunks");
  for (const file of existing) files.delete(file.id);
  for (const chunk of oldChunks) chunkStore.delete(chunk.id);
  files.put(record);
  for (const chunk of chunks) chunkStore.put(chunk);
  await transactionDone(tx);
}

export async function deleteFile(db, fileId) {
  const chunks = await getAll(db, "chunks", "fileId", fileId);
  const tx = db.transaction(["files", "chunks"], "readwrite");
  tx.objectStore("files").delete(fileId);
  for (const chunk of chunks) tx.objectStore("chunks").delete(chunk.id);
  await transactionDone(tx);
}

export async function deleteSet(db, setId) {
  const files = await listFiles(db, setId);
  const chunks = await loadChunks(db, setId);
  const tx = db.transaction(["sets", "files", "chunks"], "readwrite");
  tx.objectStore("sets").delete(setId);
  for (const file of files) tx.objectStore("files").delete(file.id);
  for (const chunk of chunks) tx.objectStore("chunks").delete(chunk.id);
  await transactionDone(tx);
}

export function saveSession(db, session) {
  const tx = db.transaction("sessions", "readwrite");
  tx.objectStore("sessions").put(session);
  return transactionDone(tx);
}

export function listSessions(db) {
  return getAll(db, "sessions");
}

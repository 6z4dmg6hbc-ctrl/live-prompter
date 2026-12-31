export const RESOURCE_ORDER_KEY = "lp.resourceOrder";

export function filePriority(file) {
  if (Number.isFinite(Number(file?.priority))) return Number(file.priority);
  return Number(file?.addedAt) || 0;
}

export function sortFiles(files) {
  return [...(files || [])].sort((left, right) => {
    const rank = filePriority(left) - filePriority(right);
    if (rank) return rank;
    const time = (Number(left?.addedAt) || 0) - (Number(right?.addedAt) || 0);
    if (time) return time;
    return String(left?.name || "").localeCompare(String(right?.name || ""));
  });
}

export function needsPriorityStamp(files) {
  return (files || []).some((file) => !Number.isFinite(Number(file?.priority)));
}

export function stampFilePriorities(files) {
  const ordered = needsPriorityStamp(files)
    ? [...(files || [])].sort((left, right) => (Number(left?.addedAt) || 0) - (Number(right?.addedAt) || 0))
    : sortFiles(files);
  return ordered.map((file, index) => ({ ...file, priority: index }));
}

export function nextFilePriority(files) {
  const stamped = stampFilePriorities(files);
  return stamped.length ? Math.max(...stamped.map((file) => file.priority)) + 1 : 0;
}

export function moveFileId(ids, fileId, delta) {
  const list = [...(ids || [])];
  const index = list.indexOf(fileId);
  if (index < 0) return list;
  const next = index + delta;
  if (next < 0 || next >= list.length) return list;
  const [item] = list.splice(index, 1);
  list.splice(next, 0, item);
  return list;
}

export function reorderFileIds(ids, fromId, toId) {
  const list = [...(ids || [])];
  const from = list.indexOf(fromId);
  const to = list.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return list;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  return list;
}

export function applyFileOrder(files, orderedIds) {
  const byId = new Map((files || []).map((file) => [file.id, file]));
  const seen = new Set();
  const next = [];
  for (const id of orderedIds || []) {
    const file = byId.get(id);
    if (!file || seen.has(id)) continue;
    seen.add(id);
    next.push(file);
  }
  for (const file of sortFiles(files)) {
    if (!seen.has(file.id)) next.push(file);
  }
  return next.map((file, index) => ({ ...file, priority: index }));
}

export function readResourceOrder(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage?.getItem(RESOURCE_ORDER_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeResourceOrder(storage, setId, fileIds) {
  if (!setId) return readResourceOrder(storage);
  const next = { ...readResourceOrder(storage), [setId]: [...(fileIds || [])] };
  try {
    storage?.setItem(RESOURCE_ORDER_KEY, JSON.stringify(next));
  } catch {
    // A private window can refuse storage. IndexedDB still keeps the file priority.
  }
  return next;
}

export function orderFilesForSet(files, storedIds) {
  const stamped = stampFilePriorities(files);
  if (!Array.isArray(storedIds) || !storedIds.length) return stamped;
  return applyFileOrder(stamped, storedIds);
}

export function attachFileOrder(chunks, files) {
  const order = new Map(sortFiles(files).map((file, index) => [file.id, index]));
  return (chunks || [])
    .map((chunk) => ({
      ...chunk,
      fileOrder: order.has(chunk.fileId) ? order.get(chunk.fileId) : Number(chunk.fileOrder) || 0,
    }))
    .sort((left, right) => {
      const setRank = (Number(left.setOrder) || 0) - (Number(right.setOrder) || 0);
      if (setRank) return setRank;
      const fileRank = (Number(left.fileOrder) || 0) - (Number(right.fileOrder) || 0);
      if (fileRank) return fileRank;
      return (Number(left.order) || 0) - (Number(right.order) || 0);
    });
}

export function resourceBoost(fileOrder) {
  const order = Number(fileOrder);
  if (!Number.isFinite(order) || order < 0) return 1;
  return 1 + Math.max(0, 0.08 - order * 0.012);
}

export function resourceKind(file) {
  if (file?.sourceUrl) return "link";
  if (/^Pasted notes/i.test(String(file?.name || ""))) return "paste";
  return "file";
}

export function resourceText(file, chunks) {
  return (chunks || [])
    .filter((chunk) => chunk.fileId === file?.id && chunk.locator !== "unreadable")
    .sort((left, right) => (Number(left.order) || 0) - (Number(right.order) || 0))
    .map((chunk) => chunk.text)
    .filter(Boolean)
    .join("\n\n");
}

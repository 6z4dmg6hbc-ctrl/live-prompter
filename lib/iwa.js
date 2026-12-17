import { readIwaPayloads } from "./snappy.js";

/**
 * Text from a modern iWork archive.
 *
 * A decompressed .iwa chunk is a sequence of objects. Each object is a
 * varint length, a TSP.ArchiveInfo protobuf, then the message bytes named
 * by that header. Pages, Keynote, and Numbers keep body text in
 * TSWP.StorageArchive (message type 2001, repeated string field 3). Table
 * cells are string lists (types 6005 and 6206) whose entries carry an index.
 */

function readVarint(bytes, pos) {
  let value = 0;
  let shift = 0;
  while (pos < bytes.length && shift <= 63) {
    const byte = bytes[pos];
    pos += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, pos };
    shift += 7;
  }
  throw new Error("Truncated protobuf varint.");
}

function parseFields(bytes) {
  const fields = [];
  let pos = 0;
  while (pos < bytes.length) {
    const key = readVarint(bytes, pos);
    pos = key.pos;
    const field = key.value >>> 3;
    const wire = key.value & 7;
    if (field === 0) break;
    if (wire === 0) {
      const next = readVarint(bytes, pos);
      pos = next.pos;
      fields.push({ field, value: next.value });
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 2) {
      const next = readVarint(bytes, pos);
      pos = next.pos;
      const size = next.value;
      if (size < 0 || pos + size > bytes.length) throw new Error("Protobuf length runs past the end.");
      fields.push({ field, data: bytes.subarray(pos, pos + size) });
      pos += size;
    } else if (wire === 3) {
      let depth = 1;
      while (pos < bytes.length && depth > 0) {
        const inner = readVarint(bytes, pos);
        pos = inner.pos;
        const innerWire = inner.value & 7;
        if (innerWire === 3) depth += 1;
        else if (innerWire === 4) depth -= 1;
        else if (innerWire === 0) pos = readVarint(bytes, pos).pos;
        else if (innerWire === 1) pos += 8;
        else if (innerWire === 5) pos += 4;
        else if (innerWire === 2) {
          const next = readVarint(bytes, pos);
          pos = next.pos + next.value;
        } else throw new Error(`Unsupported protobuf wire ${innerWire}.`);
      }
    } else if (wire === 4) {
      break;
    } else throw new Error(`Unsupported protobuf wire ${wire}.`);
  }
  return fields;
}

function utf8(data) {
  if (!data || !data.length || data.length > 200000) return "";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) return "";
    return text;
  } catch {
    return "";
  }
}

function keep(text) {
  const cleaned = String(text || "")
    .replace(/\uFFFC/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length < 2) return "";
  const letters = cleaned.match(/\p{L}/gu)?.length || 0;
  const digits = cleaned.match(/\p{N}/gu)?.length || 0;
  if (letters === 0 && digits < 3) return "";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleaned)) return "";
  if (/^[a-z]{2}(?:[_-][A-Za-z0-9]+)?$/.test(cleaned)) return "";
  if (/^(?:iso-[a-z0-9]+|[A-Za-z]+\/[A-Za-z_]+)$/.test(cleaned)) return "";
  if (/\.(?:template|ens|tiff|jpe?g|png)$/i.test(cleaned)) return "";
  if (/^[A-Z][A-Za-z0-9]*(?:Style|Format)-\d+$/.test(cleaned)) return "";
  return cleaned;
}

function messagesIn(payload) {
  const messages = [];
  let pos = 0;
  while (pos < payload.length) {
    let infoLength;
    try {
      infoLength = readVarint(payload, pos);
    } catch {
      break;
    }
    pos = infoLength.pos;
    const size = infoLength.value;
    if (size < 1 || pos + size > payload.length) break;
    let infoFields;
    try {
      infoFields = parseFields(payload.subarray(pos, pos + size));
    } catch {
      break;
    }
    pos += size;
    let failed = false;
    for (const field of infoFields) {
      if (field.field !== 2 || !field.data) continue;
      let header;
      try {
        header = parseFields(field.data);
      } catch {
        failed = true;
        break;
      }
      const type = header.find((item) => item.field === 1 && item.value != null)?.value ?? -1;
      const length = header.find((item) => item.field === 3 && item.value != null)?.value ?? 0;
      if (pos + length > payload.length) {
        failed = true;
        break;
      }
      messages.push({ type, message: payload.subarray(pos, pos + length) });
      pos += length;
    }
    if (failed) break;
  }
  return messages;
}

function fieldStrings(message, fieldNumber) {
  const pieces = [];
  let fields;
  try {
    fields = parseFields(message);
  } catch {
    return pieces;
  }
  for (const field of fields) {
    if (field.field !== fieldNumber || !field.data) continue;
    const text = keep(utf8(field.data));
    if (text) pieces.push(text);
  }
  return pieces;
}

function prose(message) {
  const pieces = [];
  let fields;
  try {
    fields = parseFields(message);
  } catch {
    return pieces;
  }
  for (const field of fields) {
    if (field.field !== 3 || !field.data) continue;
    const text = utf8(field.data);
    if (!text) continue;
    for (const part of text.split(/\uFFFC+|\n+/)) {
      const cleaned = keep(part);
      if (cleaned) pieces.push(cleaned);
    }
  }
  return pieces;
}

function collectStrings(data, depth, acc) {
  let fields;
  try {
    fields = parseFields(data);
  } catch {
    return;
  }
  for (const field of fields) {
    if (!field.data) continue;
    const direct = keep(utf8(field.data));
    if (direct) acc.push(direct);
    else if (depth < 6) collectStrings(field.data, depth + 1, acc);
  }
}

function tableStrings(message) {
  let fields;
  try {
    fields = parseFields(message);
  } catch {
    return [];
  }
  const entries = [];
  for (const field of fields) {
    if (!field.data) continue;
    let nested;
    try {
      nested = parseFields(field.data);
    } catch {
      continue;
    }
    const index = nested.find((item) => item.field === 1 && item.value != null)?.value ?? entries.length;
    const texts = [];
    for (const part of nested) {
      if (!part.data) continue;
      const text = keep(utf8(part.data));
      if (text) texts.push(text);
    }
    if (texts.length) entries.push({ index, text: texts.join(" ") });
  }
  if (entries.length) {
    entries.sort((a, b) => a.index - b.index);
    return entries.map((entry) => entry.text);
  }
  const nestedText = [];
  collectStrings(message, 0, nestedText);
  return nestedText;
}

function usefulIwa(name) {
  if (!/\.iwa$/i.test(name)) return false;
  if (/(^|\/)(?:DocumentStylesheet|Metadata|ViewState|AnnotationAuthorStorage|CalculationEngine|DocumentMetadata)(?:-\d+)?\.iwa$/i.test(name)) {
    return false;
  }
  if (/(^|\/)MasterSlide(?:-\d+)?\.iwa$/i.test(name)) return false;
  return true;
}

function locatorFor(name, fallback) {
  const numbered = /(?:^|\/)Slide-(\d+)\.iwa$/i.exec(name);
  if (numbered) return `slide ${numbered[1]}`;
  if (/(^|\/)Slide\.iwa$/i.test(name)) return "slide";
  if (name.includes("/Tables/")) return "table";
  return fallback;
}

function sortNames(names) {
  return [...names].sort((a, b) => {
    const rank = (name) => {
      if (/(^|\/)Document\.iwa$/i.test(name)) return [0, 0];
      const slide = /(?:^|\/)Slide-(\d+)\.iwa$/i.exec(name);
      if (slide) return [1, Number(slide[1])];
      if (/(^|\/)Slide\.iwa$/i.test(name)) return [1, 100000];
      if (name.includes("/Tables/")) return [3, 0];
      return [2, 0];
    };
    const left = rank(a);
    const right = rank(b);
    return left[0] - right[0] || left[1] - right[1] || a.localeCompare(b);
  });
}

export function iworkArchiveBlocks(files) {
  const blocks = [];
  const seen = new Set();
  const push = (locator, text) => {
    const cleaned = keep(text);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    blocks.push({ locator, text: cleaned });
  };
  for (const name of sortNames(Object.keys(files).filter(usefulIwa))) {
    let payloads = [];
    try {
      payloads = readIwaPayloads(files[name]);
    } catch {
      continue;
    }
    for (const payload of payloads) {
      for (const message of messagesIn(payload)) {
        if (message.type === 2001) {
          for (const text of prose(message.message)) push(locatorFor(name, "text"), text);
        } else if (message.type === 3056) {
          for (const text of fieldStrings(message.message, 1)) push(locatorFor(name, "comment"), text);
        } else if (message.type === 2 && /(?:^|\/)Document\.iwa$/i.test(name)) {
          for (const text of fieldStrings(message.message, 1)) push("sheet", text);
        } else if (message.type === 6005 || message.type === 6206) {
          for (const text of tableStrings(message.message)) push("table", text);
        }
      }
    }
  }
  return blocks;
}

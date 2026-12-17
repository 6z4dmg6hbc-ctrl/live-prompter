/**
 * Snappy block decoder, plus the framing stream and the length-prefixed
 * chunks Apple uses inside .iwa files.
 *
 * Block format: https://github.com/google/snappy/blob/main/format_description.txt
 * Framing: https://github.com/google/snappy/blob/main/framing_format.txt
 */

function readVarint(bytes, pos) {
  let value = 0;
  let shift = 0;
  while (pos < bytes.length && shift <= 28) {
    const byte = bytes[pos];
    pos += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, pos };
    shift += 7;
  }
  throw new Error("Truncated Snappy length.");
}

function u32(bytes, offset) {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

export function decompressRaw(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const length = readVarint(bytes, 0);
  const out = new Uint8Array(length.value);
  let written = 0;
  let pos = length.pos;
  while (pos < bytes.length) {
    const tag = bytes[pos];
    pos += 1;
    const kind = tag & 3;
    if (kind === 0) {
      let literal = tag >> 2;
      if (literal >= 60) {
        const extra = literal - 59;
        if (pos + extra > bytes.length) throw new Error("Truncated Snappy literal.");
        literal = 0;
        for (let index = 0; index < extra; index += 1) literal |= bytes[pos + index] << (8 * index);
        pos += extra;
      }
      const size = literal + 1;
      if (pos + size > bytes.length || written + size > out.length) throw new Error("Snappy literal runs past the end.");
      out.set(bytes.subarray(pos, pos + size), written);
      pos += size;
      written += size;
    } else {
      let copyLength;
      let offset;
      if (kind === 1) {
        if (pos >= bytes.length) throw new Error("Truncated Snappy copy.");
        copyLength = 4 + ((tag >> 2) & 7);
        offset = ((tag & 0xe0) << 3) | bytes[pos];
        pos += 1;
      } else if (kind === 2) {
        if (pos + 2 > bytes.length) throw new Error("Truncated Snappy copy.");
        copyLength = (tag >> 2) + 1;
        offset = bytes[pos] | (bytes[pos + 1] << 8);
        pos += 2;
      } else {
        if (pos + 4 > bytes.length) throw new Error("Truncated Snappy copy.");
        copyLength = (tag >> 2) + 1;
        offset = u32(bytes, pos);
        pos += 4;
      }
      if (offset === 0 || offset > written || written + copyLength > out.length) {
        throw new Error("Snappy copy is out of range.");
      }
      for (let index = 0; index < copyLength; index += 1) out[written + index] = out[written - offset + index];
      written += copyLength;
    }
  }
  if (written !== out.length) throw new Error("Snappy length did not match.");
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < 256; value += 1) {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0x82f63b78 ^ (crc >>> 1) : crc >>> 1;
    table[value] = crc >>> 0;
  }
  return table;
})();

export function crc32c(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function maskCrc(crc) {
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

function chunkLength(bytes, pos) {
  return bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
}

/** Decode a Snappy framing stream into one payload per compressed or raw chunk. */
export function decodeSnappyFrames(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const payloads = [];
  let pos = 0;
  let sawIdentifier = false;
  while (pos + 4 <= bytes.length) {
    const type = bytes[pos];
    const size = chunkLength(bytes, pos + 1);
    pos += 4;
    if (pos + size > bytes.length) throw new Error("Truncated Snappy frame.");
    const body = bytes.subarray(pos, pos + size);
    pos += size;
    if (type === 0xff) {
      const id = new TextDecoder().decode(body);
      if (id !== "sNaPpY") throw new Error("This is not a Snappy stream.");
      sawIdentifier = true;
    } else if (type === 0xfe) {
      // Padding.
    } else if (type === 0x00 || type === 0x01) {
      if (!sawIdentifier || body.length < 4) throw new Error("Snappy frame is missing its header.");
      const stored = u32(body, 0);
      const raw = type === 0x00 ? decompressRaw(body.subarray(4)) : body.subarray(4);
      if (maskCrc(crc32c(raw)) !== stored) throw new Error("Snappy checksum did not match.");
      payloads.push(raw);
    } else if (type >= 0x02 && type <= 0x7f) {
      throw new Error(`Unsupported Snappy frame ${type}.`);
    }
  }
  return payloads;
}

/**
 * Real Apple .iwa files are chunks of:
 *   1 byte type (0 = raw Snappy, no CRC; 1 = uncompressed)
 *   3 byte little-endian length
 *   payload
 * Older fixtures and some streams are a uint32 length plus one Snappy block,
 * or a standard Snappy framing stream. The 4-byte length reading is what
 * made real Pages files look empty: the type byte shifted the length and
 * the chunk was rejected.
 */
function readAppleIwaChunks(bytes) {
  if (bytes.length < 4) return null;
  const payloads = [];
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    const type = bytes[pos];
    if (type !== 0 && type !== 1) return null;
    const size = bytes[pos + 1] | (bytes[pos + 2] << 8) | (bytes[pos + 3] << 16);
    if (size < 1 || pos + 4 + size > bytes.length) return null;
    const body = bytes.subarray(pos + 4, pos + 4 + size);
    pos += 4 + size;
    payloads.push(type === 0 ? decompressRaw(body) : body);
  }
  if (pos !== bytes.length || !payloads.length) return null;
  return payloads;
}

function readLengthPrefixedChunks(bytes) {
  const chunks = [];
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    const size = u32(bytes, pos);
    if (size < 2 || pos + 4 + size > bytes.length) break;
    try {
      chunks.push(decompressRaw(bytes.subarray(pos + 4, pos + 4 + size)));
    } catch {
      break;
    }
    pos += 4 + size;
  }
  if (chunks.length && pos === bytes.length) return chunks;
  return null;
}

export function readIwaPayloads(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  try {
    const apple = readAppleIwaChunks(bytes);
    if (apple) return apple;
  } catch {
    // The header matched an Apple chunk, but the Snappy payload did not.
    // Don't reinterpret those bytes as a different container.
    if (bytes.length >= 4 && (bytes[0] === 0 || bytes[0] === 1)) {
      const size = bytes[1] | (bytes[2] << 8) | (bytes[3] << 16);
      if (size > 0 && 4 + size <= bytes.length) return [];
    }
  }
  if (bytes.length >= 10 && bytes[0] === 0xff) {
    try {
      const framed = decodeSnappyFrames(bytes);
      if (framed.length) return framed;
    } catch {
      // Fall through to the length-prefixed layout.
    }
  }
  const prefixed = readLengthPrefixedChunks(bytes);
  if (prefixed) return prefixed;
  try {
    return [decompressRaw(bytes)];
  } catch {
    return [];
  }
}

export function readableText(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const runs = text.match(/[\p{L}][\p{L}\p{N} ,.;:'"!?%&()/+-]{2,}/gu) || [];
  const kept = [];
  for (const run of runs) {
    const cleaned = run.replace(/\s+/g, " ").trim();
    if (cleaned.length < 4) continue;
    const letters = cleaned.match(/\p{L}/gu)?.length || 0;
    if (letters < 2) continue;
    if (!cleaned.includes(" ") && cleaned.length > 28) continue;
    if (/^(.)\1+$/u.test(cleaned.replace(/\s/g, ""))) continue;
    kept.push(cleaned);
  }
  return [...new Set(kept)].join("\n");
}

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function u64(bytes, offset) {
  const lo = BigInt(u32(bytes, offset));
  const hi = BigInt(u32(bytes, offset + 4));
  return Number((hi << 32n) + lo);
}

/**
 * ZIP64 stores the real sizes in the extra field when the 32-bit fields are
 * 0xffffffff. The extra field lists only the values that overflowed, in the
 * order uncompressed size, compressed size, local header offset.
 */
function zip64Values(extra, compressedSize, uncompressedSize, localOffset) {
  let compressed = compressedSize;
  let offset = localOffset;
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = u16(extra, pos);
    const len = u16(extra, pos + 2);
    if (pos + 4 + len > extra.length) break;
    if (id === 1) {
      let cursor = pos + 4;
      const take = () => {
        const value = u64(extra, cursor);
        cursor += 8;
        return value;
      };
      if (uncompressedSize === 0xffffffff) take();
      if (compressedSize === 0xffffffff) compressed = take();
      if (localOffset === 0xffffffff) offset = take();
    }
    pos += 4 + len;
  }
  return { compressed, offset };
}

function findEocd(bytes) {
  const start = Math.max(0, bytes.length - 22 - 65535);
  for (let index = bytes.length - 22; index >= start; index -= 1) {
    if (
      bytes[index] === 0x50 &&
      bytes[index + 1] === 0x4b &&
      bytes[index + 2] === 0x05 &&
      bytes[index + 3] === 0x06
    ) {
      return index;
    }
  }
  throw new Error("That file is not a zip archive.");
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzip(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const eocd = findEocd(bytes);
  const count = u16(bytes, eocd + 10);
  let cursor = u32(bytes, eocd + 16);
  const files = {};
  for (let index = 0; index < count; index += 1) {
    if (u32(bytes, cursor) !== 0x02014b50) throw new Error("That zip archive is damaged.");
    const method = u16(bytes, cursor + 10);
    let compressedSize = u32(bytes, cursor + 20);
    const uncompressedSize = u32(bytes, cursor + 24);
    const nameLength = u16(bytes, cursor + 28);
    const extraLength = u16(bytes, cursor + 30);
    const commentLength = u16(bytes, cursor + 32);
    let localOffset = u32(bytes, cursor + 42);
    const name = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const extra = bytes.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      const wide = zip64Values(extra, compressedSize, uncompressedSize, localOffset);
      compressedSize = wide.compressed;
      localOffset = wide.offset;
    }
    cursor += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    const localNameLength = u16(bytes, localOffset + 26);
    const localExtraLength = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    let raw;
    if (method === 0) raw = compressed;
    else if (method === 8) raw = await inflateRaw(compressed);
    else throw new Error(`Unsupported zip method ${method}.`);
    files[name] = raw;
  }
  return files;
}

export function decodeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function cleanText(text) {
  return decodeXml(String(text || "")).replace(/\s+/g, " ").trim();
}

export async function ungzip(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

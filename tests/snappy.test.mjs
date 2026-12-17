import assert from "node:assert/strict";
import test from "node:test";
import { crc32c, decodeSnappyFrames, decompressRaw, maskCrc, readableText, readIwaPayloads } from "../lib/snappy.js";

function literalBlock(bytes) {
  const body = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  if (body.length >= 128 || body.length === 0) throw new Error("test helper only covers short literals");
  return Uint8Array.from([body.length, (body.length - 1) << 2, ...body]);
}

function frameUncompressed(bytes) {
  const body = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  const crc = maskCrc(crc32c(body));
  const size = 4 + body.length;
  const out = new Uint8Array(10 + 4 + size);
  out[0] = 0xff;
  out[1] = 6;
  out.set(new TextEncoder().encode("sNaPpY"), 4);
  out[10] = 0x01;
  out[11] = size & 0xff;
  out[12] = (size >> 8) & 0xff;
  out[13] = (size >> 16) & 0xff;
  out[14] = crc & 0xff;
  out[15] = (crc >> 8) & 0xff;
  out[16] = (crc >> 16) & 0xff;
  out[17] = (crc >> 24) & 0xff;
  out.set(body, 18);
  return out;
}

test("a snappy copy may overlap the bytes it is writing", () => {
  // One literal "a", then a 2-byte-offset copy of length 3 at offset 1.
  // The copy has to read bytes it just wrote, or the result is not "aaaa".
  const expanded = decompressRaw(Uint8Array.from([0x04, 0x00, 0x61, 0x0a, 0x01, 0x00]));
  assert.equal(new TextDecoder().decode(expanded), "aaaa");
});

test("raw snappy expands a literal and a back-reference", () => {
  const hello = decompressRaw(Uint8Array.from([0x0b, 0x28, ..."hello world".split("").map((char) => char.charCodeAt(0))]));
  assert.equal(new TextDecoder().decode(hello), "hello world");
  // "abc" plus a 2-byte-offset copy of those three bytes.
  const copied = decompressRaw(Uint8Array.from([0x06, 0x08, 0x61, 0x62, 0x63, 0x0a, 0x03, 0x00]));
  assert.equal(new TextDecoder().decode(copied), "abcabc");
});

test("framed snappy checks the checksum and returns the payload", () => {
  const framed = frameUncompressed("Riverside tie");
  const payloads = decodeSnappyFrames(framed);
  assert.equal(new TextDecoder().decode(payloads[0]), "Riverside tie");
  framed[14] ^= 0xff;
  assert.throws(() => decodeSnappyFrames(framed), /checksum/);
});

test("Apple iWork chunks are a type byte plus a 3-byte length", () => {
  const first = new TextEncoder().encode("first chunk");
  const second = new TextEncoder().encode("second chunk");
  const compressed = literalBlock(first);
  const iwa = new Uint8Array(4 + compressed.length + 4 + second.length);
  iwa[0] = 0x00;
  iwa[1] = compressed.length & 0xff;
  iwa[2] = (compressed.length >> 8) & 0xff;
  iwa.set(compressed, 4);
  const next = 4 + compressed.length;
  iwa[next] = 0x01;
  iwa[next + 1] = second.length & 0xff;
  iwa.set(second, next + 4);
  const payloads = readIwaPayloads(iwa);
  assert.equal(payloads.length, 2);
  assert.equal(new TextDecoder().decode(payloads[0]), "first chunk");
  assert.equal(new TextDecoder().decode(payloads[1]), "second chunk");
});

test("iWork chunks are length-prefixed raw snappy blocks", () => {
  const sentence = "Nameplate rating is 130 MVA.";
  const payload = new Uint8Array(6 + sentence.length);
  payload[0] = 1;
  payload[1] = 255;
  payload.set(new TextEncoder().encode(sentence), 4);
  const compressed = literalBlock(payload);
  const iwa = new Uint8Array(4 + compressed.length);
  iwa[0] = compressed.length;
  iwa.set(compressed, 4);
  const chunks = readIwaPayloads(iwa);
  assert.equal(chunks.length, 1);
  assert.match(readableText(chunks[0]), /130 MVA/);
  assert.doesNotMatch(readableText(chunks[0]), /[\u0000-\u0008]/);
});

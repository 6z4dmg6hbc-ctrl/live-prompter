import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { crc32c, maskCrc } from "../lib/snappy.js";
import { parseDocument } from "../lib/parse.js";

function makeZipBytes(entries) {
  const script = `
import json, sys, zipfile, io, base64
entries = json.loads(sys.stdin.read())
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name, b64 in entries.items():
        archive.writestr(name, base64.b64decode(b64))
sys.stdout.buffer.write(buf.getvalue())
`;
  const encoded = {};
  for (const [name, bytes] of Object.entries(entries)) encoded[name] = Buffer.from(bytes).toString("base64");
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(encoded) });
}

function makePdf(text) {
  const script = String.raw`
import json, sys
text = json.loads(sys.stdin.read())
def esc(value):
    return value.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
stream = f"BT /F1 12 Tf 72 720 Td ({esc(text)}) Tj ET\n".encode()
objects = [
    b"<< /Type /Catalog /Pages 2 0 R >>",
    b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"endstream",
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
]
out = bytearray(b"%PDF-1.4\n")
offsets = [0]
for number, body in enumerate(objects, start=1):
    offsets.append(len(out))
    out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
xref = len(out)
out += f"xref\n0 {len(objects)+1}\n".encode()
out += b"0000000000 65535 f \n"
for offset in offsets[1:]:
    out += f"{offset:010d} 00000 n \n".encode()
out += f"trailer << /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
sys.stdout.buffer.write(out)
`;
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(text) });
}

function snappyLiteral(bytes) {
  const body = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  if (body.length === 0 || body.length > 0xffff) throw new Error("snappy fixture is the wrong size");
  const length = [];
  let rest = body.length;
  while (rest > 127) {
    length.push((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  length.push(rest);
  let header;
  if (body.length <= 60) header = [(body.length - 1) << 2];
  else if (body.length <= 256) header = [60 << 2, body.length - 1];
  else header = [61 << 2, (body.length - 1) & 0xff, (body.length - 1) >> 8];
  return Uint8Array.from([...length, ...header, ...body]);
}

function iwaWith(sentence) {
  const text = new TextEncoder().encode(sentence);
  const payload = new Uint8Array(4 + text.length + 2);
  payload[0] = 7;
  payload.set(text, 3);
  payload[payload.length - 1] = 9;
  const compressed = snappyLiteral(payload);
  const iwa = new Uint8Array(4 + compressed.length);
  iwa[0] = compressed.length;
  iwa.set(compressed, 4);
  return iwa;
}

function framedSentence(sentence) {
  const body = new TextEncoder().encode(sentence);
  const crc = maskCrc(crc32c(body));
  const size = 4 + body.length;
  const out = new Uint8Array(10 + 4 + size);
  out[0] = 0xff;
  out[1] = 6;
  out.set(new TextEncoder().encode("sNaPpY"), 4);
  out[10] = 0x01;
  out[11] = size & 0xff;
  out[14] = crc & 0xff;
  out[15] = (crc >> 8) & 0xff;
  out[16] = (crc >> 16) & 0xff;
  out[17] = (crc >> 24) & 0xff;
  out.set(body, 18);
  return out;
}

test("Pages uses the embedded preview PDF before the iWork archive", async () => {
  // Constructed package, not a file exported from Pages.app. It uses the real zip layout.
  const pages = makeZipBytes({
    "QuickLook/Preview.pdf": makePdf("Preview says the Riverside nameplate is 130 MVA."),
    "Index/Document.iwa": iwaWith("This sentence is only in the iwa archive."),
  });
  const blocks = await parseDocument("riverside.pages", pages);
  assert.match(blocks.map((block) => block.text).join("\n"), /130 MVA/);
  assert.equal(blocks.some((block) => /only in the iwa/.test(block.text)), false);
});

test("Keynote and Numbers read snappy text when there is no preview PDF", async () => {
  const key = makeZipBytes({ "Index/Slide.iwa": framedSentence("Ask for a two-week outage window in September.") });
  const keynote = await parseDocument("briefing.key", key);
  assert.match(keynote[0].text, /two-week outage window/);

  const inner = makeZipBytes({ "Index/Document.iwa": iwaWith("Spare transformer lead time is 16 months.") });
  const numbers = makeZipBytes({ "Index.zip": inner });
  const sheet = await parseDocument("assets.numbers", numbers);
  assert.match(sheet[0].text, /16 months/);
});

function protoVarint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return bytes;
}

function protoKey(field, wire) {
  return protoVarint((field << 3) | wire);
}

function protoBytes(field, data) {
  const body = data instanceof Uint8Array ? [...data] : [...new TextEncoder().encode(data)];
  return [...protoKey(field, 2), ...protoVarint(body.length), ...body];
}

function protoVarintField(field, value) {
  return [...protoKey(field, 0), ...protoVarint(value)];
}

function appleChunk(type, payload) {
  const body = payload instanceof Uint8Array ? payload : Uint8Array.from(payload);
  const header = new Uint8Array(4 + body.length);
  header[0] = type;
  header[1] = body.length & 0xff;
  header[2] = (body.length >> 8) & 0xff;
  header[3] = (body.length >> 16) & 0xff;
  header.set(body, 4);
  return header;
}

function storageArchive(sentence) {
  const message = Uint8Array.from(protoBytes(3, sentence));
  const info = Uint8Array.from([
    ...protoVarintField(1, 2001),
    ...protoVarintField(3, message.length),
  ]);
  const archive = Uint8Array.from([
    ...protoVarintField(1, 1),
    ...protoBytes(2, info),
  ]);
  const payload = new Uint8Array(protoVarint(archive.length).length + archive.length + message.length);
  const length = protoVarint(archive.length);
  payload.set(length, 0);
  payload.set(archive, length.length);
  payload.set(message, length.length + archive.length);
  return appleChunk(0, snappyLiteral(payload));
}

function stringList(entries) {
  // Written last-index-first, the way Apple's string tables often are.
  const nested = entries.map((text, index) =>
    Uint8Array.from([
      ...protoVarintField(1, entries.length - index),
      ...protoVarintField(2, 1),
      ...protoBytes(3, text),
    ]),
  );
  const message = Uint8Array.from(nested.flatMap((item) => protoBytes(3, item)));
  const info = Uint8Array.from([...protoVarintField(1, 6005), ...protoVarintField(3, message.length)]);
  const archive = Uint8Array.from([...protoVarintField(1, 2), ...protoBytes(2, info)]);
  const payload = new Uint8Array(protoVarint(archive.length).length + archive.length + message.length);
  const length = protoVarint(archive.length);
  payload.set(length, 0);
  payload.set(archive, length.length);
  payload.set(message, length.length + archive.length);
  return appleChunk(0, snappyLiteral(payload));
}

test("a modern Pages package reads the archive text instead of stopping at the preview picture", async () => {
  // Constructed in the real Apple chunk and StorageArchive shape. Not a Pages.app export.
  const pages = makeZipBytes({
    "preview.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    "Index/Document.iwa": storageArchive("The dangerous duty of delight is to enjoy God."),
    "Index/Tables/DataList.iwa": stringList(["Cell nine", "Column one"]),
  });
  const blocks = await parseDocument("Book Review:Notes: The Dangerous Duty of Delight by Piper.pages", pages);
  const text = blocks.map((block) => block.text).join("\n");
  assert.match(text, /dangerous duty of delight/);
  assert.equal(blocks.some((block) => block.locator === "unreadable"), false);
  assert.doesNotMatch(text, /picture preview/);
  const column = blocks.findIndex((block) => block.text === "Column one");
  const cell = blocks.findIndex((block) => block.text === "Cell nine");
  assert.ok(column >= 0 && cell > column);
});

test("iWork '09 skips ghost text and reads cells from index.xml and index.apxl", async () => {
  const xml = `<?xml version="1.0"?>
<sl:document>
  <sf:p sf:style="paragraph-style-32"><sf:ghost-text>Lorem ipsum dolor sit amet</sf:ghost-text></sf:p>
  <sf:p sf:style="paragraph-style-32">Sample pages document<sf:br/></sf:p>
  <sf:ct sf:s="SFTCellStyle-1" sfa:s="Column one"/>
</sl:document>`;
  const gzip = execFileSync("python3", ["-c", "import gzip,sys; sys.stdout.buffer.write(gzip.compress(sys.stdin.buffer.read()))"], {
    input: Buffer.from(xml),
  });
  const pages = makeZipBytes({
    "QuickLook/Thumbnail.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    "index.xml.gz": gzip,
  });
  const blocks = await parseDocument("notes.pages", pages);
  const text = blocks.map((block) => block.text).join("\n");
  assert.match(text, /Sample pages document/);
  assert.match(text, /Column one/);
  assert.doesNotMatch(text, /Lorem ipsum/);

  const apxl = `<?xml version="1.0"?><key:presentation><sf:p>A sample presentation</sf:p><sf:ct sfa:s="Cell one"/></key:presentation>`;
  const key = makeZipBytes({
    "thumbs/slide.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    "index.apxl": new TextEncoder().encode(apxl),
  });
  const slides = await parseDocument("talk.key", key);
  assert.match(slides.map((block) => block.text).join("\n"), /sample presentation/);
  assert.match(slides.map((block) => block.text).join("\n"), /Cell one/);
});

test("a zip data descriptor and a ZIP64 size still yield the entry", async () => {
  const descriptor = execFileSync("python3", ["-c", `
import struct, sys, zlib
xml = b'''<?xml version="1.0"?><sl:document><sf:p>Outage window in September.</sf:p></sl:document>'''
name = b"index.xml"
crc = zlib.crc32(xml) & 0xffffffff
# Flag bit 3: the local header sizes are zero and the real sizes follow the data.
local = struct.pack("<IHHHHHIIIHH", 0x04034b50, 20, 8, 0, 0, 0, 0, 0, 0, len(name), 0) + name + xml
desc = struct.pack("<IIII", 0x08074b50, crc, len(xml), len(xml))
cd = struct.pack("<IHHHHHHIIIHHHHHII", 0x02014b50, 20, 20, 8, 0, 0, 0, crc, len(xml), len(xml), len(name), 0, 0, 0, 0, 0, 0) + name
eocd = struct.pack("<IHHHHIIH", 0x06054b50, 0, 0, 1, 1, len(cd), len(local) + len(desc), 0)
sys.stdout.buffer.write(local + desc + cd + eocd)
`]);
  const described = await parseDocument("descriptor.pages", descriptor);
  assert.equal(descriptor[6] & 0x08, 0x08);
  assert.equal(descriptor.readUInt32LE(18), 0);
  assert.match(described.map((block) => block.text).join("\n"), /September/);

  const wide = execFileSync("python3", ["-c", `
import io, struct, sys, zipfile, zlib
name = b"Index/Notes cafe\\xcc\\x81.iwa"
# A tiny stored payload. The central directory advertises ZIP64 sizes.
payload = b"stored-text"
buf = io.BytesIO()
local = struct.pack("<IHHHHHIIIHH", 0x04034b50, 20, 0, 0, 0, 0, zlib.crc32(payload) & 0xffffffff, len(payload), len(payload), len(name), 0) + name + payload
cd_extra = struct.pack("<HHQQ", 1, 16, len(payload), len(payload))
cd = struct.pack("<IHHHHHHIIIHHHHHII", 0x02014b50, 45, 45, 0, 0, 0, 0, zlib.crc32(payload) & 0xffffffff, 0xffffffff, 0xffffffff, len(name), len(cd_extra), 0, 0, 0, 0, 0) + name + cd_extra
eocd = struct.pack("<IHHHHIIH", 0x06054b50, 0, 0, 1, 1, len(cd), len(local), 0)
sys.stdout.buffer.write(local + cd + eocd)
`]);
  const { unzip } = await import("../lib/zip.js");
  const files = await unzip(wide);
  const key = Object.keys(files).find((name) => name.includes("cafe"));
  assert.ok(key);
  assert.equal(new TextDecoder().decode(files[key]), "stored-text");
});

test("a picture-only Pages file stays in the set with an export note", async () => {
  const pages = makeZipBytes({ "preview.jpg": Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]) });
  const blocks = await parseDocument("scan.pages", pages);
  assert.equal(blocks[0].locator, "unreadable");
  assert.match(blocks[0].text, /Couldn't read text from scan\.pages/);
  assert.match(blocks[0].text, /picture preview/);
  assert.match(blocks[0].text, /Export it as PDF or Word/);
});

test("spreadsheets, rich text, html, json, xml, and unknown files", async () => {
  const xlsx = makeZipBytes({
    "xl/sharedStrings.xml":
      '<sst><si><t>Riverside tie</t></si><si><r><t>112</t></r><r><t> MVA</t></r></si></sst>',
    "xl/worksheets/sheet1.xml":
      '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c t="inlineStr"><is><t>80 percent of nameplate</t></is></c></row></sheetData></worksheet>',
  });
  const sheet = await parseDocument("figures.xlsx", xlsx);
  assert.equal(sheet[0].locator, "sheet 1");
  assert.match(sheet[0].text, /Riverside tie/);
  assert.match(sheet[0].text, /112 MVA/);
  assert.match(sheet[0].text, /80 percent/);

  const odt = makeZipBytes({
    "content.xml": "<office:document-content><text:p>Outage window in September.</text:p></office:document-content>",
  });
  const writer = await parseDocument("notes.odt", odt);
  assert.match(writer[0].text, /September/);

  const rtf = await parseDocument(
    "notes.rtf",
    new TextEncoder().encode("{\\rtf1\\ansi Riverside tie reached 112 MVA.\\par Keep loading at 80 percent.}"),
  );
  assert.match(rtf.map((block) => block.text).join(" "), /112 MVA/);
  assert.match(rtf.map((block) => block.text).join(" "), /80 percent/);

  const html = await parseDocument("notes.html", new TextEncoder().encode("<p>NERC reliability standard</p><script>secret</script>"));
  assert.match(html[0].text, /NERC reliability/);
  assert.equal(html.some((block) => /secret/.test(block.text)), false);

  const json = await parseDocument("notes.json", new TextEncoder().encode('{"note":"two-week outage window"}'));
  assert.match(json[0].text, /two-week outage window/);

  const xml = await parseDocument("notes.xml", new TextEncoder().encode("<note>sixteen month lead time</note>"));
  assert.match(xml[0].text, /sixteen month lead time/);

  const sniffed = await parseDocument("meeting.log", new TextEncoder().encode("Peak load was 112 MVA.\n"));
  assert.match(sniffed[0].text, /112 MVA/);

  const binary = await parseDocument("mystery.bin", Uint8Array.from([0, 1, 2, 3, 4, 255, 0, 8]));
  assert.equal(binary[0].locator, "unreadable");
  assert.match(binary[0].text, /Couldn't read text from mystery\.bin/);
  assert.match(binary[0].text, /Export it as PDF or Word/);
});

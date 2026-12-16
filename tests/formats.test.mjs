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
  return Uint8Array.from([body.length, (body.length - 1) << 2, ...body]);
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

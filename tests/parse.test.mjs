import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chunkBlocks } from "../lib/chunk.js";
import { parseCsv, parseDocument } from "../lib/parse.js";

function makeZip(entries) {
  const script = `
import json, sys, zipfile, io
entries = json.loads(sys.stdin.read())
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name, text in entries.items():
        archive.writestr(name, text)
sys.stdout.buffer.write(buf.getvalue())
`;
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(entries) });
}

function makePdf(pages) {
  const script = String.raw`
import json, sys
pages = json.loads(sys.stdin.read())

def esc(text):
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

objects = []
objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
kids = " ".join(f"{3+i*2} 0 R" for i in range(len(pages)))
objects.append(f"<< /Type /Pages /Count {len(pages)} /Kids [{kids}] >>".encode())
font_id = 3 + len(pages) * 2
for index, text in enumerate(pages):
    page_id = 3 + index * 2
    content_id = page_id + 1
    objects.append(
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_id} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
    )
    stream = f"BT /F1 12 Tf 72 720 Td ({esc(text)}) Tj ET\n".encode()
    objects.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"endstream")
objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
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
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(pages) });
}

test("csv keeps quoted commas and row numbers", () => {
  const rows = parseCsv('asset,note\n"Riverside, tie","He said ""peak"""\n');
  assert.equal(rows[1][0], "Riverside, tie");
  assert.equal(rows[1][1], 'He said "peak"');
});

test("csv, markdown, and text keep locators and outline flags", async () => {
  const csv = await parseDocument(
    "figures.csv",
    new TextEncoder().encode("asset,metric,value\nRiverside tie,summer peak,112\n"),
  );
  assert.equal(csv[0].locator, "row 2");
  assert.match(csv[0].text, /summer peak/);
  assert.match(csv[0].text, /112/);

  const markdown = await parseDocument(
    "talk-outline.md",
    new TextEncoder().encode("# Briefing\n\n## Spare transformer\nLead time is 16 months.\n"),
  );
  const spare = markdown.find((block) => /Spare transformer/.test(block.locator));
  assert.ok(spare);
  assert.equal(spare.isOutline, true);
  assert.match(spare.text, /16 months/);

  const notes = await parseDocument(
    "loading-notes.txt",
    new TextEncoder().encode("Reached 112 MVA.\n\nLimit is 80 percent.\n"),
  );
  assert.equal(notes.length, 2);
  assert.equal(notes[0].isOutline, true);
  assert.equal(notes[1].locator, "paragraph 2");
});

test("docx and pptx expose paragraph and slide text", async () => {
  const docx = makeZip({
    "word/document.xml":
      "<w:document><w:p><w:r><w:t>Spare transformer lead time is 16 months. NERC &amp; reliability.</w:t></w:r></w:p></w:document>",
  });
  const word = await parseDocument("spare.docx", docx);
  assert.equal(word[0].locator, "paragraph 1");
  assert.match(word[0].text, /NERC & reliability/);

  const pptx = makeZip({
    "ppt/slides/slide2.xml": "<p:sld><a:t>Ask for a two-week outage window.</a:t></p:sld>",
    "ppt/slides/slide1.xml": "<p:sld><a:t>Riverside summer briefing</a:t></p:sld>",
  });
  const slides = await parseDocument("briefing.pptx", pptx);
  assert.deepEqual(
    slides.map((block) => block.locator),
    ["slide 1", "slide 2"],
  );
  assert.match(slides[1].text, /outage window/);
});

test("pdf text keeps the page number", async () => {
  const pdf = makePdf([
    "Nameplate rating of the Riverside transformer is 130 MVA.",
    "A written exception is required above 80 percent of nameplate.",
  ]);
  const pages = await parseDocument("nameplate.pdf", pdf);
  assert.equal(pages[0].locator, "p. 1");
  assert.match(pages[0].text, /130 MVA/);
  assert.equal(pages[1].locator, "p. 2");
  assert.match(pages[1].text, /80 percent/);
});

test("long notes are split into overlapping chunks with the same locator", () => {
  const text = Array.from({ length: 40 }, (_, index) => `sentence ${index} about the Riverside transformer loading limit`).join(" ");
  const chunks = chunkBlocks([{ fileName: "notes.txt", locator: "paragraph 1", text, isOutline: true }]);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.every((chunk) => chunk.locator === "paragraph 1"), true);
  assert.match(chunks.at(-1).text, /sentence 39/);
});

test("sample documents on disk parse", async () => {
  const outline = await parseDocument("talk-outline.md", readFileSync(new URL("../samples/talk-outline.md", import.meta.url)));
  assert.ok(outline.some((block) => block.isOutline && /NERC/.test(block.text)));
  const pdf = await parseDocument("nameplate.pdf", readFileSync(new URL("../samples/nameplate.pdf", import.meta.url)));
  assert.ok(pdf.some((block) => block.locator === "p. 1" && /130 MVA/.test(block.text)));
});

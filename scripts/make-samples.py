#!/usr/bin/env python3
"""Write the sample briefing documents used by tests and the browser demo."""

import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1] / "samples"


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_pdf(pages: list[str]) -> bytes:
    objects: list[bytes] = [b"<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{3 + index * 2} 0 R" for index in range(len(pages)))
    objects.append(f"<< /Type /Pages /Count {len(pages)} /Kids [{kids}] >>".encode())
    font_id = 3 + len(pages) * 2
    for index, text in enumerate(pages):
        page_id = 3 + index * 2
        content_id = page_id + 1
        objects.append(
            (
                f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_id} 0 R "
                f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>"
            ).encode()
        )
        stream = f"BT /F1 12 Tf 72 720 Td ({pdf_escape(text)}) Tj ET\n".encode()
        objects.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"endstream")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n".encode()
    out += b"0000000000 65535 f \n"
    for offset in offsets[1:]:
        out += f"{offset:010d} 00000 n \n".encode()
    out += f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    (ROOT / "talk-outline.md").write_text(
        """# Riverside summer briefing

## Why summer peak matters
The Riverside 138 kV tie carries the neighborhood through July and August.

## Tie line loading
State last July's peak in MVA before discussing the limit.

## Transformer loading limit
Continuous loading stays at or below 80 percent of nameplate unless there is a written exception.

## Spare transformer
The spare transformer lead time is 16 months. Say this before asking for a decision.

## NERC reminder
Mention the NERC reliability standard for the planned outage.

## Outage window
The decision we need today is a two-week outage window in September for the Riverside tie.
""",
        encoding="utf-8",
    )
    (ROOT / "loading-notes.txt").write_text(
        """Last July the Riverside 138 kV tie reached 112 MVA, one hundred twelve MVA.

The nameplate rating is 130 MVA.

Keep continuous transformer loading at or below 80 percent of nameplate.

A plan to run at 95 percent of nameplate needs a written exception.
""",
        encoding="utf-8",
    )
    (ROOT / "figures.csv").write_text(
        "asset,metric,value,unit\n"
        "Riverside 138 kV tie,summer peak,112,MVA\n"
        "Riverside transformer,nameplate,130,MVA\n"
        "Spare transformer,lead time,16,months\n",
        encoding="utf-8",
    )
    (ROOT / "nameplate.pdf").write_bytes(
        build_pdf(
            [
                "Nameplate rating of the Riverside transformer is 130 MVA.",
                "A written exception is required above 80 percent of nameplate.",
            ]
        )
    )
    docx = ROOT / "spare-transformer.docx"
    with zipfile.ZipFile(docx, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "word/document.xml",
            "<w:document><w:p><w:r><w:t>Spare transformer lead time is 16 months from the purchase order. NERC &amp; reliability both belong in the briefing.</w:t></w:r></w:p></w:document>",
        )
    pptx = ROOT / "briefing.pptx"
    with zipfile.ZipFile(pptx, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("ppt/slides/slide1.xml", "<p:sld><a:t>Riverside summer briefing</a:t></p:sld>")
        archive.writestr(
            "ppt/slides/slide2.xml",
            "<p:sld><a:t>Ask for a two-week outage window in September.</a:t></p:sld>",
        )
    (ROOT / "README.json").write_text(
        json.dumps({"note": "Sample files for the Riverside briefing demo."}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"wrote samples in {ROOT}")


if __name__ == "__main__":
    main()

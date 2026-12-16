#!/usr/bin/env python3
"""Draw the Live Prompter icons. Re-run after changing the glyph."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1] / "icons"
INK = "#10211C"
AMBER = "#E0A84A"
CREAM = "#F4F1EA"


def draw_icon(size: int, maskable: bool) -> Image.Image:
    image = Image.new("RGB", (size, size), INK)
    draw = ImageDraw.Draw(image)
    margin = int(round(size * (0.22 if maskable else 0.16)))
    box = (margin, margin, size - margin, size - margin)
    draw.ellipse(box, fill=AMBER)
    bars = 4
    inner = int(round(size * 0.12))
    left = margin + inner
    right = size - margin - inner
    gap = (right - left) / bars
    mid = size / 2
    heights = (0.28, 0.62, 0.44, 0.7)
    thickness = max(3, size // 28)
    for index, height in enumerate(heights):
        center = left + gap * (index + 0.5)
        half = (size * height) / 2 * (0.55 if maskable else 0.62)
        draw.rounded_rectangle(
            (center - thickness / 2, mid - half, center + thickness / 2, mid + half),
            radius=thickness / 2,
            fill=CREAM,
        )
    return image


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    outputs = {
        "favicon-32.png": draw_icon(32, False),
        "apple-touch-icon.png": draw_icon(180, False),
        "icon-192.png": draw_icon(192, False),
        "icon-512.png": draw_icon(512, False),
        "icon-maskable-192.png": draw_icon(192, True),
        "icon-maskable-512.png": draw_icon(512, True),
    }
    for name, image in outputs.items():
        path = ROOT / name
        image.save(path, "PNG")
        print(f"wrote {path} ({image.size[0]}x{image.size[1]})")


if __name__ == "__main__":
    main()

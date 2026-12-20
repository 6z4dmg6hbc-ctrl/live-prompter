import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

function token(name) {
  const match = css.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(match, `missing ${name}`);
  return match[1];
}

function channel(value) {
  const scaled = value / 255;
  return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = channel((value >> 16) & 255);
  const green = channel((value >> 8) & 255);
  const blue = channel(value & 255);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(foreground, background) {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

test("section text stays at least 4.5:1 on the light Hearing, Ordered, and Clues tints", () => {
  const pairs = [
    [token("--text"), token("--bg")],
    [token("--muted"), token("--bg")],
    [token("--hearing-text"), token("--hearing-panel")],
    [token("--hearing-label"), token("--hearing-panel")],
    [token("--hearing-muted"), token("--hearing-panel")],
    [token("--ordered-text"), token("--ordered-panel")],
    [token("--ordered-label"), token("--ordered-panel")],
    [token("--ordered-muted"), token("--ordered-panel")],
    [token("--ordered-text"), token("--ordered-card")],
    [token("--ordered-muted"), token("--ordered-upcoming")],
    [token("--clues-text"), token("--clues-panel")],
    [token("--clues-label"), token("--clues-panel")],
    [token("--clues-muted"), token("--clues-panel")],
    [token("--clues-text"), token("--clues-card")],
    [token("--highlight-ink"), token("--highlight")],
    ["#7a4e00", token("--clues-card")],
    ["#5b3d8a", token("--clues-card")],
    ["#0b5563", token("--clues-card")],
    ["#8d342c", token("--clues-card")],
    ["#1f4f56", token("--clues-card")],
    [token("--amber-ink"), token("--amber")],
    ["#ffffff", token("--pause")],
    [token("--text"), token("--card")],
    [token("--text"), token("--button")],
  ];
  for (const [foreground, background] of pairs) {
    const ratio = contrast(foreground, background);
    assert.ok(ratio >= 4.5, `${foreground} on ${background} is ${ratio.toFixed(2)}:1`);
  }
  assert.notEqual(token("--ordered-panel"), token("--clues-panel"));
  assert.notEqual(token("--ordered-line"), token("--clues-line"));
  assert.match(css, /color-scheme:\s*light/);
});

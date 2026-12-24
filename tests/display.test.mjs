import assert from "node:assert/strict";
import test from "node:test";
import { splitMarkdownBold, visibleCardText } from "../lib/display.js";

test("Clue card markdown bold becomes runs and leftover asterisks are stripped", () => {
  assert.deepEqual(splitMarkdownBold("The **spare transformer** lead time is 16 months."), [
    { text: "The ", bold: false },
    { text: "spare transformer", bold: true },
    { text: " lead time is 16 months.", bold: false },
  ]);
  assert.equal(visibleCardText("Say **112 MVA** before the limit."), "Say 112 MVA before the limit.");
  assert.equal(visibleCardText("Keep <script>alert(1)</script> as text."), "Keep <script>alert(1)</script> as text.");
  assert.equal(visibleCardText("Unpaired ** markers drop."), "Unpaired  markers drop.");
  assert.deepEqual(splitMarkdownBold(""), []);
});

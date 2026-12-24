/**
 * Split a Clue card string into plain and **bold** runs.
 * Unpaired ** markers are dropped so raw asterisks do not show.
 */
export function splitMarkdownBold(text) {
  const source = String(text || "");
  const runs = [];
  const pattern = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > last) {
      const plain = source.slice(last, match.index).replace(/\*\*/g, "");
      if (plain) runs.push({ text: plain, bold: false });
    }
    runs.push({ text: match[1], bold: true });
    last = match.index + match[0].length;
  }
  if (last < source.length) {
    const plain = source.slice(last).replace(/\*\*/g, "");
    if (plain) runs.push({ text: plain, bold: false });
  }
  if (!runs.length && source) runs.push({ text: source.replace(/\*\*/g, ""), bold: false });
  return runs;
}

export function visibleCardText(text) {
  return splitMarkdownBold(text).map((run) => run.text).join("");
}

export function chunkBlocks(blocks, target = 480, overlap = 80) {
  const chunks = [];
  for (const block of blocks || []) {
    const text = String(block.text || "").trim();
    if (!text) continue;
    if (text.length <= target) {
      chunks.push({ ...block, text });
      continue;
    }
    let start = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + target);
      if (end < text.length) {
        const space = text.lastIndexOf(" ", end);
        if (space > start + target * 0.5) end = space;
      }
      const piece = text.slice(start, end).trim();
      if (piece) chunks.push({ ...block, text: piece });
      if (end >= text.length) break;
      const next = end - overlap;
      start = next > start ? next : end;
    }
  }
  return chunks;
}

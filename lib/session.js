import { kindLabel } from "./cards.js";

export function sessionFilename(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `live-prompter-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.md`;
}

function lineFor(card) {
  const source = card.fileName
    ? `\n  - Source: ${card.fileName}${card.locator ? ` · ${card.locator}` : ""}`
    : "";
  return `- **${kindLabel(card.kind)}.** ${card.text}${source}`;
}

export function sessionToMarkdown(session) {
  const prep = session?.prep || {};
  const segments = session?.segments || [];
  const ordered = session?.ordered || session?.material || [];
  const clues = session?.clues || [];
  const when = new Date(session?.updatedAt || Date.now());
  return [
    "# Live Prompter session",
    "",
    `Saved: ${when.toLocaleString()}`,
    "",
    "## Goal",
    prep.goal || "(none)",
    "",
    "## Audience",
    prep.audience || "(none)",
    "",
    "## Transcript",
    segments.map((segment) => segment.text).join(" ").trim() || "(empty)",
    "",
    "## Ordered",
    ordered.length ? ordered.map(lineFor).join("\n") : "(nothing shown)",
    "",
    "## Clues",
    clues.length ? clues.map(lineFor).join("\n") : "(nothing shown)",
    "",
  ].join("\n");
}

export function rememberCard(list, card, at = Date.now()) {
  const id = card.id;
  if (!id || list.some((item) => item.id === id)) return list;
  list.push({ ...card, at });
  return list;
}

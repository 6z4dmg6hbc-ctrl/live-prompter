import { cleanText, decodeXml, unzip } from "./zip.js";

let pdfjsModule;

async function loadPdfjs() {
  if (!pdfjsModule) pdfjsModule = await import("../vendor/pdfjs/pdf.min.js");
  if (pdfjsModule.setVerbosityLevel && pdfjsModule.VerbosityLevel) {
    pdfjsModule.setVerbosityLevel(pdfjsModule.VerbosityLevel.ERRORS);
  }
  pdfjsModule.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.js", import.meta.url).href;
  return pdfjsModule;
}

async function quiet(work) {
  const original = console.log;
  console.log = (...args) => {
    const message = String(args[0] ?? "");
    if (
      message.startsWith("Warning: Cannot load") ||
      message.startsWith("Warning: Cannot polyfill") ||
      message.startsWith("Warning: UnknownErrorException") ||
      message.startsWith("Warning: Ensure")
    ) {
      return;
    }
    original.apply(console, args);
  };
  try {
    return await work();
  } finally {
    console.log = original;
  }
}

function outlineName(fileName) {
  return /outline|agenda|notes/i.test(fileName);
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const source = String(text || "").replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => item.some((value) => String(value).trim()));
}

function parseCsvBlocks(fileName, text, isOutline) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const headers = rows[0].map((header) => header.trim() || "Column");
  const blocks = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const parts = [];
    rows[rowIndex].forEach((value, column) => {
      const trimmed = value.trim();
      if (!trimmed) return;
      parts.push(`${headers[column] || "Column"}: ${trimmed}`);
    });
    const joined = parts.join(". ");
    if (!joined) continue;
    blocks.push({
      fileName,
      locator: `row ${rowIndex + 1}`,
      text: joined,
      isOutline,
    });
  }
  return blocks;
}

function parseTextBlocks(fileName, text, isOutline) {
  const parts = String(text).replace(/\r\n/g, "\n").split(/\n\s*\n/);
  const blocks = [];
  for (const part of parts) {
    const cleaned = cleanText(part);
    if (!cleaned) continue;
    blocks.push({
      fileName,
      locator: parts.length > 1 ? `paragraph ${blocks.length + 1}` : "text",
      text: cleaned,
      isOutline,
    });
  }
  return blocks;
}

function parseMarkdownBlocks(fileName, text, outlineFile) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let heading = "";
  let buffer = [];
  const flush = () => {
    const body = cleanText(buffer.join(" "));
    buffer = [];
    const content = cleanText(heading ? `${heading}. ${body}` : body);
    if (!content) return;
    blocks.push({
      fileName,
      locator: heading || "text",
      text: content,
      isOutline: outlineFile || Boolean(heading),
    });
  };
  for (const line of lines) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      flush();
      heading = match[2].trim();
    } else buffer.push(line);
  }
  flush();
  return blocks;
}

async function parseDocx(fileName, bytes, isOutline) {
  const files = await unzip(bytes);
  const xmlBytes = files["word/document.xml"];
  if (!xmlBytes) throw new Error("That Word file has no readable text.");
  const xml = new TextDecoder().decode(xmlBytes);
  const blocks = [];
  let count = 0;
  for (const part of xml.split(/<\/w:p>/i)) {
    const pieces = [...part.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/gi)].map((match) => decodeXml(match[1]));
    const text = cleanText(pieces.join(""));
    if (!text) continue;
    count += 1;
    blocks.push({ fileName, locator: `paragraph ${count}`, text, isOutline });
  }
  return blocks;
}

async function parsePptx(fileName, bytes, isOutline) {
  const files = await unzip(bytes);
  const slides = Object.keys(files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));
  const blocks = [];
  for (const slidePath of slides) {
    const slideNumber = Number(slidePath.match(/slide(\d+)\.xml/i)[1]);
    const xml = new TextDecoder().decode(files[slidePath]);
    const pieces = [...xml.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>/gi)].map((match) => decodeXml(match[1]));
    const text = cleanText(pieces.join(" "));
    if (!text) continue;
    blocks.push({ fileName, locator: `slide ${slideNumber}`, text, isOutline });
  }
  return blocks;
}

async function parsePdf(fileName, bytes, isOutline) {
  return quiet(async () => {
    const pdfjs = await loadPdfjs();
    const standardFontDataUrl = new URL("../vendor/pdfjs/standard_fonts/", import.meta.url).href;
    const task = pdfjs.getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      standardFontDataUrl,
      useSystemFonts: true,
    });
    const doc = await task.promise;
    const blocks = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = cleanText(content.items.map((item) => (item && "str" in item ? item.str : "")).join(" "));
      if (text) blocks.push({ fileName, locator: `p. ${pageNumber}`, text, isOutline });
    }
    if (doc.destroy) await doc.destroy();
    return blocks;
  });
}

export async function parseDocument(fileName, data) {
  const name = String(fileName || "notes.txt").split(/[/\\]/).pop();
  const extension = (name.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  // Copy so a Node Buffer is not handed to pdf.js, which rejects Buffer specifically.
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(view);
  const isOutline = outlineName(name);
  let blocks;
  if (extension === "csv") blocks = parseCsvBlocks(name, new TextDecoder().decode(bytes), isOutline);
  else if (extension === "md" || extension === "markdown") {
    blocks = parseMarkdownBlocks(name, new TextDecoder().decode(bytes), isOutline);
  } else   if (extension === "txt" || extension === "") {
    blocks = parseTextBlocks(name, new TextDecoder().decode(bytes), isOutline);
  } else if (extension === "docx") blocks = await parseDocx(name, bytes, isOutline);
  else if (extension === "pptx") blocks = await parsePptx(name, bytes, isOutline);
  else if (extension === "pdf") blocks = await parsePdf(name, bytes, isOutline);
  else throw new Error(`Live Prompter can't read .${extension || "that"} files yet.`);
  return blocks.filter((block) => block.text);
}

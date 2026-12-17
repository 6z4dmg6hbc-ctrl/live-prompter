import { iworkArchiveBlocks } from "./iwa.js";
import { readableText, readIwaPayloads } from "./snappy.js";
import { cleanText, decodeXml, ungzip, unzip } from "./zip.js";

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

function cleanLines(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => decodeXml(line).replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function parseTextBlocks(fileName, text, isOutline) {
  const parts = String(text).replace(/\r\n/g, "\n").split(/\n\s*\n/);
  const blocks = [];
  for (const part of parts) {
    const cleaned = cleanLines(part);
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
    const body = cleanLines(buffer.join("\n"));
    buffer = [];
    const content = heading ? (body ? `${heading}\n${body}` : heading) : body;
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

function unreadableNote(fileName, extra) {
  const reason = extra ? ` ${extra}` : "";
  return [
    {
      fileName,
      locator: "unreadable",
      text: `Couldn't read text from ${fileName}.${reason} Export it as PDF or Word.`,
      isOutline: false,
    },
  ];
}

function decodeLooseText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function looksLikeText(bytes) {
  if (!bytes.length) return false;
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  let odd = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 9 || (byte > 13 && byte < 32)) odd += 1;
  }
  return odd / sample.length < 0.05;
}

function findEntries(files, pattern) {
  return Object.keys(files)
    .filter((name) => pattern.test(name))
    .sort();
}

async function packageFiles(bytes) {
  const files = await unzip(bytes);
  const nested = findEntries(files, /(^|\/)Index\.zip$/i);
  for (const name of nested) {
    try {
      Object.assign(files, await unzip(files[name]));
    } catch {
      // A damaged Index.zip still leaves the rest of the package.
    }
  }
  return files;
}

export function rtfToText(source) {
  return String(source)
    .replace(/\{\\\*\\[^{}]*\}/g, " ")
    .replace(/\\par[d]?/gi, "\n")
    .replace(/\\line/gi, "\n")
    .replace(/\\tab/gi, " ")
    .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u(-?\d+)\??/g, (_, num) => {
      let code = Number(num);
      if (code < 0) code += 65536;
      return String.fromCodePoint(code);
    })
    .replace(/\\[a-zA-Z]+-?\d* ?/g, "")
    .replace(/[{}]/g, " ");
}

function htmlToText(source) {
  return decodeXml(
    String(source)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h\d|div|li|tr)>/gi, "\n\n")
      .replace(/<[^>]+>/g, " "),
  );
}

function jsonToText(source) {
  const value = JSON.parse(source);
  const pieces = [];
  const walk = (node) => {
    if (typeof node === "string" || typeof node === "number") pieces.push(String(node));
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(value);
  return pieces.join("\n");
}

function sharedStrings(xml) {
  const items = [];
  for (const part of xml.split(/<si\b/i).slice(1)) {
    const texts = [...part.matchAll(/<t[^>]*>([^<]*)<\/t>/gi)].map((match) => decodeXml(match[1]));
    items.push(texts.join(""));
  }
  return items;
}

async function parseXlsx(fileName, bytes, isOutline) {
  const files = await unzip(bytes);
  const strings = sharedStrings(new TextDecoder().decode(files["xl/sharedStrings.xml"] || new Uint8Array()));
  const sheets = findEntries(files, /^xl\/worksheets\/sheet\d+\.xml$/i).sort(
    (a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]),
  );
  const blocks = [];
  for (const sheetPath of sheets) {
    const sheetNumber = Number(sheetPath.match(/sheet(\d+)\.xml/i)[1]);
    const xml = new TextDecoder().decode(files[sheetPath]);
    const rows = [];
    for (const row of xml.split(/<row\b/i).slice(1)) {
      const parts = [];
      for (const cell of row.split(/<c\b/i).slice(1)) {
        const type = /t="([^"]+)"/.exec(cell)?.[1] || "";
        const value = /<v>([^<]*)<\/v>/.exec(cell)?.[1];
        const inline = [...cell.matchAll(/<t[^>]*>([^<]*)<\/t>/gi)].map((match) => decodeXml(match[1])).join("");
        if (type === "s" && value != null) parts.push(strings[Number(value)] || "");
        else if (inline) parts.push(inline);
        else if (value) parts.push(decodeXml(value));
      }
      const text = cleanText(parts.filter(Boolean).join(". "));
      if (text) rows.push(text);
    }
    const text = cleanText(rows.join("\n"));
    if (text) blocks.push({ fileName, locator: `sheet ${sheetNumber}`, text, isOutline });
  }
  return blocks;
}

async function parseOdt(fileName, bytes, isOutline) {
  const files = await unzip(bytes);
  const xml = new TextDecoder().decode(files["content.xml"] || new Uint8Array());
  const blocks = [];
  for (const match of xml.matchAll(/<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/gi)) {
    const text = cleanText(match[1].replace(/<[^>]+>/g, " "));
    if (!text) continue;
    blocks.push({ fileName, locator: `paragraph ${blocks.length + 1}`, text, isOutline });
  }
  return blocks;
}

function iworkXmlPieces(xml) {
  const source = String(xml).replace(/<(?:sf:)?ghost-text\b[\s\S]*?<\/(?:sf:)?ghost-text>/gi, "");
  const pieces = [];
  const push = (text) => {
    const cleaned = cleanText(text);
    if (cleaned) pieces.push(cleaned);
  };
  for (const match of source.matchAll(/<sf:p\b[^>]*>([\s\S]*?)<\/sf:p>/gi)) {
    push(match[1].replace(/<sf:br\b[^>]*\/?>/gi, "\n").replace(/<[^>]+>/g, " "));
  }
  const outsideParagraphs = source.replace(/<sf:p\b[\s\S]*?<\/sf:p>/gi, " ");
  for (const match of outsideParagraphs.matchAll(/<sf:span\b[^>]*>([\s\S]*?)<\/sf:span>/gi)) {
    push(match[1].replace(/<[^>]+>/g, " "));
  }
  for (const match of source.matchAll(/<sf:ct\b[^>]*\bsfa:s=(?:"([^"]*)"|'([^']*)')/gi)) {
    push(match[1] || match[2] || "");
  }
  return pieces;
}

async function iwork09Blocks(fileName, files, isOutline) {
  const names = findEntries(files, /(^|\/)(?:index\.xml|index\.apxl|presentation\.apxl)(?:\.gz)?$/i);
  const pieces = [];
  for (const name of names) {
    let bytes = files[name];
    if (/\.gz$/i.test(name)) {
      try {
        bytes = await ungzip(bytes);
      } catch {
        continue;
      }
    }
    pieces.push(...iworkXmlPieces(new TextDecoder("utf-8", { fatal: false }).decode(bytes)));
  }
  return pieces.map((text, index) => ({
    fileName,
    locator: pieces.length > 1 ? `paragraph ${index + 1}` : "text",
    text,
    isOutline,
  }));
}

function iwaFallbackText(files) {
  const runs = [];
  for (const name of findEntries(files, /\.iwa$/i)) {
    if (/(^|\/)(?:DocumentStylesheet|Metadata|ViewState|MasterSlide)(?:-\d+)?\.iwa$/i.test(name)) continue;
    let payloads = [];
    try {
      payloads = readIwaPayloads(files[name]);
    } catch {
      continue;
    }
    for (const payload of payloads) {
      const text = readableText(payload);
      if (text) runs.push(text);
    }
  }
  return cleanText([...new Set(runs)].join("\n"));
}

async function parseIwork(fileName, bytes, isOutline) {
  const files = await packageFiles(bytes);
  const legacy = await iwork09Blocks(fileName, files, isOutline);
  if (legacy.length) return legacy;
  const preview = findEntries(files, /(^|\/)(?:QuickLook\/)?preview\.pdf$/i)[0];
  if (preview) {
    try {
      const pages = await parsePdf(fileName, files[preview], isOutline);
      if (pages.length) return pages;
    } catch {
      // The preview can be a picture-only PDF. Try the iWork text next.
    }
  }
  const archive = iworkArchiveBlocks(files).map((block) => ({
    fileName,
    locator: block.locator,
    text: block.text,
    isOutline,
  }));
  if (archive.length) return archive;
  const combined = iwaFallbackText(files);
  if (combined) return parseTextBlocks(fileName, combined, isOutline);
  if (findEntries(files, /(^|\/)(preview|thumbnail)\.(jpe?g|png)$/i).length || findEntries(files, /(^|\/)thumbs\/.+\.(jpe?g|png)$/i).length) {
    return unreadableNote(fileName, "Only a picture preview was inside it.");
  }
  return unreadableNote(fileName);
}

async function parseDocumentInner(name, bytes, extension, isOutline) {
  if (extension === "csv") return parseCsvBlocks(name, decodeLooseText(bytes), isOutline);
  if (extension === "md" || extension === "markdown") return parseMarkdownBlocks(name, decodeLooseText(bytes), isOutline);
  if (extension === "txt" || extension === "") return parseTextBlocks(name, decodeLooseText(bytes), isOutline);
  if (extension === "docx") return parseDocx(name, bytes, isOutline);
  if (extension === "pptx") return parsePptx(name, bytes, isOutline);
  if (extension === "pdf") return parsePdf(name, bytes, isOutline);
  if (extension === "xlsx" || extension === "xlsm") return parseXlsx(name, bytes, isOutline);
  if (extension === "odt") return parseOdt(name, bytes, isOutline);
  if (extension === "rtf") return parseTextBlocks(name, rtfToText(decodeLooseText(bytes)), isOutline);
  if (extension === "html" || extension === "htm") return parseTextBlocks(name, htmlToText(decodeLooseText(bytes)), isOutline);
  if (extension === "json") {
    const source = decodeLooseText(bytes);
    try {
      return parseTextBlocks(name, jsonToText(source), isOutline);
    } catch {
      return parseTextBlocks(name, source, isOutline);
    }
  }
  if (extension === "xml") return parseTextBlocks(name, htmlToText(decodeLooseText(bytes)), isOutline);
  if (extension === "pages" || extension === "key" || extension === "numbers") return parseIwork(name, bytes, isOutline);
  if (looksLikeText(bytes)) return parseTextBlocks(name, decodeLooseText(bytes), isOutline);
  return unreadableNote(name);
}

export async function parseDocument(fileName, data) {
  const name = String(fileName || "notes.txt").split(/[/\\]/).pop();
  const extension = (name.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  // Copy so a Node Buffer is not handed to pdf.js, which rejects Buffer specifically.
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(view);
  const isOutline = outlineName(name);
  try {
    const blocks = await parseDocumentInner(name, bytes, extension, isOutline);
    const usable = (blocks || []).filter((block) => block.text);
    return usable.length ? usable : unreadableNote(name);
  } catch {
    return unreadableNote(name);
  }
}

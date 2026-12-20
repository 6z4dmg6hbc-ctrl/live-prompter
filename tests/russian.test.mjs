import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { parseDocument } from "../lib/parse.js";
import {
  buildIndex,
  clueResults,
  matchedTerms,
  materialForTranscript,
  search,
  stem,
  tokens,
} from "../lib/retrieve.js";
import { stepSpokenThrough } from "../lib/sequence.js";
import { loadSettings, memoryStorage, saveSettings } from "../lib/settings.js";
import {
  buildTranscriptionRequest,
  createListener,
  recognitionLang,
  transcriptionLanguage,
} from "../lib/speech.js";

const russianNotes = [
  {
    fileName: "podklyuchenie.txt",
    locator: "paragraph 1",
    text: "Подключение трансформатора нужно закончить до пятницы.",
    isOutline: false,
  },
  {
    fileName: "vystuplenie.txt",
    locator: "paragraph 1",
    text: "Он будет говорить о резервном питании.",
    isOutline: false,
  },
  {
    fileName: "elka.txt",
    locator: "paragraph 1",
    text: "Ёлка стоит у входа в зал.",
    isOutline: false,
  },
  {
    fileName: "loading-notes.txt",
    locator: "paragraph 1",
    text: "Last July the Riverside tie reached 112 MVA.",
    isOutline: false,
  },
];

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

function makeCyrillicPdf(text) {
  const script = String.raw`
import json, sys
text = json.loads(sys.stdin.read())
chars = []
for ch in text:
    if ch not in chars:
        chars.append(ch)
codes = {ch: i + 1 for i, ch in enumerate(chars)}
hexstr = "".join(f"{codes[ch]:04X}" for ch in text)
bf = "\n".join(f"<{codes[ch]:04X}> <{ord(ch):04X}>" for ch in chars)
tounicode = (
    "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n"
    "/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n"
    "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n"
    f"{len(chars)} beginbfchar\n{bf}\nendbfchar\nendcmap\n"
    "CMapName currentdict /CMap defineresource pop\nend\nend\n"
)
stream = f"BT /F1 12 Tf 72 720 Td <{hexstr}> Tj ET\n"
objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    f"<< /Length {len(stream.encode())} >>\nstream\n{stream}endstream",
    "<< /Type /Font /Subtype /Type0 /BaseFont /CyrillicTest /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /CyrillicTest /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 8 0 R /DW 600 /CIDToGIDMap /Identity >>",
    f"<< /Length {len(tounicode.encode())} >>\nstream\n{tounicode}endstream",
    "<< /Type /FontDescriptor /FontName /CyrillicTest /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
]
out = bytearray(b"%PDF-1.4\n")
offsets = [0]
for number, body in enumerate(objects, start=1):
    offsets.append(len(out))
    out += f"{number} 0 obj\n{body}\nendobj\n".encode()
xref = len(out)
out += f"xref\n0 {len(objects)+1}\n".encode()
out += b"0000000000 65535 f \n"
for offset in offsets[1:]:
    out += f"{offset:010d} 00000 n \n".encode()
out += f"trailer << /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
sys.stdout.buffer.write(out)
`;
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(text) });
}

function pagesWithRussian(sentence) {
  const script = `
import json, sys, zipfile, io, base64
sentence = json.loads(sys.stdin.read())
text = sentence.encode()
payload = bytearray(4 + len(text) + 2)
payload[0] = 7
payload[3:3+len(text)] = text
payload[-1] = 9
body = bytes(payload)
length = []
rest = len(body)
while rest > 127:
    length.append((rest & 0x7f) | 0x80)
    rest >>= 7
length.append(rest)
if len(body) <= 60:
    header = [(len(body) - 1) << 2]
elif len(body) <= 256:
    header = [60 << 2, len(body) - 1]
else:
    header = [61 << 2, (len(body) - 1) & 0xff, (len(body) - 1) >> 8]
compressed = bytes(length + header) + body
iwa = bytes([len(compressed), 0, 0, 0]) + compressed
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as archive:
    archive.writestr("Index/Document.iwa", iwa)
sys.stdout.buffer.write(buf.getvalue())
`;
  return execFileSync("python3", ["-c", script], { input: JSON.stringify(sentence) });
}

class FakeRecognition {
  static instances = [];
  constructor() {
    this.lang = "";
    this.started = 0;
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started += 1;
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
}

function resultEvent(text, isFinal = true) {
  const item = [{ transcript: text }];
  item.isFinal = isFinal;
  return { resultIndex: 0, results: [item] };
}

test("Russian words stay in the index and ё matches е", () => {
  const kept = tokens("Подключение трансформатора", { relatedForms: false });
  assert.ok(kept.includes("подключение"));
  assert.ok(kept.includes("трансформатора"));
  assert.deepEqual(tokens("ёлка", { relatedForms: false }), tokens("елка", { relatedForms: false }));
  assert.equal(tokens("и на что подключение", { relatedForms: false }).includes("подключение"), true);
  assert.equal(tokens("и на что подключение", { relatedForms: false }).includes("что"), false);
  const index = buildIndex(russianNotes);
  assert.ok(index.tfs[0].terms.some((term) => /[а-я]/.test(term)));
  assert.equal(search(index, "елка", 1)[0].chunk.fileName, "elka.txt");
  assert.equal(search(index, "ёлка", 1)[0].chunk.fileName, "elka.txt");
});

test("Russian related forms match in search, clues, and speak-through", () => {
  assert.equal(stem("говорить"), stem("говорит"));
  assert.equal(stem("говорить"), stem("говорил"));
  assert.equal(stem("подключение"), stem("подключения"));
  const index = buildIndex(russianNotes);
  assert.equal(search(index, "говорил", 1)[0].chunk.fileName, "vystuplenie.txt");
  assert.equal(search(index, "подключения", 1)[0].chunk.fileName, "podklyuchenie.txt");
  const live = materialForTranscript({
    index,
    transcript: "Сейчас он говорил о резервном питании",
    prep: {},
  });
  assert.equal(live[0].fileName, "vystuplenie.txt");
  const typed = clueResults({ index, transcript: "", query: "подключения трансформатора", autoSearch: true });
  assert.equal(typed[0].fileName, "podklyuchenie.txt");
  assert.ok(matchedTerms(russianNotes[0].text, "подключения").some((word) => /подключ/i.test(word)));
  assert.equal(
    stepSpokenThrough(
      { text: "Он будет говорить о резервном питании завтра утром." },
      "Он говорил о резервном питании завтра утром на встрече.",
    ),
    true,
  );
});

test("a mixed English and Russian query finds both notes, and English search stays the same", () => {
  const index = buildIndex(russianNotes);
  const mixed = search(index, "Riverside подключение", 4).map((hit) => hit.chunk.fileName);
  assert.ok(mixed.includes("loading-notes.txt"));
  assert.ok(mixed.includes("podklyuchenie.txt"));
  const english = search(index, "the Riverside tie reached one hundred twelve MVA", 2);
  assert.equal(english[0].chunk.fileName, "loading-notes.txt");
  assert.equal(stem("connection"), stem("connect"));
  assert.equal(stem("management"), stem("manage"));
  assert.ok(tokens("one hundred twelve").includes("112"));
  assert.equal(tokens("the and of Riverside").includes("riverside"), true);
  assert.equal(tokens("the and of Riverside").includes("the"), false);
});

test("language setting defaults to English and is saved", () => {
  const storage = memoryStorage();
  assert.equal(loadSettings(storage).speechLanguage, "en");
  saveSettings(storage, { speechLanguage: "ru" });
  assert.equal(loadSettings(storage).speechLanguage, "ru");
  saveSettings(storage, { speechLanguage: "both", sttModel: "whisper-1" });
  assert.equal(loadSettings(storage).speechLanguage, "both");
  saveSettings(storage, { speechLanguage: "de" });
  assert.equal(loadSettings(storage).speechLanguage, "en");
  assert.equal(recognitionLang("en"), "en-US");
  assert.equal(recognitionLang("ru"), "ru-RU");
  assert.equal(recognitionLang("both", "ru"), "ru-RU");
  assert.equal(transcriptionLanguage("en"), "en");
  assert.equal(transcriptionLanguage("ru"), "ru");
  assert.equal(transcriptionLanguage("both"), "");
});

test("recognition and clip transcription follow the saved language", async () => {
  FakeRecognition.instances = [];
  const finals = [];
  let language = "en";
  const listener = createListener({
    Recognition: FakeRecognition,
    schedule(fn) {
      fn();
      return 1;
    },
    clear() {},
    getSettings: () => ({ speechLanguage: language }),
    onFinal: (text) => finals.push(text),
  });
  listener.start();
  assert.equal(FakeRecognition.instances[0].lang, "en-US");
  language = "ru";
  listener.syncLanguage();
  assert.equal(listener.listening, true);
  assert.equal(FakeRecognition.instances.at(-1).lang, "ru-RU");
  FakeRecognition.instances.at(-1).onresult(resultEvent("подключение готово"));
  assert.deepEqual(finals, ["подключение готово"]);

  language = "both";
  listener.syncLanguage();
  assert.equal(FakeRecognition.instances.at(-1).lang, "en-US");
  FakeRecognition.instances.at(-1).onend();
  assert.equal(listener.listening, true);
  assert.equal(FakeRecognition.instances.at(-1).lang, "ru-RU");
  FakeRecognition.instances.at(-1).onresult(resultEvent("резервное питание"));
  FakeRecognition.instances.at(-1).onend();
  assert.equal(FakeRecognition.instances.at(-1).lang, "ru-RU");
  assert.deepEqual(finals, ["подключение готово", "резервное питание"]);
  listener.stop();

  const englishClip = buildTranscriptionRequest({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "whisper-1",
    file: new Blob(["a"], { type: "audio/mp4" }),
    language: "en",
  });
  assert.equal(englishClip.body.get("language"), "en");
  const bothClip = buildTranscriptionRequest({
    baseUrl: "https://example.test/v1",
    apiKey: "k",
    model: "whisper-1",
    file: new Blob(["a"], { type: "audio/mp4" }),
    language: "",
  });
  assert.equal(bothClip.body.get("language"), null);

  let sentLanguage = "missing";
  const clipListener = createListener({
    Recognition: null,
    schedule(fn) {
      return fn;
    },
    clear() {},
    getSettings: () => ({
      speechLanguage: "ru",
      sttBaseUrl: "https://example.test/v1",
      sttApiKey: "k",
      sttModel: "whisper-1",
    }),
    recordClip: async () => new Blob(["audio"], { type: "audio/mp4" }),
    fetchImpl: async (_url, options) => {
      sentLanguage = options.body.get("language");
      clipListener.stop();
      return new Response(JSON.stringify({ text: "готово" }), { status: 200 });
    },
  });
  clipListener.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sentLanguage, "ru");
});

test("Russian text, Word, PDF, and Pages files keep their Cyrillic", async () => {
  const sentence = "Подключение трансформатора и ёлка у входа.";
  const text = await parseDocument("notes.txt", new TextEncoder().encode(sentence));
  assert.match(text[0].text, /Подключение трансформатора/);
  assert.match(text[0].text, /ёлка/);

  const docx = makeZip({
    "word/document.xml": `<w:document><w:p><w:r><w:t>${sentence}</w:t></w:r></w:p></w:document>`,
  });
  const word = await parseDocument("notes.docx", docx);
  assert.match(word[0].text, /Подключение трансформатора/);

  const pdf = await parseDocument("notes.pdf", makeCyrillicPdf(sentence));
  assert.match(pdf[0].text, /Подключение трансформатора/);
  assert.match(pdf[0].text, /ёлка/);

  const pages = await parseDocument("notes.pages", pagesWithRussian(sentence));
  assert.match(pages.map((block) => block.text).join("\n"), /Подключение трансформатора/);
});

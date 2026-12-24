import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/** The most text kept from one document. A longer one is cut, and the cut is said in the text. */
const maxChars = 400_000;

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', bull: "-" };

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return entities[name.toLowerCase()] ?? match;
  });
}

const tidy = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** The readable text of a web page: no scripts, styles, or markup, with headings, lists, and table rows kept as lines. */
export function htmlToText(html: string) {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|noscript|head|template)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h([1-6])\b[^>]*>/gi, (_match, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|tr|table|ul|ol|h[1-6]|pre|blockquote|figure)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return tidy(decode(body));
}

interface ZipEntry {
  name: string;
  read: () => Buffer;
}

/** The files in a zip (an Office document is one), read with the standard library only. */
function unzip(data: Buffer): ZipEntry[] {
  let end = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 65_557); at--) {
    if (data.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("This is not a zip-based Office file.");
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count && data.readUInt32LE(at) === 0x02014b50; index++) {
    const method = data.readUInt16LE(at + 10);
    const size = data.readUInt32LE(at + 20);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    entries.push({
      name,
      read: () => {
        const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
        const raw = data.subarray(start, start + size);
        return method === 0 ? raw : zlib.inflateRawSync(raw);
      },
    });
  }
  return entries;
}

const numbered = (name: string) => Number(name.match(/(\d+)\.xml$/)?.[1] ?? 0);
const textOf = (entry: ZipEntry | undefined) => (entry ? entry.read().toString("utf8") : "");

function wordText(xml: string) {
  return tidy(
    decode(
      xml
        .replace(/<w:tab\b[^>]*\/>/g, "\t")
        .replace(/<w:br\b[^>]*\/>/g, "\n")
        .replace(/<\/w:p>\s*<\/w:tc>/g, "</w:tc>")
        .replace(/<\/w:tc>/g, " | ")
        .replace(/<\/w:(p|tr)>/g, "\n")
        .replace(/<[^>]+>/g, "")
    )
  );
}

function slideText(xml: string) {
  return tidy(decode(xml.replace(/<\/a:p>/g, "\n").replace(/<a:br\b[^>]*\/>/g, "\n").replace(/<[^>]+>/g, "")));
}

function sheetText(entries: ZipEntry[]) {
  const shared = [...textOf(entries.find((entry) => entry.name === "xl/sharedStrings.xml")).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((match) =>
    decode([...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join(""))
  );
  const names = [...textOf(entries.find((entry) => entry.name === "xl/workbook.xml")).matchAll(/<sheet\b[^>]*name="([^"]*)"/g)].map((match) => decode(match[1]));
  const sheets = entries.filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)).sort((a, b) => numbered(a.name) - numbered(b.name));
  return sheets
    .map((sheet, index) => {
      const rows: string[] = [];
      for (const row of textOf(sheet).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [...row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((cell) => {
          const type = cell[1].match(/\bt="(\w+)"/)?.[1];
          const value = cell[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? cell[2]?.match(/<t\b[^>]*>([\s\S]*?)<\/t>/)?.[1] ?? "";
          return type === "s" ? shared[Number(value)] ?? "" : decode(value);
        });
        if (cells.some(Boolean)) rows.push(cells.join("\t").replace(/\t+$/, ""));
        if (rows.length >= 1000) {
          rows.push("[more rows not shown]");
          break;
        }
      }
      return `## Sheet: ${names[index] ?? `Sheet ${index + 1}`}\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

/**
 * The text of a document the agent cannot read as it is: a web page, or a Word, PowerPoint, or Excel file. Undefined for
 * a file that needs no conversion (text, PDF, images: the agent reads those itself) or one that cannot be read.
 */
export function extractText(file: string): string | undefined {
  const ext = path.extname(file).toLowerCase();
  try {
    let text: string;
    if (ext === ".html" || ext === ".htm") text = htmlToText(fs.readFileSync(file, "utf8"));
    else if ([".docx", ".pptx", ".xlsx"].includes(ext)) {
      const entries = unzip(fs.readFileSync(file));
      if (ext === ".docx") text = wordText(textOf(entries.find((entry) => entry.name === "word/document.xml")));
      else if (ext === ".pptx") {
        const slides = entries.filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name)).sort((a, b) => numbered(a.name) - numbered(b.name));
        const notes = new Map(entries.filter((entry) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(entry.name)).map((entry) => [numbered(entry.name), slideText(textOf(entry))]));
        text = slides.map((slide) => `## Slide ${numbered(slide.name)}\n${slideText(textOf(slide))}${notes.get(numbered(slide.name)) ? `\nNotes: ${notes.get(numbered(slide.name))}` : ""}`).join("\n\n");
      } else text = sheetText(entries);
    } else return undefined;
    if (!text.trim()) return undefined;
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[The document continues; the rest was cut at ${maxChars} characters.]` : text;
  } catch {
    return undefined;
  }
}

const scriptBlock = (html: string, type: string) => {
  const open = html.indexOf(`<script type="${type}"`);
  if (open < 0) return undefined;
  const start = html.indexOf(">", open) + 1;
  return html.slice(start, html.indexOf("</script>", start));
};

const textMimes = /^(text\/|application\/(javascript|json|xml))/;
const extensionFor = (mime: string) => (/javascript/.test(mime) ? ".js" : /css/.test(mime) ? ".css" : /html/.test(mime) ? ".html" : /json/.test(mime) ? ".json" : ".txt");

interface Bundle {
  template: string;
  /** Text files the page carries: its own code and styles, not the libraries it loads from a CDN. */
  files: Array<{ name: string; text: string }>;
  binaries: number;
  libraries: number;
}

/**
 * A page saved as one self-contained file that unpacks itself in the browser (a manifest of compressed assets and a
 * template). Its real content is in those, not in the visible markup. Undefined for any other page.
 */
export function unbundle(html: string): Bundle | undefined {
  const manifest = scriptBlock(html, "__bundler/manifest");
  const template = scriptBlock(html, "__bundler/template");
  if (!manifest || !template) return undefined;
  try {
    const assets = JSON.parse(manifest) as Record<string, { mime?: string; compressed?: boolean; data?: string }>;
    const libraryIds = new Set((JSON.parse(scriptBlock(html, "__bundler/ext_resources") || "[]") as Array<{ uuid?: string }>).map((item) => String(item.uuid)));
    const files: Bundle["files"] = [];
    let binaries = 0;
    let libraries = 0;
    for (const [id, asset] of Object.entries(assets)) {
      const mime = String(asset.mime ?? "");
      if (libraryIds.has(id)) {
        libraries++;
        continue;
      }
      if (!textMimes.test(mime) || !asset.data) {
        binaries++;
        continue;
      }
      const raw = Buffer.from(asset.data, "base64");
      files.push({ name: `${id.slice(0, 8)}${extensionFor(mime)}`, text: (asset.compressed ? zlib.gunzipSync(raw) : raw).toString("utf8") });
    }
    return { template: String(JSON.parse(template)), files, binaries, libraries };
  } catch {
    return undefined;
  }
}

/**
 * Writes the converted text of a document into `dir` and returns its path, or undefined when the file needs no
 * conversion. A self-unpacking page also gets a folder of its template and code, named in the text.
 */
export function saveExtractedText(file: string, dir: string): { path: string; chars: number } | undefined {
  const stat = fs.statSync(file);
  const base = `${path.basename(file)}.${stat.size.toString(36)}.${Math.round(stat.mtimeMs).toString(36)}`;
  const target = path.join(dir, `${base}.txt`);
  let text = extractText(file);
  const bundle = /\.html?$/i.test(file) ? unbundle(fs.readFileSync(file, "utf8")) : undefined;
  if (bundle) {
    const folder = path.join(dir, `${base}.files`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "template.html"), bundle.template);
    for (const item of bundle.files) fs.writeFileSync(path.join(folder, item.name), item.text);
    const listing = [["template.html", bundle.template.length], ...bundle.files.map((item) => [item.name, item.text.length] as const)].map(([name, size]) => `- ${path.join(folder, String(name))} (${size} characters)`);
    text = `This page is a self-contained prototype that unpacks itself in the browser (${bundle.libraries} library files from a CDN and ${bundle.binaries} images or fonts left out). Its real content is in the files below, which were unpacked for you. Read template.html (the markup, styles, and design tokens) and the JavaScript files (the screens, their text, data, and behaviour) before you plan.\n${listing.join("\n")}\n\n## Visible text of the template\n${htmlToText(bundle.template)}`;
  }
  if (!text) return undefined;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, text);
  return { path: target, chars: text.length };
}

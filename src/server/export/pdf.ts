import { deflateSync } from "node:zlib";
import { HELVETICA_BOLD_WIDTHS, HELVETICA_WIDTHS, WIN_ANSI_HIGH } from "./fonts.ts";

/**
 * A small PDF 1.4 writer for text, lines and filled boxes, with no dependency.
 * Text uses the standard Helvetica fonts every PDF reader has, in WinAnsiEncoding,
 * so nothing is embedded. Coordinates given to a page are from its top-left corner,
 * in points (1/72 inch).
 */

export type FontName = "regular" | "bold";
export type Rgb = readonly [number, number, number];

const WIDTHS: Record<FontName, readonly number[]> = { regular: HELVETICA_WIDTHS, bold: HELVETICA_BOLD_WIDTHS };
const RESOURCE: Record<FontName, string> = { regular: "F1", bold: "F2" };
const QUESTION_MARK = 0x3f;

function byteFor(ch: string): number {
  const cp = ch.codePointAt(0) as number;
  if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  const high = WIN_ANSI_HIGH.get(cp);
  if (high !== undefined) return high;
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return 0x20;
  // A letter outside the encoding prints as its base letter when it has one (ő as o).
  const base = ch.normalize("NFD").codePointAt(0) as number;
  if (base !== cp && ((base >= 0x41 && base <= 0x5a) || (base >= 0x61 && base <= 0x7a))) return base;
  return QUESTION_MARK;
}

/**
 * Text as WinAnsiEncoding bytes. Western European names keep their accents (José,
 * Zoë); a character the encoding has no glyph for becomes its base letter, or "?"
 * when there is none (Łukasz prints as ?ukasz, 王 as ?). The CSV keeps every name exact.
 */
export function winAnsi(text: string): number[] {
  return [...text.normalize("NFC")].map(byteFor);
}

/** Width of the text in points at this font size. */
export function textWidth(text: string, font: FontName, size: number): number {
  const widths = WIDTHS[font];
  return (winAnsi(text).reduce((sum, b) => sum + (widths[b] ?? 0), 0) * size) / 1000;
}

/** The longest start of the text that fits the width, ending in "…" when it was cut. */
export function fitText(text: string, font: FontName, size: number, maxWidth: number): string {
  if (textWidth(text, font, size) <= maxWidth) return text;
  const chars = [...text];
  while (chars.length > 0 && textWidth(`${chars.join("")}…`, font, size) > maxWidth) chars.pop();
  return chars.length > 0 ? `${chars.join("").trimEnd()}…` : "";
}

/** Splits text into lines no wider than maxWidth, breaking at spaces (a single long word is cut). */
export function wrapText(text: string, font: FontName, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, font, size) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = textWidth(word, font, size) <= maxWidth ? word : fitText(word, font, size, maxWidth);
  }
  if (line) lines.push(line);
  return lines;
}

/** A literal string: ( ) and \ escaped, bytes outside printable ASCII as octal, so the content stays ASCII. */
function literal(bytes: readonly number[]): string {
  let out = "(";
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += `\\${String.fromCharCode(b)}`;
    else if (b < 0x20 || b > 0x7e) out += `\\${b.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(b);
  }
  return `${out})`;
}

/** A text string for the document information: UTF-16BE with a byte order mark, so any title survives. */
function infoString(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return `<${hex}>`;
}

const num = (n: number) => {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};
const color = ([r, g, b]: Rgb) => `${num(r)} ${num(g)} ${num(b)}`;

export class PdfPage {
  readonly ops: string[] = [];
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  /** Text with its baseline at y (from the top of the page). */
  text(x: number, y: number, text: string, options: { font?: FontName; size: number; color?: Rgb }): void {
    const font = options.font ?? "regular";
    this.ops.push(`BT /${RESOURCE[font]} ${num(options.size)} Tf ${color(options.color ?? [0, 0, 0])} rg 1 0 0 1 ${num(x)} ${num(this.height - y)} Tm ${literal(winAnsi(text))} Tj ET`);
  }

  /** A filled box with its top-left corner at (x, y). */
  box(x: number, y: number, w: number, h: number, fill: Rgb): void {
    this.ops.push(`${color(fill)} rg ${num(x)} ${num(this.height - y - h)} ${num(w)} ${num(h)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, options: { width?: number; color?: Rgb } = {}): void {
    this.ops.push(`${color(options.color ?? [0, 0, 0])} RG ${num(options.width ?? 0.5)} w ${num(x1)} ${num(this.height - y1)} m ${num(x2)} ${num(this.height - y2)} l S`);
  }
}

export class PdfDocument {
  readonly pages: PdfPage[] = [];
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  addPage(): PdfPage {
    const page = new PdfPage(this.width, this.height);
    this.pages.push(page);
    return page;
  }

  /**
   * The file. Every offset in the cross-reference table is counted from the bytes
   * actually written, and the same pages and date always give the same bytes.
   */
  toBytes(info: { title: string; created: Date }): Uint8Array<ArrayBuffer> {
    if (this.pages.length === 0) this.addPage();
    const chunks: Buffer[] = [];
    let length = 0;
    const offsets: number[] = [];
    const write = (part: string | Buffer) => {
      const buf = typeof part === "string" ? Buffer.from(part, "latin1") : part;
      chunks.push(buf);
      length += buf.length;
    };
    const object = (id: number, body: string | Buffer[]) => {
      offsets[id] = length;
      write(`${id} 0 obj\n`);
      if (typeof body === "string") write(body);
      else for (const part of body) write(part);
      write("\nendobj\n");
    };

    // Objects: 1 catalog, 2 page tree, 3 and 4 fonts, 5 info, then a page and its content for each page.
    const pageIds = this.pages.map((_, i) => 6 + i * 2);
    write("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
    object(1, "<< /Type /Catalog /Pages 2 0 R >>");
    object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${this.pages.length} >>`);
    object(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    object(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    object(5, `<< /Title ${infoString(info.title)} /Producer (rosterline) /CreationDate (${pdfDate(info.created)}) >>`);
    this.pages.forEach((page, i) => {
      const pageId = pageIds[i] as number;
      object(
        pageId,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(this.width)} ${num(this.height)}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`,
      );
      const data = deflateSync(Buffer.from(page.ops.join("\n"), "latin1"));
      object(pageId + 1, [Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
    });

    const size = 6 + this.pages.length * 2;
    const xref = length;
    write(`xref\n0 ${size}\n0000000000 65535 f\r\n`);
    for (let id = 1; id < size; id++) write(`${String(offsets[id]).padStart(10, "0")} 00000 n\r\n`);
    write(`trailer\n<< /Size ${size} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Uint8Array(Buffer.concat(chunks, length));
  }
}

/** D:YYYYMMDDHHmmSSZ, always in UTC. */
function pdfDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

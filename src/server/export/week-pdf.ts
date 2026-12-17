import type { WeekSheet } from "../app/week-sheet.ts";
import { localDateOf, localTimeOf } from "../rules/time.ts";
import { fitText, PdfDocument, type PdfPage, type Rgb, textWidth, wrapText } from "./pdf.ts";

export interface WeekPdfInput {
  orgName: string;
  locationName: string;
  timeZone: string;
  sheet: WeekSheet;
  publication: { publishedAt: string; override: boolean; changedSince: boolean } | null;
  /** When the file was made, epoch milliseconds; shown in the organization's zone. */
  generatedAt: number;
}

// US Letter, landscape: the restaurant group is in New York.
const PAGE_W = 792;
const PAGE_H = 612;
const MARGIN = 36;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const PERSON_W = 148;
const DAY_W = (CONTENT_W - PERSON_W) / 7;
const PAD = 4;
const LINE = 9.5;
const HEADER_ROW = 16;
const BOTTOM = PAGE_H - MARGIN - 14;

const BLACK: Rgb = [0, 0, 0];
const GRAY: Rgb = [0.4, 0.4, 0.4];
const RULE: Rgb = [0.8, 0.8, 0.8];
const SHADE: Rgb = [0.93, 0.93, 0.93];
const RED_FILL: Rgb = [1, 0.88, 0.88];
const RED_TEXT: Rgb = [0.7, 0.05, 0.05];
const YELLOW_TEXT: Rgb = [0.55, 0.4, 0];

const STATION: Record<string, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };
const SEVERITY: Record<string, { tag: string; color: Rgb }> = {
  invalid: { tag: "INVALID", color: RED_TEXT },
  red: { tag: "RED", color: RED_TEXT },
  yellow: { tag: "YELLOW", color: YELLOW_TEXT },
};

function publicationLine(p: WeekPdfInput["publication"], timeZone: string): string {
  if (!p) return "Not published yet.";
  const at = Date.parse(p.publishedAt);
  let line = `Published ${localDateOf(at, timeZone)} ${localTimeOf(at, timeZone)}`;
  if (p.override) line += " with a manager override";
  if (p.changedSince) line += "; changed since, so staff still see the published version";
  return `${line}.`;
}

/** The week as a printable PDF: the grid of the schedule page, then every finding. */
export function weekPdf(input: WeekPdfInput): Uint8Array<ArrayBuffer> {
  const { sheet, timeZone } = input;
  const doc = new PdfDocument(PAGE_W, PAGE_H);
  const year = sheet.weekStart.slice(0, 4);
  const title = `${input.locationName} · Week of ${sheet.days[0]?.label ?? sheet.weekStart}, ${year}`;
  const generated = `${localDateOf(input.generatedAt, timeZone)} ${localTimeOf(input.generatedAt, timeZone)}`;

  let page = doc.addPage();
  page.text(MARGIN, 50, fitText(title, "bold", 16, CONTENT_W), { font: "bold", size: 16 });
  page.text(MARGIN, 66, fitText(`${input.orgName} · Times are ${timeZone} time · Generated ${generated}`, "regular", 9, CONTENT_W), { size: 9, color: GRAY });
  page.text(MARGIN, 79, fitText(publicationLine(input.publication, timeZone), "regular", 9, CONTENT_W), { size: 9 });
  const summary = `Findings: ${sheet.red} red, ${sheet.yellow} yellow`;
  page.text(MARGIN, 92, summary, { font: "bold", size: 9, color: sheet.red > 0 ? RED_TEXT : BLACK });
  let y = 104;

  const tableHeader = (p: PdfPage, top: number) => {
    p.box(MARGIN, top, CONTENT_W, HEADER_ROW, SHADE);
    p.text(MARGIN + PAD, top + 11, "Person", { font: "bold", size: 8 });
    sheet.days.forEach((d, i) => p.text(MARGIN + PERSON_W + i * DAY_W + PAD, top + 11, d.label, { font: "bold", size: 8 }));
    return top + HEADER_ROW;
  };
  const continuation = () => {
    page = doc.addPage();
    page.text(MARGIN, 50, fitText(`${title} (continued)`, "bold", 11, CONTENT_W), { font: "bold", size: 11 });
    return 60;
  };

  y = tableHeader(page, y);
  if (sheet.rows.length === 0) {
    page.text(MARGIN + PAD, y + 14, `No shifts at ${input.locationName} this week.`, { size: 9, color: GRAY });
    y += 22;
  }
  for (const row of sheet.rows) {
    const most = Math.max(1, ...row.cells.map((c) => c.length));
    const height = PAD * 2 + Math.max(2, most * 2) * LINE + (most - 1) * 2;
    if (y + height > BOTTOM) {
      y = continuation(); // reassigns page, so the header is drawn after it, on the new page
      y = tableHeader(page, y);
    }
    page.text(MARGIN + PAD, y + PAD + 7, fitText(row.personName, "bold", 8, PERSON_W - 2 * PAD), { font: "bold", size: 8 });
    page.text(MARGIN + PAD, y + PAD + 7 + LINE, row.hours, { size: 7, color: GRAY });
    row.cells.forEach((cell, i) => {
      const x = MARGIN + PERSON_W + i * DAY_W;
      cell.forEach((s, k) => {
        const top = y + PAD + k * (2 * LINE + 2);
        if (s.flagged) page.box(x + 1, top - 1, DAY_W - 2, 2 * LINE + 1, RED_FILL);
        const time = `${s.start}-${s.end}${s.endsNextDay ? " (+1)" : ""}`;
        page.text(x + PAD, top + 7, fitText(time, "regular", 8, DAY_W - 2 * PAD), { size: 8, color: s.flagged ? RED_TEXT : BLACK });
        page.text(x + PAD, top + 7 + LINE, `${STATION[s.station] ?? s.station} · ${s.hours}`, { size: 7, color: s.flagged ? RED_TEXT : GRAY });
      });
    });
    y += height;
    page.line(MARGIN, y, MARGIN + CONTENT_W, y, { color: RULE });
  }

  y += 22;
  if (y + 30 > BOTTOM) y = continuation() + 10;
  page.text(MARGIN, y, "Findings", { font: "bold", size: 11 });
  y += 15;
  if (sheet.findings.length === 0) page.text(MARGIN, y, "Nothing to fix this week.", { size: 8.5, color: GRAY });
  for (const f of sheet.findings) {
    const sev = SEVERITY[f.severity] ?? { tag: f.severity.toUpperCase(), color: BLACK };
    const lines = wrapText(f.message, "regular", 8.5, CONTENT_W - 52);
    if (y + lines.length * 11 > BOTTOM) y = continuation() + 10;
    page.text(MARGIN, y, sev.tag, { font: "bold", size: 8, color: sev.color });
    lines.forEach((l, i) => page.text(MARGIN + 52, y + i * 11, l, { size: 8.5 }));
    y += lines.length * 11 + 4;
  }

  const total = doc.pages.length;
  doc.pages.forEach((p, i) => {
    p.text(MARGIN, PAGE_H - 22, fitText(`rosterline · ${input.orgName}`, "regular", 7.5, CONTENT_W / 2), { size: 7.5, color: GRAY });
    const label = `Page ${i + 1} of ${total}`;
    p.text(PAGE_W - MARGIN - textWidth(label, "regular", 7.5), PAGE_H - 22, label, { size: 7.5, color: GRAY });
  });
  return doc.toBytes({ title: `${input.locationName}, week of ${sheet.weekStart}`, created: new Date(input.generatedAt) });
}

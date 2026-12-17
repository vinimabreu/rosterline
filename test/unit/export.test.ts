import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { entitlementFor, type Entitlement } from "../../src/server/billing/entitlement.ts";
import { cheapestPlanWith } from "../../src/server/billing/plans.ts";
import { canExport, requireExport } from "../../src/server/app/entitlement.ts";
import { AppError } from "../../src/server/app/errors.ts";
import { CSV_HEADER, download, fileSlug, weekCsv } from "../../src/server/app/exports.ts";
import { weekSheet } from "../../src/server/app/week-sheet.ts";
import type { ShiftView } from "../../src/server/app/schedule.ts";
import type { Finding } from "../../src/server/rules/types.ts";
import { zonedTimeToInstant } from "../../src/server/rules/time.ts";
import { csvField, toCsv } from "../../src/server/export/csv.ts";
import { fitText, PdfDocument, textWidth, winAnsi, wrapText } from "../../src/server/export/pdf.ts";
import { weekPdf } from "../../src/server/export/week-pdf.ts";

const TZ = "America/New_York";
const WEEK = "2026-12-21";

function shift(id: string, personId: string, personName: string, date: string, start: string, hours: number, station: ShiftView["station"] = "line"): ShiftView {
  const s = zonedTimeToInstant(date, start, TZ);
  return { id, personId, personName, locationId: "loc", station, start: new Date(s).toISOString(), end: new Date(s + hours * 3_600_000).toISOString() };
}

function finding(f: Partial<Finding> & Pick<Finding, "ruleId" | "severity" | "shiftIds">): Finding {
  return { date: WEEK, measured: 0, limit: 0, unit: "minutes", message: "msg", ...f } as Finding;
}

// ---------- CSV ----------

test("a CSV field that a spreadsheet would run as a formula opens as text", () => {
  for (const evil of ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "  =1+1", "\t=1", "\r=1"]) {
    const out = csvField(evil);
    assert.ok(out.replace(/^"/, "").startsWith("'"), `${JSON.stringify(evil)} -> ${out}`);
  }
  assert.equal(csvField("=1+1"), "'=1+1");
  // Numbers are written as numbers; a negative hour count is not text a user typed.
  assert.equal(csvField(-2.5), "-2.5");
  assert.equal(csvField("Avery Chen"), "Avery Chen");
  assert.equal(csvField("a-b"), "a-b");
});

test("CSV fields are quoted only when RFC 4180 needs it, with quotes doubled", () => {
  assert.equal(csvField('Bob "BJ" Jones'), '"Bob ""BJ"" Jones"');
  assert.equal(csvField("Pier 9, upstairs"), '"Pier 9, upstairs"');
  assert.equal(csvField("two\nlines"), '"two\nlines"');
  assert.equal(csvField(" padded "), '" padded "');
  assert.equal(csvField(null), "");
  assert.equal(csvField(true), "true");
  assert.throws(() => csvField(Number.NaN), RangeError);
});

test("a CSV file starts with a UTF-8 byte order mark and ends every line with CRLF", () => {
  const text = toCsv([["a", "b"], ["Zoë", 1]]);
  assert.equal(text, "\uFEFFa,b\r\nZoë,1\r\n");
  assert.deepEqual([...Buffer.from(text, "utf8").subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

// ---------- week sheet ----------

test("the week sheet keeps a shift that runs past midnight on the day it starts", () => {
  const sheet = weekSheet(
    { weekStart: WEEK, shifts: [shift("s1", "p1", "Avery", "2026-12-27", "22:00", 6)], findings: [], people: [{ id: "p1", name: "Avery" }] },
    TZ,
  );
  const sunday = sheet.rows[0]?.cells[6];
  assert.equal(sunday?.length, 1);
  assert.deepEqual([sunday?.[0]?.start, sunday?.[0]?.end, sunday?.[0]?.endsNextDay, sunday?.[0]?.hours], ["22:00", "04:00", true, "6 h"]);
});

test("the sheet flags shifts in red or invalid findings, never yellow ones or the shifts covering a gap", () => {
  const shifts = [shift("a", "p1", "Avery", WEEK, "08:00", 4), shift("b", "p1", "Avery", WEEK, "15:00", 8), shift("c", "p2", "Blake", WEEK, "15:00", 8), shift("d", "p2", "Blake", "2026-12-22", "15:00", 8)];
  const findings = [
    finding({ ruleId: "clopening", severity: "red", shiftIds: ["a"], personId: "p1", message: "Rest too short." }),
    finding({ ruleId: "weekly_hours", severity: "yellow", shiftIds: ["c"], personId: "p2", message: "Long week." }),
    finding({ ruleId: "coverage", severity: "red", shiftIds: ["d"], message: "Line short at dinner." }),
    finding({ ruleId: "no_overlap", severity: "invalid", shiftIds: ["b"], personId: "p1", message: "Overlap." }),
  ];
  const sheet = weekSheet({ weekStart: WEEK, shifts, findings, people: [{ id: "p1", name: "Avery" }, { id: "p2", name: "Blake" }] }, TZ);
  const flags = Object.fromEntries(sheet.rows.flatMap((r) => r.cells.flat()).map((s) => [s.id, s.flagged]));
  assert.deepEqual(flags, { a: true, b: true, c: false, d: false });
  assert.deepEqual(sheet.findings.map((f) => f.message), ["Avery: Rest too short.", "Blake: Long week.", "Line short at dinner.", "Avery: Overlap."]);
  assert.deepEqual([sheet.red, sheet.yellow], [2, 1]);
  // The screen's sentence comes from the numbers; a rest whose next shift is not on this
  // sheet says "a shift", and a coverage finding without a station still reads.
  const shortRest = weekSheet({ weekStart: WEEK, shifts: [], findings: [finding({ ruleId: "clopening", severity: "red", shiftIds: ["gone", "elsewhere"], personId: "p1", measured: 450, limit: 600 })], people: [{ id: "p1", name: "Avery" }] }, TZ);
  assert.deepEqual(shortRest.findings.map((f) => [f.title, f.person, f.detail, f.rest]), [["Short rest", "Avery", "7 h 30 min of rest before a shift on Mon Dec 21. The minimum is 10 h.", "7.5 h"]]);
  const overlap = weekSheet({ weekStart: WEEK, shifts: [], findings: [finding({ ruleId: "no_overlap", severity: "invalid", shiftIds: ["x", "y"], personId: "p1", measured: 30 })], people: [] }, TZ);
  assert.deepEqual(overlap.findings.map((f) => [f.title, f.person, f.detail]), [["Overlapping shifts", "Unknown person", "Two shifts overlap by 30 min on Mon Dec 21."]]);
  // A split shift lists the earlier half first.
  assert.deepEqual(sheet.rows[0]?.cells[0]?.map((s) => s.id), ["a", "b"]);
  assert.equal(sheet.rows[0]?.hours, "12 h");
});

// ---------- CSV of a week ----------

test("the week CSV has one line per shift in time order, with a typed name kept as text", () => {
  const shifts = [shift("b", "p2", "=cmd|' /C calc'!A0", WEEK, "15:00", 7.5), shift("a", "p1", "Avery Chen", WEEK, "08:00", 4, "dish"), shift("c", "p1", "Avery Chen", "2026-12-27", "22:00", 6)];
  const sheet = weekSheet({ weekStart: WEEK, shifts, findings: [finding({ ruleId: "clopening", severity: "red", shiftIds: ["c"], personId: "p1" })], people: [] }, TZ);
  const lines = weekCsv(sheet, "Pier 9").replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(lines[0], CSV_HEADER.join(","));
  assert.deepEqual(lines.slice(1), [
    "Pier 9,2026-12-21,Mon Dec 21,Avery Chen,dish,08:00,12:00,no,4,no",
    "Pier 9,2026-12-21,Mon Dec 21,'=cmd|' /C calc'!A0,line,15:00,22:30,no,7.5,no",
    "Pier 9,2026-12-27,Sun Dec 27,Avery Chen,line,22:00,04:00,yes,6,yes",
    "",
  ]);
});

test("a download file name is built from a safe slug of the location name", () => {
  assert.equal(fileSlug("Old Mill"), "old-mill");
  assert.equal(fileSlug("Café Ñandú"), "cafe-nandu");
  assert.equal(fileSlug("../../etc/passwd"), "etc-passwd");
  assert.equal(fileSlug('Pier "9"\r\nX-Evil: 1'), "pier-9-x-evil-1");
  assert.equal(fileSlug("王府"), "location");
  assert.equal(fileSlug(""), "location");
  assert.ok(fileSlug("a".repeat(100)).length <= 40);
  const res = download({ filename: "rosterline-old-mill-2026-12-21.csv", contentType: "text/csv; charset=utf-8", body: "x" });
  assert.equal(res.headers.get("content-disposition"), 'attachment; filename="rosterline-old-mill-2026-12-21.csv"');
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

// ---------- plan gate ----------

test("exports follow the plan: Starter has CSV, Pro adds PDF, nothing without a running plan", () => {
  const cases: Array<[string, "starter" | "pro" | null, boolean, boolean]> = [
    ["trialing", "starter", true, false],
    ["active", "starter", true, false],
    ["past_due", "starter", true, false],
    ["active", "pro", true, true],
    ["past_due", "pro", true, true],
    ["incomplete", "pro", false, false],
    ["canceled", "pro", false, false],
    ["unpaid", "pro", false, false],
    ["paused", "starter", false, false],
  ];
  for (const [status, plan, csv, pdf] of cases) {
    const e = entitlementFor(status, plan);
    assert.deepEqual([canExport(e, "csv"), canExport(e, "pdf")], [csv, pdf], `${status} ${plan}`);
  }
  const none: Entitlement = { mode: "none", plan: null, banner: null };
  assert.equal(canExport(none, "csv"), false);
  assert.equal(cheapestPlanWith("pdf_export"), "pro");
  assert.equal(cheapestPlanWith("csv_export"), "starter");
});

test("a refused export says which plan has the format", () => {
  const starter = entitlementFor("active", "starter");
  assert.throws(
    () => requireExport(starter, "pdf"),
    (e: unknown) => e instanceof AppError && e.code === "plan_required" && e.status === 402 && (e.details as { needs: string }).needs === "pro",
  );
  assert.throws(
    () => requireExport(entitlementFor("canceled", "pro"), "csv"),
    (e: unknown) => e instanceof AppError && e.code === "plan_required" && !("needs" in (e.details as object)),
  );
  assert.doesNotThrow(() => requireExport(starter, "csv"));
});

// ---------- PDF text ----------

test("PDF text uses WinAnsi: accents kept, a few letters folded to their base, anything else as ?", () => {
  assert.deepEqual(winAnsi("José"), [0x4a, 0x6f, 0x73, 0xe9]);
  assert.deepEqual(winAnsi("€ \u2013 • “x”"), [0x80, 0x20, 0x96, 0x20, 0x95, 0x20, 0x93, 0x78, 0x94]);
  // e + combining acute is composed first, so it is one é, not e followed by ?.
  assert.deepEqual(winAnsi("e\u0301"), [0xe9]);
  assert.deepEqual(winAnsi("ő"), [0x6f]);
  assert.deepEqual(winAnsi("Łukasz"), [0x3f, 0x75, 0x6b, 0x61, 0x73, 0x7a]);
  assert.deepEqual(winAnsi("王🙂"), [0x3f, 0x3f]);
  assert.deepEqual(winAnsi("a\tb\u0007"), [0x61, 0x20, 0x62, 0x3f]);
});

test("text width comes from the Adobe metrics of each font", () => {
  assert.equal(textWidth("A", "regular", 1000), 667);
  assert.equal(textWidth("A", "bold", 1000), 722);
  assert.equal(textWidth("'", "regular", 1000), 191);
  assert.equal(textWidth("é€", "regular", 10), 11.12);
  const cut = fitText("Person number 0 with a fairly long display name", "bold", 8, 140);
  assert.ok(cut.endsWith("…") && textWidth(cut, "bold", 8) <= 140, cut);
  assert.equal(fitText("Avery", "bold", 8, 140), "Avery");
  const lines = wrapText("one two three four five six seven", "regular", 10, 60);
  assert.ok(lines.length > 1 && lines.every((l) => textWidth(l, "regular", 10) <= 60), JSON.stringify(lines));
  assert.equal(lines.join(" "), "one two three four five six seven");
});

// ---------- PDF file ----------

function pdfStreams(bytes: Uint8Array): string[] {
  const buf = Buffer.from(bytes);
  const out: string[] = [];
  let at = 0;
  for (;;) {
    // ">>\nstream\n" opens a stream; a bare "stream\n" would also match the end of "endstream".
    const marker = buf.indexOf(">>\nstream\n", at, "latin1");
    if (marker < 0) break;
    const s = marker + ">>\nstream\n".length;
    const len = Number(/\/Length (\d+)/.exec(buf.subarray(Math.max(0, marker - 80), marker).toString("latin1"))?.[1]);
    out.push(inflateSync(buf.subarray(s, s + len)).toString("latin1"));
    at = s + len;
  }
  return out;
}

test("every cross-reference offset points at its object and startxref at the table", () => {
  const doc = new PdfDocument(792, 612);
  doc.addPage().text(36, 50, "Zoë (night) O'Brien \\ €", { size: 12 });
  doc.addPage().text(36, 50, "second", { size: 12, font: "bold" });
  const bytes = doc.toBytes({ title: "Pier 9 · week", created: new Date("2026-12-17T13:30:00Z") });
  const text = Buffer.from(bytes).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.endsWith("%%EOF\n"));
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1]);
  assert.equal(text.slice(startxref, startxref + 4), "xref");
  const table = text.slice(startxref).split("trailer")[0] ?? "";
  const entries = [...table.matchAll(/(\d{10}) 00000 n\r\n/g)].map((m) => Number(m[1]));
  assert.equal(entries.length, 9); // catalog, pages, 2 fonts, info, 2 x (page + content)
  entries.forEach((offset, i) => assert.equal(text.slice(offset, offset + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`, `object ${i + 1}`));
  assert.match(text, /\/Size 10 /);
  assert.match(text, /\/CreationDate \(D:20261217133000Z\)/);
  // The title is UTF-16 with a byte order mark, so "·" survives in the document properties.
  assert.match(text, /\/Title <FEFF005000690065007200200039002000B7/);
  const [first, second] = pdfStreams(bytes);
  // ( ) and \ are escaped; é, ë and € go as octal WinAnsi bytes.
  assert.match(first ?? "", /\(Zo\\353 \\\(night\\\) O'Brien \\\\ \\200\) Tj/);
  assert.match(first ?? "", /\/F1 12 Tf/);
  assert.match(second ?? "", /\/F2 12 Tf/);
});

test("the same week and the same clock give the same PDF bytes", () => {
  const input = {
    orgName: "Harbor Street Kitchens",
    locationName: "Pier 9",
    timeZone: TZ,
    sheet: weekSheet({ weekStart: WEEK, shifts: [shift("a", "p1", "Avery", WEEK, "08:00", 8)], findings: [], people: [] }, TZ),
    publication: null,
    generatedAt: Date.parse("2026-12-17T13:30:00Z"),
  };
  const a = weekPdf(input);
  const b = weekPdf(input);
  assert.deepEqual(Buffer.from(a), Buffer.from(b));
  const later = weekPdf({ ...input, generatedAt: input.generatedAt + 60_000 });
  assert.notDeepEqual(Buffer.from(later), Buffer.from(a));
  const content = pdfStreams(a).join("\n");
  assert.match(content, /Generated 2026-12-17 08:30/);
  assert.match(content, /Not published yet\./);
  assert.match(content, /08:00-16:00/);
});

test("a long week repeats the table header on every page and numbers the pages", () => {
  const people = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, name: `Person ${String(i).padStart(2, "0")}` }));
  const shifts = people.flatMap((p) => [0, 1, 2, 3, 4].map((d) => shift(`${p.id}-${d}`, p.id, p.name, `2026-12-${21 + d}`, "15:00", 8)));
  const bytes = weekPdf({ orgName: "Harbor Street Kitchens", locationName: "Pier 9", timeZone: TZ, sheet: weekSheet({ weekStart: WEEK, shifts, findings: [], people }, TZ), publication: null, generatedAt: 0 });
  const pages = pdfStreams(bytes);
  assert.ok(pages.length >= 2);
  pages.forEach((p, i) => {
    assert.match(p, /\(Person\) Tj/, `header on page ${i + 1}`);
    assert.match(p, new RegExp(`\\(Page ${i + 1} of ${pages.length}\\) Tj`));
  });
  // Each person appears exactly once across the pages.
  for (const person of people) assert.equal(pages.join("\n").split(`(${person.name}) Tj`).length - 1, 1, person.name);
});

import type pg from "pg";
import type { z } from "zod";
import { toCsv, type CsvValue } from "../export/csv.ts";
import { weekPdf } from "../export/week-pdf.ts";
import { requireRole, type RequestContext } from "./context.ts";
import { currentEntitlement, requireExport, type ExportFormat } from "./entitlement.ts";
import { weekView, type WeekQuery } from "./schedule.ts";
import { weekSheet, type WeekSheet } from "./week-sheet.ts";

export interface ExportFile {
  /** ASCII only, so it goes into Content-Disposition as it is. */
  filename: string;
  contentType: string;
  body: string | Uint8Array<ArrayBuffer>;
}

/** "Old Mill" -> "old-mill"; accents dropped, anything else outside a-z and 0-9 becomes a dash. */
export function fileSlug(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "location";
}

export const CSV_HEADER = ["location", "date", "day", "person", "station", "start", "end", "ends_next_day", "hours", "flagged"] as const;

/** One line per shift, in day and start order, with the same hours and flags as the grid. */
export function weekCsv(sheet: WeekSheet, locationName: string): string {
  const lines = sheet.rows.flatMap((row) =>
    row.cells.flatMap((cell, i) =>
      cell.map((s) => ({ s, day: sheet.days[i]?.label ?? s.date, person: row.personName })),
    ),
  );
  lines.sort((a, b) => a.s.date.localeCompare(b.s.date) || a.s.start.localeCompare(b.s.start) || a.person.localeCompare(b.person) || a.s.id.localeCompare(b.s.id));
  const rows: CsvValue[][] = [
    [...CSV_HEADER],
    ...lines.map(({ s, day, person }) => [locationName, s.date, day, person, s.station, s.start, s.end, s.endsNextDay ? "yes" : "no", s.minutes / 60, s.flagged ? "yes" : "no"]),
  ];
  return toCsv(rows);
}

/**
 * One location's week as a file. Managers and owners only, on a plan that includes the
 * format; the content comes from the same week view the schedule page shows.
 */
export async function exportWeek(
  ctx: RequestContext,
  client: pg.PoolClient,
  query: z.infer<typeof WeekQuery>,
  format: ExportFormat,
  now = Date.now(),
): Promise<ExportFile> {
  requireRole(ctx, "owner", "manager");
  requireExport(await currentEntitlement(client), format);
  const view = await weekView(ctx, client, query);
  const sheet = weekSheet(view, view.timeZone);
  const base = `rosterline-${fileSlug(view.location.name)}-${query.weekStart}`;
  if (format === "csv") return { filename: `${base}.csv`, contentType: "text/csv; charset=utf-8", body: weekCsv(sheet, view.location.name) };
  const org = await client.query<{ name: string }>("select name from organizations where id = $1", [ctx.orgId]);
  const body = weekPdf({ orgName: org.rows[0]?.name ?? "", locationName: view.location.name, timeZone: view.timeZone, sheet, publication: view.publication, generatedAt: now });
  return { filename: `${base}.pdf`, contentType: "application/pdf", body };
}

/** The download response: never cached, never sniffed into something else. */
export function download(file: ExportFile): Response {
  return new Response(file.body, {
    status: 200,
    headers: {
      "content-type": file.contentType,
      "content-disposition": `attachment; filename="${file.filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

import { formatDuration } from "../rules/engine.ts";
import { localDateOf, localTimeOf, type LocalDate, type LocalTime } from "../rules/time.ts";
import type { Finding, Severity, Station } from "../rules/types.ts";
import { dayLabel, weekSheet } from "../app/week-sheet.ts";
import type { ShiftView } from "../app/schedule.ts";

/**
 * Everything the assistant may know about one location's week, as plain data. It holds
 * names, local dates, times and hours, never database ids, and every list has a fixed
 * order, so the same week always reads the same, whatever ids a database generated.
 */
export interface WeekFacts {
  location: string;
  weekStart: LocalDate;
  timeZone: string;
  days: Array<{ date: LocalDate; day: string }>;
  totals: { red: number; yellow: number; invalid: number; shifts: number; people: number };
  publication: { status: "not_published" | "published" | "changed_since_published"; publishedAt: string | null; withOverride: boolean };
  /** What publishing the current schedule still takes, by the publish rules; empty = ready. */
  toPublish: Array<"fix_invalid_findings_first" | "write_override_reason_for_red" | "acknowledge_yellow">;
  findings: FactFinding[];
  people: FactPerson[];
}

export interface FactFinding {
  severity: Severity;
  rule: string;
  person: string | null;
  date: LocalDate;
  day: string;
  measured: string;
  limit: string;
  message: string;
}

export interface FactShift {
  date: LocalDate;
  day: string;
  start: LocalTime;
  end: LocalTime;
  endsNextDay: boolean;
  station: Station;
  hours: string;
}

export interface FactPerson {
  name: string;
  hours: string;
  shifts: FactShift[];
}

export interface FactsInput {
  location: { name: string };
  weekStart: LocalDate;
  timeZone: string;
  shifts: ShiftView[];
  findings: Finding[];
  people: Array<{ id: string; name: string }>;
  publication: { publishedAt: string; override: boolean; changedSince: boolean } | null;
}

const SEVERITY_ORDER: Record<Severity, number> = { invalid: 0, red: 1, yellow: 2 };

function amount(value: number, unit: Finding["unit"]): string {
  return unit === "minutes" ? formatDuration(value) : `${value} ${value === 1 ? "person" : "people"}`;
}

export function weekFacts(view: FactsInput): WeekFacts {
  const sheet = weekSheet(view, view.timeZone);
  const names = new Map(view.people.map((p) => [p.id, p.name]));
  const findings: FactFinding[] = view.findings
    .map((f) => ({
      severity: f.severity,
      rule: f.ruleId,
      person: f.personId ? (names.get(f.personId) ?? "Unknown person") : null,
      date: f.date,
      day: dayLabel(f.date),
      measured: amount(f.measured, f.unit),
      limit: amount(f.limit, f.unit),
      message: f.personId ? `${names.get(f.personId) ?? "Unknown person"}: ${f.message}` : f.message,
    }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        a.date.localeCompare(b.date) ||
        a.rule.localeCompare(b.rule) ||
        (a.person ?? "").localeCompare(b.person ?? "") ||
        a.message.localeCompare(b.message),
    );
  const people: FactPerson[] = sheet.rows.map((row) => ({
    name: row.personName,
    hours: row.hours,
    shifts: row.cells
      .flat()
      .map((s) => ({ date: s.date, day: dayLabel(s.date), start: s.start, end: s.end, endsNextDay: s.endsNextDay, station: s.station, hours: s.hours }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.station.localeCompare(b.station)),
  }));
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const totals = { red: count("red"), yellow: count("yellow"), invalid: count("invalid"), shifts: people.reduce((n, p) => n + p.shifts.length, 0), people: people.length };
  // Invalid findings cannot be published over; red needs a written reason; yellow an acknowledgement.
  const toPublish: WeekFacts["toPublish"] =
    totals.invalid > 0
      ? ["fix_invalid_findings_first"]
      : [...(totals.red > 0 ? (["write_override_reason_for_red"] as const) : []), ...(totals.yellow > 0 ? (["acknowledge_yellow"] as const) : [])];
  const p = view.publication;
  const publishedAt = p ? `${localDateOf(Date.parse(p.publishedAt), view.timeZone)} ${localTimeOf(Date.parse(p.publishedAt), view.timeZone)}` : null;
  return {
    location: view.location.name,
    weekStart: view.weekStart,
    timeZone: view.timeZone,
    days: sheet.days.map((d) => ({ date: d.date, day: d.label })),
    totals,
    publication: { status: !p ? "not_published" : p.changedSince ? "changed_since_published" : "published", publishedAt, withOverride: p?.override ?? false },
    toPublish,
    findings,
    people,
  };
}

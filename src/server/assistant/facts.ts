import { formatDuration } from "../rules/engine.ts";
import { localDateOf, localTimeOf, type LocalDate, type LocalTime } from "../rules/time.ts";
import { DAYPARTS, STATIONS, type Daypart, type Finding, type Severity, type Station } from "../rules/types.ts";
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
  /**
   * One row per day and minimum. Only the weeks frozen for evaluation rounds 1 and 2 have
   * none: they were recorded before it existed, and the tools answer them as they did then.
   */
  coverage?: FactCoverage[];
  people: FactPerson[];
}

/**
 * A finding only says where a minimum is missed, so without this a station that is covered
 * and one nobody set a minimum for look the same. The status is the rule engine's: short
 * when it raised a coverage finding for that day, daypart and station, covered when it did not.
 */
export interface FactCoverage {
  date: LocalDate;
  day: string;
  daypart: Daypart;
  station: Station;
  status: "covered" | "short";
  needs: number;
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
  /** This location's minimums; weekdays null means every day (Monday = 1). */
  coverage: Array<{ station: Station; daypart: Daypart; minStaff: number; weekdays: number[] | null }>;
  people: Array<{ id: string; name: string }>;
  publication: { publishedAt: string; override: boolean; changedSince: boolean } | null;
}

const SEVERITY_ORDER: Record<Severity, number> = { invalid: 0, red: 1, yellow: 2 };

function amount(value: number, unit: Finding["unit"]): string {
  return unit === "minutes" ? formatDuration(value) : `${value} ${value === 1 ? "person" : "people"}`;
}

/** Every minimum that applies on each day of the week, by day, daypart and station. */
function coverageRows(view: FactsInput, days: WeekFacts["days"]): FactCoverage[] {
  return days.flatMap(({ date, day }, i) =>
    DAYPARTS.flatMap((daypart) =>
      STATIONS.flatMap((station) => {
        const rules = view.coverage.filter((c) => c.station === station && c.daypart === daypart && c.minStaff > 0 && (!c.weekdays || c.weekdays.includes(i + 1)));
        if (rules.length === 0) return [];
        const short = view.findings.some((f) => f.ruleId === "coverage" && f.date === date && f.daypart === daypart && f.station === station);
        return [{ date, day, daypart, station, status: short ? ("short" as const) : ("covered" as const), needs: Math.max(...rules.map((r) => r.minStaff)) }];
      }),
    ),
  );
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
  const days = sheet.days.map((d) => ({ date: d.date, day: d.label }));
  return {
    location: view.location.name,
    weekStart: view.weekStart,
    timeZone: view.timeZone,
    days,
    totals,
    publication: { status: !p ? "not_published" : p.changedSince ? "changed_since_published" : "published", publishedAt, withOverride: p?.override ?? false },
    toPublish,
    findings,
    coverage: coverageRows(view, days),
    people,
  };
}

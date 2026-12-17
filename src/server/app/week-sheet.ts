import { addDays, isoWeekday, localDateOf, localTimeOf, type LocalDate, type LocalTime } from "../rules/time.ts";
import { formatDuration } from "../rules/engine.ts";
import type { Finding, Severity, Station } from "../rules/types.ts";
import type { ShiftView } from "./schedule.ts";

/**
 * One location's week laid out as people by days, in the organization's time zone.
 * The schedule page, the CSV and the PDF all read this, so an export always shows
 * the same shifts, hours and flags as the screen.
 */

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Mon Dec 21" for a local date. Pure string work, no time zone involved. */
export function dayLabel(date: LocalDate): string {
  const [, m, d] = date.split("-").map(Number) as [number, number, number];
  return `${WEEKDAYS[isoWeekday(date) - 1]} ${MONTHS[m - 1]} ${d}`;
}

/** "40 h" or "42.5 h": durations kept short for the grid. */
export function hoursLabel(minutes: number): string {
  const h = minutes / 60;
  return Number.isInteger(h) ? `${h} h` : `${Math.round(h * 10) / 10} h`;
}

export interface GridShift {
  id: string;
  personId: string;
  station: Station;
  date: LocalDate;
  start: LocalTime;
  end: LocalTime;
  endsNextDay: boolean;
  minutes: number;
  hours: string;
  /** Part of a red or invalid finding about a person (coverage gaps are about the day). */
  flagged: boolean;
}

export interface SheetRow {
  personId: string;
  personName: string;
  minutes: number;
  hours: string;
  /** One list per day, Monday first; a split shift puts two entries in one day. */
  cells: GridShift[][];
}

export interface SheetFinding {
  severity: Severity;
  ruleId: string;
  date: LocalDate;
  message: string;
  /** The shifts the finding is about; for a short rest, the one that ends first, then the one that starts too soon. */
  shiftIds: string[];
  /** For a short rest between two shifts, how long it is ("8 h"); otherwise null. */
  rest: string | null;
  /** The rule in a few words: "Short rest", "Coverage gap". */
  title: string;
  /** Whose finding it is, or null for one about a day (coverage). */
  person: string | null;
  /** "Tue Dec 22", or "This week" for weekly hours. */
  day: string;
  /**
   * One sentence built from the finding's own numbers in the restaurant's time. The
   * engine's message stays as it is for the PDF and the log; this is the screen's wording.
   */
  detail: string;
  /** Coverage only: the short stretches, in local time, and the station and headcount that were needed. */
  gaps: Array<{ start: LocalTime; end: LocalTime; onFloor: number }>;
  station: Station | null;
  needed: number | null;
}

const RULE_TITLE: Record<string, string> = {
  clopening: "Short rest",
  weekly_hours: "Weekly hours",
  coverage: "Coverage gap",
  no_overlap: "Overlapping shifts",
  shift_bounds: "Shift times",
};

const STATION_NAME: Record<Station, string> = { line: "Line", server: "Server", host: "Host", dish: "Dish" };

function findingDetail(f: Finding, shifts: ShiftView[], timeZone: string): string {
  switch (f.ruleId) {
    case "clopening": {
      const next = shifts.find((s) => s.id === f.shiftIds[1]);
      const at = next ? `the ${localTimeOf(Date.parse(next.start), timeZone)} shift` : "a shift";
      return `${formatDuration(f.measured)} of rest before ${at} on ${dayLabel(f.date)}. The minimum is ${formatDuration(f.limit)}.`;
    }
    case "weekly_hours":
      return `${formatDuration(f.measured)} scheduled this week, above the ${formatDuration(f.limit)} ${f.severity} line.`;
    case "coverage": {
      const who = f.station ? STATION_NAME[f.station] : "Staff";
      const spans = (f.gaps ?? []).map((g) => `${g.onFloor} on the floor from ${localTimeOf(g.start, timeZone)} to ${localTimeOf(g.end, timeZone)}`).join(", ");
      return `${who} needs ${f.limit} at ${f.daypart ?? "this daypart"} on ${dayLabel(f.date)}${spans ? `; ${spans}` : ""}.`;
    }
    case "no_overlap":
      return `Two shifts overlap by ${formatDuration(f.measured)} on ${dayLabel(f.date)}.`;
    default:
      return f.message;
  }
}

export interface WeekSheet {
  weekStart: LocalDate;
  days: Array<{ date: LocalDate; label: string }>;
  rows: SheetRow[];
  findings: SheetFinding[];
  red: number;
  yellow: number;
}

export interface SheetInput {
  weekStart: LocalDate;
  shifts: ShiftView[];
  findings: Finding[];
  people: Array<{ id: string; name: string }>;
}

export function weekDays(weekStart: LocalDate): WeekSheet["days"] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    return { date, label: dayLabel(date) };
  });
}

export function weekSheet(view: SheetInput, timeZone: string): WeekSheet {
  const days = weekDays(view.weekStart);
  // Coverage findings list the shifts that were on the floor, which are not at fault.
  const flagged = new Set(view.findings.filter((f) => f.severity !== "yellow" && f.ruleId !== "coverage").flatMap((f) => f.shiftIds));
  const byPerson = new Map<string, { personName: string; minutes: number; cells: GridShift[][] }>();
  for (const s of view.shifts) {
    const start = Date.parse(s.start);
    const end = Date.parse(s.end);
    const date = localDateOf(start, timeZone);
    const day = days.findIndex((d) => d.date === date);
    if (day < 0) continue; // the week view only lists shifts that start in the week; this guards the type
    const minutes = (end - start) / 60_000;
    const row = byPerson.get(s.personId) ?? { personName: s.personName, minutes: 0, cells: days.map(() => []) };
    row.minutes += minutes;
    row.cells[day]?.push({
      id: s.id,
      personId: s.personId,
      station: s.station,
      date,
      start: localTimeOf(start, timeZone),
      end: localTimeOf(end, timeZone),
      endsNextDay: localDateOf(end, timeZone) > date,
      minutes,
      hours: hoursLabel(minutes),
      flagged: flagged.has(s.id),
    });
    byPerson.set(s.personId, row);
  }
  for (const row of byPerson.values()) for (const cell of row.cells) cell.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  const rows = [...byPerson]
    .map(([personId, r]) => ({ personId, personName: r.personName, minutes: r.minutes, hours: hoursLabel(r.minutes), cells: r.cells }))
    .sort((a, b) => a.personName.localeCompare(b.personName) || a.personId.localeCompare(b.personId));
  // The engine does not know names; a finding about a person says whose it is.
  const names = new Map(view.people.map((p) => [p.id, p.name]));
  const findings = view.findings.map((f) => ({
    severity: f.severity,
    ruleId: f.ruleId,
    date: f.date,
    message: f.personId ? `${names.get(f.personId) ?? "Unknown person"}: ${f.message}` : f.message,
    shiftIds: [...f.shiftIds],
    rest: f.ruleId === "clopening" && f.unit === "minutes" ? hoursLabel(f.measured) : null,
    title: RULE_TITLE[f.ruleId] ?? f.ruleId,
    person: f.personId ? (names.get(f.personId) ?? "Unknown person") : null,
    day: f.ruleId === "weekly_hours" ? "This week" : dayLabel(f.date),
    detail: findingDetail(f, view.shifts, timeZone),
    gaps: (f.gaps ?? []).map((g) => ({ start: localTimeOf(g.start, timeZone), end: localTimeOf(g.end, timeZone), onFloor: g.onFloor })),
    station: f.ruleId === "coverage" ? (f.station ?? null) : null,
    needed: f.ruleId === "coverage" ? f.limit : null,
  }));
  return {
    weekStart: view.weekStart,
    days,
    rows,
    findings,
    red: findings.filter((f) => f.severity === "red").length,
    yellow: findings.filter((f) => f.severity === "yellow").length,
  };
}

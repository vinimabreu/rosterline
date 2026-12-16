// Wall-clock helpers for one IANA time zone, built on Intl only.
// Instants are epoch milliseconds. Local dates are "YYYY-MM-DD", local times "HH:MM".

export type LocalDate = string;
export type LocalTime = string;

const MINUTE = 60_000;
const DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function wallClock(instant: number, timeZone: string): WallClock {
  const parts: Record<string, number> = {};
  for (const p of formatterFor(timeZone).formatToParts(new Date(instant))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year ?? NaN,
    month: parts.month ?? NaN,
    day: parts.day ?? NaN,
    hour: parts.hour ?? NaN,
    minute: parts.minute ?? NaN,
  };
}

/** Minutes the zone is ahead of UTC at this instant (New York in winter: -300). */
export function offsetMinutes(instant: number, timeZone: string): number {
  const w = wallClock(instant, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  const truncated = instant - (((instant % MINUTE) + MINUTE) % MINUTE);
  return Math.round((asUtc - truncated) / MINUTE);
}

function parseDate(date: LocalDate): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`not a local date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseTime(time: LocalTime): [number, number] {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!m) throw new RangeError(`not a local time: ${time}`);
  return [Number(m[1]), Number(m[2])];
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** Local calendar date of an instant in the zone. */
export function localDateOf(instant: number, timeZone: string): LocalDate {
  const w = wallClock(instant, timeZone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** True for a YYYY-MM-DD string naming a day that exists: 2026-02-31 does not. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Adds whole calendar days to a local date. */
export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, m, d] = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1, d) + days * DAY);
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** ISO weekday of a local date: Monday = 1 ... Sunday = 7. */
export function isoWeekday(date: LocalDate): number {
  const [y, m, d] = parseDate(date);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** The Monday that starts the week containing this local date. */
export function weekStartOf(date: LocalDate): LocalDate {
  return addDays(date, 1 - isoWeekday(date));
}

/**
 * The instant at which the zone's clocks show this date and time.
 * Times that occur twice (clocks going back) resolve to the first occurrence.
 * Times that never occur (clocks going forward) move forward by the size of the gap,
 * so 02:30 on a spring-forward night in New York becomes 03:30.
 */
export function zonedTimeToInstant(date: LocalDate, time: LocalTime, timeZone: string): number {
  const [y, mo, d] = parseDate(date);
  const [h, mi] = parseTime(time);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetMinutes(asUtc - DAY, timeZone);
  const after = offsetMinutes(asUtc + DAY, timeZone);
  const matches = (t: number) => {
    const w = wallClock(t, timeZone);
    return w.year === y && w.month === mo && w.day === d && w.hour === h && w.minute === mi;
  };
  const candidates = [...new Set([before, after])]
    .map((offset) => asUtc - offset * MINUTE)
    .filter(matches)
    .sort((a, b) => a - b);
  const first = candidates[0];
  if (first !== undefined) return first;
  return asUtc - before * MINUTE;
}

/** Local wall time ("HH:MM") of an instant in the zone. */
export function localTimeOf(instant: number, timeZone: string): LocalTime {
  const w = wallClock(instant, timeZone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

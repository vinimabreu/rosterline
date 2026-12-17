import { addDays, isoWeekday, localDateOf, localTimeOf, zonedTimeToInstant, type LocalDate } from "./time.ts";
import type { CoverageGap, CoverageRule, Finding, Policy, Severity, Shift } from "./types.ts";

export interface WeekInput {
  /** Monday of the week being evaluated, in the policy's time zone. */
  weekStart: LocalDate;
  policy: Policy;
  /** Shifts for the week. Shifts from the days around it may be included for context. */
  shifts: readonly Shift[];
}

const MINUTE = 60_000;
const SEVERITY_RANK: Record<Severity, number> = { invalid: 0, red: 1, yellow: 2 };

interface Interval {
  start: number;
  end: number;
}

function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

function minutes(ms: number): number {
  return Math.round(ms / MINUTE);
}

export function formatDuration(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** Union of intervals clipped to a window, sorted and merged. */
function unionWithin(intervals: Interval[], window: Interval): Interval[] {
  const clipped = intervals
    .map((i) => ({ start: Math.max(i.start, window.start), end: Math.min(i.end, window.end) }))
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const i of clipped) {
    const last = merged[merged.length - 1];
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
    else merged.push({ ...i });
  }
  return merged;
}

function byStart(a: Shift, b: Shift): number {
  return a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = groups.get(k);
    if (list) list.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

function personRules(person: string, shifts: Shift[], week: Interval, policy: Policy): Finding[] {
  const tz = policy.timeZone;
  const findings: Finding[] = [];
  const sorted = [...shifts].sort(byStart);
  let latest: Shift | undefined;
  for (const shift of sorted) {
    if (latest && shift.start < latest.end) {
      if (overlaps(latest, week) || overlaps(shift, week)) {
        const overlap = minutes(Math.min(latest.end, shift.end) - shift.start);
        findings.push({
          ruleId: "no_overlap",
          severity: "invalid",
          personId: person,
          shiftIds: [latest.id, shift.id],
          date: localDateOf(shift.start, tz),
          measured: overlap,
          limit: 0,
          unit: "minutes",
          message: `Two shifts for the same person overlap by ${formatDuration(overlap)} on ${localDateOf(shift.start, tz)}.`,
        });
      }
    } else if (latest && shift.start >= week.start && shift.start < week.end) {
      const restDate = localDateOf(shift.start, tz);
      const rest = minutes(shift.start - latest.end);
      if (restDate > localDateOf(latest.start, tz) && rest < policy.minRestMinutes) {
        findings.push({
          ruleId: "clopening",
          severity: "red",
          personId: person,
          shiftIds: [latest.id, shift.id],
          date: restDate,
          measured: rest,
          limit: policy.minRestMinutes,
          unit: "minutes",
          message: `Rest of ${formatDuration(rest)} before the shift starting ${restDate} ${localTimeOf(shift.start, tz)}; the minimum is ${formatDuration(policy.minRestMinutes)}.`,
        });
      }
    }
    if (!latest || shift.end > latest.end) latest = shift;
  }

  // A shift counts in full in the week it starts, the way the schedule lists it, so the
  // row total, the export and this finding show one number. This is the planning line;
  // payroll still splits a Sunday-night shift at the workweek boundary.
  const inWeek = sorted.filter((s) => s.start >= week.start && s.start < week.end);
  const worked = unionWithin(inWeek, { start: Number.NEGATIVE_INFINITY, end: Number.POSITIVE_INFINITY }).reduce((sum, i) => sum + minutes(i.end - i.start), 0);
  const level: Severity | null =
    worked > policy.weeklyRedMinutes ? "red" : worked > policy.weeklyYellowMinutes ? "yellow" : null;
  if (level) {
    const limit = level === "red" ? policy.weeklyRedMinutes : policy.weeklyYellowMinutes;
    findings.push({
      ruleId: "weekly_hours",
      severity: level,
      personId: person,
      shiftIds: inWeek.map((s) => s.id),
      date: localDateOf(week.start, tz),
      measured: worked,
      limit,
      unit: "minutes",
      message: `Scheduled ${formatDuration(worked)} this week, above the ${formatDuration(limit)} ${level} line.`,
    });
  }
  return findings;
}

function daypartWindow(date: LocalDate, rule: CoverageRule, policy: Policy): Interval {
  const { start, end } = policy.dayparts[rule.daypart];
  const startAt = zonedTimeToInstant(date, start, policy.timeZone);
  const endDate = end > start ? date : addDays(date, 1);
  return { start: startAt, end: zonedTimeToInstant(endDate, end, policy.timeZone) };
}

function coverageRule(date: LocalDate, rule: CoverageRule, shifts: readonly Shift[], policy: Policy): Finding | null {
  const tz = policy.timeZone;
  const window = daypartWindow(date, rule, policy);
  const relevant = shifts.filter(
    (s) => s.locationId === rule.locationId && s.station === rule.station && overlaps(s, window),
  );
  // Count people, not shifts, so a double-booked person is not counted twice.
  const events: Array<[number, number]> = [];
  for (const intervals of groupBy(relevant, (s) => s.personId).values()) {
    for (const i of unionWithin(intervals, window)) {
      events.push([i.start, 1], [i.end, -1]);
    }
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const gaps: CoverageGap[] = [];
  let onFloor = 0;
  let cursor = window.start;
  let lowest = Number.POSITIVE_INFINITY;
  let index = 0;
  while (cursor < window.end) {
    while (index < events.length && (events[index] as [number, number])[0] <= cursor) {
      onFloor += (events[index] as [number, number])[1];
      index += 1;
    }
    const next = index < events.length ? Math.min((events[index] as [number, number])[0], window.end) : window.end;
    if (onFloor < rule.minStaff) {
      lowest = Math.min(lowest, onFloor);
      const last = gaps[gaps.length - 1];
      if (last && last.end === cursor) {
        last.end = next;
        last.onFloor = Math.min(last.onFloor, onFloor);
      } else {
        gaps.push({ start: cursor, end: next, onFloor });
      }
    }
    cursor = next;
  }
  if (gaps.length === 0) return null;

  const spans = gaps
    .map((g) => `${localTimeOf(g.start, tz)}-${localTimeOf(g.end, tz)} (${g.onFloor} on the floor)`)
    .join(", ");
  return {
    ruleId: "coverage",
    severity: "red",
    locationId: rule.locationId,
    station: rule.station,
    daypart: rule.daypart,
    shiftIds: relevant.map((s) => s.id).sort(),
    date,
    measured: lowest,
    limit: rule.minStaff,
    unit: "staff",
    gaps,
    message: `${rule.daypart} on ${date}: ${rule.station} needs ${rule.minStaff}, short during ${spans}.`,
  };
}

function compareFindings(a: Finding, b: Finding): number {
  const keys: Array<[string | number, string | number]> = [
    [SEVERITY_RANK[a.severity], SEVERITY_RANK[b.severity]],
    [a.date, b.date],
    [a.ruleId, b.ruleId],
    [a.locationId ?? "", b.locationId ?? ""],
    [a.daypart ?? "", b.daypart ?? ""],
    [a.station ?? "", b.station ?? ""],
    [a.personId ?? "", b.personId ?? ""],
    [a.shiftIds.join(","), b.shiftIds.join(",")],
  ];
  for (const [x, y] of keys) {
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

/**
 * Evaluates one week of a schedule against the policy. Pure and deterministic:
 * the same input always gives the same findings in the same order.
 */
export function evaluateWeek({ weekStart, policy, shifts }: WeekInput): Finding[] {
  if (isoWeekday(weekStart) !== 1) throw new RangeError(`week must start on a Monday: ${weekStart}`);
  const tz = policy.timeZone;
  const week: Interval = {
    start: zonedTimeToInstant(weekStart, "00:00", tz),
    end: zonedTimeToInstant(addDays(weekStart, 7), "00:00", tz),
  };
  const findings: Finding[] = [];

  const valid: Shift[] = [];
  for (const s of shifts) {
    if (Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start) {
      valid.push(s);
    } else if (Number.isFinite(s.start) && s.start >= week.start && s.start < week.end) {
      findings.push({
        ruleId: "shift_bounds",
        severity: "invalid",
        personId: s.personId,
        shiftIds: [s.id],
        date: localDateOf(s.start, tz),
        measured: Number.isFinite(s.end) ? minutes(s.end - s.start) : 0,
        limit: 1,
        unit: "minutes",
        message: "A shift must end after it starts.",
      });
    }
  }

  for (const [person, list] of groupBy(valid, (s) => s.personId)) {
    findings.push(...personRules(person, list, week, policy));
  }

  for (let d = 0; d < 7; d += 1) {
    const date = addDays(weekStart, d);
    const weekday = d + 1;
    for (const rule of policy.coverage) {
      if (rule.minStaff <= 0) continue;
      if (rule.weekdays && !rule.weekdays.includes(weekday)) continue;
      const finding = coverageRule(date, rule, valid, policy);
      if (finding) findings.push(finding);
    }
  }

  return findings.sort(compareFindings);
}

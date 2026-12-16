import type { LocalDate, LocalTime } from "./time.ts";

export const STATIONS = ["line", "server", "host", "dish"] as const;
export type Station = (typeof STATIONS)[number];

export const DAYPARTS = ["lunch", "dinner"] as const;
export type Daypart = (typeof DAYPARTS)[number];

/** One person on one station at one location. Instants are epoch milliseconds. */
export interface Shift {
  id: string;
  personId: string;
  locationId: string;
  station: Station;
  start: number;
  end: number;
}

/** A daypart in local wall time. An end at or before the start means it ends the next day. */
export interface DaypartWindow {
  start: LocalTime;
  end: LocalTime;
}

export interface CoverageRule {
  locationId: string;
  station: Station;
  daypart: Daypart;
  minStaff: number;
  /** ISO weekdays (Monday = 1). Omitted means every day. */
  weekdays?: readonly number[];
}

/**
 * The group's scheduling policy. These are house rules of the restaurant group,
 * configurable per organization, not labor law.
 */
export interface Policy {
  timeZone: string;
  minRestMinutes: number;
  weeklyYellowMinutes: number;
  weeklyRedMinutes: number;
  dayparts: Record<Daypart, DaypartWindow>;
  coverage: readonly CoverageRule[];
}

export type Severity = "invalid" | "red" | "yellow";
export type RuleId = "shift_bounds" | "no_overlap" | "clopening" | "weekly_hours" | "coverage";

export interface CoverageGap {
  start: number;
  end: number;
  onFloor: number;
}

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  shiftIds: string[];
  personId?: string;
  locationId?: string;
  station?: Station;
  daypart?: Daypart;
  /** Local date the finding belongs to. */
  date: LocalDate;
  measured: number;
  limit: number;
  unit: "minutes" | "staff";
  gaps?: CoverageGap[];
  message: string;
}

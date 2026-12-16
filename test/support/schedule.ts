import { addDays, zonedTimeToInstant, type LocalDate, type LocalTime } from "../../src/server/rules/time.ts";
import type { Policy, Shift, Station } from "../../src/server/rules/types.ts";

export const TZ = "America/New_York";
export const LOC = "loc-harbor";

export function at(date: LocalDate, time: LocalTime): number {
  return zonedTimeToInstant(date, time, TZ);
}

let counter = 0;

/** A shift from date+start to end; an end at or before the start rolls to the next day. */
export function shift(
  personId: string,
  date: LocalDate,
  start: LocalTime,
  end: LocalTime,
  station: Station = "line",
  locationId = LOC,
): Shift {
  counter += 1;
  const endDate = end > start ? date : addDays(date, 1);
  return {
    id: `s${String(counter).padStart(3, "0")}`,
    personId,
    locationId,
    station,
    start: at(date, start),
    end: at(endDate, end),
  };
}

export function policy(overrides: Partial<Policy> = {}): Policy {
  return {
    timeZone: TZ,
    minRestMinutes: 600,
    weeklyYellowMinutes: 40 * 60,
    weeklyRedMinutes: 50 * 60,
    dayparts: { lunch: { start: "11:00", end: "15:00" }, dinner: { start: "17:00", end: "22:00" } },
    coverage: [],
    ...overrides,
  };
}

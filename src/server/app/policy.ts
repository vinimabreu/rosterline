import type pg from "pg";
import type { CoverageRule, Policy, Station } from "../rules/types.ts";
import { AppError } from "./errors.ts";

const hhmm = (t: string) => t.slice(0, 5);

/** The rule settings of the organization in the transaction context. */
export async function loadPolicy(client: pg.PoolClient, orgId: string): Promise<Policy> {
  const { rows } = await client.query<{
    time_zone: string;
    min_rest_minutes: number;
    weekly_yellow_minutes: number;
    weekly_red_minutes: number;
    lunch_start: string;
    lunch_end: string;
    dinner_start: string;
    dinner_end: string;
  }>(
    `select o.time_zone, p.min_rest_minutes, p.weekly_yellow_minutes, p.weekly_red_minutes,
            p.lunch_start::text, p.lunch_end::text, p.dinner_start::text, p.dinner_end::text
       from organizations o join org_policies p on p.org_id = o.id where o.id = $1`,
    [orgId],
  );
  const p = rows[0];
  if (!p) throw new AppError("not_found", "organization policy is missing");
  const coverage = await client.query<{ location_id: string; station: Station; daypart: "lunch" | "dinner"; min_staff: number; weekdays: number[] | null }>(
    "select location_id, station, daypart, min_staff, weekdays from coverage_rules order by location_id, station, daypart",
  );
  return {
    timeZone: p.time_zone,
    minRestMinutes: p.min_rest_minutes,
    weeklyYellowMinutes: p.weekly_yellow_minutes,
    weeklyRedMinutes: p.weekly_red_minutes,
    dayparts: {
      lunch: { start: hhmm(p.lunch_start), end: hhmm(p.lunch_end) },
      dinner: { start: hhmm(p.dinner_start), end: hhmm(p.dinner_end) },
    },
    coverage: coverage.rows.map(
      (r): CoverageRule => ({
        locationId: r.location_id,
        station: r.station,
        daypart: r.daypart,
        minStaff: r.min_staff,
        ...(r.weekdays ? { weekdays: r.weekdays } : {}),
      }),
    ),
  };
}

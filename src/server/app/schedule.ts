import type pg from "pg";
import { z } from "zod";
import { evaluateWeek } from "../rules/engine.ts";
import { decidePublish } from "../rules/publish.ts";
import { addDays, isCalendarDate, isoWeekday, localDateOf, weekStartOf, zonedTimeToInstant } from "../rules/time.ts";
import { STATIONS, type Finding, type Shift, type Station } from "../rules/types.ts";
import { requireRole, type RequestContext } from "./context.ts";
import { canPublish, currentEntitlement, requireWritable } from "./entitlement.ts";
import { AppError, fromShiftWrite } from "./errors.ts";
import { loadPolicy } from "./policy.ts";

const DAY_MS = 86_400_000;
export const MAX_SHIFT_HOURS = 16;

const localDate = z.string().refine(isCalendarDate, "not a calendar date (YYYY-MM-DD)");
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const monday = localDate.refine((d) => {
  try {
    return isoWeekday(d) === 1;
  } catch {
    return false;
  }
}, "week must start on a Monday");

export const WeekQuery = z.object({ locationId: z.uuid(), weekStart: monday });
export const ShiftInput = z.object({
  locationId: z.uuid(),
  personId: z.uuid(),
  station: z.enum(STATIONS),
  date: localDate,
  start: localTime,
  /** At or before start means the shift ends the next day. */
  end: localTime,
});
export const PublishInput = z.object({
  locationId: z.uuid(),
  weekStart: monday,
  overrideReason: z.string().max(500).optional(),
  acknowledgedYellow: z.boolean().optional(),
});

export interface ShiftView {
  id: string;
  personId: string;
  personName: string;
  locationId: string;
  station: Station;
  start: string;
  end: string;
}

interface ShiftRow {
  id: string;
  person_id: string;
  person_name: string;
  location_id: string;
  station: Station;
  starts_at: Date;
  ends_at: Date;
}

const toShift = (r: ShiftRow): Shift => ({
  id: r.id,
  personId: r.person_id,
  locationId: r.location_id,
  station: r.station,
  start: r.starts_at.getTime(),
  end: r.ends_at.getTime(),
});

const toView = (r: ShiftRow): ShiftView => ({
  id: r.id,
  personId: r.person_id,
  personName: r.person_name,
  locationId: r.location_id,
  station: r.station,
  start: r.starts_at.toISOString(),
  end: r.ends_at.toISOString(),
});

function weekBounds(weekStart: string, timeZone: string) {
  return { start: zonedTimeToInstant(weekStart, "00:00", timeZone), end: zonedTimeToInstant(addDays(weekStart, 7), "00:00", timeZone) };
}

/**
 * A shift belongs to the week of the local day it starts on, like a dinner that runs
 * past midnight belongs to the day it opened. A Sunday 22:00 to Monday 02:00 shift is
 * last week's, so it is listed, published and exported once, never in both weeks.
 */
export const startsInWeek = (startMs: number, bounds: { start: number; end: number }) => startMs >= bounds.start && startMs < bounds.end;

/**
 * All shifts of the organization near the week. Rest and weekly hours are per person
 * across every location, and a shift late on the Sunday before counts for Monday's
 * rest, so the window reaches one day past each edge.
 */
async function shiftsAround(client: pg.PoolClient, start: number, end: number): Promise<ShiftRow[]> {
  const { rows } = await client.query<ShiftRow>(
    `select s.id, s.person_id, p.display_name as person_name, s.location_id, s.station, s.starts_at, s.ends_at
       from shifts s join people p on p.id = s.person_id
      where s.starts_at < $2 and s.ends_at > $1
      order by s.starts_at, s.id`,
    [new Date(start - DAY_MS), new Date(end + DAY_MS)],
  );
  return rows;
}

/** Findings that concern one location: its coverage, or any rule that involves one of its shifts. */
function findingsFor(findings: Finding[], locationId: string, rows: ShiftRow[]): Finding[] {
  const here = new Set(rows.filter((r) => r.location_id === locationId).map((r) => r.id));
  return findings.filter((f) => f.locationId === locationId || f.shiftIds.some((id) => here.has(id)));
}

async function requireLocation(client: pg.PoolClient, locationId: string): Promise<{ id: string; name: string }> {
  const { rows } = await client.query<{ id: string; name: string }>("select id, name from locations where id = $1", [locationId]);
  const loc = rows[0];
  if (!loc) throw new AppError("not_found", "unknown location");
  return loc;
}

async function latestPublication(client: pg.PoolClient, locationId: string, weekStart: string) {
  const { rows } = await client.query<{ published_at: Date; published_by: string; override_reason: string | null; shifts_snapshot: ShiftView[] }>(
    `select published_at, published_by, override_reason, shifts_snapshot from week_publications
      where location_id = $1 and week_start = $2 order by published_at desc limit 1`,
    [locationId, weekStart],
  );
  return rows[0] ?? null;
}

/** jsonb reorders object keys, so the comparison goes field by field, never through JSON text. */
const shiftKey = (s: ShiftView) => [s.id, s.personId, s.locationId, s.station, s.start, s.end].join("|");
const sameShifts = (a: ShiftView[], b: ShiftView[]) => {
  const left = a.map(shiftKey).sort();
  const right = b.map(shiftKey).sort();
  return left.length === right.length && left.every((k, i) => k === right[i]);
};

/** The manager's view of one location and week: shifts, findings and publish state. */
export async function weekView(ctx: RequestContext, client: pg.PoolClient, query: z.infer<typeof WeekQuery>) {
  requireRole(ctx, "owner", "manager");
  const location = await requireLocation(client, query.locationId);
  const policy = await loadPolicy(client, ctx.orgId);
  const bounds = weekBounds(query.weekStart, policy.timeZone);
  const rows = await shiftsAround(client, bounds.start, bounds.end);
  const findings = findingsFor(evaluateWeek({ weekStart: query.weekStart, policy, shifts: rows.map(toShift) }), location.id, rows);
  const shifts = rows.filter((r) => r.location_id === location.id && startsInWeek(r.starts_at.getTime(), bounds)).map(toView);
  const people = await client.query<{ id: string; display_name: string }>("select id, display_name from people order by display_name");
  const published = await latestPublication(client, location.id, query.weekStart);
  return {
    location,
    weekStart: query.weekStart,
    timeZone: policy.timeZone,
    /** The house rules the findings were measured against, for the page to draw. */
    limits: { minRestMinutes: policy.minRestMinutes, weeklyYellowMinutes: policy.weeklyYellowMinutes, weeklyRedMinutes: policy.weeklyRedMinutes },
    dayparts: policy.dayparts,
    /** This location's coverage minimums: what the coverage rule measures here, and nothing else. */
    coverage: policy.coverage.filter((c) => c.locationId === location.id).map((c) => ({ station: c.station, daypart: c.daypart, minStaff: c.minStaff, weekdays: c.weekdays ? [...c.weekdays] : null })),
    shifts,
    people: people.rows.map((p) => ({ id: p.id, name: p.display_name })),
    findings,
    publication: published
      ? { publishedAt: published.published_at.toISOString(), override: published.override_reason !== null, changedSince: !sameShifts(published.shifts_snapshot, shifts) }
      : null,
    entitlement: await currentEntitlement(client),
  };
}

function instantsFor(input: z.infer<typeof ShiftInput>, timeZone: string) {
  const start = zonedTimeToInstant(input.date, input.start, timeZone);
  const endDate = input.end > input.start ? input.date : addDays(input.date, 1);
  const end = zonedTimeToInstant(endDate, input.end, timeZone);
  if (end - start > MAX_SHIFT_HOURS * 3_600_000) throw new AppError("invalid_bounds", `a shift can last at most ${MAX_SHIFT_HOURS} hours`);
  return { start: new Date(start), end: new Date(end) };
}

async function orgTimeZone(client: pg.PoolClient, orgId: string): Promise<string> {
  const { rows } = await client.query<{ time_zone: string }>("select time_zone from organizations where id = $1", [orgId]);
  return rows[0]?.time_zone ?? "UTC";
}

export async function createShift(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof ShiftInput>): Promise<{ id: string }> {
  requireRole(ctx, "owner", "manager");
  await requireWritable(client);
  const { start, end } = instantsFor(input, await orgTimeZone(client, ctx.orgId));
  await client.query("savepoint shift_write");
  try {
    const { rows } = await client.query<{ id: string }>(
      "insert into shifts (org_id, location_id, person_id, station, starts_at, ends_at) values ($1, $2, $3, $4, $5, $6) returning id",
      [ctx.orgId, input.locationId, input.personId, input.station, start, end],
    );
    return { id: (rows[0] as { id: string }).id };
  } catch (error) {
    await client.query("rollback to savepoint shift_write");
    return fromShiftWrite(error);
  }
}

export async function updateShift(ctx: RequestContext, client: pg.PoolClient, id: string, input: z.infer<typeof ShiftInput>): Promise<void> {
  requireRole(ctx, "owner", "manager");
  await requireWritable(client);
  const { start, end } = instantsFor(input, await orgTimeZone(client, ctx.orgId));
  await client.query("savepoint shift_write");
  try {
    const r = await client.query(
      `update shifts set location_id = $2, person_id = $3, station = $4, starts_at = $5, ends_at = $6, updated_at = now()
        where id = $1`,
      [id, input.locationId, input.personId, input.station, start, end],
    );
    if (r.rowCount === 0) throw new AppError("not_found", "unknown shift");
  } catch (error) {
    await client.query("rollback to savepoint shift_write");
    if (error instanceof AppError) throw error;
    fromShiftWrite(error);
  }
}

export async function deleteShift(ctx: RequestContext, client: pg.PoolClient, id: string): Promise<void> {
  requireRole(ctx, "owner", "manager");
  await requireWritable(client);
  const r = await client.query("delete from shifts where id = $1", [id]);
  if (r.rowCount === 0) throw new AppError("not_found", "unknown shift");
}

/**
 * Publishes one location's week in a single transaction: evaluates the rules on the
 * shifts as they are now, applies the publish gate, checks the plan, then records the
 * decision together with the exact shifts staff will see.
 */
/** The table check on the override reason; a database test reads its name from the catalog. */
export const OVERRIDE_REASON_CHECK = "week_publications_override_reason_check";

export async function publishWeek(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof PublishInput>) {
  requireRole(ctx, "owner", "manager");
  const location = await requireLocation(client, input.locationId);
  const entitlement = await currentEntitlement(client);
  if (!canPublish(entitlement)) throw new AppError("plan_required", "publishing needs an active plan or trial", { entitlement });
  const policy = await loadPolicy(client, ctx.orgId);
  const bounds = weekBounds(input.weekStart, policy.timeZone);
  const rows = await shiftsAround(client, bounds.start, bounds.end);
  const findings = findingsFor(evaluateWeek({ weekStart: input.weekStart, policy, shifts: rows.map(toShift) }), location.id, rows);
  const decision = decidePublish(findings, {
    role: ctx.role,
    ...(input.overrideReason === undefined ? {} : { overrideReason: input.overrideReason }),
    ...(input.acknowledgedYellow === undefined ? {} : { acknowledgedYellow: input.acknowledgedYellow }),
  });
  if (!decision.allowed) throw new AppError("publish_blocked", decision.reason, { reason: decision.reason, findings });
  const snapshot = rows.filter((r) => r.location_id === location.id && startsInWeek(r.starts_at.getTime(), bounds)).map(toView);
  const red = findings.filter((f) => f.severity === "red").length;
  const yellow = findings.filter((f) => f.severity === "yellow").length;
  const { rows: inserted } = await client
    .query<{ id: string; published_at: Date }>(
    `insert into week_publications
       (org_id, location_id, week_start, published_by, override_reason, acknowledged_yellow, red_count, yellow_count, findings, shifts_snapshot)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, published_at`,
    [
      ctx.orgId,
      location.id,
      input.weekStart,
      ctx.userId,
      decision.override ? (input.overrideReason ?? "").trim() : null,
      yellow > 0 && input.acknowledgedYellow === true,
      red,
      yellow,
      JSON.stringify(findings),
      JSON.stringify(snapshot),
    ],
    )
    .catch((error: unknown) => {
      // decidePublish counts the reason the way the table's check does; if the two ever
      // disagree, the refusal stays a 409 with the reason instead of a 500.
      const e = error as { code?: string; constraint?: string };
      if (e.code === "23514" && e.constraint === OVERRIDE_REASON_CHECK) throw new AppError("publish_blocked", "override_reason_too_short", { reason: "override_reason_too_short", findings });
      throw error;
    });
  const row = inserted[0] as { id: string; published_at: Date };
  return { id: row.id, publishedAt: row.published_at.toISOString(), override: decision.override, red, yellow, shifts: snapshot.length };
}

/** A staff member's shifts as last published, from the current week on. */
export async function myShifts(ctx: RequestContext, client: pg.PoolClient, now = Date.now()) {
  if (!ctx.personId) return { shifts: [] as Array<ShiftView & { locationName: string; weekStart: string }> };
  const tz = await orgTimeZone(client, ctx.orgId);
  const today = localDateOf(now, tz);
  const from = addDays(today, 1 - isoWeekday(today));
  const { rows } = await client.query<{ location_id: string; location_name: string; week_start: string; shifts_snapshot: ShiftView[] }>(
    `select distinct on (w.location_id, w.week_start) w.location_id, l.name as location_name, w.week_start::text, w.shifts_snapshot
       from week_publications w join locations l on l.id = w.location_id
      where w.week_start >= $1
      order by w.location_id, w.week_start, w.published_at desc`,
    [addDays(from, -7)],
  );
  // This week and later, plus last week's shifts still running (Sunday night into Monday).
  // Snapshots published before the week rule above could hold a Sunday-night shift in
  // two weeks; each shift is shown only under the week it starts in.
  const shifts = rows
    .flatMap((r) =>
      r.shifts_snapshot
        .filter((s) => s.personId === ctx.personId && weekStartOf(localDateOf(Date.parse(s.start), tz)) === r.week_start)
        .filter((s) => r.week_start >= from || Date.parse(s.end) > now)
        .map((s) => ({ ...s, locationName: r.location_name, weekStart: r.week_start })),
    )
    .sort((a, b) => a.start.localeCompare(b.start));
  return { shifts };
}

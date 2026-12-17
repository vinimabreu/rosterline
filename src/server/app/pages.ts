import type pg from "pg";
import { addDays, isCalendarDate, localDateOf, localTimeOf, weekStartOf, type LocalDate, type LocalTime } from "../rules/time.ts";
import type { Station } from "../rules/types.ts";
import { withSession, type RequestContext, type Role } from "./context.ts";
import { listPeople } from "./directory.ts";
import { canExport, canPublish, canUse, currentEntitlement } from "./entitlement.ts";
import { assistantConfig, recordedQuestions } from "../assistant/runtime.ts";
import { AppError } from "./errors.ts";
import { myShifts, weekView } from "./schedule.ts";
import { dayLabel, weekDays, weekSheet, type SheetFinding, type SheetRow } from "./week-sheet.ts";

export { dayLabel, hoursLabel, type GridShift } from "./week-sheet.ts";

/**
 * What each page shows, computed on the server in the organization's time zone. Pages
 * render these values as they are; client components get strings, never Date math,
 * so a browser in another zone shows the restaurant's local times.
 */

export type Gate = { kind: "signed_out" } | { kind: "forbidden"; role: Role };

async function gated<T>(pool: pg.Pool, token: string | null, roles: readonly Role[] | null, fn: (ctx: RequestContext, client: pg.PoolClient) => Promise<T>): Promise<T | Gate> {
  try {
    return await withSession(pool, token, async (ctx, client) => {
      if (roles && !roles.includes(ctx.role)) return { kind: "forbidden", role: ctx.role } as const;
      return fn(ctx, client);
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "unauthenticated") return { kind: "signed_out" };
    throw error;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function orgOf(client: pg.PoolClient, orgId: string) {
  const { rows } = await client.query<{ name: string; time_zone: string }>("select name, time_zone from organizations where id = $1", [orgId]);
  return { name: rows[0]?.name ?? "", timeZone: rows[0]?.time_zone ?? "UTC" };
}

export interface SessionSummary {
  name: string;
  orgName: string;
  role: Role;
}

/** The header of every page: who is signed in, or null. */
export async function sessionSummary(pool: pg.Pool, token: string | null): Promise<SessionSummary | null> {
  if (!token) return null;
  const r = await gated(pool, token, null, async (ctx, client) => ({ name: ctx.displayName, orgName: (await orgOf(client, ctx.orgId)).name, role: ctx.role }));
  return "kind" in r ? null : r;
}

export interface NavState extends SessionSummary {
  /** The plan that is running, for the sidebar; null without one, and for staff. */
  plan: string | null;
  /** The group's locations for a manager's sidebar; empty for staff. */
  locations: Array<{ id: string; name: string }>;
  /** Whether the account is linked to a person on the schedule, so "My shifts" has something to show. */
  linked: boolean;
}

/** Everything the app shell shows, read in one session. */
export async function navState(pool: pg.Pool, token: string | null): Promise<NavState | null> {
  if (!token) return null;
  const r = await gated(pool, token, null, async (ctx, client) => {
    const base = { name: ctx.displayName, orgName: (await orgOf(client, ctx.orgId)).name, role: ctx.role, linked: ctx.personId !== null };
    if (ctx.role === "staff") return { ...base, plan: null, locations: [] };
    const entitlement = await currentEntitlement(client);
    const locations = (await client.query<{ id: string; name: string }>("select id, name from locations order by name, id")).rows;
    return { ...base, plan: entitlement.mode === "full" || entitlement.mode === "grace" ? entitlement.plan : null, locations };
  });
  return "kind" in r ? null : r;
}

/** Where "/" sends a visitor. */
export async function homeTarget(pool: pg.Pool, token: string | null): Promise<"/login" | "/schedule" | "/my-shifts"> {
  const s = await sessionSummary(pool, token);
  if (!s) return "/login";
  return s.role === "staff" ? "/my-shifts" : "/schedule";
}


export interface SchedulePage {
  kind: "ok";
  role: Role;
  timeZone: string;
  locations: Array<{ id: string; name: string }>;
  location: { id: string; name: string } | null;
  weekStart: LocalDate;
  prevWeek: LocalDate;
  nextWeek: LocalDate;
  days: Array<{ date: LocalDate; label: string }>;
  rows: SheetRow[];
  people: Array<{ id: string; name: string }>;
  findings: SheetFinding[];
  red: number;
  yellow: number;
  publication: { publishedAt: string; override: boolean; changedSince: boolean } | null;
  /** The organization's rule settings the findings were measured against; null without a location. */
  limits: { minRestMinutes: number; weeklyYellowMinutes: number; weeklyRedMinutes: number } | null;
  dayparts: Record<"lunch" | "dinner", { start: string; end: string }> | null;
  /** The location's coverage minimums; empty when the location has none. */
  coverage: Array<{ station: string; daypart: "lunch" | "dinner"; minStaff: number; weekdays: number[] | null }>;
  access: { mode: string; plan: string | null; banner: string | null; canWrite: boolean; canPublish: boolean; canExportCsv: boolean; canExportPdf: boolean; canAsk: boolean; assistantConfigured: boolean };
  /** replay: answers come from a recorded round; suggestions: the recorded questions here, or null for the defaults. */
  assistant: { replay: boolean; suggestions: string[] | null };
}

/**
 * The manager's week: one location, Monday to Sunday in the organization's zone.
 * A missing or unknown location falls back to the first one, and a date that is not a
 * Monday moves to the Monday of its week.
 */
export async function schedulePageState(
  pool: pg.Pool,
  token: string | null,
  params: { location?: string | undefined; week?: string | undefined },
  now = Date.now(),
): Promise<SchedulePage | Gate> {
  return gated(pool, token, ["owner", "manager"], async (ctx, client) => {
    const { timeZone } = await orgOf(client, ctx.orgId);
    const locations = (await client.query<{ id: string; name: string }>("select id, name from locations order by name, id")).rows;
    const weekStart = params.week && isCalendarDate(params.week) ? weekStartOf(params.week) : weekStartOf(localDateOf(now, timeZone));
    const location = locations.find((l) => params.location && UUID_RE.test(params.location) && l.id === params.location) ?? locations[0] ?? null;
    const days = weekDays(weekStart);
    const entitlement = await currentEntitlement(client);
    const config = assistantConfig();
    const access = {
      mode: entitlement.mode,
      plan: entitlement.plan,
      banner: entitlement.banner,
      canWrite: entitlement.mode !== "read_only",
      canPublish: canPublish(entitlement),
      canExportCsv: canExport(entitlement, "csv"),
      canExportPdf: canExport(entitlement, "pdf"),
      canAsk: canUse(entitlement, "assistant"),
      assistantConfigured: config !== null,
    };
    const assistant = { replay: config?.mode === "replay", suggestions: location ? recordedQuestions(config, location.name, weekStart) : null };
    const base = { kind: "ok" as const, role: ctx.role, timeZone, locations, weekStart, prevWeek: addDays(weekStart, -7), nextWeek: addDays(weekStart, 7), days, access, assistant };
    if (!location) return { ...base, location: null, rows: [], people: [], findings: [], red: 0, yellow: 0, publication: null, limits: null, dayparts: null, coverage: [] };

    const view = await weekView(ctx, client, { locationId: location.id, weekStart });
    const sheet = weekSheet(view, timeZone);
    const publication = view.publication
      ? {
          publishedAt: `${localDateOf(Date.parse(view.publication.publishedAt), timeZone)} ${localTimeOf(Date.parse(view.publication.publishedAt), timeZone)}`,
          override: view.publication.override,
          changedSince: view.publication.changedSince,
        }
      : null;
    return { ...base, location, rows: sheet.rows, people: view.people, findings: sheet.findings, red: sheet.red, yellow: sheet.yellow, publication, limits: view.limits, dayparts: view.dayparts, coverage: view.coverage };
  });
}

export interface MyShiftsPage {
  kind: "ok";
  name: string;
  linked: boolean;
  timeZone: string;
  weeks: Array<{ weekStart: LocalDate; location: string; shifts: Array<{ id: string; day: string; start: LocalTime; end: LocalTime; endsNextDay: boolean; station: Station }> }>;
}

/** A staff member's published shifts from this week on, grouped by week and location. */
export async function myShiftsPageState(pool: pg.Pool, token: string | null, now = Date.now()): Promise<MyShiftsPage | Gate> {
  return gated(pool, token, null, async (ctx, client) => {
    const { timeZone } = await orgOf(client, ctx.orgId);
    const { shifts } = await myShifts(ctx, client, now);
    const weeks: MyShiftsPage["weeks"] = [];
    for (const s of shifts) {
      const key = `${s.weekStart}|${s.locationName}`;
      let week = weeks.find((w) => `${w.weekStart}|${w.location}` === key);
      if (!week) {
        week = { weekStart: s.weekStart, location: s.locationName, shifts: [] };
        weeks.push(week);
      }
      const start = Date.parse(s.start);
      const end = Date.parse(s.end);
      const date = localDateOf(start, timeZone);
      week.shifts.push({ id: s.id, day: dayLabel(date), start: localTimeOf(start, timeZone), end: localTimeOf(end, timeZone), endsNextDay: localDateOf(end, timeZone) > date, station: s.station });
    }
    weeks.sort((a, b) => a.weekStart.localeCompare(b.weekStart) || a.location.localeCompare(b.location));
    return { kind: "ok" as const, name: ctx.displayName, linked: ctx.personId !== null, timeZone, weeks };
  });
}

export interface TeamPage {
  kind: "ok";
  role: Role;
  canWrite: boolean;
  locations: Array<{ id: string; name: string; coverage: Array<{ station: Station; daypart: string; minStaff: number; weekdays: number[] | null }> }>;
  people: Array<{ id: string; name: string; hasAccount: boolean }>;
}

/** Locations with their coverage rules, and the people of the organization. */
export async function teamPageState(pool: pg.Pool, token: string | null): Promise<TeamPage | Gate> {
  return gated(pool, token, ["owner", "manager"], async (ctx, client) => {
    const locations = (await client.query<{ id: string; name: string }>("select id, name from locations order by name, id")).rows;
    const rules = (
      await client.query<{ location_id: string; station: Station; daypart: string; min_staff: number; weekdays: number[] | null }>(
        "select location_id, station, daypart, min_staff, weekdays from coverage_rules order by daypart, station",
      )
    ).rows;
    return {
      kind: "ok" as const,
      role: ctx.role,
      canWrite: (await currentEntitlement(client)).mode !== "read_only",
      locations: locations.map((l) => ({
        ...l,
        coverage: rules.filter((r) => r.location_id === l.id).map((r) => ({ station: r.station, daypart: r.daypart, minStaff: r.min_staff, weekdays: r.weekdays })),
      })),
      people: await listPeople(ctx, client),
    };
  });
}

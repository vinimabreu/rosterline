import type pg from "pg";
import { z } from "zod";
import { STATIONS } from "../rules/types.ts";
import { requireRole, type RequestContext } from "./context.ts";
import { requireWritable } from "./entitlement.ts";
import { AppError } from "./errors.ts";

const name = z.string().trim().min(1).max(120);

export const LocationInput = z.object({ name });
export const PersonInput = z.object({ name });
export const CoverageInput = z.object({
  locationId: z.uuid(),
  station: z.enum(STATIONS),
  daypart: z.enum(["lunch", "dinner"]),
  minStaff: z.number().int().min(0).max(50),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
});

export async function createLocation(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof LocationInput>) {
  requireRole(ctx, "owner");
  await requireWritable(client);
  const { rows } = await client.query<{ id: string }>("insert into locations (org_id, name) values ($1, $2) returning id", [ctx.orgId, input.name]);
  return { id: (rows[0] as { id: string }).id };
}

export async function createPerson(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof PersonInput>) {
  requireRole(ctx, "owner", "manager");
  await requireWritable(client);
  const { rows } = await client.query<{ id: string }>("insert into people (org_id, display_name) values ($1, $2) returning id", [ctx.orgId, input.name]);
  return { id: (rows[0] as { id: string }).id };
}

export async function listPeople(ctx: RequestContext, client: pg.PoolClient) {
  requireRole(ctx, "owner", "manager");
  const { rows } = await client.query<{ id: string; display_name: string; has_account: boolean }>(
    `select p.id, p.display_name, exists (select 1 from memberships m where m.person_id = p.id) as has_account
       from people p order by p.display_name, p.id`,
  );
  return rows.map((r) => ({ id: r.id, name: r.display_name, hasAccount: r.has_account }));
}

/** One rule per location, station, daypart and weekday set; saving again replaces it. */
export async function setCoverage(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof CoverageInput>) {
  requireRole(ctx, "owner", "manager");
  await requireWritable(client);
  const weekdays = input.weekdays ? [...new Set(input.weekdays)].sort() : null;
  await client.query(
    `delete from coverage_rules where location_id = $1 and station = $2 and daypart = $3
       and weekdays is not distinct from $4::smallint[]`,
    [input.locationId, input.station, input.daypart, weekdays],
  );
  if (input.minStaff === 0) return { id: null };
  try {
    const { rows } = await client.query<{ id: string }>(
      `insert into coverage_rules (org_id, location_id, station, daypart, min_staff, weekdays)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [ctx.orgId, input.locationId, input.station, input.daypart, input.minStaff, weekdays],
    );
    return { id: (rows[0] as { id: string }).id };
  } catch (error) {
    if ((error as { code?: string }).code === "23503") throw new AppError("not_found", "unknown location");
    throw error;
  }
}

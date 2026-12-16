import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { loadMigrations, migrate } from "../../src/server/db/migrate.ts";
import { createPool } from "../../src/server/db/pool.ts";

const configured = process.env.ROSTERLINE_TEST_ADMIN_URL;
if (!configured) {
  // Failing here, instead of skipping, keeps "npm run test:db" from passing with nothing run.
  throw new Error("ROSTERLINE_TEST_ADMIN_URL is not set: point it at a superuser of a throwaway Postgres 17 server to run the database tests");
}
const ADMIN_URL: string = configured;

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../db/migrations");

function roleUrl(role: string, database: string): string {
  const url = new URL(ADMIN_URL);
  url.username = role;
  // A password derived from the admin URL: stable for one test server, never stored.
  url.password = createHash("sha256").update(`${ADMIN_URL}:${role}`).digest("hex").slice(0, 32);
  url.pathname = `/${database}`;
  return url.href;
}

async function ensureRole(admin: pg.Client, role: string, extra: string): Promise<void> {
  const password = new URL(roleUrl(role, "x")).password;
  try {
    await admin.query(`create role ${role}`);
  } catch (error) {
    if ((error as { code?: string }).code !== "42710") throw error;
  }
  await admin.query(
    `alter role ${role} with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls ${extra} password ${admin.escapeLiteral(password)}`,
  );
}

export interface TestDb {
  database: string;
  ownerUrl: string;
  appUrl: string;
  owner: pg.Pool;
  app: pg.Pool;
  /** Applies every migration on disk (for databases created with only the first few). */
  migrateAll(): Promise<{ applied: string[]; skipped: string[] }>;
  /** Runs one statement as the superuser, which bypasses RLS: for assertions and fixtures only. */
  superuser<R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params?: unknown[]): Promise<R[]>;
  close(): Promise<void>;
}

/** A fresh database with every migration applied (or only the first N), dropped again on close. */
export async function createTestDb(options: { appPoolSize?: number; migrationCount?: number } = {}): Promise<TestDb> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const database = `rosterline_t_${randomBytes(5).toString("hex")}`;
  try {
    await ensureRole(admin, "rosterline_owner", "");
    await ensureRole(admin, "rosterline_app", "noinherit");
    await admin.query(`create database ${database} owner rosterline_owner`);
  } finally {
    await admin.end();
  }
  const ownerUrl = roleUrl("rosterline_owner", database);
  const appUrl = roleUrl("rosterline_app", database);
  const migrator = new pg.Client({ connectionString: ownerUrl });
  await migrator.connect();
  const all = await loadMigrations(MIGRATIONS_DIR);
  try {
    await migrate(migrator, options.migrationCount === undefined ? all : all.slice(0, options.migrationCount));
  } finally {
    await migrator.end();
  }
  const superUrl = new URL(ADMIN_URL);
  superUrl.pathname = `/${database}`;
  const owner = createPool(ownerUrl, 2);
  const app = createPool(appUrl, options.appPoolSize ?? 4);
  return {
    database,
    ownerUrl,
    appUrl,
    owner,
    app,
    async migrateAll() {
      const c = new pg.Client({ connectionString: ownerUrl });
      await c.connect();
      try {
        return await migrate(c, await loadMigrations(MIGRATIONS_DIR));
      } finally {
        await c.end();
      }
    },
    async superuser(sql, params = []) {
      const c = new pg.Client({ connectionString: superUrl.href });
      await c.connect();
      try {
        return (await c.query(sql, params)).rows;
      } finally {
        await c.end();
      }
    },
    async close() {
      await Promise.all([owner.end(), app.end()]);
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      try {
        await a.query(`drop database if exists ${database} with (force)`);
      } finally {
        await a.end();
      }
    },
  };
}

export interface Seeded {
  orgA: string;
  orgB: string;
  locA: string;
  locB: string;
  personA: string;
  personB: string;
  shiftA: string;
  shiftB: string;
}

/** Two restaurant groups with one location, one person and one shift each, inserted as the app role. */
export async function seedTwoOrgs(app: pg.Pool): Promise<Seeded> {
  const ids = {} as Seeded;
  for (const [key, name] of [["A", "Harbor Street Kitchens"], ["B", "Juniper Table Group"]] as const) {
    const client = await app.connect();
    try {
      await client.query("begin");
      const org = (await client.query<{ id: string }>("select gen_random_uuid() as id")).rows[0]?.id as string;
      await client.query("select set_config('app.org_id', $1, true)", [org]);
      await client.query("insert into organizations (id, name, time_zone) values ($1, $2, 'America/New_York')", [org, name]);
      const loc = (await client.query<{ id: string }>("insert into locations (org_id, name) values ($1, 'Main') returning id", [org])).rows[0]?.id as string;
      const person = (await client.query<{ id: string }>("insert into people (org_id, display_name) values ($1, $2) returning id", [org, `Cook ${key}`])).rows[0]?.id as string;
      const shift = (
        await client.query<{ id: string }>(
          "insert into shifts (org_id, location_id, person_id, station, starts_at, ends_at) values ($1, $2, $3, 'line', '2026-12-22T14:00:00Z', '2026-12-22T22:00:00Z') returning id",
          [org, loc, person],
        )
      ).rows[0]?.id as string;
      await client.query("commit");
      Object.assign(ids, { [`org${key}`]: org, [`loc${key}`]: loc, [`person${key}`]: person, [`shift${key}`]: shift });
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return ids;
}

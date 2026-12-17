import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { loadMigrations, migrate, MigrationError } from "../../src/server/db/migrate.ts";
import { createPool, withOrg } from "../../src/server/db/pool.ts";
import { createTestDb, MIGRATIONS_DIR, seedTwoOrgs, type Seeded, type TestDb } from "../support/db.ts";

const TENANT_TABLES = ["organizations", "locations", "people", "shifts", "subscriptions"];

const code = (fn: () => Promise<unknown>) =>
  fn().then(
    () => "no error",
    (e: { code?: string }) => e.code ?? String(e),
  );

describe("tenant isolation", () => {
  let db: TestDb;
  let s: Seeded;

  before(async () => {
    db = await createTestDb();
    s = await seedTwoOrgs(db.app);
  });
  after(async () => {
    await db?.close();
  });

  test("the app role is not a superuser and cannot bypass RLS", async () => {
    const { rows } = await db.app.query<{ rolsuper: boolean; rolbypassrls: boolean; user: string }>(
      "select rolsuper, rolbypassrls, current_user as user from pg_roles where rolname = current_user",
    );
    assert.deepEqual(rows[0], { rolsuper: false, rolbypassrls: false, user: "rosterline_app" });
  });

  test("every table holding an organization's rows has RLS forced, or the app role cannot touch it", async () => {
    // Read from the catalog, so a table added later is checked without editing this test.
    const { rows } = await db.owner.query<{ relname: string; forced: boolean; app: boolean }>(
      `select c.relname, c.relrowsecurity and c.relforcerowsecurity as forced,
              has_table_privilege('rosterline_app', c.oid, 'select, insert, update, delete') as app
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (c.relname = 'organizations' or exists (
                select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped))
        order by c.relname`,
    );
    assert.ok(rows.length >= 12, `found ${rows.length} tables`);
    for (const t of [...TENANT_TABLES, "stripe_events", "week_publications"]) assert.ok(rows.some((r) => r.relname === t && r.forced), t);
    // Sessions and Stripe customer links are reached only through security definer functions.
    assert.deepEqual(rows.filter((r) => !r.forced).map((r) => [r.relname, r.app]), [["billing_customers", false], ["sessions", false]]);
  });

  test("each organization reads only its own rows", async () => {
    const seen = await withOrg(db.app, s.orgA, async (c) => (await c.query<{ id: string }>("select id from shifts")).rows.map((r) => r.id));
    assert.deepEqual(seen, [s.shiftA]);
    const seenB = await withOrg(db.app, s.orgB, async (c) => (await c.query<{ id: string }>("select id from shifts")).rows.map((r) => r.id));
    assert.deepEqual(seenB, [s.shiftB]);
  });

  test("with no organization set, every tenant table returns zero rows", async () => {
    for (const table of TENANT_TABLES) {
      const { rows } = await db.app.query<{ n: number }>(`select count(*)::int as n from ${table}`);
      assert.equal(rows[0]?.n, 0, table);
    }
  });

  test("organization A cannot insert, move, update or delete rows of B", async () => {
    await withOrg(db.app, s.orgA, async (c) => {
      await c.query("savepoint p");
      const insert = await code(() =>
        c.query("insert into locations (org_id, name) values ($1, 'Annex')", [s.orgB]),
      );
      assert.equal(insert, "42501");
      await c.query("rollback to savepoint p");

      const update = await c.query("update shifts set station = 'dish' where id = $1", [s.shiftB]);
      assert.equal(update.rowCount, 0);
      const del = await c.query("delete from people where id = $1", [s.personB]);
      assert.equal(del.rowCount, 0);

      const move = await code(() => c.query("update locations set org_id = $1 where id = $2", [s.orgB, s.locA]));
      assert.equal(move, "42501");
      await c.query("rollback to savepoint p");
    });
    const still = await withOrg(db.app, s.orgB, async (c) => (await c.query("select station from shifts where id = $1", [s.shiftB])).rows[0]);
    assert.deepEqual(still, { station: "line" });
  });

  test("a shift cannot point at another organization's location or person", async () => {
    const err = await code(() =>
      withOrg(db.app, s.orgA, (c) =>
        c.query(
          "insert into shifts (org_id, location_id, person_id, station, starts_at, ends_at) values ($1, $2, $3, 'line', '2026-12-23T14:00:00Z', '2026-12-23T22:00:00Z')",
          [s.orgA, s.locB, s.personA],
        ),
      ),
    );
    assert.equal(err, "23503");
  });

  test("the database refuses overlapping shifts for one person", async () => {
    const err = await code(() =>
      withOrg(db.app, s.orgA, (c) =>
        c.query(
          "insert into shifts (org_id, location_id, person_id, station, starts_at, ends_at) values ($1, $2, $3, 'server', '2026-12-22T21:00:00Z', '2026-12-23T01:00:00Z')",
          [s.orgA, s.locA, s.personA],
        ),
      ),
    );
    assert.equal(err, "23P01");
  });

  test("an organization id that is not a uuid never reaches the database", async () => {
    await assert.rejects(withOrg(db.app, "' or true --", async () => undefined), TypeError);
  });

  test("the app can write Stripe events but never read billing tables", async () => {
    assert.equal(await code(() => db.app.query("select * from stripe_events")), "42501");
    assert.equal(await code(() => db.app.query("select * from billing_customers")), "42501");
    assert.equal(await code(() => db.app.query("insert into billing_customers values ('cus_x', $1)", [s.orgA])), "42501");
  });

  test("the customer lookup functions are closed to PUBLIC and open to the app", async () => {
    const { rows } = await db.owner.query<{ f: string; pub: boolean; app: boolean }>(
      `select f, has_function_privilege('public', f, 'execute') as pub, has_function_privilege('rosterline_app', f, 'execute') as app
         from unnest(array['app.org_for_customer(text)', 'app.link_customer(text, uuid)', 'app.current_org()']) as f`,
    );
    for (const r of rows) assert.deepEqual([r.f, r.pub, r.app], [r.f, false, true]);
  });

  test("linking a customer to an organization other than the transaction's is refused", async () => {
    const err = await code(() => withOrg(db.app, s.orgA, (c) => c.query("select app.link_customer('cus_q', $1)", [s.orgB])));
    assert.equal(err, "42501");
  });

  test("the definer lookup works under FORCE row level security", async () => {
    await withOrg(db.app, s.orgA, (c) => c.query("select app.link_customer('cus_lookup', $1)", [s.orgA]));
    const { rows } = await db.app.query<{ org: string }>("select app.org_for_customer('cus_lookup') as org");
    assert.equal(rows[0]?.org, s.orgA);
  });
});

describe("pooled connections", () => {
  let db: TestDb;
  let s: Seeded;
  let single: pg.Pool;

  before(async () => {
    db = await createTestDb();
    s = await seedTwoOrgs(db.app);
    single = createPool(db.appUrl, 1);
  });
  after(async () => {
    await single?.end();
    await db?.close();
  });

  test("the organization does not leak to the next user of the same connection", async () => {
    const pidA = await withOrg(single, s.orgA, async (c) => (await c.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]?.pid);
    const { rows } = await single.query<{ pid: number; org: string | null; n: number }>(
      "select pg_backend_pid() as pid, app.current_org() as org, (select count(*)::int from shifts) as n",
    );
    assert.deepEqual(rows[0], { pid: pidA, org: null, n: 0 });
  });

  test("a transaction that fails also leaves nothing behind", async () => {
    await assert.rejects(
      withOrg(single, s.orgB, async (c) => {
        await c.query("select 1");
        throw new Error("handler failed");
      }),
      /handler failed/,
    );
    const { rows } = await single.query<{ org: string | null; n: number }>("select app.current_org() as org, (select count(*)::int from people) as n");
    assert.deepEqual(rows[0], { org: null, n: 0 });
  });
});

describe("migrations", () => {
  let db: TestDb;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db?.close();
  });

  test("running them again applies nothing", async () => {
    const client = new pg.Client({ connectionString: db.ownerUrl });
    await client.connect();
    try {
      const r = await migrate(client, await loadMigrations(MIGRATIONS_DIR));
      assert.deepEqual(r.applied, []);
      assert.ok(r.skipped.includes("0001_core"));
    } finally {
      await client.end();
    }
  });

  test("an applied migration that was edited is refused", async () => {
    const client = new pg.Client({ connectionString: db.ownerUrl });
    await client.connect();
    try {
      const migrations = await loadMigrations(MIGRATIONS_DIR);
      const edited = migrations.map((m) => (m.version === "0001_core" ? { ...m, checksum: "0".repeat(64) } : m));
      await assert.rejects(migrate(client, edited), MigrationError);
      await assert.rejects(migrate(client, []), /applied but is not on disk/);
    } finally {
      await client.end();
    }
  });
});

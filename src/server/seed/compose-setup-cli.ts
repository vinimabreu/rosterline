import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import { loadMigrations, migrate } from "../db/migrate.ts";
import { createPool } from "../db/pool.ts";
import { DEMO_ORG, seedDemo } from "./demo.ts";

// The one-shot setup of the compose demo: migrations, the demo organization for the
// recorded week, and a Pro subscription row so the assistant and the PDF export are on.
// The demo has no Stripe account: the subscription ids say so, and the billing buttons
// answer that billing is not configured. Running it again changes nothing.

function need(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set`);
    process.exit(2);
  }
  return value;
}

const ownerUrl = need("DATABASE_OWNER_URL");
const appUrl = need("DATABASE_URL");
const adminUrl = need("DATABASE_ADMIN_URL");
const password = need("ROSTERLINE_DEMO_PASSWORD");
const weekStart = need("ROSTERLINE_DEMO_WEEK");

async function connect(url: string): Promise<pg.Client> {
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (attempt >= 30) throw error;
      await sleep(1_000);
    }
  }
}

const owner = await connect(ownerUrl);
try {
  const result = await migrate(owner, await loadMigrations(path.resolve(import.meta.dirname, "../../../db/migrations")));
  console.log(`migrations applied: ${result.applied.join(", ") || "none"}; already applied: ${result.skipped.length}`);
} finally {
  await owner.end();
}

const admin = await connect(adminUrl);
try {
  const found = await admin.query<{ id: string }>("select id from organizations where name = $1", [DEMO_ORG.name]);
  let orgId = found.rows[0]?.id;
  if (!orgId) {
    const pool = createPool(appUrl, 2);
    try {
      const demo = await seedDemo(pool, { weekStart, password });
      orgId = demo.orgId;
      console.log(`seeded ${DEMO_ORG.name} for the week of ${demo.weekStart}: ${demo.locations.map((l) => `${l.name} ${l.shifts} shifts`).join(", ")}`);
    } finally {
      await pool.end();
    }
  } else {
    console.log(`${DEMO_ORG.name} is already there; not seeded again`);
  }
  // The superuser writes this row because the application role cannot grant itself a plan.
  await admin.query("insert into billing_customers (stripe_customer_id, org_id) values ('cus_demo_no_stripe', $1) on conflict do nothing", [orgId]);
  await admin.query(
    `insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, plan, cancel_at_period_end, state_fetched_at)
     values ($1, 'sub_demo_no_stripe', 'cus_demo_no_stripe', 'active', 'pro', false, now())
     on conflict (org_id) do nothing`,
    [orgId],
  );
  console.log("demo plan: Pro, active, with no Stripe account behind it");
} finally {
  await admin.end();
}

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { withSession } from "../../src/server/app/context.ts";
import { AppError } from "../../src/server/app/errors.ts";
import { login } from "../../src/server/app/identity.ts";
import { myShifts, publishWeek, weekView } from "../../src/server/app/schedule.ts";
import { DEMO_ACCOUNTS, seedDemo, type DemoSummary } from "../../src/server/seed/demo.ts";
import { createTestDb, type TestDb } from "../support/db.ts";

process.env.ROSTERLINE_SCRYPT_LOG_N = "10";

const WEEK = "2026-12-21";
const PASSWORD = "demo password for tests";

describe("demo seed", () => {
  let db: TestDb;
  let demo: DemoSummary;
  let ownerToken: string;
  before(async () => {
    db = await createTestDb();
    demo = await seedDemo(db.app, { weekStart: WEEK, password: PASSWORD });
    ownerToken = (await login(db.app, { email: DEMO_ACCOUNTS.owner.email, password: PASSWORD })).token;
  });
  after(async () => {
    await db?.close();
  });

  const byName = (name: string) => demo.locations.find((l) => l.name === name)?.id as string;
  const view = (name: string) => withSession(db.app, ownerToken, (ctx, c) => weekView(ctx, c, { locationId: byName(name), weekStart: WEEK }));

  test("the same input always builds the same group: 3 locations, 28 people, 143 shifts, 3 accounts", async () => {
    assert.deepEqual(
      demo.locations.map((l) => [l.name, l.people, l.shifts]),
      [["Pier 9", 10, 50], ["Juniper Ave", 9, 46], ["Old Mill", 9, 47]],
    );
    const counts = await db.superuser<{ people: number; shifts: number; members: string }>(
      `select (select count(*)::int from people) as people, (select count(*)::int from shifts) as shifts,
              (select string_agg(role, ',' order by role) from memberships) as members`,
    );
    assert.deepEqual(counts[0], { people: 28, shifts: 143, members: "manager,owner,staff" });
  });

  test("each location carries exactly the planted findings", async () => {
    const findings = async (name: string) => (await view(name)).findings.map((f) => [f.ruleId, f.severity, f.date]);
    assert.deepEqual(await findings("Pier 9"), [["clopening", "red", "2026-12-22"]]);
    assert.deepEqual(await findings("Juniper Ave"), [["weekly_hours", "yellow", "2026-12-21"]]);
    assert.deepEqual(await findings("Old Mill"), [["coverage", "red", "2026-12-21"], ["weekly_hours", "red", "2026-12-21"]]);
  });

  test("with a plan, each location shows a different publish path, and staff then see their week", async () => {
    await db.superuser("insert into billing_customers (stripe_customer_id, org_id) values ('cus_demo', $1)", [demo.orgId]);
    await db.superuser(
      "insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, plan, cancel_at_period_end, state_fetched_at) values ($1, 'sub_demo', 'cus_demo', 'trialing', 'starter', false, now())",
      [demo.orgId],
    );
    const publish = (name: string, extra: { overrideReason?: string; acknowledgedYellow?: boolean } = {}) =>
      withSession(db.app, ownerToken, (ctx, c) => publishWeek(ctx, c, { locationId: byName(name), weekStart: WEEK, ...extra })).then(
        () => "published",
        (e: AppError) => e.message,
      );
    assert.equal(await publish("Pier 9"), "override_required");
    assert.equal(await publish("Juniper Ave"), "acknowledgement_required");
    assert.equal(await publish("Old Mill"), "override_required");

    const staff = await login(db.app, { email: DEMO_ACCOUNTS.staff.email, password: PASSWORD });
    const mine = () => withSession(db.app, staff.token, (ctx, c) => myShifts(ctx, c, Date.parse("2026-12-20T12:00:00Z")));
    assert.equal((await mine()).shifts.length, 0, "nothing is visible before publishing");
    assert.equal(await publish("Pier 9", { overrideReason: "Avery asked for the Tuesday open" }), "published");
    assert.equal(await publish("Juniper Ave", { acknowledgedYellow: true }), "published");
    const week = (await mine()).shifts;
    assert.equal(week.length, 5);
    assert.ok(week.every((s) => s.locationName === "Pier 9"));
  });

  test("running it again on the same database is refused", async () => {
    await assert.rejects(seedDemo(db.app, { weekStart: WEEK, password: PASSWORD }), (e: AppError) => e.code === "conflict");
    await assert.rejects(seedDemo(db.app, { weekStart: "2026-12-22", password: PASSWORD }), RangeError);
  });
});

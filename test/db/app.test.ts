import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type pg from "pg";
import type Stripe from "stripe";
import { withSession, type RequestContext, type Role } from "../../src/server/app/context.ts";
import { AppError } from "../../src/server/app/errors.ts";
import { acceptInvite, createInvite, login, logout, signUp } from "../../src/server/app/identity.ts";
import { createLocation, createPerson, listPeople, setCoverage } from "../../src/server/app/directory.ts";
import { createShift, deleteShift, myShifts, OVERRIDE_REASON_CHECK, publishWeek, updateShift, weekView } from "../../src/server/app/schedule.ts";
import { openPortal, startCheckout, type BillingLinks } from "../../src/server/app/billing.ts";
import { billingPageState } from "../../src/server/app/billing-page.ts";
import { closeAppPool, setBillingLinksForTests } from "../../src/server/app/runtime.ts";
import { hashToken, inviteToken } from "../../src/server/auth/tokens.ts";
import { SESSION_COOKIE } from "../../src/server/auth/http.ts";
import { POST as signupRoute } from "../../src/app/api/auth/signup/route.ts";
import { GET as meRoute } from "../../src/app/api/me/route.ts";
import { POST as publishRoute } from "../../src/app/api/schedule/publish/route.ts";
import { POST as checkoutRoute } from "../../src/app/api/billing/checkout/route.ts";
import { PATCH as shiftPatchRoute } from "../../src/app/api/shifts/[id]/route.ts";
import { POST as webhookRoute } from "../../src/app/api/stripe/webhook/route.ts";
import { closeWebhookPool, webhookDepsFromEnv } from "../../src/server/billing/runtime.ts";
import { createTestDb, type TestDb } from "../support/db.ts";
import { checkoutSessionObject, eventPayload, FakeStripeGateway, newSecret, sign, subscriptionObject } from "../support/stripe.ts";

process.env.ROSTERLINE_SCRYPT_LOG_N = "10";

const TZ = "America/New_York";
const WEEK = "2026-12-21"; // a Monday
const PASSWORD = "long enough password";

const errCode = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => (e instanceof AppError ? e.code : (e.code ?? String(e))),
  );

let n = 0;
const email = (who: string) => `${who}.${++n}@harbor-street.example`;

function as<T>(db: TestDb, token: string, fn: (ctx: RequestContext, c: pg.PoolClient) => Promise<T>): Promise<T> {
  return withSession(db.app, token, fn);
}

async function newOrg(db: TestDb, name = "Harbor Street Kitchens") {
  return signUp(db.app, { orgName: name, timeZone: TZ, name: "Morgan Owner", email: email("owner"), password: PASSWORD });
}

/** Stores a subscription row the way the webhook would, bypassing Stripe. */
async function setPlan(db: TestDb, orgId: string, status: string, plan: "starter" | "pro" | null = "starter") {
  const customer = `cus_${orgId.slice(0, 8)}`;
  await db.superuser("insert into billing_customers (stripe_customer_id, org_id) values ($1, $2) on conflict do nothing", [customer, orgId]);
  await db.superuser(
    `insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, plan, cancel_at_period_end, state_fetched_at)
     values ($1, $2, $3, $4, $5, false, now())
     on conflict (org_id) do update set status = excluded.status, plan = excluded.plan`,
    [orgId, `sub_${orgId.slice(0, 8)}`, customer, status, plan],
  );
}

function fakeLinks() {
  const checkouts: Stripe.Checkout.SessionCreateParams[] = [];
  const portals: Array<{ customer: string; returnUrl: string }> = [];
  const links: BillingLinks = {
    priceId: async (key) => `price_for_${key}`,
    checkoutUrl: async (params) => {
      checkouts.push(params);
      return "https://checkout.stripe.test/c/1";
    },
    portalUrl: async (customer, returnUrl) => {
      portals.push({ customer, returnUrl });
      return "https://billing.stripe.test/p/1";
    },
  };
  return { links, checkouts, portals };
}

const shift = (locationId: string, personId: string, date: string, start: string, end: string) => ({
  locationId,
  personId,
  station: "line" as const,
  date,
  start,
  end,
});

describe("migration 0002 on a database that already ran 0001", () => {
  test("it applies once, keeps existing rows and backfills shifts.updated_at", async () => {
    const db = await createTestDb({ migrationCount: 1 });
    try {
      const org = "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11";
      await db.superuser("insert into organizations (id, name, time_zone) values ($1, 'Juniper Table Group', $2)", [org, TZ]);
      const [loc] = await db.superuser<{ id: string }>("insert into locations (org_id, name) values ($1, 'Main') returning id", [org]);
      const [person] = await db.superuser<{ id: string }>("insert into people (org_id, display_name) values ($1, 'Avery') returning id", [org]);
      await db.superuser(
        "insert into shifts (org_id, location_id, person_id, station, starts_at, ends_at) values ($1, $2, $3, 'line', '2026-12-22T14:00Z', '2026-12-22T22:00Z')",
        [org, loc?.id, person?.id],
      );
      const first = await db.migrateAll();
      assert.deepEqual(first.applied, ["0002_identity_and_publishing", "0003_keep_publications"]);
      const again = await db.migrateAll();
      assert.deepEqual(again.applied, []);
      const rows = await db.superuser<{ n: number; stamped: number }>("select count(*)::int as n, count(updated_at)::int as stamped from shifts");
      assert.deepEqual(rows[0], { n: 1, stamped: 1 });
    } finally {
      await db.close();
    }
  });
});

describe("identity", () => {
  let db: TestDb;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db?.close();
  });

  test("sign-up creates the organization, its owner, the default policy and a working session", async () => {
    const s = await newOrg(db);
    const seen = await as(db, s.token, async (ctx, c) => ({
      role: ctx.role,
      org: ctx.orgId,
      policy: (await c.query("select min_rest_minutes, weekly_yellow_minutes, weekly_red_minutes from org_policies")).rows[0],
    }));
    assert.deepEqual(seen, { role: "owner", org: s.orgId, policy: { min_rest_minutes: 600, weekly_yellow_minutes: 2400, weekly_red_minutes: 3000 } });
    const stored = await db.superuser<{ token_hash: string }>("select token_hash from sessions where user_id = $1", [s.userId]);
    assert.deepEqual(stored, [{ token_hash: hashToken(s.token) }], "only the hash of the token is stored");
  });

  test("an email can sign up once; the second attempt leaves no organization behind", async () => {
    const address = email("dup");
    await signUp(db.app, { orgName: "First", timeZone: TZ, name: "A", email: address, password: PASSWORD });
    const before = (await db.superuser<{ n: number }>("select count(*)::int as n from organizations"))[0]?.n;
    const second = signUp(db.app, { orgName: "Second", timeZone: TZ, name: "B", email: address.toUpperCase(), password: PASSWORD });
    assert.equal(await errCode(second), "email_taken");
    const afterCount = (await db.superuser<{ n: number }>("select count(*)::int as n from organizations"))[0]?.n;
    assert.equal(afterCount, before);
  });

  test("login: the right password opens a session; a wrong password and an unknown email get the same answer", async () => {
    const address = email("login");
    const s = await signUp(db.app, { orgName: "Login Co", timeZone: TZ, name: "L", email: address, password: PASSWORD });
    const ok = await login(db.app, { email: address, password: PASSWORD });
    assert.equal(ok.orgId, s.orgId);
    const wrong = await login(db.app, { email: address, password: "not the password" }).catch((e: AppError) => [e.code, e.message]);
    const unknown = await login(db.app, { email: email("nobody"), password: PASSWORD }).catch((e: AppError) => [e.code, e.message]);
    assert.deepEqual(wrong, unknown);
    assert.equal((wrong as string[])[0], "unauthenticated");
  });

  test("the app role cannot read users or sessions, and with no context sees no memberships, invites or publications", async () => {
    await newOrg(db);
    for (const table of ["users", "sessions"]) {
      assert.equal(await errCode(db.app.query(`select * from ${table}`)), "42501", table);
    }
    for (const table of ["memberships", "invites", "org_policies", "coverage_rules", "week_publications"]) {
      const { rows } = await db.app.query<{ n: number }>(`select count(*)::int as n from ${table}`);
      assert.equal(rows[0]?.n, 0, table);
    }
  });

  test("a session can only be created for a member, inside an organization context", async () => {
    const a = await newOrg(db);
    const b = await newOrg(db, "Juniper Table Group");
    assert.equal(await errCode(db.app.query("select app.create_session($1, $2, '1 day')", ["0".repeat(64), a.userId])), "42501");
    const c = await db.app.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('app.org_id', $1, true)", [b.orgId]);
      const { rows } = await c.query<{ ok: boolean }>("select app.create_session($1, $2, '1 day') as ok", ["1".repeat(64), a.userId]);
      assert.equal(rows[0]?.ok, false, "A's owner is not a member of B");
      await c.query("rollback");
    } finally {
      c.release();
    }
  });

  test("logout, expiry and a removed membership each end the session", async () => {
    const s = await newOrg(db);
    await logout(db.app, s.token);
    assert.equal(await errCode(as(db, s.token, async () => 1)), "unauthenticated");

    const t = (await login(db.app, { email: (await db.superuser<{ email: string }>("select email from users where id = $1", [s.userId]))[0]?.email as string, password: PASSWORD })).token;
    await db.superuser("update sessions set expires_at = now() - interval '1 second' where token_hash = $1", [hashToken(t)]);
    assert.equal(await errCode(as(db, t, async () => 1)), "unauthenticated");

    const link = await as(db, (await login(db.app, { email: (await db.superuser<{ email: string }>("select email from users where id = $1", [s.userId]))[0]?.email as string, password: PASSWORD })).token, (ctx, c) =>
      createInvite(ctx, c, { role: "manager" }),
    );
    const manager = await acceptInvite(db.app, { token: link, name: "Riley Manager", email: email("mgr"), password: PASSWORD });
    assert.equal(await as(db, manager.token, async (ctx) => ctx.role), "manager");
    await db.superuser("delete from memberships where user_id = $1", [manager.userId]);
    assert.equal(await errCode(as(db, manager.token, async () => 1)), "unauthenticated", "a live session does not outlive its membership");
  });

  test("missing, oversized or unknown tokens are unauthenticated", async () => {
    for (const token of [null, "", "x".repeat(101), "a-token-nobody-issued"]) {
      assert.equal(await errCode(withSession(db.app, token, async () => 1)), "unauthenticated", String(token));
    }
  });
});

describe("invites", () => {
  let db: TestDb;
  let owner: Awaited<ReturnType<typeof newOrg>>;
  let personId: string;
  before(async () => {
    db = await createTestDb({ appPoolSize: 6 });
    owner = await newOrg(db);
    personId = (await as(db, owner.token, (ctx, c) => createPerson(ctx, c, { name: "Avery Line" }))).id;
  });
  after(async () => {
    await db?.close();
  });

  test("a staff invite links the new account to its person, and the link works once", async () => {
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff", personId }));
    const staff = await acceptInvite(db.app, { token: link, name: "Avery", email: email("staff"), password: PASSWORD });
    assert.deepEqual(await as(db, staff.token, async (ctx) => [ctx.role, ctx.personId]), ["staff", personId]);
    assert.equal(await errCode(acceptInvite(db.app, { token: link, name: "Again", email: email("again"), password: PASSWORD })), "invite_invalid");
    const stored = await db.superuser<{ token_hash: string }>("select token_hash from invites where used_by = $1", [staff.userId]);
    assert.deepEqual(stored, [{ token_hash: hashToken(link) }], "only the hash of the link is stored");
  });

  test("two people racing for one link: exactly one gets in", async () => {
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }));
    const results = await Promise.all(
      [email("race1"), email("race2")].map((e) => errCode(acceptInvite(db.app, { token: link, name: "Racer", email: e, password: PASSWORD }))),
    );
    assert.deepEqual(results.sort(), ["invite_invalid", "no error"]);
  });

  test("an expired link, a forged link and a link moved to another organization are refused", async () => {
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }));
    await db.superuser("update invites set expires_at = now() - interval '1 second' where token_hash = $1", [hashToken(link)]);
    assert.equal(await errCode(acceptInvite(db.app, { token: link, name: "Late", email: email("late"), password: PASSWORD })), "invite_invalid");

    const other = await newOrg(db, "Juniper Table Group");
    const fresh = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }));
    const moved = `${other.orgId}${fresh.slice(36)}`;
    assert.equal(await errCode(acceptInvite(db.app, { token: moved, name: "Moved", email: email("moved"), password: PASSWORD })), "invite_invalid");
    assert.equal(await errCode(acceptInvite(db.app, { token: inviteToken(owner.orgId), name: "Forged", email: email("forged"), password: PASSWORD })), "invite_invalid");
    assert.equal(await errCode(acceptInvite(db.app, { token: "garbage", name: "G", email: email("g"), password: PASSWORD })), "invite_invalid");
  });

  test("managers invite only staff; staff invite nobody", async () => {
    const mLink = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "manager" }));
    const manager = await acceptInvite(db.app, { token: mLink, name: "Riley", email: email("m"), password: PASSWORD });
    assert.equal(await errCode(as(db, manager.token, (ctx, c) => createInvite(ctx, c, { role: "manager" }))), "forbidden");
    const sLink = await as(db, manager.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }));
    const staff = await acceptInvite(db.app, { token: sLink, name: "Sam", email: email("s"), password: PASSWORD });
    assert.equal(await errCode(as(db, staff.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }))), "forbidden");
  });

  test("an existing account joins a second organization only with its password, and sessions stay per organization", async () => {
    const address = email("two-orgs");
    const home = await signUp(db.app, { orgName: "Home Group", timeZone: TZ, name: "Jo", email: address, password: PASSWORD });
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "manager" }));
    assert.equal(await errCode(acceptInvite(db.app, { token: link, name: "Jo", email: address, password: "wrong password!!" })), "unauthenticated");
    const joined = await acceptInvite(db.app, { token: link, name: "Jo", email: address, password: PASSWORD });
    assert.equal(joined.userId, home.userId);
    const both = await login(db.app, { email: address, password: PASSWORD });
    assert.deepEqual(both.orgs.map((o) => o.orgId).sort(), [home.orgId, owner.orgId].sort());
    const inOwner = await login(db.app, { email: address, password: PASSWORD, orgId: owner.orgId });
    const locations = await as(db, inOwner.token, async (ctx, c) => {
      await c.query("insert into locations (org_id, name) values ($1, 'Pier') returning id", [ctx.orgId]);
      return (await c.query<{ org_id: string }>("select distinct org_id from locations")).rows.map((r) => r.org_id);
    });
    assert.deepEqual(locations, [owner.orgId]);
    assert.equal(await errCode(login(db.app, { email: address, password: PASSWORD, orgId: "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11" })), "forbidden");
  });
});

describe("schedule, publish and the staff view", () => {
  let db: TestDb;
  let owner: Awaited<ReturnType<typeof newOrg>>;
  let staffToken: string;
  let loc: string;
  let p1: string;
  let p2: string;

  before(async () => {
    db = await createTestDb();
    owner = await newOrg(db);
    loc = (await as(db, owner.token, (ctx, c) => createLocation(ctx, c, { name: "Pier 9" }))).id;
    p1 = (await as(db, owner.token, (ctx, c) => createPerson(ctx, c, { name: "Avery Line" }))).id;
    p2 = (await as(db, owner.token, (ctx, c) => createPerson(ctx, c, { name: "Blake Server" }))).id;
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff", personId: p1 }));
    staffToken = (await acceptInvite(db.app, { token: link, name: "Avery", email: email("avery"), password: PASSWORD })).token;
  });
  after(async () => {
    await db?.close();
  });

  const publish = (extra: { overrideReason?: string; acknowledgedYellow?: boolean } = {}) =>
    as(db, owner.token, (ctx, c) => publishWeek(ctx, c, { locationId: loc, weekStart: WEEK, ...extra }));

  test("shifts: local times become instants, overnight wraps, and the database's refusals come back as app errors", async () => {
    const { id } = await as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, p1, "2026-12-21", "15:00", "23:00")));
    const [row] = await db.superuser<{ starts_at: Date; ends_at: Date }>("select starts_at, ends_at from shifts where id = $1", [id]);
    assert.deepEqual([row?.starts_at.toISOString(), row?.ends_at.toISOString()], ["2026-12-21T20:00:00.000Z", "2026-12-22T04:00:00.000Z"]);
    assert.equal(await errCode(as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, p1, "2026-12-21", "22:00", "06:00")))), "overlap");
    assert.equal(await errCode(as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, p1, "2026-12-26", "06:00", "23:00")))), "invalid_bounds");
    const foreign = await newOrg(db, "Juniper Table Group");
    const theirPerson = (await as(db, foreign.token, (ctx, c) => createPerson(ctx, c, { name: "Not Yours" }))).id;
    assert.equal(await errCode(as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, theirPerson, "2026-12-23", "09:00", "17:00")))), "not_found");
    assert.equal(await errCode(as(db, foreign.token, (ctx, c) => updateShift(ctx, c, id, shift(loc, p1, "2026-12-21", "10:00", "11:00")))), "not_found");
    assert.equal(await errCode(as(db, foreign.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }))), "not_found");
  });

  test("publishing needs a plan: none and read-only are refused, trial and grace are allowed", async () => {
    assert.equal(await errCode(publish({ overrideReason: "covered by agreement" })), "plan_required");
    await setPlan(db, owner.orgId, "canceled");
    assert.equal(await errCode(publish({ overrideReason: "covered by agreement" })), "plan_required");
    await setPlan(db, owner.orgId, "past_due");
    assert.equal(await errCode(publish({ overrideReason: "covered by agreement" })), "no error");
    await setPlan(db, owner.orgId, "trialing");
  });

  test("a red finding needs a written reason, a yellow one an acknowledgement, and staff cannot publish", async () => {
    await as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, p1, "2026-12-22", "07:00", "15:00"))); // 8 h after closing: clopening
    for (const day of ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]) {
      await as(db, owner.token, (ctx, c) => createShift(ctx, c, { ...shift(loc, p2, day, "08:00", "16:30"), station: "server" })); // 42.5 h
    }
    const blocked = await publish().catch((e: AppError) => e);
    assert.ok(blocked instanceof AppError);
    assert.deepEqual([blocked.code, (blocked.details as { reason: string }).reason], ["publish_blocked", "override_required"]);
    assert.equal(((await publish({ overrideReason: "too short" }).catch((e: AppError) => e)) as AppError).message, "override_reason_too_short");
    // Counted as characters a reader sees, the way the table's check counts them: five emoji
    // are ten UTF-16 units but five characters, and zero-width spaces are not text.
    for (const reason of ["\u{1F44D}".repeat(5), "fine\u{1F44D}\u{1F44D}\u{1F44D}", `a${"\u200B".repeat(9)}`, "\u200B".repeat(12)]) {
      const refused = (await publish({ overrideReason: reason, acknowledgedYellow: true }).catch((e: AppError) => e)) as AppError;
      assert.ok(refused instanceof AppError, JSON.stringify(reason));
      assert.equal(refused.code, "publish_blocked", JSON.stringify(reason));
    }
    assert.equal(((await publish({ overrideReason: "Avery asked to swap" }).catch((e: AppError) => e)) as AppError).message, "acknowledgement_required");
    assert.equal(await errCode(as(db, staffToken, (ctx, c) => publishWeek(ctx, c, { locationId: loc, weekStart: WEEK, overrideReason: "Avery asked to swap", acknowledgedYellow: true }))), "forbidden");

    const done = await publish({ overrideReason: "  Avery asked to swap  ", acknowledgedYellow: true });
    assert.deepEqual([done.override, done.red, done.yellow, done.shifts], [true, 1, 1, 7]);
    const [logged] = await db.superuser<{ override_reason: string; acknowledged_yellow: boolean; red_count: number; findings: Array<{ ruleId: string }> }>(
      "select override_reason, acknowledged_yellow, red_count, findings from week_publications where id = $1",
      [done.id],
    );
    assert.deepEqual([logged?.override_reason, logged?.acknowledged_yellow, logged?.red_count], ["Avery asked to swap", true, 1]);
    assert.deepEqual(logged?.findings.map((f) => f.ruleId).sort(), ["clopening", "weekly_hours"]);
  });

  test("the reason check publishWeek recognises is the table's own check", async () => {
    const checks = await db.superuser<{ conname: string; def: string }>(
      "select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'week_publications'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%override_reason%'",
    );
    assert.deepEqual(checks.map((c) => c.conname), [OVERRIDE_REASON_CHECK]);
  });

  test("the publication log is insert-only for the application, and no cascade can empty it", async () => {
    await as(db, owner.token, async (_ctx, c) => {
      const statements = [
        "update week_publications set override_reason = 'rewritten history'",
        "delete from week_publications",
        "delete from locations",
        "delete from organizations",
      ];
      for (const sql of statements) {
        await c.query("savepoint p");
        assert.equal(await errCode(c.query(sql)), "42501", sql);
        await c.query("rollback to savepoint p");
      }
    });
  });

  test("staff see the shifts as published; later edits stay invisible until the next publish", async () => {
    const now = Date.parse("2026-12-20T15:00:00Z");
    const before = await as(db, staffToken, (ctx, c) => myShifts(ctx, c, now));
    assert.deepEqual(before.shifts.map((s) => s.start), ["2026-12-21T20:00:00.000Z", "2026-12-22T12:00:00.000Z"]);
    assert.ok(before.shifts.every((s) => s.personId === p1 && s.locationName === "Pier 9"));

    const second = before.shifts[1]?.id as string;
    await as(db, owner.token, (ctx, c) => updateShift(ctx, c, second, shift(loc, p1, "2026-12-22", "11:00", "19:00")));
    const draft = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
    assert.equal(draft.publication?.changedSince, true);
    const still = await as(db, staffToken, (ctx, c) => myShifts(ctx, c, now));
    assert.equal(still.shifts[1]?.start, "2026-12-22T12:00:00.000Z", "the draft edit is not visible yet");

    await publish({ acknowledgedYellow: true });
    const fresh = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
    assert.equal(fresh.publication?.changedSince, false, "right after publishing nothing has changed");
    const after = await as(db, staffToken, (ctx, c) => myShifts(ctx, c, now));
    assert.equal(after.shifts[1]?.start, "2026-12-22T16:00:00.000Z");
    assert.equal(await errCode(as(db, staffToken, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }))), "forbidden");
  });

  test("coverage rules feed the findings of the week", async () => {
    await as(db, owner.token, (ctx, c) => setCoverage(ctx, c, { locationId: loc, station: "host", daypart: "dinner", minStaff: 1, weekdays: [3] }));
    const view = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
    const gaps = view.findings.filter((f) => f.ruleId === "coverage");
    assert.deepEqual(gaps.map((f) => [f.station, f.daypart, f.date]), [["host", "dinner", "2026-12-23"]]);
    await as(db, owner.token, (ctx, c) => setCoverage(ctx, c, { locationId: loc, station: "host", daypart: "dinner", minStaff: 0, weekdays: [3] }));
    const cleared = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
    assert.equal(cleared.findings.filter((f) => f.ruleId === "coverage").length, 0);
  });

  test("deleting a shift is scoped to the organization", async () => {
    const { id } = await as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, p2, "2026-12-27", "10:00", "14:00")));
    const foreign = await newOrg(db, "Juniper Table Group");
    assert.equal(await errCode(as(db, foreign.token, (ctx, c) => deleteShift(ctx, c, id))), "not_found");
    assert.equal(await errCode(as(db, owner.token, (ctx, c) => deleteShift(ctx, c, id))), "no error");
  });
});

describe("billing from the app side", () => {
  let db: TestDb;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db?.close();
  });

  test("checkout takes the organization from the session and names only the plan", async () => {
    const owner = await newOrg(db);
    const fake = fakeLinks();
    const r = await startCheckout(db.app, owner.token, fake.links, { plan: "pro" }, "https://app.example");
    assert.equal(r.url, "https://checkout.stripe.test/c/1");
    const p = fake.checkouts[0];
    assert.equal(p?.client_reference_id, owner.orgId);
    assert.equal(p?.subscription_data?.metadata?.org_id, owner.orgId);
    assert.deepEqual(p?.line_items, [{ price: "price_for_pro_monthly", quantity: 1 }]);
    assert.equal(p?.customer, undefined, "no customer yet: Stripe creates one");
    assert.equal(p?.success_url, "https://app.example/billing?checkout=success");
  });

  test("returning from Checkout grants nothing until the stored subscription says so", async () => {
    const owner = await newOrg(db);
    const waiting = await billingPageState(db.app, owner.token, "success");
    assert.deepEqual([waiting.mode, waiting.waitingForStripe], ["none", true]);
    assert.equal(await errCode(as(db, owner.token, async (ctx, c) => {
      const loc = await createLocation(ctx, c, { name: "Main" });
      return publishWeek(ctx, c, { locationId: loc.id, weekStart: WEEK });
    })), "plan_required");
    await setPlan(db, owner.orgId, "trialing");
    const live = await billingPageState(db.app, owner.token, "success");
    assert.deepEqual([live.mode, live.waitingForStripe, live.headline], ["full", false, "Plan: Starter (trial)"]);
    assert.equal((await billingPageState(db.app, null, "success")).mode, "signed_out");
  });

  test("a second checkout is refused while a subscription is live, and reuses the customer after it ends", async () => {
    const owner = await newOrg(db);
    await setPlan(db, owner.orgId, "active");
    const fake = fakeLinks();
    assert.equal(await errCode(startCheckout(db.app, owner.token, fake.links, { plan: "starter" }, "https://app.example")), "conflict");
    await setPlan(db, owner.orgId, "canceled");
    await startCheckout(db.app, owner.token, fake.links, { plan: "starter" }, "https://app.example");
    assert.equal(fake.checkouts[0]?.customer, `cus_${owner.orgId.slice(0, 8)}`);
  });

  test("only the owner opens Checkout or the portal; the portal needs a customer", async () => {
    const owner = await newOrg(db);
    const fake = fakeLinks();
    assert.equal(await errCode(openPortal(db.app, owner.token, fake.links, "https://app.example")), "not_found");
    await setPlan(db, owner.orgId, "active");
    const r = await openPortal(db.app, owner.token, fake.links, "https://app.example");
    assert.deepEqual([r.url, fake.portals[0]], ["https://billing.stripe.test/p/1", { customer: `cus_${owner.orgId.slice(0, 8)}`, returnUrl: "https://app.example/billing" }]);
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "manager" }));
    const manager = await acceptInvite(db.app, { token: link, name: "Riley", email: email("mgr"), password: PASSWORD });
    assert.equal(await errCode(openPortal(db.app, manager.token, fake.links, "https://app.example")), "forbidden");
    assert.equal(await errCode(startCheckout(db.app, manager.token, fake.links, { plan: "pro" }, "https://app.example")), "forbidden");
  });
});

describe("route handlers", () => {
  let db: TestDb;
  const saved = { ...process.env };
  const ORIGIN = "http://localhost:3000";
  const call = (handler: (r: Request) => Promise<Response>, path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string | null } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json", host: "localhost:3000" };
    if (init.origin !== null) headers.origin = init.origin ?? ORIGIN;
    if (init.cookie) headers.cookie = `${SESSION_COOKIE}=${init.cookie}`;
    return handler(new Request(`${ORIGIN}${path}`, { method: init.method ?? "POST", headers, ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) }));
  };
  const cookieOf = (r: Response) => /rosterline_session=([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";

  before(async () => {
    db = await createTestDb();
    process.env.DATABASE_URL = db.appUrl;
    delete process.env.APP_ORIGIN;
  });
  after(async () => {
    setBillingLinksForTests(null);
    await closeAppPool();
    process.env = saved;
    await db?.close();
  });

  test("sign-up without an Origin is refused before anything is written", async () => {
    const address = email("csrf");
    const r = await call(signupRoute, "/api/auth/signup", { origin: null, body: { orgName: "X", timeZone: TZ, name: "X", email: address, password: PASSWORD } });
    assert.equal(r.status, 403);
    assert.deepEqual(await db.superuser("select 1 from users where email = $1", [address]), []);
  });

  test("sign-up sets an HttpOnly cookie that /api/me accepts; no cookie is a 401", async () => {
    const r = await call(signupRoute, "/api/auth/signup", { body: { orgName: "Harbor", timeZone: TZ, name: "Morgan", email: email("route"), password: PASSWORD } });
    assert.equal(r.status, 201);
    assert.match(r.headers.get("set-cookie") ?? "", /HttpOnly; SameSite=Lax/);
    const me = await call(meRoute, "/api/me", { method: "GET", cookie: cookieOf(r) });
    const body = await me.json();
    assert.deepEqual([me.status, body.role, body.entitlement.mode], [200, "owner", "none"]);
    assert.equal((await call(meRoute, "/api/me", { method: "GET" })).status, 401);
    const bad = await call(signupRoute, "/api/auth/signup", { body: { orgName: "Harbor", timeZone: "Mars/Olympus", name: "M", email: "not-an-email", password: "short" } });
    assert.deepEqual([bad.status, (await bad.json()).details.map((d: { path: string }) => d.path).sort()], [400, ["email", "password", "timeZone"]]);
  });

  test("a staff cookie gets 403 from the publish route", async () => {
    const owner = await newOrg(db);
    const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role: "staff" }));
    const staff = await acceptInvite(db.app, { token: link, name: "Sam", email: email("staff-route"), password: PASSWORD });
    const r = await call(publishRoute, "/api/schedule/publish", { cookie: staff.token, body: { locationId: "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11", weekStart: WEEK } });
    assert.deepEqual([r.status, (await r.json()).error], [403, "forbidden"]);
  });

  test("the checkout route ignores an organization id in the body", async () => {
    const owner = await newOrg(db);
    const other = await newOrg(db, "Juniper Table Group");
    const fake = fakeLinks();
    setBillingLinksForTests(fake.links);
    const r = await call(checkoutRoute, "/api/billing/checkout", { cookie: owner.token, body: { plan: "starter", orgId: other.orgId } });
    assert.equal(r.status, 200);
    assert.equal(fake.checkouts[0]?.client_reference_id, owner.orgId);
  });

  test("a shift id that is not a uuid is a 404 before the database is asked", async () => {
    const owner = await newOrg(db);
    const r = await shiftPatchRoute(
      new Request(`${ORIGIN}/api/shifts/1;drop`, { method: "PATCH", headers: { host: "localhost:3000", origin: ORIGIN, "content-type": "application/json", cookie: `${SESSION_COOKIE}=${owner.token}` }, body: "{}" }),
      { params: Promise.resolve({ id: "1;drop" }) },
    );
    assert.equal(r.status, 404);
  });
});

describe("hardening", () => {
  let db: TestDb;
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await db?.close();
  });

  test("only time inside the week counts toward weekly hours, but a Sunday close still limits Monday's start", async () => {
    const owner = await newOrg(db);
    const { loc, person } = await as(db, owner.token, async (ctx, c) => ({
      loc: (await createLocation(ctx, c, { name: "Pier 9" })).id,
      person: (await createPerson(ctx, c, { name: "Casey Grill" })).id,
    }));
    // 8 h on the Sunday before and 8 h on the Monday after sit in the window the engine
    // reads; counted, the week would be 56 h (red). Inside the week it is exactly 40 h.
    for (const day of ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28"]) {
      const [start, end] = day === "2026-12-20" ? (["15:00", "23:00"] as const) : (["07:00", "15:00"] as const);
      await as(db, owner.token, (ctx, c) => createShift(ctx, c, shift(loc, person, day, start, end)));
    }
    const view = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
    assert.deepEqual(view.findings.map((f) => [f.ruleId, f.date, f.measured]), [["clopening", "2026-12-21", 480]]);
  });

  test("once a plan has ended the schedule is read-only; before the first payment, drafting is allowed", async () => {
    const owner = await newOrg(db);
    const { loc, person, shiftId } = await as(db, owner.token, async (ctx, c) => {
      const loc = (await createLocation(ctx, c, { name: "Main" })).id;
      const person = (await createPerson(ctx, c, { name: "Drew Prep" })).id;
      const shiftId = (await createShift(ctx, c, shift(loc, person, "2026-12-22", "09:00", "17:00"))).id;
      return { loc, person, shiftId };
    });
    const writes: Array<[string, (ctx: RequestContext, c: pg.PoolClient) => Promise<unknown>]> = [
      ["createLocation", (ctx, c) => createLocation(ctx, c, { name: "Second" })],
      ["createPerson", (ctx, c) => createPerson(ctx, c, { name: "New Hire" })],
      ["setCoverage", (ctx, c) => setCoverage(ctx, c, { locationId: loc, station: "line", daypart: "lunch", minStaff: 1, weekdays: [2] })],
      ["createShift", (ctx, c) => createShift(ctx, c, shift(loc, person, "2026-12-23", "09:00", "17:00"))],
      ["updateShift", (ctx, c) => updateShift(ctx, c, shiftId, shift(loc, person, "2026-12-22", "10:00", "18:00"))],
      ["deleteShift", (ctx, c) => deleteShift(ctx, c, shiftId)],
    ];
    for (const status of ["canceled", "unpaid", "incomplete_expired", "paused"]) {
      await setPlan(db, owner.orgId, status);
      for (const [name, write] of writes) {
        assert.equal(await errCode(as(db, owner.token, write)), "plan_required", `${status}: ${name}`);
      }
      const view = await as(db, owner.token, (ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }));
      assert.equal(view.shifts.length, 1, `${status}: the schedule stays readable`);
    }
    await setPlan(db, owner.orgId, "active");
    assert.equal(await errCode(as(db, owner.token, (ctx, c) => deleteShift(ctx, c, shiftId))), "no error");
  });

  test("every service function checks the role of the caller", async () => {
    const owner = await newOrg(db);
    await setPlan(db, owner.orgId, "trialing");
    const tokens: Record<Role, string> = { owner: owner.token, manager: "", staff: "" };
    for (const role of ["manager", "staff"] as const) {
      const link = await as(db, owner.token, (ctx, c) => createInvite(ctx, c, { role }));
      tokens[role] = (await acceptInvite(db.app, { token: link, name: role, email: email(role), password: PASSWORD })).token;
    }
    const { loc, person } = await as(db, owner.token, async (ctx, c) => ({
      loc: (await createLocation(ctx, c, { name: "Main" })).id,
      person: (await createPerson(ctx, c, { name: "Emery Bar" })).id,
    }));
    const missing = "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11";
    const fake = fakeLinks();
    const inTx = (fn: (ctx: RequestContext, c: pg.PoolClient) => Promise<unknown>) => (token: string) => as(db, token, fn);
    const ops: Array<[string, Role[], (token: string) => Promise<unknown>]> = [
      ["createLocation", ["owner"], inTx((ctx, c) => createLocation(ctx, c, { name: "Annex" }))],
      ["createPerson", ["owner", "manager"], inTx((ctx, c) => createPerson(ctx, c, { name: "Extra" }))],
      ["listPeople", ["owner", "manager"], inTx((ctx, c) => listPeople(ctx, c))],
      ["setCoverage", ["owner", "manager"], inTx((ctx, c) => setCoverage(ctx, c, { locationId: loc, station: "line", daypart: "lunch", minStaff: 1, weekdays: [2] }))],
      ["createShift", ["owner", "manager"], inTx((ctx, c) => createShift(ctx, c, shift(loc, person, "2026-12-22", "09:00", "17:00")))],
      ["updateShift", ["owner", "manager"], inTx((ctx, c) => updateShift(ctx, c, missing, shift(loc, person, "2026-12-22", "09:00", "17:00")))],
      ["deleteShift", ["owner", "manager"], inTx((ctx, c) => deleteShift(ctx, c, missing))],
      ["weekView", ["owner", "manager"], inTx((ctx, c) => weekView(ctx, c, { locationId: loc, weekStart: WEEK }))],
      ["publishWeek", ["owner", "manager"], inTx((ctx, c) => publishWeek(ctx, c, { locationId: loc, weekStart: WEEK }))],
      ["createInvite(staff)", ["owner", "manager"], inTx((ctx, c) => createInvite(ctx, c, { role: "staff" }))],
      ["createInvite(manager)", ["owner"], inTx((ctx, c) => createInvite(ctx, c, { role: "manager" }))],
      ["myShifts", ["owner", "manager", "staff"], inTx((ctx, c) => myShifts(ctx, c, Date.parse("2026-12-20T15:00:00Z")))],
      ["startCheckout", ["owner"], (token) => startCheckout(db.app, token, fake.links, { plan: "pro" }, "https://app.example")],
      ["openPortal", ["owner"], (token) => openPortal(db.app, token, fake.links, "https://app.example")],
    ];
    const seen: string[] = [];
    for (const [name, allowed, op] of ops) {
      for (const role of ["owner", "manager", "staff"] as const) {
        const result = await errCode(op(tokens[role]));
        if (allowed.includes(role)) assert.notEqual(result, "forbidden", `${name} as ${role}`);
        else assert.equal(result, "forbidden", `${name} as ${role}`);
        if (result === "forbidden") seen.push(`${name}:${role}`);
      }
    }
    assert.equal(seen.length, 17, "refusals counted: 14 functions x 3 roles minus the 25 allowed calls");
  });

  test("a link that cannot be used is refused before any password is checked", async () => {
    const owner = await newOrg(db);
    const address = email("existing");
    await signUp(db.app, { orgName: "Elsewhere", timeZone: TZ, name: "Jo", email: address, password: PASSWORD });
    for (const password of [PASSWORD, "wrong password!!"]) {
      const made = acceptInvite(db.app, { token: inviteToken(owner.orgId), name: "Jo", email: address, password });
      assert.equal(await errCode(made), "invite_invalid", "the answer does not depend on the account or the password");
    }
  });

  test("organization A cannot insert, move, update or delete rows of B in the identity and publishing tables", async () => {
    const a = await newOrg(db);
    const b = await newOrg(db, "Juniper Table Group");
    for (const org of [a, b]) {
      await setPlan(db, org.orgId, "trialing");
      await as(db, org.token, async (ctx, c) => {
        const loc = await createLocation(ctx, c, { name: "Main" });
        await publishWeek(ctx, c, { locationId: loc.id, weekStart: WEEK });
        await setCoverage(ctx, c, { locationId: loc.id, station: "line", daypart: "lunch", minStaff: 1, weekdays: [2] });
        await createInvite(ctx, c, { role: "staff" });
      });
    }
    const tables = ["memberships", "invites", "org_policies", "coverage_rules", "week_publications"] as const;
    const snapshot = async () => {
      const out: Record<string, string[]> = {};
      for (const t of tables) {
        out[t] = (await db.superuser<{ row: string }>(`select to_jsonb(x)::text as row from ${t} x where org_id = $1 order by 1`, [b.orgId])).map((r) => r.row);
      }
      return out;
    };
    const before = await snapshot();
    const results = await as(db, a.token, async (_ctx, c) => {
      const out: Record<string, string[]> = {};
      for (const t of tables) {
        assert.equal(before[t]?.length, 1, `${t}: B has one row to attack`);
        const attempts: Array<[string, unknown[]]> = [
          [`insert into ${t} select * from jsonb_populate_record(null::${t}, $1::jsonb)`, [before[t]?.[0]]],
          [`update ${t} set org_id = org_id where org_id = $1`, [b.orgId]],
          [`update ${t} set org_id = $1 where org_id = $2`, [b.orgId, a.orgId]],
          [`delete from ${t} where org_id = $1`, [b.orgId]],
        ];
        const row: string[] = [];
        for (const [sql, params] of attempts) {
          await c.query("savepoint x");
          try {
            row.push(`rows:${(await c.query(sql, params)).rowCount}`);
            await c.query("release savepoint x");
          } catch (e) {
            row.push((e as { code?: string }).code ?? String(e));
            await c.query("rollback to savepoint x");
          }
        }
        out[t] = row;
      }
      return out;
    });
    assert.deepEqual(results, {
      memberships: ["42501", "rows:0", "42501", "rows:0"],
      invites: ["42501", "rows:0", "42501", "42501"],
      org_policies: ["42501", "rows:0", "42501", "42501"],
      coverage_rules: ["42501", "rows:0", "42501", "rows:0"],
      week_publications: ["42501", "42501", "42501", "42501"],
    });
    assert.deepEqual(await snapshot(), before, "B's rows are untouched");
  });
});

describe("the Stripe webhook route on its real wiring", () => {
  let db: TestDb;
  const saved = { ...process.env };
  before(async () => {
    db = await createTestDb();
  });
  after(async () => {
    await closeWebhookPool();
    process.env = saved;
    await db?.close();
  });

  test("a signed event goes through the route, the webhook's own pool and the Postgres store; a resend changes nothing", async () => {
    const owner = await newOrg(db);
    const secret = newSecret();
    Object.assign(process.env, { STRIPE_SECRET_KEY: "rk_test_wiring_only", STRIPE_WEBHOOK_SECRET: secret, DATABASE_URL: db.appUrl });
    // Everything below is the production wiring except the one Stripe read, which a fake answers.
    const fake = new FakeStripeGateway().put(subscriptionObject({ id: "sub_wiring", customer: "cus_wiring", status: "trialing" }));
    webhookDepsFromEnv().gateway = fake;
    const payload = eventPayload("checkout.session.completed", checkoutSessionObject({ customer: "cus_wiring", subscription: "sub_wiring", orgId: owner.orgId }), { id: "evt_wiring" });
    const post = () =>
      webhookRoute(new Request("http://localhost:3000/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sign(payload, secret, Math.floor(Date.now() / 1000)) }, body: payload }));

    const first = await post();
    assert.deepEqual([first.status, await first.json()], [200, { outcome: "applied" }]);
    const resend = await post();
    assert.deepEqual([resend.status, await resend.json()], [200, { outcome: "duplicate" }]);
    assert.deepEqual(await db.superuser("select event_id, org_id, outcome from stripe_events"), [{ event_id: "evt_wiring", org_id: owner.orgId, outcome: "applied" }]);
    assert.deepEqual(await db.superuser("select stripe_customer_id, status, plan from subscriptions"), [{ stripe_customer_id: "cus_wiring", status: "trialing", plan: "starter" }]);
    assert.equal((await billingPageState(db.app, owner.token, "success")).mode, "full");
  });
});

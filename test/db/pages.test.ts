import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { billingPageState } from "../../src/server/app/billing-page.ts";
import { withSession } from "../../src/server/app/context.ts";
import { login } from "../../src/server/app/identity.ts";
import { homeTarget, myShiftsPageState, navState, schedulePageState, sessionSummary, teamPageState, type SchedulePage } from "../../src/server/app/pages.ts";
import { publishWeek, updateShift } from "../../src/server/app/schedule.ts";
import { DEMO_ACCOUNTS, seedDemo, type DemoSummary } from "../../src/server/seed/demo.ts";
import { createTestDb, type TestDb } from "../support/db.ts";

process.env.ROSTERLINE_SCRYPT_LOG_N = "10";

const WEEK = "2026-12-21";
const PASSWORD = "demo password for tests";
// Wednesday 2026-12-23 at 10:00 in New York.
const NOW = Date.parse("2026-12-23T15:00:00Z");

describe("page state", () => {
  let db: TestDb;
  let demo: DemoSummary;
  const tokens = { owner: "", manager: "", staff: "" };
  const id = (name: string) => demo.locations.find((l) => l.name === name)?.id as string;
  const plan = async (status: string) => {
    await db.superuser("insert into billing_customers (stripe_customer_id, org_id) values ('cus_pages', $1) on conflict do nothing", [demo.orgId]);
    await db.superuser(
      `insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, plan, cancel_at_period_end, state_fetched_at)
       values ($1, 'sub_pages', 'cus_pages', $2, 'starter', false, now()) on conflict (org_id) do update set status = excluded.status`,
      [demo.orgId, status],
    );
  };

  before(async () => {
    db = await createTestDb();
    demo = await seedDemo(db.app, { weekStart: WEEK, password: PASSWORD });
    for (const role of ["owner", "manager", "staff"] as const) {
      tokens[role] = (await login(db.app, { email: DEMO_ACCOUNTS[role].email, password: PASSWORD })).token;
    }
  });
  after(async () => {
    await db?.close();
  });

  test("the home page and the header follow the session", async () => {
    assert.equal(await homeTarget(db.app, null), "/login");
    assert.equal(await homeTarget(db.app, "not-a-session"), "/login");
    assert.equal(await homeTarget(db.app, tokens.owner), "/schedule");
    assert.equal(await homeTarget(db.app, tokens.manager), "/schedule");
    assert.equal(await homeTarget(db.app, tokens.staff), "/my-shifts");
    assert.deepEqual(await sessionSummary(db.app, tokens.staff), { name: "Avery Chen", orgName: "Harbor Street Kitchens", role: "staff" });
    assert.deepEqual(await navState(db.app, tokens.staff), { name: "Avery Chen", orgName: "Harbor Street Kitchens", role: "staff", linked: true, plan: null, locations: [] });
    const nav = await navState(db.app, tokens.manager);
    assert.deepEqual([nav?.role, nav?.plan, nav?.linked, nav?.locations.map((l) => l.name)], ["manager", null, false, ["Juniper Ave", "Old Mill", "Pier 9"]]);
    assert.equal(await navState(db.app, "not-a-session"), null);
  });

  test("the week grid shows the restaurant's local times and marks the shifts of a red finding", async () => {
    const page = (await schedulePageState(db.app, tokens.manager, { location: id("Pier 9"), week: "2026-12-23" }, NOW)) as SchedulePage;
    assert.equal(page.kind, "ok");
    assert.equal(page.weekStart, WEEK, "a Wednesday moves to its Monday");
    assert.deepEqual(page.days.map((d) => d.label), ["Mon Dec 21", "Tue Dec 22", "Wed Dec 23", "Thu Dec 24", "Fri Dec 25", "Sat Dec 26", "Sun Dec 27"]);
    assert.deepEqual([page.prevWeek, page.nextWeek], ["2026-12-14", "2026-12-28"]);
    assert.equal(page.rows.length, 10);
    const avery = page.rows.find((r) => r.personName === "Avery Chen");
    assert.equal(avery?.hours, "40 h");
    assert.deepEqual(avery?.cells.map((c) => c.map((s) => `${s.start}-${s.end}${s.flagged ? "!" : ""}`)), [["15:00-23:00!"], ["07:00-15:00!"], ["07:00-15:00"], ["07:00-15:00"], ["07:00-15:00"], [], []]);
    const dish = page.rows.find((r) => r.personName === "Dakota Reyes");
    assert.deepEqual([dish?.cells[1]?.[0]?.end, dish?.cells[1]?.[0]?.endsNextDay, dish?.hours], ["23:30", false, "37.5 h"]);
    assert.deepEqual([page.red, page.yellow], [1, 0]);
    assert.equal(page.findings[0]?.message, "Avery Chen: Rest of 8 h before the shift starting 2026-12-22 07:00; the minimum is 10 h.");
    const mill = (await schedulePageState(db.app, tokens.manager, { location: id("Old Mill"), week: WEEK }, NOW)) as SchedulePage;
    assert.deepEqual(mill.findings.map((f) => f.message.split(":")[0]), ["dinner on 2026-12-21", "Lane Murphy"], "coverage is about the day, hours about a person");
    // The screen's wording comes from the finding's numbers, in New York time.
    assert.deepEqual(
      page.findings.map((f) => [f.title, f.person, f.day, f.detail]),
      [["Short rest", "Avery Chen", "Tue Dec 22", "8 h of rest before the 07:00 shift on Tue Dec 22. The minimum is 10 h."]],
    );
    assert.deepEqual(
      mill.findings.map((f) => [f.title, f.person, f.day, f.detail, f.gaps]),
      [
        ["Coverage gap", null, "Mon Dec 21", "Host needs 1 at dinner on Mon Dec 21; 0 on the floor from 17:00 to 22:00.", [{ start: "17:00", end: "22:00", onFloor: 0 }]],
        ["Weekly hours", "Lane Murphy", "This week", "52 h 30 min scheduled this week, above the 50 h red line.", []],
      ],
    );
    assert.deepEqual(mill.findings.map((f) => [f.station, f.needed]), [["host", 1], [null, null]]);
    assert.deepEqual(page.limits, { minRestMinutes: 600, weeklyYellowMinutes: 2400, weeklyRedMinutes: 3000 });
    assert.deepEqual(page.dayparts, { lunch: { start: "11:00", end: "15:00" }, dinner: { start: "17:00", end: "22:00" } });
    assert.deepEqual(
      page.coverage.map((c) => [c.daypart, c.station, c.minStaff, c.weekdays]).sort(),
      [["dinner", "host", 1, null], ["dinner", "line", 2, null], ["dinner", "server", 2, null]],
      "only this location's minimums, and the demo sets dinner ones only",
    );
    assert.deepEqual(page.access, { mode: "none", plan: null, banner: null, canWrite: true, canPublish: false, canExportCsv: false, canExportPdf: false, canAsk: false, assistantConfigured: false });
    assert.equal(page.publication, null);
  });

  test("an unknown location or a bad week falls back instead of failing", async () => {
    const page = (await schedulePageState(db.app, tokens.owner, { location: "nope", week: "2026-13-45" }, NOW)) as SchedulePage;
    assert.deepEqual([page.location?.name, page.weekStart], ["Juniper Ave", WEEK]);
    const rolled = (await schedulePageState(db.app, tokens.owner, { week: "2026-02-31" }, NOW)) as SchedulePage;
    assert.equal(rolled.weekStart, WEEK, "a date that does not exist falls back to this week, not to March");
    const other = (await schedulePageState(db.app, tokens.owner, { location: "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11" }, Date.parse("2027-01-04T15:00:00Z"))) as SchedulePage;
    assert.deepEqual([other.location?.name, other.weekStart, other.rows.length], ["Juniper Ave", "2027-01-04", 0]);
    assert.deepEqual(await schedulePageState(db.app, tokens.staff, {}, NOW), { kind: "forbidden", role: "staff" });
    assert.deepEqual(await schedulePageState(db.app, null, {}, NOW), { kind: "signed_out" });
  });

  test("staff see their week only once it is published, and a later edit only after the next publish", async () => {
    const before = await myShiftsPageState(db.app, tokens.staff, NOW);
    assert.deepEqual(before, { kind: "ok", name: "Avery Chen", linked: true, timeZone: "America/New_York", weeks: [] });
    assert.equal((await myShiftsPageState(db.app, tokens.owner, NOW) as { linked: boolean }).linked, false);

    await plan("trialing");
    const publish = () => withSession(db.app, tokens.manager, (ctx, c) => publishWeek(ctx, c, { locationId: id("Pier 9"), weekStart: WEEK, overrideReason: "Avery asked for the Tuesday open" }));
    await publish();
    const mine = await myShiftsPageState(db.app, tokens.staff, NOW);
    assert.ok(mine.kind === "ok");
    assert.deepEqual(mine.weeks.map((w) => [w.location, w.weekStart, w.shifts.length]), [["Pier 9", WEEK, 5]]);
    assert.deepEqual(mine.weeks[0]?.shifts.slice(0, 2).map((s) => [s.day, s.start, s.end, s.station]), [["Mon Dec 21", "15:00", "23:00", "line"], ["Tue Dec 22", "07:00", "15:00", "line"]]);

    const grid = (await schedulePageState(db.app, tokens.manager, { location: id("Pier 9"), week: WEEK }, NOW)) as SchedulePage;
    assert.deepEqual([grid.publication?.changedSince, grid.publication?.override, grid.access.canPublish], [false, true, true]);
    const tuesday = grid.rows.find((r) => r.personName === "Avery Chen")?.cells[1]?.[0];
    await withSession(db.app, tokens.manager, (ctx, c) =>
      updateShift(ctx, c, tuesday?.id as string, { locationId: id("Pier 9"), personId: tuesday?.personId as string, station: "line", date: "2026-12-22", start: "10:00", end: "18:00" }),
    );
    const edited = (await schedulePageState(db.app, tokens.manager, { location: id("Pier 9"), week: WEEK }, NOW)) as SchedulePage;
    assert.deepEqual([edited.publication?.changedSince, edited.red], [true, 0], "the edit fixed the clopening but is not published");
    const still = await myShiftsPageState(db.app, tokens.staff, NOW);
    assert.ok(still.kind === "ok");
    assert.equal(still.weeks[0]?.shifts[1]?.start, "07:00");
  });

  test("the team page lists locations with their coverage and the people with their accounts", async () => {
    const team = await teamPageState(db.app, tokens.manager);
    assert.ok(team.kind === "ok");
    assert.deepEqual(team.locations.map((l) => [l.name, l.coverage.map((c) => `${c.daypart}:${c.station}>=${c.minStaff}`).sort()]), [
      ["Juniper Ave", ["dinner:host>=1", "dinner:line>=2", "dinner:server>=2"]],
      ["Old Mill", ["dinner:host>=1", "dinner:line>=2", "dinner:server>=2"]],
      ["Pier 9", ["dinner:host>=1", "dinner:line>=2", "dinner:server>=2"]],
    ]);
    assert.deepEqual([team.people.length, team.people.filter((p) => p.hasAccount).map((p) => p.name)], [28, ["Avery Chen"]]);
    assert.deepEqual(await teamPageState(db.app, tokens.staff), { kind: "forbidden", role: "staff" });
  });

  test("billing buttons follow the role and the stored subscription", async () => {
    const actions = async (token: string) => {
      const s = await billingPageState(db.app, token, null);
      return [s.mode, s.canCheckout, s.canOpenPortal];
    };
    await plan("trialing");
    assert.deepEqual(await actions(tokens.owner), ["full", false, true]);
    assert.deepEqual(await actions(tokens.manager), ["full", false, false]);
    await plan("canceled");
    assert.deepEqual(await actions(tokens.owner), ["read_only", true, true]);
    assert.deepEqual(await actions(tokens.manager), ["read_only", false, false], "only the owner pays or opens the portal");
    const page = (await schedulePageState(db.app, tokens.owner, { location: id("Pier 9"), week: WEEK }, NOW)) as SchedulePage;
    assert.deepEqual([page.access.canWrite, page.access.canPublish], [false, false]);
    const team = await teamPageState(db.app, tokens.owner);
    assert.ok(team.kind === "ok" && team.canWrite === false);
  });
});

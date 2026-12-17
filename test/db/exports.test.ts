import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { withSession } from "../../src/server/app/context.ts";
import { AppError } from "../../src/server/app/errors.ts";
import { exportWeek } from "../../src/server/app/exports.ts";
import { login } from "../../src/server/app/identity.ts";
import { schedulePageState, type SchedulePage } from "../../src/server/app/pages.ts";
import { closeAppPool } from "../../src/server/app/runtime.ts";
import { createShift, myShifts, publishWeek, weekView } from "../../src/server/app/schedule.ts";
import { weekSheet } from "../../src/server/app/week-sheet.ts";
import { SESSION_COOKIE } from "../../src/server/auth/http.ts";
import { GET as csvRoute } from "../../src/app/api/export/csv/route.ts";
import { GET as pdfRoute } from "../../src/app/api/export/pdf/route.ts";
import { DEMO_ACCOUNTS, seedDemo, type DemoSummary } from "../../src/server/seed/demo.ts";
import { createTestDb, type TestDb } from "../support/db.ts";

process.env.ROSTERLINE_SCRYPT_LOG_N = "10";

const WEEK = "2026-12-21";
const NEXT_WEEK = "2026-12-28";
const PASSWORD = "demo password for tests";
// Wednesday 2026-12-23 at 10:00 in New York.
const NOW = Date.parse("2026-12-23T15:00:00Z");
const UNKNOWN = "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11";

function pdfText(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  const parts: string[] = [];
  for (let at = buf.indexOf(">>\nstream\n", 0, "latin1"); at >= 0; at = buf.indexOf(">>\nstream\n", at + 1, "latin1")) {
    const len = Number(/\/Length (\d+)/.exec(buf.subarray(Math.max(0, at - 80), at).toString("latin1"))?.[1]);
    const start = at + ">>\nstream\n".length;
    parts.push(inflateSync(buf.subarray(start, start + len)).toString("latin1"));
  }
  return parts.join("\n");
}

async function seeded() {
  const db = await createTestDb();
  const demo = await seedDemo(db.app, { weekStart: WEEK, password: PASSWORD });
  const tokens = { owner: "", manager: "", staff: "" };
  for (const role of ["owner", "manager", "staff"] as const) {
    tokens[role] = (await login(db.app, { email: DEMO_ACCOUNTS[role].email, password: PASSWORD })).token;
  }
  const plan = async (status: string, plan: "starter" | "pro") => {
    await db.superuser("insert into billing_customers (stripe_customer_id, org_id) values ('cus_exports', $1) on conflict do nothing", [demo.orgId]);
    await db.superuser(
      `insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, plan, cancel_at_period_end, state_fetched_at)
       values ($1, 'sub_exports', 'cus_exports', $2, $3, false, now())
       on conflict (org_id) do update set status = excluded.status, plan = excluded.plan`,
      [demo.orgId, status, plan],
    );
  };
  const location = (name: string) => demo.locations.find((l) => l.name === name) as DemoSummary["locations"][number];
  return { db, demo, tokens, plan, location };
}

describe("week exports", () => {
  let s: Awaited<ReturnType<typeof seeded>>;
  const saved = { ...process.env };
  const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof AppError ? `${e.status} ${e.code}` : `error ${String(e)}`));
  const run = (token: string, format: "csv" | "pdf", locationId = s.location("Pier 9").id) =>
    outcome(withSession(s.db.app, token, (ctx, client) => exportWeek(ctx, client, { locationId, weekStart: WEEK }, format, NOW)));
  const get = (handler: (r: Request) => Promise<Response>, path: string, cookie?: string) =>
    handler(new Request(`http://localhost:3000${path}`, { headers: { host: "localhost:3000", ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}) } }));

  before(async () => {
    s = await seeded();
    process.env.DATABASE_URL = s.db.appUrl;
    delete process.env.APP_ORIGIN;
  });
  after(async () => {
    await closeAppPool();
    process.env = saved;
    await s?.db.close();
  });

  test("Starter exports CSV, Pro adds PDF, and nothing is exported without a running plan", async () => {
    const both = async () => [await run(s.tokens.manager, "csv"), await run(s.tokens.manager, "pdf")];
    assert.deepEqual(await both(), ["402 plan_required", "402 plan_required"], "no subscription yet");
    assert.equal(await run(s.tokens.staff, "csv"), "403 forbidden", "the role is checked before the plan, so staff learn nothing about it");
    await s.plan("trialing", "starter");
    assert.deepEqual(await both(), ["ok", "402 plan_required"], "Starter trial");
    await s.plan("past_due", "starter");
    assert.deepEqual(await both(), ["ok", "402 plan_required"], "Starter retrying a payment");
    await s.plan("active", "pro");
    assert.deepEqual(await both(), ["ok", "ok"], "Pro");
    assert.equal(await run(s.tokens.owner, "pdf"), "ok");
    assert.equal(await run(s.tokens.staff, "csv"), "403 forbidden", "staff see their own shifts, not the week's export");
    assert.equal(await run(s.tokens.manager, "csv", UNKNOWN), "404 not_found");
    await s.plan("incomplete", "pro");
    assert.deepEqual(await both(), ["402 plan_required", "402 plan_required"], "first payment never completed");
    await s.plan("canceled", "pro");
    assert.deepEqual(await both(), ["402 plan_required", "402 plan_required"], "ended plan is read-only");
  });

  test("the CSV and the PDF show the same shifts, hours and flags as the schedule page", async () => {
    await s.plan("active", "pro");
    const pier = s.location("Pier 9");
    const page = (await schedulePageState(s.db.app, s.tokens.manager, { location: pier.id, week: WEEK }, NOW)) as SchedulePage;
    const csv = await withSession(s.db.app, s.tokens.manager, (ctx, client) => exportWeek(ctx, client, { locationId: pier.id, weekStart: WEEK }, "csv", NOW));
    assert.deepEqual([csv.filename, csv.contentType], ["rosterline-pier-9-2026-12-21.csv", "text/csv; charset=utf-8"]);
    const lines = (csv.body as string).replace(/^\uFEFF/, "").trimEnd().split("\r\n").slice(1).map((l) => l.split(","));
    const grid = page.rows.flatMap((r) => r.cells.flat());
    assert.equal(lines.length, grid.length);
    assert.equal(lines.length, pier.shifts, "every seeded shift, once");
    const hours = new Map<string, number>();
    for (const l of lines) hours.set(l[3] as string, (hours.get(l[3] as string) ?? 0) + Number(l[8]));
    for (const row of page.rows) assert.equal(`${hours.get(row.personName)} h`, row.hours, row.personName);
    assert.equal(lines.filter((l) => l[9] === "yes").length, grid.filter((g) => g.flagged).length);
    assert.ok(lines.filter((l) => l[9] === "yes").length > 0);

    const pdf = await withSession(s.db.app, s.tokens.manager, (ctx, client) => exportWeek(ctx, client, { locationId: pier.id, weekStart: WEEK }, "pdf", NOW));
    assert.deepEqual([pdf.filename, pdf.contentType], ["rosterline-pier-9-2026-12-21.pdf", "application/pdf"]);
    const bytes = pdf.body as Uint8Array;
    assert.equal(Buffer.from(bytes.subarray(0, 8)).toString("latin1"), "%PDF-1.4");
    const text = pdfText(bytes);
    for (const row of page.rows) assert.ok(text.includes(`(${row.personName}) Tj`), row.personName);
    assert.ok(text.includes(`(Findings: ${page.red} red, ${page.yellow} yellow) Tj`));
    assert.ok(text.includes("Generated 2026-12-23 10:00"), "the clock is the organization's");
    assert.ok(text.includes(`(${page.findings[0]?.severity.toUpperCase()}) Tj`));
  });

  test("the routes answer GET with a download, and errors as JSON", async () => {
    await s.plan("active", "starter");
    const pier = s.location("Pier 9").id;
    const query = `?locationId=${pier}&weekStart=${WEEK}`;
    // A plain link sends no Origin header; downloads are reads, so none is needed.
    const csv = await get(csvRoute, `/api/export/csv${query}`, s.tokens.manager);
    assert.equal(csv.status, 200);
    assert.equal(csv.headers.get("content-disposition"), 'attachment; filename="rosterline-pier-9-2026-12-21.csv"');
    assert.equal(csv.headers.get("cache-control"), "no-store");
    // Response.text() would drop the byte order mark while decoding; the bytes keep it.
    const body = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...body.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(body.subarray(3).toString("utf8").startsWith("location,date,day,person,"));
    const pdf = await get(pdfRoute, `/api/export/pdf${query}`, s.tokens.manager);
    assert.deepEqual([pdf.status, (await pdf.json()).details?.needs], [402, "pro"]);
    assert.equal((await get(csvRoute, `/api/export/csv${query}`)).status, 401);
    assert.equal((await get(csvRoute, `/api/export/csv${query}`, s.tokens.staff)).status, 403);
    assert.equal((await get(csvRoute, `/api/export/csv?locationId=${pier}&weekStart=2026-12-23`, s.tokens.manager)).status, 400, "a week starts on a Monday");
    assert.equal((await get(csvRoute, `/api/export/csv?weekStart=${WEEK}`, s.tokens.manager)).status, 400);
  });
});

describe("a shift past midnight on Sunday", () => {
  let s: Awaited<ReturnType<typeof seeded>>;
  before(async () => {
    s = await seeded();
  });
  after(async () => {
    await s?.db.close();
  });

  test("belongs only to the week it starts in: grid, published snapshot and the staff list", async () => {
    await s.plan("active", "pro");
    const pier = s.location("Pier 9").id;
    const avery = await withSession(s.db.app, s.tokens.staff, async (ctx) => ctx.personId as string);
    const late = await withSession(s.db.app, s.tokens.manager, (ctx, client) =>
      createShift(ctx, client, { locationId: pier, personId: avery, station: "line", date: "2026-12-27", start: "22:00", end: "02:00" }),
    );
    const view = (weekStart: string) => withSession(s.db.app, s.tokens.manager, (ctx, client) => weekView(ctx, client, { locationId: pier, weekStart }));
    assert.equal((await view(WEEK)).shifts.filter((x) => x.id === late.id).length, 1);
    assert.equal((await view(NEXT_WEEK)).shifts.filter((x) => x.id === late.id).length, 0, "Monday 00:00-02:00 does not pull it into next week");
    // The row total and the weekly-hours finding count the same hours: 40 h plus all 4 h of Sunday night.
    const now = await view(WEEK);
    const row = weekSheet(now, now.timeZone).rows.find((r) => r.personId === avery);
    const weekly = now.findings.find((f) => f.ruleId === "weekly_hours" && f.personId === avery);
    assert.deepEqual([row?.hours, row?.minutes, weekly?.measured], ["44 h", 2640, 2640]);
    const next = await view(NEXT_WEEK);
    assert.equal(weekSheet(next, next.timeZone).rows.some((r) => r.personId === avery), false);
    assert.equal(next.findings.some((f) => f.personId === avery), false, "next week carries none of those hours");

    for (const weekStart of [WEEK, NEXT_WEEK]) {
      await withSession(s.db.app, s.tokens.manager, (ctx, client) =>
        publishWeek(ctx, client, { locationId: pier, weekStart, overrideReason: "Covered by the closing chef this week", acknowledgedYellow: true }),
      );
    }
    const snaps = await s.db.superuser<{ week_start: string; has: boolean }>(
      `select week_start::text, exists (select 1 from jsonb_array_elements(shifts_snapshot) e where e->>'id' = $2) as has
         from week_publications where location_id = $1 order by week_start`,
      [pier, late.id],
    );
    assert.deepEqual(snaps.map((r) => [r.week_start, r.has]), [[WEEK, true], [NEXT_WEEK, false]]);

    // A snapshot published under the old overlap rule held the shift in both weeks.
    await s.db.superuser(
      `update week_publications n set shifts_snapshot = n.shifts_snapshot || (
         select jsonb_agg(e) from week_publications w cross join jsonb_array_elements(w.shifts_snapshot) e
          where w.location_id = n.location_id and w.week_start = $3 and e->>'id' = $2)
        where n.location_id = $1 and n.week_start = $4`,
      [pier, late.id, WEEK, NEXT_WEEK],
    );
    const mine = await withSession(s.db.app, s.tokens.staff, (ctx, client) => myShifts(ctx, client, NOW));
    assert.deepEqual(mine.shifts.filter((x) => x.id === late.id).map((x) => x.weekStart), [WEEK]);
    // Monday 01:00 in New York the Sunday-night shift is still running, so staff still see it;
    // at 03:00 it has ended and last week drops off.
    const at = async (iso: string) => (await withSession(s.db.app, s.tokens.staff, (ctx, client) => myShifts(ctx, client, Date.parse(iso)))).shifts.map((x) => x.id);
    assert.deepEqual(await at("2026-12-28T06:00:00Z"), [late.id]);
    assert.deepEqual(await at("2026-12-28T08:00:00Z"), []);
  });
});

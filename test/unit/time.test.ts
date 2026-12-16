import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  isoWeekday,
  localDateOf,
  offsetMinutes,
  weekStartOf,
  zonedTimeToInstant,
} from "../../src/server/rules/time.ts";

const NY = "America/New_York";
const iso = (t: number) => new Date(t).toISOString();

test("offset follows daylight saving time in New York", () => {
  assert.equal(offsetMinutes(Date.parse("2026-01-15T12:00:00Z"), NY), -300);
  assert.equal(offsetMinutes(Date.parse("2026-07-15T12:00:00Z"), NY), -240);
});

test("local wall time converts to the right instant on ordinary days", () => {
  assert.equal(iso(zonedTimeToInstant("2026-12-21", "17:00", NY)), "2026-12-21T22:00:00.000Z");
  assert.equal(iso(zonedTimeToInstant("2026-07-01", "09:30", NY)), "2026-07-01T13:30:00.000Z");
});

test("a time skipped by spring forward moves forward by the gap", () => {
  // 2026-03-08 02:00 EST jumps to 03:00 EDT.
  assert.equal(iso(zonedTimeToInstant("2026-03-08", "02:30", NY)), "2026-03-08T07:30:00.000Z");
  assert.equal(iso(zonedTimeToInstant("2026-03-08", "03:00", NY)), "2026-03-08T07:00:00.000Z");
});

test("a time repeated by fall back resolves to its first occurrence", () => {
  // 2026-11-01 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
  assert.equal(iso(zonedTimeToInstant("2026-11-01", "01:30", NY)), "2026-11-01T05:30:00.000Z");
});

test("local date of an instant uses the zone, not UTC", () => {
  assert.equal(localDateOf(Date.parse("2026-12-22T03:30:00Z"), NY), "2026-12-21");
});

test("calendar arithmetic and ISO weeks", () => {
  assert.equal(addDays("2026-12-28", 5), "2027-01-02");
  assert.equal(isoWeekday("2026-12-21"), 1);
  assert.equal(isoWeekday("2026-12-27"), 7);
  assert.equal(weekStartOf("2026-12-27"), "2026-12-21");
  assert.equal(weekStartOf("2027-01-01"), "2026-12-28");
});

test("malformed input is rejected", () => {
  assert.throws(() => zonedTimeToInstant("2026-1-5", "09:00", NY), RangeError);
  assert.throws(() => zonedTimeToInstant("2026-01-05", "24:00", NY), RangeError);
});

test("only dates that exist on the calendar are accepted", async () => {
  const { isCalendarDate } = await import("../../src/server/rules/time.ts");
  for (const ok of ["2026-12-21", "2028-02-29", "2026-01-31"]) assert.equal(isCalendarDate(ok), true, ok);
  for (const bad of ["2026-02-31", "2026-02-29", "2026-13-01", "2026-00-10", "2026-12-32", "2026-1-05", "26-12-21", "2026-12-21T00:00"]) {
    assert.equal(isCalendarDate(bad), false, bad);
  }
});

test("shift and week inputs refuse dates that roll over to another month", async () => {
  const { ShiftInput, WeekQuery } = await import("../../src/server/app/schedule.ts");
  const base = { locationId: "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e11", personId: "6f1d7a52-3c1e-4f0b-9a55-0c3f5b6a7e12", station: "line", start: "09:00", end: "17:00" };
  assert.equal(ShiftInput.safeParse({ ...base, date: "2026-12-22" }).success, true);
  assert.equal(ShiftInput.safeParse({ ...base, date: "2026-02-31" }).success, false);
  assert.equal(WeekQuery.safeParse({ locationId: base.locationId, weekStart: "2026-12-21" }).success, true);
  assert.equal(WeekQuery.safeParse({ locationId: base.locationId, weekStart: "2026-02-30" }).success, false, "would roll to Monday March 2");
});

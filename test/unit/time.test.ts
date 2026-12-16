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

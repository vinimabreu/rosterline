import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateWeek } from "../../src/server/rules/engine.ts";
import { decidePublish, visibleLength } from "../../src/server/rules/publish.ts";
import type { Finding } from "../../src/server/rules/types.ts";
import { LOC, at, policy, shift } from "../support/schedule.ts";

const WEEK = "2026-12-21"; // Monday

const ids = (findings: Finding[]) => findings.map((f) => `${f.ruleId}:${f.severity}:${f.measured}`);

test("a clean week has no findings", () => {
  const shifts = [shift("ana", "2026-12-21", "09:00", "17:00"), shift("ana", "2026-12-22", "09:00", "17:00")];
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts }), []);
});

test("exactly 10 hours of rest between closing and opening passes", () => {
  const shifts = [shift("ana", "2026-12-22", "14:00", "23:00"), shift("ana", "2026-12-23", "09:00", "15:00")];
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts }), []);
});

test("one minute short of 10 hours of rest is a red clopening", () => {
  const close = shift("ana", "2026-12-22", "14:00", "23:00");
  const open = shift("ana", "2026-12-23", "08:59", "15:00");
  const [f, ...rest] = evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: [close, open] });
  assert.equal(rest.length, 0);
  assert.equal(f?.ruleId, "clopening");
  assert.equal(f?.severity, "red");
  assert.equal(f?.measured, 599);
  assert.equal(f?.limit, 600);
  assert.deepEqual(f?.shiftIds, [close.id, open.id]);
  assert.equal(f?.date, "2026-12-23");
  assert.match(f?.message ?? "", /9 h 59 min/);
});

test("a split shift on the same day is not a clopening", () => {
  const shifts = [shift("ana", "2026-12-22", "10:00", "14:00"), shift("ana", "2026-12-22", "17:00", "22:00")];
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts }), []);
});

test("rest is measured in real hours across the spring-forward night", () => {
  // Saturday 23:00 to Sunday 09:30 reads as 10 h 30 min on the wall clock, but the
  // clocks jump forward at 02:00, so only 9 h 30 min pass.
  const shifts = [shift("ana", "2026-03-07", "15:00", "23:00"), shift("ana", "2026-03-08", "09:30", "15:00")];
  const findings = evaluateWeek({ weekStart: "2026-03-02", policy: policy(), shifts });
  assert.deepEqual(ids(findings), ["clopening:red:570"]);
});

test("weekly hours: exactly 40 h is clean, one minute more is yellow", () => {
  const forty = ["21", "22", "23", "24", "25"].map((d) => shift("ana", `2026-12-${d}`, "09:00", "17:00"));
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: forty }), []);
  const over = [...forty.slice(0, 4), shift("ana", "2026-12-25", "09:00", "17:01")];
  assert.deepEqual(ids(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: over })), ["weekly_hours:yellow:2401"]);
});

test("weekly hours: exactly 50 h is yellow, one minute more is red", () => {
  const fifty = ["21", "22", "23", "24", "25"].map((d) => shift("ana", `2026-12-${d}`, "08:00", "18:00"));
  const at50 = evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: fifty });
  assert.deepEqual(ids(at50), ["weekly_hours:yellow:3000"]);
  assert.equal(at50[0]?.limit, 2400);
  const over = [...fifty.slice(0, 4), shift("ana", "2026-12-25", "08:00", "18:01")];
  const at50plus = evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: over });
  assert.deepEqual(ids(at50plus), ["weekly_hours:red:3001"]);
  assert.equal(at50plus[0]?.limit, 3000);
});

test("a shift crossing midnight into Monday counts in full in the week it starts", () => {
  const days = ["21", "22", "23", "24"].map((d) => shift("ana", `2026-12-${d}`, "09:00", "18:30")); // 38 h
  const overnight = shift("ana", "2026-12-27", "20:00", "04:00"); // Sunday 20:00 to Monday 04:00, 8 h
  const shifts = [...days, overnight];
  assert.deepEqual(ids(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts })), ["weekly_hours:yellow:2760"]);
  // Next week gets none of those 8 h: 39 h from Tuesday stays clean (split, it would read 43 h).
  const next = ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"].map((d) => shift("ana", d, "09:00", "18:45"));
  assert.deepEqual(evaluateWeek({ weekStart: "2026-12-28", policy: policy(), shifts: [...shifts, ...next] }), []);
});

test("a clopening across the week boundary is reported once, in the week of the opening shift", () => {
  const shifts = [shift("ana", "2026-12-27", "16:00", "23:30"), shift("ana", "2026-12-28", "07:00", "12:00")];
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts }), []);
  assert.deepEqual(ids(evaluateWeek({ weekStart: "2026-12-28", policy: policy(), shifts })), ["clopening:red:450"]);
});

test("overlapping shifts for one person are invalid and cannot be overridden", () => {
  const a = shift("ana", "2026-12-22", "09:00", "17:00");
  const b = shift("ana", "2026-12-22", "16:00", "20:00", "server");
  const findings = evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: [a, b] });
  assert.deepEqual(ids(findings), ["no_overlap:invalid:60"]);
  assert.deepEqual(decidePublish(findings, { role: "owner", overrideReason: "We are short this week", acknowledgedYellow: true }), {
    allowed: false,
    reason: "invalid_schedule",
  });
});

test("a long shift overlapping two later ones reports both overlaps", () => {
  const long = shift("ana", "2026-12-22", "08:00", "20:00");
  const s1 = shift("ana", "2026-12-22", "10:00", "11:00");
  const s2 = shift("ana", "2026-12-22", "12:00", "13:00");
  const findings = evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: [s2, long, s1] });
  assert.deepEqual(findings.map((f) => f.shiftIds), [[long.id, s1.id], [long.id, s2.id]]);
});

test("a shift that ends before it starts is invalid", () => {
  const bad = { ...shift("ana", "2026-12-22", "09:00", "17:00") };
  bad.end = bad.start;
  assert.deepEqual(ids(evaluateWeek({ weekStart: WEEK, policy: policy(), shifts: [bad] })), ["shift_bounds:invalid:0"]);
});

const dinnerServers = policy({ coverage: [{ locationId: LOC, station: "server", daypart: "dinner", minStaff: 2 }] });

test("coverage needs the headcount for the whole daypart, not just an overlap", () => {
  const week = ["21", "22", "23", "24", "25", "26", "27"].flatMap((d) => [
    shift(`p${d}a`, `2026-12-${d}`, "16:00", "23:00", "server"),
    shift(`p${d}b`, `2026-12-${d}`, "16:30", "22:30", "server"),
  ]);
  assert.deepEqual(evaluateWeek({ weekStart: WEEK, policy: dinnerServers, shifts: week }), []);

  // Tuesday: the second server arrives at 18:30 and the first leaves at 21:00.
  const tuesday = week.filter((s) => !s.personId.startsWith("p22"));
  tuesday.push(shift("tara", "2026-12-22", "16:00", "21:00", "server"), shift("omar", "2026-12-22", "18:30", "23:00", "server"));
  const [f, ...rest] = evaluateWeek({ weekStart: WEEK, policy: dinnerServers, shifts: tuesday });
  assert.equal(rest.length, 0);
  assert.equal(f?.ruleId, "coverage");
  assert.equal(f?.date, "2026-12-22");
  assert.equal(f?.measured, 1);
  assert.equal(f?.limit, 2);
  assert.deepEqual(f?.gaps, [
    { start: at("2026-12-22", "17:00"), end: at("2026-12-22", "18:30"), onFloor: 1 },
    { start: at("2026-12-22", "21:00"), end: at("2026-12-22", "22:00"), onFloor: 1 },
  ]);
  assert.match(f?.message ?? "", /17:00-18:30 \(1 on the floor\), 21:00-22:00 \(1 on the floor\)/);
});

test("coverage counts people, not shifts, and only the right station and location", () => {
  const rules = policy({
    coverage: [{ locationId: LOC, station: "server", daypart: "dinner", minStaff: 2, weekdays: [2] }],
  });
  const shifts = [
    shift("tara", "2026-12-22", "17:00", "19:30", "server"),
    shift("tara", "2026-12-22", "19:30", "22:00", "server"),
    shift("omar", "2026-12-22", "17:00", "22:00", "host"),
    shift("lee", "2026-12-22", "17:00", "22:00", "server", "loc-uptown"),
  ];
  const findings = evaluateWeek({ weekStart: WEEK, policy: rules, shifts });
  assert.deepEqual(ids(findings), ["coverage:red:1"]);
  assert.deepEqual(findings[0]?.gaps, [{ start: at("2026-12-22", "17:00"), end: at("2026-12-22", "22:00"), onFloor: 1 }]);
});

test("coverage rules limited to weekdays only apply on those days", () => {
  const weekendOnly = policy({
    coverage: [{ locationId: LOC, station: "host", daypart: "lunch", minStaff: 1, weekdays: [6, 7] }],
  });
  const shifts = [shift("ana", "2026-12-26", "10:30", "15:30", "host")];
  assert.deepEqual(ids(evaluateWeek({ weekStart: WEEK, policy: weekendOnly, shifts })), ["coverage:red:0"]);
  assert.equal(evaluateWeek({ weekStart: WEEK, policy: weekendOnly, shifts })[0]?.date, "2026-12-27");
});

test("a dinner window that ends after midnight belongs to the day it starts", () => {
  const late = policy({
    dayparts: { lunch: { start: "11:00", end: "15:00" }, dinner: { start: "18:00", end: "00:30" } },
    coverage: [{ locationId: LOC, station: "dish", daypart: "dinner", minStaff: 1, weekdays: [5] }],
  });
  const shifts = [shift("ana", "2026-12-25", "18:00", "00:00", "dish")];
  const findings = evaluateWeek({ weekStart: WEEK, policy: late, shifts });
  assert.deepEqual(findings[0]?.gaps, [{ start: at("2026-12-26", "00:00"), end: at("2026-12-26", "00:30"), onFloor: 0 }]);
});

test("findings are sorted the same way whatever the input order", () => {
  const shifts = [
    shift("ana", "2026-12-22", "14:00", "23:00"),
    shift("ana", "2026-12-23", "07:00", "15:00"),
    shift("bea", "2026-12-22", "09:00", "17:00"),
    shift("bea", "2026-12-22", "16:00", "18:00"),
    ...["21", "22", "23", "24", "25", "26"].map((d) => shift("cy", `2026-12-${d}`, "08:00", "17:00")),
  ];
  const forward = evaluateWeek({ weekStart: WEEK, policy: dinnerServers, shifts });
  const backward = evaluateWeek({ weekStart: WEEK, policy: dinnerServers, shifts: [...shifts].reverse() });
  assert.deepEqual(backward, forward);
  assert.deepEqual(
    forward.map((f) => `${f.severity}:${f.ruleId}:${f.date}`).slice(0, 4),
    ["invalid:no_overlap:2026-12-22", "red:coverage:2026-12-21", "red:weekly_hours:2026-12-21", "red:coverage:2026-12-22"],
  );
});

test("the week must start on a Monday", () => {
  assert.throws(() => evaluateWeek({ weekStart: "2026-12-22", policy: policy(), shifts: [] }), RangeError);
});

test("publish gate: staff cannot publish, red needs a manager's reason, yellow needs acknowledgement", () => {
  const red = evaluateWeek({
    weekStart: WEEK,
    policy: policy(),
    shifts: [shift("ana", "2026-12-22", "14:00", "23:00"), shift("ana", "2026-12-23", "07:00", "15:00")],
  });
  assert.deepEqual(decidePublish([], { role: "staff" }), { allowed: false, reason: "not_permitted" });
  assert.deepEqual(decidePublish(red, { role: "manager" }), { allowed: false, reason: "override_required" });
  assert.deepEqual(decidePublish(red, { role: "manager", overrideReason: "  short   " }), {
    allowed: false,
    reason: "override_reason_too_short",
  });
  assert.deepEqual(decidePublish(red, { role: "manager", overrideReason: "Ana asked to swap" }), { allowed: true, override: true });
  // Characters, not UTF-16 units, and zero-width characters do not count.
  assert.equal(visibleLength("\u{1F44D}".repeat(5)), 5);
  assert.equal(visibleLength(` \u200Babc\u200B `), 3);
  assert.deepEqual(decidePublish(red, { role: "manager", overrideReason: "\u{1F44D}".repeat(5) }), { allowed: false, reason: "override_reason_too_short" });
  assert.deepEqual(decidePublish(red, { role: "manager", overrideReason: "\u200B".repeat(12) }), { allowed: false, reason: "override_required" });
  assert.deepEqual(decidePublish(red, { role: "manager", overrideReason: "\u{1F44D}".repeat(10) }), { allowed: true, override: true });

  const yellow = evaluateWeek({
    weekStart: WEEK,
    policy: policy(),
    shifts: ["21", "22", "23", "24", "25"].map((d) => shift("ana", `2026-12-${d}`, "08:00", "17:00")),
  });
  assert.deepEqual(decidePublish(yellow, { role: "owner" }), { allowed: false, reason: "acknowledgement_required" });
  assert.deepEqual(decidePublish(yellow, { role: "owner", acknowledgedYellow: true }), { allowed: true, override: false });
});

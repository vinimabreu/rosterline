import assert from "node:assert/strict";
import { test } from "node:test";
import { demoNow, demoWeekStart } from "../../src/server/app/runtime.ts";
import { localDateOf } from "../../src/server/rules/time.ts";

test("a demo week setting names the Monday of its week, and anything else means no demo week", () => {
  assert.equal(demoWeekStart({ ROSTERLINE_DEMO_WEEK: "2026-12-21" }), "2026-12-21");
  assert.equal(demoWeekStart({ ROSTERLINE_DEMO_WEEK: "2026-12-27" }), "2026-12-21");
  assert.equal(demoWeekStart({}), null);
  assert.equal(demoWeekStart({ ROSTERLINE_DEMO_WEEK: "" }), null);
  assert.equal(demoWeekStart({ ROSTERLINE_DEMO_WEEK: "2026-02-30" }), null);
  assert.equal(demoWeekStart({ ROSTERLINE_DEMO_WEEK: "next week" }), null);
  assert.equal(demoNow({}), undefined);
  assert.equal(demoNow({ ROSTERLINE_DEMO_WEEK: "2026-13-01" }), undefined);
});

test("the demo instant is the demo Monday from UTC-11 to UTC+11", () => {
  const now = demoNow({ ROSTERLINE_DEMO_WEEK: "2026-12-23" });
  assert.notEqual(now, undefined);
  for (const tz of ["Pacific/Pago_Pago", "Pacific/Honolulu", "America/Los_Angeles", "America/New_York", "UTC", "Europe/Berlin", "Asia/Tokyo", "Pacific/Noumea"]) {
    assert.equal(localDateOf(now as number, tz), "2026-12-21", tz);
  }
});

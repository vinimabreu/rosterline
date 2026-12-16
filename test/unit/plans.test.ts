import { test } from "node:test";
import assert from "node:assert/strict";
import { PLAN_BY_LOOKUP_KEY, PLAN_CATALOG } from "../../src/server/billing/plans.ts";
import { assertTestKey } from "../../src/server/billing/seed.ts";

test("the catalog has one monthly USD price per plan, with unique lookup keys", () => {
  assert.deepEqual(
    PLAN_CATALOG.map((p) => [p.lookupKey, p.plan, p.unitAmount, p.currency, p.interval]),
    [
      ["starter_monthly", "starter", 2900, "usd", "month"],
      ["pro_monthly", "pro", 7900, "usd", "month"],
    ],
  );
  assert.deepEqual(PLAN_BY_LOOKUP_KEY, { starter_monthly: "starter", pro_monthly: "pro" });
});

test("seeding refuses anything that is not a test-mode key", () => {
  for (const bad of ["sk_live_abc123", "rk_live_abc123", "pk_test_abc123", "", "sk_test_"]) {
    assert.throws(() => assertTestKey(bad), /not a test-mode key/, bad);
  }
  assert.doesNotThrow(() => assertTestKey("rk_test_abc123"));
  assert.doesNotThrow(() => assertTestKey("sk_test_abc123"));
});

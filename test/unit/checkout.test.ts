import { test } from "node:test";
import assert from "node:assert/strict";
import { checkoutSessionParams } from "../../src/server/billing/checkout.ts";

const ORG = "7a11fd4b-ea82-4ff9-8315-3a29357e4194";

test("a Checkout Session carries the organization, the price and the 14-day trial", () => {
  const p = checkoutSessionParams({ orgId: ORG, priceId: "price_1", successUrl: "https://app.test/ok", cancelUrl: "https://app.test/no" });
  assert.equal(p.mode, "subscription");
  assert.equal(p.client_reference_id, ORG);
  assert.deepEqual(p.line_items, [{ price: "price_1", quantity: 1 }]);
  assert.deepEqual(p.subscription_data, { trial_period_days: 14, metadata: { org_id: ORG } });
  assert.equal("customer" in p, false);
  assert.equal(checkoutSessionParams({ orgId: ORG, priceId: "price_1", customerId: "cus_1", successUrl: "a", cancelUrl: "b" }).customer, "cus_1");
});

test("an organization id that is not a uuid never reaches Stripe", () => {
  assert.throws(() => checkoutSessionParams({ orgId: "acme", priceId: "price_1", successUrl: "a", cancelUrl: "b" }), TypeError);
});

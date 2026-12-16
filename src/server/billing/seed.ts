import type Stripe from "stripe";
import type { PlanPrice } from "./plans.ts";

export type SeedOutcome =
  | { lookupKey: string; result: "created"; priceId: string; productId: string }
  | { lookupKey: string; result: "exists"; priceId: string; productId: string }
  | { lookupKey: string; result: "mismatch"; priceId: string; found: string };

/** Only test-mode keys may seed. A live key is refused before any request. */
export function assertTestKey(key: string): void {
  if (!/^(sk|rk)_test_[A-Za-z0-9]+$/.test(key)) {
    throw new Error("refusing to seed: STRIPE_SECRET_KEY is not a test-mode key");
  }
}

function describe(price: Stripe.Price): string {
  return `${price.unit_amount} ${price.currency} every ${price.recurring?.interval ?? "one-time"}`;
}

/**
 * Creates each catalog price (with its product in the same call) unless a price with
 * that lookup key already exists. Never edits or moves an existing price: a mismatch
 * is reported for a person to decide.
 */
export async function seedPlans(stripe: Stripe, catalog: readonly PlanPrice[]): Promise<SeedOutcome[]> {
  const existing = await stripe.prices.list({ lookup_keys: catalog.map((p) => p.lookupKey), limit: 100 });
  const byKey = new Map(existing.data.map((p) => [p.lookup_key, p]));
  const outcomes: SeedOutcome[] = [];
  for (const plan of catalog) {
    const found = byKey.get(plan.lookupKey);
    if (found) {
      const productId = typeof found.product === "string" ? found.product : found.product.id;
      const matches =
        found.unit_amount === plan.unitAmount && found.currency === plan.currency && found.recurring?.interval === plan.interval && found.active;
      outcomes.push(
        matches
          ? { lookupKey: plan.lookupKey, result: "exists", priceId: found.id, productId }
          : { lookupKey: plan.lookupKey, result: "mismatch", priceId: found.id, found: describe(found) },
      );
      continue;
    }
    const price = await stripe.prices.create(
      {
        currency: plan.currency,
        unit_amount: plan.unitAmount,
        recurring: { interval: plan.interval },
        lookup_key: plan.lookupKey,
        product_data: { name: plan.productName, metadata: { app: "rosterline", plan: plan.plan } },
        metadata: { app: "rosterline", plan: plan.plan },
      },
      { idempotencyKey: `rosterline-seed-${plan.lookupKey}-${plan.unitAmount}-${plan.currency}-v1` },
    );
    const productId = typeof price.product === "string" ? price.product : price.product.id;
    outcomes.push({ lookupKey: plan.lookupKey, result: "created", priceId: price.id, productId });
  }
  return outcomes;
}

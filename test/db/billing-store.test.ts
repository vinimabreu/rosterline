import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { entitlementFor } from "../../src/server/billing/entitlement.ts";
import type { ApplyInput } from "../../src/server/billing/store.ts";
import { handleStripeWebhook } from "../../src/server/billing/webhook.ts";
import { PgBillingStore } from "../../src/server/db/billing-store.ts";
import { billingStoreContract } from "../support/billing-store-contract.ts";
import { createTestDb, seedTwoOrgs, type TestDb } from "../support/db.ts";
import { NOW, NOW_SECONDS, FakeStripeGateway, checkoutSessionObject, eventPayload, newSecret, sign, subscriptionObject } from "../support/stripe.ts";

billingStoreContract("postgres store", async () => {
  const db = await createTestDb();
  const s = await seedTwoOrgs(db.app);
  const store = new PgBillingStore(db.app);
  return { store, orgA: s.orgA, orgB: s.orgB, read: (org) => store.readSubscription(org), close: () => db.close() };
});

describe("postgres store under concurrent delivery", () => {
  let db: TestDb;
  let orgA: string;
  before(async () => {
    db = await createTestDb({ appPoolSize: 6 });
    orgA = (await seedTwoOrgs(db.app)).orgA;
  });
  after(async () => {
    await db?.close();
  });

  test("the same event on two connections at once is applied exactly once", async () => {
    const store = new PgBillingStore(db.app);
    const subscription = {
      id: "sub_c",
      customerId: "cus_c",
      status: "active",
      lookupKey: "pro_monthly",
      plan: "pro" as const,
      currentPeriodEnd: NOW + 30 * 86_400_000,
      cancelAtPeriodEnd: false,
      trialEnd: null,
    };
    const input: ApplyInput = {
      eventId: "evt_concurrent",
      eventType: "checkout.session.completed",
      customerId: "cus_c",
      orgHint: orgA,
      trialWillEnd: false,
      load: async () => ({ subscription, fetchedAt: NOW }),
    };
    const results = await Promise.all([1, 2, 3, 4].map(() => store.apply(input).catch((e: Error) => `error: ${e.message}`)));
    assert.deepEqual([...results].sort(), ["applied", "duplicate", "duplicate", "duplicate"]);
    assert.equal((await store.readSubscription(orgA))?.plan, "pro");
  });

  test("a signed Checkout event goes all the way to an entitlement", async () => {
    const store = new PgBillingStore(db.app);
    const { orgB } = await seedTwoOrgs(db.app);
    const gateway = new FakeStripeGateway().put(
      subscriptionObject({ id: "sub_full", customer: "cus_full", status: "trialing", trialEnd: NOW_SECONDS + 14 * 86_400 }),
    );
    const secret = newSecret();
    const payload = eventPayload("checkout.session.completed", checkoutSessionObject({ customer: "cus_full", subscription: "sub_full", orgId: orgB }), { id: "evt_full" });
    const deps = { gateway, store, secret, livemode: false, now: () => NOW };
    const r = await handleStripeWebhook(payload, sign(payload, secret), deps);
    assert.deepEqual([r.status, r.outcome], [200, "applied"]);
    const again = await handleStripeWebhook(payload, sign(payload, secret), deps);
    assert.equal(again.outcome, "duplicate");
    const row = await store.readSubscription(orgB);
    assert.deepEqual(entitlementFor(row?.status ?? "", row?.plan ?? null), { mode: "full", plan: "starter", banner: "trial" });
  });
});

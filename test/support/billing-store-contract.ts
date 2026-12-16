import { test } from "node:test";
import assert from "node:assert/strict";
import type { SubscriptionState } from "../../src/server/billing/gateway.ts";
import type { ApplyInput, BillingStore, StoredSubscription } from "../../src/server/billing/store.ts";
import { handleStripeWebhook, type WebhookDeps } from "../../src/server/billing/webhook.ts";
import { FakeStripeGateway, NOW, checkoutSessionObject, eventPayload, newSecret, sign, subscriptionObject } from "./stripe.ts";

export interface StoreHarness {
  store: BillingStore;
  orgA: string;
  orgB: string;
  read(orgId: string): Promise<StoredSubscription | null>;
  close?(): Promise<void>;
}

function state(o: Partial<SubscriptionState> & { id: string; customerId: string }): SubscriptionState {
  return {
    status: "active",
    lookupKey: "starter_monthly",
    plan: "starter",
    currentPeriodEnd: Date.parse("2027-01-04T00:00:00Z"),
    cancelAtPeriodEnd: false,
    trialEnd: null,
    ...o,
  };
}

let seq = 0;
type Input = ApplyInput & { subscription: SubscriptionState; fetchedAt: number };

/** An apply input whose Stripe read returns the given snapshot. */
function input(o: Partial<Omit<ApplyInput, "load">> & { customerId: string; subscription: SubscriptionState; fetchedAt?: number }): Input {
  seq += 1;
  const fetchedAt = o.fetchedAt ?? Date.parse("2026-12-21T15:00:00Z") + seq * 1000;
  const { subscription } = o;
  return {
    eventId: `evt_contract_${seq}_${Math.random().toString(36).slice(2, 8)}`,
    eventType: "customer.subscription.updated",
    orgHint: null,
    trialWillEnd: false,
    ...o,
    fetchedAt,
    load: async () => ({ subscription, fetchedAt }),
  };
}

/** The same behaviour is required of every BillingStore. */
export function billingStoreContract(name: string, make: () => Promise<StoreHarness>): void {
  const withHarness = (fn: (h: StoreHarness) => Promise<void>) => async () => {
    const h = await make();
    try {
      await fn(h);
    } finally {
      await h.close?.();
    }
  };

  test(`${name}: the Checkout hint links the customer and stores the snapshot`, withHarness(async (h) => {
    const sub = state({ id: "sub_a1", customerId: "cus_a" });
    assert.equal(await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: sub })), "applied");
    const row = await h.read(h.orgA);
    assert.equal(row?.id, "sub_a1");
    assert.equal(row?.status, "active");
    assert.equal(row?.plan, "starter");
    assert.equal(await h.read(h.orgB), null);
  }));

  test(`${name}: the same event id is applied once`, withHarness(async (h) => {
    const first = input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_a1", customerId: "cus_a" }) });
    assert.equal(await h.store.apply(first), "applied");
    const again = input({ ...first, subscription: state({ id: "sub_a1", customerId: "cus_a", status: "canceled" }), fetchedAt: first.fetchedAt + 5000 });
    again.eventId = first.eventId;
    assert.equal(await h.store.apply(again), "duplicate");
    assert.equal((await h.read(h.orgA))?.status, "active");
  }));

  test(`${name}: an unknown customer without a hint is unmatched`, withHarness(async (h) => {
    const r = await h.store.apply(input({ customerId: "cus_x", subscription: state({ id: "sub_x", customerId: "cus_x" }) }));
    assert.equal(r, "unmatched");
    assert.equal(await h.read(h.orgA), null);
  }));

  test(`${name}: a hint naming an organization that does not exist is unmatched`, withHarness(async (h) => {
    const ghost = "00000000-0000-4000-8000-000000000000";
    const r = await h.store.apply(input({ customerId: "cus_g", orgHint: ghost, subscription: state({ id: "sub_g", customerId: "cus_g" }) }));
    assert.equal(r, "unmatched");
  }));

  test(`${name}: a customer of organization A cannot be claimed by organization B`, withHarness(async (h) => {
    await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_a1", customerId: "cus_a" }) }));
    const r = await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgB, subscription: state({ id: "sub_a1", customerId: "cus_a" }) }));
    assert.equal(r, "conflict");
    assert.equal(await h.read(h.orgB), null);
    assert.equal((await h.read(h.orgA))?.id, "sub_a1");
  }));

  test(`${name}: an organization keeps one Stripe customer`, withHarness(async (h) => {
    await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_a1", customerId: "cus_a" }) }));
    const r = await h.store.apply(input({ customerId: "cus_a2", orgHint: h.orgA, subscription: state({ id: "sub_a2", customerId: "cus_a2" }) }));
    assert.equal(r, "conflict");
    assert.equal((await h.read(h.orgA))?.id, "sub_a1");
  }));

  test(`${name}: an older snapshot never replaces a newer one`, withHarness(async (h) => {
    const newer = input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_a1", customerId: "cus_a", status: "canceled" }) });
    const older = input({ customerId: "cus_a", subscription: state({ id: "sub_a1", customerId: "cus_a", status: "active" }), fetchedAt: newer.fetchedAt - 60_000 });
    assert.equal(await h.store.apply(newer), "applied");
    assert.equal(await h.store.apply(older), "stale");
    assert.equal((await h.read(h.orgA))?.status, "canceled");
  }));

  test(`${name}: a second live subscription is refused until the first one ends`, withHarness(async (h) => {
    await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_a1", customerId: "cus_a" }) }));
    const second = state({ id: "sub_a2", customerId: "cus_a", lookupKey: "pro_monthly", plan: "pro" });
    assert.equal(await h.store.apply(input({ customerId: "cus_a", subscription: second })), "conflict");
    await h.store.apply(input({ customerId: "cus_a", subscription: state({ id: "sub_a1", customerId: "cus_a", status: "canceled" }) }));
    assert.equal(await h.store.apply(input({ customerId: "cus_a", subscription: second })), "applied");
    assert.equal((await h.read(h.orgA))?.plan, "pro");
  }));

  test(`${name}: a subscription read from another customer is a conflict and stores nothing`, withHarness(async (h) => {
    const r = await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: state({ id: "sub_z", customerId: "cus_z" }) }));
    assert.equal(r, "conflict");
    assert.equal(await h.read(h.orgA), null);
  }));

  test(`${name}: overlapping deliveries for one customer apply in the order Stripe changed`, withHarness(async (h) => {
    const secret = newSecret();
    const gateway = new FakeStripeGateway();
    let clock = NOW;
    const deps: WebhookDeps = { gateway, store: h.store, secret, livemode: false, now: () => (clock += 1) };
    const deliver = (type: string, object: object, id: string) => {
      const payload = eventPayload(type, object, { id });
      return handleStripeWebhook(payload, sign(payload, secret), deps);
    };
    gateway.put(subscriptionObject({ id: "sub_o", customer: "cus_o", status: "trialing" }));
    const link = checkoutSessionObject({ customer: "cus_o", subscription: "sub_o", orgId: h.orgA });
    assert.equal((await deliver("checkout.session.completed", link, "evt_o1")).outcome, "applied");

    // Delivery A reads while the subscription is still active, and its read is slow.
    gateway.put(subscriptionObject({ id: "sub_o", customer: "cus_o", status: "active" }));
    gateway.delayMs = 40;
    const a = deliver("customer.subscription.updated", subscriptionObject({ id: "sub_o", customer: "cus_o", status: "active" }), "evt_o2");
    while (gateway.calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    // Then the customer cancels and delivery B arrives while A is still reading.
    gateway.delayMs = 0;
    gateway.put(subscriptionObject({ id: "sub_o", customer: "cus_o", status: "canceled" }));
    const b = deliver("customer.subscription.deleted", subscriptionObject({ id: "sub_o", customer: "cus_o", status: "canceled" }), "evt_o3");

    const outcomes = await Promise.all([a, b]);
    assert.deepEqual(outcomes.map((r) => r.outcome), ["applied", "applied"]);
    assert.equal((await h.read(h.orgA))?.status, "canceled");
  }));

  test(`${name}: trial_will_end is remembered across later updates`, withHarness(async (h) => {
    const sub = state({ id: "sub_a1", customerId: "cus_a", status: "trialing", trialEnd: Date.parse("2026-12-24T15:00:00Z") });
    await h.store.apply(input({ customerId: "cus_a", orgHint: h.orgA, subscription: sub }));
    const notice = input({ customerId: "cus_a", subscription: sub, trialWillEnd: true, eventType: "customer.subscription.trial_will_end" });
    await h.store.apply(notice);
    await h.store.apply(input({ customerId: "cus_a", subscription: { ...sub, status: "active" } }));
    const row = await h.read(h.orgA);
    assert.equal(row?.status, "active");
    assert.equal(row?.trialWillEndNotifiedAt, notice.fetchedAt);
  }));
}

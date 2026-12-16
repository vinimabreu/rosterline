import { test } from "node:test";
import assert from "node:assert/strict";
import { entitlementFor } from "../../src/server/billing/entitlement.ts";
import { planForLookupKey } from "../../src/server/billing/plans.ts";
import { MemoryBillingStore } from "../../src/server/billing/store.ts";
import { handleStripeWebhook, HANDLED_EVENTS, type WebhookDeps } from "../../src/server/billing/webhook.ts";
import { billingStoreContract } from "../support/billing-store-contract.ts";
import {
  NOW,
  NOW_SECONDS,
  FakeStripeGateway,
  checkoutSessionObject,
  eventPayload,
  invoiceObject,
  newSecret,
  sign,
  subscriptionObject,
} from "../support/stripe.ts";

const ORG_A = "6f1d2c3b-0a4e-4b5f-8c6d-7e8f9a0b1c2d";
const ORG_B = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

billingStoreContract("memory store", async () => {
  const store = new MemoryBillingStore([ORG_A, ORG_B]);
  return { store, orgA: ORG_A, orgB: ORG_B, read: async (org) => store.subscriptions.get(org) ?? null };
});

function setup() {
  const secret = newSecret();
  const gateway = new FakeStripeGateway();
  const store = new MemoryBillingStore([ORG_A, ORG_B]);
  const deps: WebhookDeps = { gateway, store, secret, livemode: false, now: () => NOW };
  let n = 0;
  const deliver = (type: string, object: object, o: { id?: string; created?: number; livemode?: boolean; signWith?: string; timestamp?: number } = {}) => {
    n += 1;
    const payload = eventPayload(type, object, { id: o.id ?? `evt_${n}`, ...(o.created === undefined ? {} : { created: o.created }), ...(o.livemode === undefined ? {} : { livemode: o.livemode }) });
    return { payload, run: () => handleStripeWebhook(payload, sign(payload, o.signWith ?? secret, o.timestamp), deps) };
  };
  return { secret, gateway, store, deps, deliver };
}

const trialing = () => subscriptionObject({ id: "sub_1", customer: "cus_1", status: "trialing", trialEnd: NOW_SECONDS + 14 * 86_400 });
const checkout = (orgId: string | null = ORG_A) => checkoutSessionObject({ customer: "cus_1", subscription: "sub_1", orgId });

test("the seven handled events are the ones in the scope", () => {
  assert.equal(HANDLED_EVENTS.length, 7);
});

test("a missing signature header is refused before anything else", async () => {
  const { deps, gateway } = setup();
  assert.deepEqual(await handleStripeWebhook("{}", null, deps), { status: 400, outcome: "missing_signature" });
  assert.equal(gateway.calls.length, 0);
});

test("a body changed after signing is refused and nothing is stored", async () => {
  const { secret, deps, gateway, store } = setup();
  gateway.put(trialing());
  const payload = eventPayload("checkout.session.completed", checkout(), { id: "evt_tamper" });
  const header = sign(payload, secret);
  const tampered = payload.replace(ORG_A, ORG_B);
  assert.equal((await handleStripeWebhook(tampered, header, deps)).outcome, "bad_signature");
  assert.equal(gateway.calls.length, 0);
  assert.equal(store.events.size, 0);
});

test("a signature made with another secret is refused", async () => {
  const { deliver, gateway } = setup();
  gateway.put(trialing());
  const r = await deliver("checkout.session.completed", checkout(), { signWith: newSecret() }).run();
  assert.deepEqual([r.status, r.outcome], [400, "bad_signature"]);
});

test("a signature older than five minutes is refused, a recent one passes", async () => {
  const { deliver, gateway } = setup();
  gateway.put(trialing());
  const old = await deliver("checkout.session.completed", checkout(), { timestamp: NOW_SECONDS - 301 }).run();
  assert.equal(old.outcome, "bad_signature");
  const recent = await deliver("checkout.session.completed", checkout(), { timestamp: NOW_SECONDS - 299 }).run();
  assert.equal(recent.outcome, "applied");
});

test("a live-mode event sent to a test-mode deployment is refused", async () => {
  const { deliver, gateway } = setup();
  gateway.put(trialing());
  const r = await deliver("checkout.session.completed", checkout(), { livemode: true }).run();
  assert.deepEqual([r.status, r.outcome], [400, "livemode_mismatch"]);
  assert.equal(gateway.calls.length, 0);
});

test("events outside the seven are acknowledged and ignored", async () => {
  const { deliver, gateway } = setup();
  const r = await deliver("customer.created", { id: "cus_1", object: "customer" }).run();
  assert.deepEqual([r.status, r.outcome], [200, "ignored"]);
  assert.equal(gateway.calls.length, 0);
});

test("a one-time Checkout payment and an invoice with no subscription are ignored", async () => {
  const { deliver } = setup();
  const payment = checkoutSessionObject({ customer: "cus_1", subscription: null, orgId: ORG_A, mode: "payment" });
  assert.equal((await deliver("checkout.session.completed", payment).run()).outcome, "ignored");
  assert.equal((await deliver("invoice.paid", invoiceObject({ customer: "cus_1", subscription: null })).run()).outcome, "ignored");
});

test("Checkout completion links the organization and starts the trial", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(trialing());
  const r = await deliver("checkout.session.completed", checkout()).run();
  assert.deepEqual([r.status, r.outcome], [200, "applied"]);
  const row = store.subscriptions.get(ORG_A);
  assert.equal(row?.status, "trialing");
  assert.deepEqual(entitlementFor(row?.status ?? "", row?.plan ?? null), { mode: "full", plan: "starter", banner: "trial" });
});

test("the same event delivered twice changes the state once", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(trialing());
  const d = deliver("checkout.session.completed", checkout(), { id: "evt_dup" });
  assert.equal((await d.run()).outcome, "applied");
  gateway.put(subscriptionObject({ id: "sub_1", customer: "cus_1", status: "canceled" }));
  assert.equal((await d.run()).outcome, "duplicate");
  assert.equal(store.subscriptions.get(ORG_A)?.status, "trialing");
});

test("a subscription event that arrives before Checkout is held as unmatched, then Checkout applies the current state", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(subscriptionObject({ id: "sub_1", customer: "cus_1", status: "active" }));
  assert.equal((await deliver("customer.subscription.created", trialing()).run()).outcome, "unmatched");
  assert.equal((await deliver("checkout.session.completed", checkout()).run()).outcome, "applied");
  assert.equal(store.subscriptions.get(ORG_A)?.status, "active");
});

test("an old event delivered late cannot roll a canceled subscription back", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(trialing());
  await deliver("checkout.session.completed", checkout()).run();
  gateway.put(subscriptionObject({ id: "sub_1", customer: "cus_1", status: "canceled" }));
  await deliver("customer.subscription.deleted", subscriptionObject({ id: "sub_1", customer: "cus_1", status: "canceled" }), { created: NOW_SECONDS }).run();
  // The "created" event from two weeks ago still carries status trialing in its payload.
  const late = await deliver("customer.subscription.created", trialing(), { created: NOW_SECONDS - 14 * 86_400 }).run();
  assert.equal(late.outcome, "applied");
  assert.equal(store.subscriptions.get(ORG_A)?.status, "canceled");
  assert.deepEqual(entitlementFor("canceled", "starter"), { mode: "read_only", plan: null, banner: null });
});

test("a failed invoice moves the organization to grace with a banner", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(trialing());
  await deliver("checkout.session.completed", checkout()).run();
  gateway.put(subscriptionObject({ id: "sub_1", customer: "cus_1", status: "past_due" }));
  assert.equal((await deliver("invoice.payment_failed", invoiceObject({ customer: "cus_1", subscription: "sub_1" })).run()).outcome, "applied");
  const row = store.subscriptions.get(ORG_A);
  assert.deepEqual(entitlementFor(row?.status ?? "", row?.plan ?? null), { mode: "grace", plan: "starter", banner: "payment_failed" });
});

test("when Stripe cannot be reached the webhook answers 500 and records nothing, so the retry applies", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(trialing());
  gateway.failNext = true;
  const d = deliver("checkout.session.completed", checkout(), { id: "evt_retry" });
  assert.deepEqual([(await d.run()).status, store.events.size], [500, 0]);
  assert.equal((await d.run()).outcome, "applied");
});

test("when the store fails the webhook answers 500", async () => {
  const { deliver, gateway, deps } = setup();
  gateway.put(trialing());
  deps.store = { apply: async () => { throw new Error("database is down"); } };
  assert.deepEqual(await deliver("checkout.session.completed", checkout()).run().then((r) => [r.status, r.outcome]), [500, "store_error"]);
});

test("an event whose customer does not match the subscription's customer is a conflict", async () => {
  const { deliver, gateway, store } = setup();
  gateway.put(subscriptionObject({ id: "sub_1", customer: "cus_other", status: "active" }));
  assert.equal((await deliver("checkout.session.completed", checkout()).run()).outcome, "conflict");
  assert.equal(store.subscriptions.size, 0);
});

test("status map: every Stripe status has an answer and unknown ones fail closed", () => {
  const cases: Array<[string, string]> = [
    ["trialing", "full"],
    ["active", "full"],
    ["past_due", "grace"],
    ["incomplete", "none"],
    ["canceled", "read_only"],
    ["unpaid", "read_only"],
    ["incomplete_expired", "read_only"],
    ["paused", "read_only"],
    ["some_future_status", "read_only"],
  ];
  for (const [status, mode] of cases) assert.equal(entitlementFor(status, "pro").mode, mode, status);
  assert.equal(entitlementFor("active", null).mode, "read_only");
});

test("only the two known lookup keys map to plans", () => {
  assert.equal(planForLookupKey("starter_monthly"), "starter");
  assert.equal(planForLookupKey("pro_monthly"), "pro");
  assert.equal(planForLookupKey("toString"), null);
  assert.equal(planForLookupKey(null), null);
});

// Stripe objects for tests, built by hand from the SDK types for API version
// 2026-11-18. They are not recordings from a Stripe sandbox. `satisfies` makes tsc
// refuse any field the SDK does not have, so a renamed field breaks the build.
import { randomBytes } from "node:crypto";
import Stripe from "stripe";
import { toSubscriptionState, type BillingGateway, type SubscriptionState } from "../../src/server/billing/gateway.ts";

type DeepPartial<T> = T extends readonly (infer U)[]
  ? DeepPartial<U>[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

export const newSecret = () => `whsec_${randomBytes(18).toString("hex")}`;

export const NOW = Date.parse("2026-12-21T15:00:00Z");
export const NOW_SECONDS = Math.floor(NOW / 1000);

export interface SubscriptionOptions {
  id: string;
  customer: string;
  status: Stripe.Subscription.Status;
  lookupKey?: string | null;
  periodEnd?: number;
  trialEnd?: number | null;
  cancelAtPeriodEnd?: boolean;
}

export function subscriptionObject(o: SubscriptionOptions) {
  return {
    id: o.id,
    object: "subscription",
    customer: o.customer,
    status: o.status,
    cancel_at_period_end: o.cancelAtPeriodEnd ?? false,
    trial_end: o.trialEnd ?? null,
    livemode: false,
    items: {
      object: "list",
      data: [
        {
          id: `si_${o.id}`,
          object: "subscription_item",
          current_period_start: NOW_SECONDS,
          current_period_end: o.periodEnd ?? NOW_SECONDS + 14 * 86_400,
          price: {
            id: `price_${o.lookupKey ?? "none"}`,
            object: "price",
            lookup_key: o.lookupKey === undefined ? "starter_monthly" : o.lookupKey,
          },
        },
      ],
    },
  } satisfies DeepPartial<Stripe.Subscription>;
}

export function checkoutSessionObject(o: { customer: string; subscription: string | null; orgId: string | null; mode?: Stripe.Checkout.Session.Mode }) {
  return {
    id: `cs_test_${o.customer}`,
    object: "checkout.session",
    mode: o.mode ?? "subscription",
    customer: o.customer,
    subscription: o.subscription,
    client_reference_id: o.orgId,
    livemode: false,
  } satisfies DeepPartial<Stripe.Checkout.Session>;
}

export function invoiceObject(o: { customer: string; subscription: string | null }) {
  return {
    id: `in_${o.customer}_${o.subscription ?? "oneoff"}`,
    object: "invoice",
    customer: o.customer,
    parent: o.subscription
      ? { type: "subscription_details", quote_details: null, subscription_details: { subscription: o.subscription, metadata: null } }
      : null,
    livemode: false,
  } satisfies DeepPartial<Stripe.Invoice>;
}

export function eventPayload(
  type: string,
  object: object,
  o: { id: string; created?: number; livemode?: boolean },
): string {
  return JSON.stringify({
    id: o.id,
    object: "event",
    api_version: "2026-11-18.endive",
    created: o.created ?? NOW_SECONDS,
    livemode: o.livemode ?? false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  });
}

export function sign(payload: string, secret: string, timestamp = NOW_SECONDS): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
}

/**
 * Serves the hand-built subscription objects above, the way Stripe would answer a
 * retrieve: the state at the moment the call arrives, returned after `delayMs`.
 * It also logs which ids were asked for.
 */
export class FakeStripeGateway implements BillingGateway {
  readonly calls: string[] = [];
  readonly subscriptions = new Map<string, ReturnType<typeof subscriptionObject>>();
  failNext = false;
  delayMs = 0;

  put(sub: ReturnType<typeof subscriptionObject>): this {
    this.subscriptions.set(sub.id, sub);
    return this;
  }

  async getSubscription(id: string): Promise<SubscriptionState> {
    this.calls.push(id);
    if (this.failNext) {
      this.failNext = false;
      throw new Error("connection reset");
    }
    const sub = this.subscriptions.get(id);
    const delay = this.delayMs;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    if (!sub) throw new Error(`No such subscription: ${id}`);
    return toSubscriptionState(sub as unknown as Stripe.Subscription);
  }
}

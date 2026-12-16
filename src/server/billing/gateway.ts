import type Stripe from "stripe";
import { planForLookupKey, type Plan } from "./plans.ts";

/** What the app keeps about a subscription, read fresh from Stripe on every event. */
export interface SubscriptionState {
  id: string;
  customerId: string;
  status: string;
  lookupKey: string | null;
  plan: Plan | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: number | null;
}

/** The one call the webhook makes to Stripe. Tests use a fake that serves hand-built Stripe objects. */
export interface BillingGateway {
  getSubscription(id: string): Promise<SubscriptionState>;
}

function idOf(ref: string | { id: string } | null | undefined): string | null {
  if (ref === null || ref === undefined) return null;
  return typeof ref === "string" ? ref : ref.id;
}

const seconds = (s: number | null | undefined) => (typeof s === "number" ? s * 1000 : null);

/**
 * In API version 2026-11-18 the billing period lives on the subscription item,
 * not on the subscription.
 */
export function toSubscriptionState(sub: Stripe.Subscription): SubscriptionState {
  const item = sub.items.data[0];
  const customerId = idOf(sub.customer);
  if (!customerId) throw new Error(`subscription ${sub.id} has no customer`);
  const lookupKey = item?.price.lookup_key ?? null;
  return {
    id: sub.id,
    customerId,
    status: sub.status,
    lookupKey,
    plan: planForLookupKey(lookupKey),
    currentPeriodEnd: seconds(item?.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    trialEnd: seconds(sub.trial_end),
  };
}

export function stripeGateway(stripe: Stripe): BillingGateway {
  return {
    async getSubscription(id) {
      return toSubscriptionState(await stripe.subscriptions.retrieve(id));
    },
  };
}

export { idOf };

import type Stripe from "stripe";
import { UUID_RE } from "../db/pool.ts";
import { TRIAL_DAYS } from "./plans.ts";

export interface CheckoutRequest {
  orgId: string;
  priceId: string;
  /** An existing Stripe customer of this organization, if it has one. */
  customerId?: string;
  successUrl: string;
  cancelUrl: string;
}

/**
 * Parameters for a subscription Checkout Session. client_reference_id carries the
 * organization, which is how the webhook links the new Stripe customer to it.
 */
export function checkoutSessionParams(r: CheckoutRequest): Stripe.Checkout.SessionCreateParams {
  if (!UUID_RE.test(r.orgId)) throw new TypeError("organization id must be a lowercase uuid");
  return {
    mode: "subscription",
    line_items: [{ price: r.priceId, quantity: 1 }],
    client_reference_id: r.orgId,
    ...(r.customerId ? { customer: r.customerId } : {}),
    subscription_data: { trial_period_days: TRIAL_DAYS, metadata: { org_id: r.orgId } },
    success_url: r.successUrl,
    cancel_url: r.cancelUrl,
  };
}

export async function activePriceId(stripe: Stripe, lookupKey: string): Promise<string> {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = data[0];
  if (!price) throw new Error(`no active price with lookup key ${lookupKey}`);
  return price.id;
}

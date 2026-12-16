import Stripe from "stripe";
import { idOf, type BillingGateway } from "./gateway.ts";
import type { ApplyResult, BillingStore } from "./store.ts";

export const HANDLED_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_failed",
] as const;

export interface WebhookDeps {
  gateway: BillingGateway;
  store: BillingStore;
  /** Signing secret of the webhook endpoint. */
  secret: string;
  /** The mode this deployment runs in. Events from the other mode are refused. */
  livemode: boolean;
  now: () => number;
  toleranceSeconds?: number;
}

export type WebhookOutcome =
  | ApplyResult
  | "ignored"
  | "missing_signature"
  | "bad_signature"
  | "livemode_mismatch"
  | "gateway_error"
  | "store_error";

export interface WebhookResult {
  status: 200 | 400 | 500;
  outcome: WebhookOutcome;
  eventId?: string;
}

interface EventRefs {
  subscriptionId: string;
  customerId: string;
  orgHint: string | null;
}

/** Reads the subscription, customer and the app's organization hint out of a handled event. */
export function refsOf(event: Stripe.Event): EventRefs | null {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode !== "subscription") return null;
      const subscriptionId = idOf(session.subscription);
      const customerId = idOf(session.customer);
      if (!subscriptionId || !customerId) return null;
      return { subscriptionId, customerId, orgHint: session.client_reference_id };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.trial_will_end": {
      const sub = event.data.object;
      const customerId = idOf(sub.customer);
      return customerId ? { subscriptionId: sub.id, customerId, orgHint: null } : null;
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription);
      const customerId = idOf(invoice.customer);
      return subscriptionId && customerId ? { subscriptionId, customerId, orgHint: null } : null;
    }
    default:
      return null;
  }
}

/** Marks a failure to read from Stripe, so the webhook can ask Stripe to retry. */
export class GatewayError extends Error {
  override name = "GatewayError";
}

/**
 * Verifies the signature against the raw body, then reads the subscription fresh from
 * Stripe instead of trusting the event payload. The read happens inside the store's
 * per-customer lock, so for one customer reads and writes take turns: an event that
 * arrives late or out of order applies the state Stripe holds when its turn comes.
 * Answers 500 only when a retry could help.
 */
export async function handleStripeWebhook(
  rawBody: string,
  signature: string | null,
  deps: WebhookDeps,
): Promise<WebhookResult> {
  if (!signature) return { status: 400, outcome: "missing_signature" };
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(
      rawBody,
      signature,
      deps.secret,
      deps.toleranceSeconds ?? 300,
      undefined,
      deps.now(),
    );
  } catch {
    return { status: 400, outcome: "bad_signature" };
  }
  if (event.livemode !== deps.livemode) return { status: 400, outcome: "livemode_mismatch", eventId: event.id };

  const refs = refsOf(event);
  if (!refs) return { status: 200, outcome: "ignored", eventId: event.id };

  try {
    const outcome = await deps.store.apply({
      eventId: event.id,
      eventType: event.type,
      customerId: refs.customerId,
      orgHint: refs.orgHint,
      trialWillEnd: event.type === "customer.subscription.trial_will_end",
      load: async () => {
        try {
          const subscription = await deps.gateway.getSubscription(refs.subscriptionId);
          return { subscription, fetchedAt: deps.now() };
        } catch (error) {
          throw new GatewayError("could not read the subscription from Stripe", { cause: error });
        }
      },
    });
    return { status: 200, outcome, eventId: event.id };
  } catch (error) {
    return { status: 500, outcome: error instanceof GatewayError ? "gateway_error" : "store_error", eventId: event.id };
  }
}

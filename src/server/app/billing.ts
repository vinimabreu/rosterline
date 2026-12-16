import type pg from "pg";
import type Stripe from "stripe";
import { z } from "zod";
import { activePriceId, checkoutSessionParams } from "../billing/checkout.ts";
import { PLAN_CATALOG } from "../billing/plans.ts";
import { findPortalConfiguration } from "../billing/portal.ts";
import { requireRole, withSession } from "./context.ts";
import { currentEntitlement } from "./entitlement.ts";
import { AppError } from "./errors.ts";

/** The three Stripe calls the billing routes make. Tests pass a fake. */
export interface BillingLinks {
  priceId(lookupKey: string): Promise<string>;
  checkoutUrl(params: Stripe.Checkout.SessionCreateParams): Promise<string>;
  portalUrl(customerId: string, returnUrl: string): Promise<string>;
}

export function stripeBillingLinks(stripe: Stripe): BillingLinks {
  // The app's own portal configuration, found once by its metadata. Sessions always
  // name it, so the account's default configuration never decides what customers see.
  let configuration: Promise<string | null> | null = null;
  return {
    priceId: (lookupKey) => activePriceId(stripe, lookupKey),
    async checkoutUrl(params) {
      const session = await stripe.checkout.sessions.create(params);
      if (!session.url) throw new Error("Stripe returned a Checkout Session without a URL");
      return session.url;
    },
    async portalUrl(customer, returnUrl) {
      const lookup = (configuration ??= findPortalConfiguration(stripe));
      const id = await lookup.catch((error: unknown) => {
        configuration = null;
        throw error;
      });
      if (!id) {
        configuration = null;
        throw new AppError("not_configured", "the billing portal is not set up yet (npm run stripe:portal)");
      }
      return (await stripe.billingPortal.sessions.create({ customer, return_url: returnUrl, configuration: id })).url;
    },
  };
}

export const CheckoutInput = z.object({ plan: z.enum(["starter", "pro"]) });

async function customerOf(client: pg.PoolClient): Promise<string | null> {
  const { rows } = await client.query<{ c: string | null }>("select app.customer_for_current_org() as c");
  return rows[0]?.c ?? null;
}

/**
 * Starts Checkout for the organization of the session; the body only names the plan.
 * Returning from Checkout grants nothing: access changes only when the signed webhook
 * event arrives. The database work ends before Stripe is called, so no pooled
 * connection waits on the network.
 */
export async function startCheckout(pool: pg.Pool, token: string | null, links: BillingLinks, input: z.infer<typeof CheckoutInput>, baseUrl: string) {
  const plan = PLAN_CATALOG.find((p) => p.plan === input.plan);
  if (!plan) throw new AppError("invalid_input", "unknown plan");
  const { orgId, customerId } = await withSession(pool, token, async (ctx, client) => {
    requireRole(ctx, "owner");
    const entitlement = await currentEntitlement(client);
    if (entitlement.status !== null && !["canceled", "incomplete_expired"].includes(entitlement.status)) {
      throw new AppError("conflict", "this organization already has a subscription; manage it in the billing portal");
    }
    return { orgId: ctx.orgId, customerId: await customerOf(client) };
  });
  const url = await links.checkoutUrl(
    checkoutSessionParams({
      orgId,
      priceId: await links.priceId(plan.lookupKey),
      ...(customerId ? { customerId } : {}),
      successUrl: `${baseUrl}/billing?checkout=success`,
      cancelUrl: `${baseUrl}/billing?checkout=cancel`,
    }),
  );
  return { url };
}

export async function openPortal(pool: pg.Pool, token: string | null, links: BillingLinks, baseUrl: string) {
  const customerId = await withSession(pool, token, async (ctx, client) => {
    requireRole(ctx, "owner");
    return customerOf(client);
  });
  if (!customerId) throw new AppError("not_found", "this organization has no billing account yet");
  return { url: await links.portalUrl(customerId, `${baseUrl}/billing`) };
}

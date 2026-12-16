import type Stripe from "stripe";
import type { PlanPrice } from "./plans.ts";

/** Marks the portal configuration this app owns, so the account's default is never touched. */
export const PORTAL_METADATA = { app: "rosterline", portal: "v1" } as const;

/** The slice of the Stripe client the portal setup uses; the real client satisfies it. */
export interface PortalStripe {
  prices: Pick<Stripe["prices"], "list">;
  billingPortal: {
    configurations: Pick<Stripe["billingPortal"]["configurations"], "list" | "create" | "update">;
  };
}

export type PortalOutcome =
  | { result: "created"; id: string; isDefault: boolean }
  | { result: "updated"; id: string; isDefault: boolean }
  | { result: "missing_prices"; missing: string[] };

const isOurs = (c: Stripe.BillingPortal.Configuration) =>
  c.metadata?.app === PORTAL_METADATA.app && c.metadata?.portal === PORTAL_METADATA.portal;

/** Every active configuration of the account, all pages. */
async function activeConfigurations(stripe: Pick<PortalStripe, "billingPortal">): Promise<Stripe.BillingPortal.Configuration[]> {
  const all: Stripe.BillingPortal.Configuration[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.billingPortal.configurations.list({ active: true, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    all.push(...page.data);
    const last = page.data[page.data.length - 1];
    if (!page.has_more || !last) return all;
    startingAfter = last.id;
  }
}

/** The configuration this app created, or null. */
export async function findPortalConfiguration(stripe: Pick<PortalStripe, "billingPortal">): Promise<string | null> {
  return (await activeConfigurations(stripe)).find(isOurs)?.id ?? null;
}

/**
 * What the portal lets a customer do. Pausing is off: a paused subscription leaves the
 * organization read-only with no way back but this portal. Cancelling waits for the end
 * of the paid period, and plan changes are limited to the catalog prices.
 */
export function portalFeatures(products: Array<{ product: string; prices: string[] }>): Stripe.BillingPortal.ConfigurationCreateParams.Features {
  return {
    customer_update: { enabled: true, allowed_updates: ["email", "address", "name"] },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
    subscription_pause: { enabled: false },
    subscription_update: {
      enabled: true,
      default_allowed_updates: ["price"],
      products,
      proration_behavior: "create_prorations",
    },
  };
}

/**
 * Creates the app's own portal configuration, or brings it back to the state above.
 * Other configurations, including the account default, are left as they are; checkout
 * prices must exist first (npm run stripe:seed).
 */
export async function ensurePortalConfiguration(stripe: PortalStripe, catalog: readonly PlanPrice[]): Promise<PortalOutcome> {
  const prices = await stripe.prices.list({ lookup_keys: catalog.map((p) => p.lookupKey), active: true, limit: 100 });
  const byKey = new Map(prices.data.map((p) => [p.lookup_key, p]));
  const missing = catalog.map((p) => p.lookupKey).filter((k) => !byKey.has(k));
  if (missing.length > 0) return { result: "missing_prices", missing };

  const products = new Map<string, string[]>();
  for (const plan of catalog) {
    const price = byKey.get(plan.lookupKey) as Stripe.Price;
    const product = typeof price.product === "string" ? price.product : price.product.id;
    products.set(product, [...(products.get(product) ?? []), price.id]);
  }
  const features = portalFeatures([...products].map(([product, ids]) => ({ product, prices: ids })));
  const params = {
    name: "Rosterline",
    business_profile: { headline: "Manage your Rosterline subscription" },
    features,
    metadata: { ...PORTAL_METADATA },
  };

  const existing = await findPortalConfiguration(stripe);
  // isDefault is reported so a run shows whether this configuration is the account default.
  // It becomes the default only on an account that had no portal configuration yet; sessions
  // name it explicitly either way, so the app never depends on which one is the default.
  if (existing) {
    const updated = await stripe.billingPortal.configurations.update(existing, params);
    return { result: "updated", id: existing, isDefault: updated.is_default };
  }
  const created = await stripe.billingPortal.configurations.create(params);
  return { result: "created", id: created.id, isDefault: created.is_default };
}

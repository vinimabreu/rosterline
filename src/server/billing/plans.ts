export type Plan = "starter" | "pro";

export interface PlanPrice {
  plan: Plan;
  /** Stripe Prices are found by lookup key, so price ids never live in code. */
  lookupKey: string;
  productName: string;
  /** Smallest currency unit (cents). */
  unitAmount: number;
  currency: "usd";
  interval: "month";
}

export const PLAN_CATALOG: readonly PlanPrice[] = [
  { plan: "starter", lookupKey: "starter_monthly", productName: "Rosterline Starter", unitAmount: 2900, currency: "usd", interval: "month" },
  { plan: "pro", lookupKey: "pro_monthly", productName: "Rosterline Pro", unitAmount: 7900, currency: "usd", interval: "month" },
];

/** Days of free trial a new organization gets, set on the Checkout Session. */
export const TRIAL_DAYS = 14;

export const PLAN_BY_LOOKUP_KEY: Readonly<Record<string, Plan>> = Object.fromEntries(
  PLAN_CATALOG.map((p) => [p.lookupKey, p.plan]),
);

export function planForLookupKey(lookupKey: string | null): Plan | null {
  if (lookupKey === null) return null;
  return Object.hasOwn(PLAN_BY_LOOKUP_KEY, lookupKey) ? (PLAN_BY_LOOKUP_KEY[lookupKey] ?? null) : null;
}

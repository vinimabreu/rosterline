import type { Plan } from "./plans.ts";

/**
 * full: every feature of the plan.
 * grace: the plan keeps working while a failed payment is retried; the app shows a banner.
 * read_only: the organization can see its schedules but not change, publish or export them.
 * none: may set up and draft (locations, people, shifts) but not publish or export.
 *       No paid access yet: the first payment never completed.
 */
export type AccessMode = "full" | "grace" | "read_only" | "none";

export interface Entitlement {
  mode: AccessMode;
  plan: Plan | null;
  banner: "trial" | "payment_failed" | null;
}

/** Maps a Stripe subscription status to what the app allows. Unknown statuses fail closed. */
export function entitlementFor(status: string, plan: Plan | null): Entitlement {
  switch (status) {
    case "trialing":
      return plan ? { mode: "full", plan, banner: "trial" } : { mode: "read_only", plan: null, banner: null };
    case "active":
      return plan ? { mode: "full", plan, banner: null } : { mode: "read_only", plan: null, banner: null };
    case "past_due":
      return plan ? { mode: "grace", plan, banner: "payment_failed" } : { mode: "read_only", plan: null, banner: null };
    case "incomplete":
      return { mode: "none", plan: null, banner: null };
    case "canceled":
    case "unpaid":
    case "incomplete_expired":
    case "paused":
      return { mode: "read_only", plan: null, banner: null };
    default:
      return { mode: "read_only", plan: null, banner: null };
  }
}

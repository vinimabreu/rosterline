import type pg from "pg";
import { withSession } from "./context.ts";
import { currentEntitlement } from "./entitlement.ts";
import { AppError } from "./errors.ts";
import type { Plan } from "../billing/plans.ts";

export interface BillingPageState {
  headline: string;
  detail: string | null;
  mode: "full" | "grace" | "read_only" | "none" | "signed_out";
  /** The plan that is running (full or grace), or null. */
  plan: Plan | null;
  waitingForStripe: boolean;
  /** Only the owner sees the buttons; the routes check the same rules again. */
  canCheckout: boolean;
  canOpenPortal: boolean;
}

const ENDED = new Set(["canceled", "incomplete_expired"]);

const PLAN_NAME: Record<Plan, string> = { starter: "Starter", pro: "Pro" };
const planName = (plan: Plan | null) => (plan ? PLAN_NAME[plan] : "none");

/**
 * What the billing page says. The ?checkout=success return only changes the wording
 * to "waiting for confirmation": access is whatever the stored subscription says,
 * and that row is written by the signed webhook alone.
 */
export async function billingPageState(pool: pg.Pool, token: string | null, returnedFrom: "success" | "cancel" | null): Promise<BillingPageState> {
  try {
    return await withSession(pool, token, async (ctx, client) => {
      const e = await currentEntitlement(client);
      const owner = ctx.role === "owner";
      const customer = (await client.query<{ c: string | null }>("select app.customer_for_current_org() as c")).rows[0]?.c ?? null;
      const actions = {
        canCheckout: owner && (e.status === null || ENDED.has(e.status)),
        canOpenPortal: owner && customer !== null,
      };
      const waiting = returnedFrom === "success" && e.mode === "none";
      if (waiting) {
        return { headline: "Payment received by Stripe. Waiting for confirmation.", detail: "Your plan turns on when Stripe confirms the subscription. Refresh in a moment.", mode: e.mode, plan: null, waitingForStripe: true, ...actions, canCheckout: false };
      }
      if (e.mode === "full") return { headline: `Plan: ${planName(e.plan)}${e.banner === "trial" ? " (trial)" : ""}`, detail: null, mode: e.mode, plan: e.plan, waitingForStripe: false, ...actions };
      if (e.mode === "grace") return { headline: `Plan: ${planName(e.plan)}. The last payment failed.`, detail: "Update the card in the billing portal to keep publishing.", mode: e.mode, plan: e.plan, waitingForStripe: false, ...actions };
      if (e.mode === "read_only") {
        const detail = actions.canCheckout ? "Start a new plan to edit and publish again." : "Open the billing portal to resume or update the plan.";
        return { headline: "No active plan. Schedules are read-only.", detail, mode: e.mode, plan: null, waitingForStripe: false, ...actions };
      }
      return { headline: returnedFrom === "cancel" ? "Checkout was cancelled. No plan yet." : "No plan yet.", detail: "Draft schedules freely; publishing starts with a plan.", mode: e.mode, plan: null, waitingForStripe: false, ...actions };
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "unauthenticated") {
      return { headline: "Sign in to see billing.", detail: null, mode: "signed_out", plan: null, waitingForStripe: false, canCheckout: false, canOpenPortal: false };
    }
    throw error;
  }
}

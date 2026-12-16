import { redirect } from "next/navigation.js";
import { billingPageState } from "../../server/app/billing-page.ts";
import { appPool } from "../../server/app/runtime.ts";
import { BillingActions } from "../_ui/billing-actions.tsx";
import { currentToken, oneParam, type SearchParams } from "../_server/session.ts";

export const dynamic = "force-dynamic";

export default async function BillingPage({ searchParams }: { searchParams: SearchParams }) {
  const checkout = oneParam((await searchParams).checkout);
  const state = await billingPageState(appPool(), await currentToken(), checkout === "success" ? "success" : checkout === "cancel" ? "cancel" : null);
  if (state.mode === "signed_out") redirect("/login");
  return (
    <main className="narrow card">
      <h1>Billing</h1>
      <p data-testid="billing-status">{state.headline}</p>
      {state.detail ? <p className="muted">{state.detail}</p> : null}
      <BillingActions canCheckout={state.canCheckout} canOpenPortal={state.canOpenPortal} />
      <p className="muted">Starter US$29 a month, Pro US$79 a month, both in Stripe test mode.</p>
    </main>
  );
}

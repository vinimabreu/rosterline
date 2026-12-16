import { cookies } from "next/headers.js";
import { SESSION_COOKIE } from "../../server/auth/http.ts";
import { billingPageState } from "../../server/app/billing-page.ts";
import { appPool } from "../../server/app/runtime.ts";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function BillingPage({ searchParams }: Props) {
  const params = await searchParams;
  const token = (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  const state = await billingPageState(appPool(), token, params.checkout === "success" ? "success" : params.checkout === "cancel" ? "cancel" : null);
  return (
    <main>
      <h1>Billing</h1>
      <p data-testid="billing-status">{state.headline}</p>
      {state.detail ? <p>{state.detail}</p> : null}
    </main>
  );
}

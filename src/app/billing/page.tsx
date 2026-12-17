import { redirect } from "next/navigation.js";
import { billingPageState } from "../../server/app/billing-page.ts";
import { appPool } from "../../server/app/runtime.ts";
import { PLAN_CATALOG, PLAN_FEATURES, TRIAL_DAYS, type Feature } from "../../server/billing/plans.ts";
import { CheckoutButton, PortalButton } from "../_ui/billing-actions.tsx";
import { CheckIcon, CloseIcon } from "../_ui/icons.tsx";
import { currentToken, oneParam, type SearchParams } from "../_server/session.ts";

export const dynamic = "force-dynamic";

const FEATURES: Array<{ key: Feature | "core"; label: string }> = [
  { key: "core", label: "Schedules, rule checks and publishing" },
  { key: "csv_export", label: "CSV export of a week" },
  { key: "pdf_export", label: "PDF export of a week" },
  { key: "assistant", label: "Read-only assistant, answers checked against the schedule" },
];

const NAME: Record<string, string> = { starter: "Starter", pro: "Pro" };
const TAGLINE: Record<string, string> = { starter: "Build, check and publish the week.", pro: "Adds the PDF export and the assistant." };

/** What each subscription state allows, as the entitlement code maps it. */
const ACCESS = [
  { title: "Before the first payment", body: "Set up locations and people and draft shifts. Publishing and exports wait for a plan.", tone: "idle" },
  { title: `Trial, ${TRIAL_DAYS} days`, body: "Every feature of the plan you picked. A banner shows the trial is running.", tone: "ok" },
  { title: "A payment fails", body: "The plan keeps working while Stripe retries the card, with a banner saying so.", tone: "warn" },
  { title: "Canceled or unpaid", body: "Schedules stay visible and nothing is deleted. Changes, publishing and exports stop until a plan is active again.", tone: "stop" },
];

const has = (plan: "starter" | "pro", key: Feature | "core") => key === "core" || PLAN_FEATURES[plan].includes(key);

export default async function BillingPage({ searchParams }: { searchParams: SearchParams }) {
  const checkout = oneParam((await searchParams).checkout);
  const state = await billingPageState(appPool(), await currentToken(), checkout === "success" ? "success" : checkout === "cancel" ? "cancel" : null);
  if (state.mode === "signed_out") redirect("/login");
  return (
    <main className="billing">
      <header className="page-head">
        <div>
          <p className="eyebrow">Billing</p>
          <h1>Plans</h1>
          <p className="sub">
            Every plan starts with a {TRIAL_DAYS}-day trial. Plans run in Stripe test mode; no real card is charged.
          </p>
        </div>
        {state.canOpenPortal ? <PortalButton /> : null}
      </header>
      <div className={`notice${state.mode === "read_only" ? " stop" : state.mode === "grace" ? " warn" : " info"}`}>
        <p data-testid="billing-status" style={{ margin: 0, fontWeight: 600 }}>
          {state.headline}
        </p>
        {state.detail ? <p style={{ margin: "0.25rem 0 0" }}>{state.detail}</p> : null}
      </div>
      <div className="plans">
        {PLAN_CATALOG.map((p) => {
          const current = state.plan === p.plan;
          return (
            <section key={p.plan} className={`plan${p.plan === "pro" ? " featured" : ""}${current ? " current" : ""}`} aria-label={`${NAME[p.plan]} plan`} data-testid={`plan-${p.plan}`}>
              <h3>
                {NAME[p.plan]}
                {current ? <span className="badge ok">Current plan</span> : p.plan === "pro" ? <span className="badge">Everything</span> : null}
              </h3>
              <p className="tagline">{TAGLINE[p.plan]}</p>
              <p className="price">
                US${p.unitAmount / 100} <small>a month</small>
              </p>
              <ul>
                {FEATURES.map((f) => {
                  const on = has(p.plan, f.key);
                  return (
                    <li key={f.key} className={on ? undefined : "off"}>
                      {on ? <CheckIcon size={16} /> : <CloseIcon size={14} />}
                      <span>
                        {f.label}
                        {on ? null : <span className="sr-only"> (not included)</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {state.canCheckout ? <CheckoutButton plan={p.plan} label={`Start ${NAME[p.plan]}, ${TRIAL_DAYS}-day trial`} primary={p.plan === "pro"} /> : null}
            </section>
          );
        })}
      </div>
      <section className="card" aria-labelledby="access-title">
        <h2 id="access-title">How access works</h2>
        <ol className="access">
          {ACCESS.map((step) => (
            <li key={step.title}>
              <span className={`a-dot ${step.tone}`} aria-hidden="true" />
              <div>
                <b>{step.title}</b>
                <p>{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="foot">Access follows the subscription status Stripe sends through a signed webhook. Coming back from checkout changes nothing until that webhook arrives.</p>
      </section>
    </main>
  );
}

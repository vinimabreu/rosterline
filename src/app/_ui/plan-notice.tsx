
/** The plan banner shown above schedules: trial, failed payment, read-only or no plan yet. */
export function PlanNotice({ mode, banner }: { mode: string; banner: string | null }) {
  if (mode === "read_only") {
    return (
      <p className="notice stop" data-testid="plan-notice">
        No active plan: this schedule is read-only. <a href="/billing">Billing</a>
      </p>
    );
  }
  if (banner === "payment_failed") {
    return (
      <p className="notice warn" data-testid="plan-notice">
        The last payment failed. Everything keeps working while Stripe retries; update the card in <a href="/billing">Billing</a>.
      </p>
    );
  }
  if (mode === "none") {
    return (
      <p className="notice info" data-testid="plan-notice">
        No plan yet: draft schedules freely. Publishing starts with a plan. <a href="/billing">Billing</a>
      </p>
    );
  }
  if (banner === "trial") {
    return (
      <p className="notice info" data-testid="plan-notice">
        Trial plan.
      </p>
    );
  }
  return null;
}

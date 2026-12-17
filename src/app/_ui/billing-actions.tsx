"use client";

import { useState } from "react";
import { api, describeFailure } from "./api.ts";

function useOpen() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function open(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    const r = await api<{ url: string }>(path, "POST", body);
    if (!r.ok) {
      setBusy(false);
      return setError(describeFailure(r));
    }
    window.location.assign(r.data.url);
  }
  return { error, busy, open };
}

/** Sends the owner to Stripe Checkout. Coming back changes nothing until the signed webhook arrives. */
export function CheckoutButton({ plan, label, primary }: { plan: "starter" | "pro"; label: string; primary: boolean }) {
  const { error, busy, open } = useOpen();
  return (
    <>
      <button type="button" className={primary ? "wide" : "secondary wide"} disabled={busy} onClick={() => void open("/api/billing/checkout", { plan })} data-testid={`checkout-${plan}`}>
        {label}
      </button>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function PortalButton() {
  const { error, busy, open } = useOpen();
  return (
    <div className="stack" data-testid="billing-actions">
      <button type="button" className="secondary" disabled={busy} onClick={() => void open("/api/billing/portal")}>
        Manage billing
      </button>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

"use client";

import { useState } from "react";
import { api, describeFailure } from "./api.ts";

/** Sends the owner to Stripe. Coming back changes nothing until the signed webhook arrives. */
export function BillingActions({ canCheckout, canOpenPortal }: { canCheckout: boolean; canOpenPortal: boolean }) {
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

  return (
    <div className="stack" data-testid="billing-actions">
      {canCheckout ? (
        <div className="row">
          <button type="button" disabled={busy} onClick={() => void open("/api/billing/checkout", { plan: "starter" })}>
            Start Starter, 14-day trial
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={() => void open("/api/billing/checkout", { plan: "pro" })}>
            Start Pro, 14-day trial
          </button>
        </div>
      ) : null}
      {canOpenPortal ? (
        <button type="button" className="secondary" disabled={busy} onClick={() => void open("/api/billing/portal")}>
          Manage billing
        </button>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </div>
  );
}

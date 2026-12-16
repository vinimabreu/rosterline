import { NotConfiguredError, webhookDepsFromEnv } from "../../../../server/billing/runtime.ts";
import { handleStripeWebhook } from "../../../../server/billing/webhook.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The body is read as raw text and verified before anything parses it: the signature
 * covers the exact bytes Stripe sent.
 */
export async function POST(request: Request): Promise<Response> {
  let deps;
  try {
    deps = webhookDepsFromEnv();
  } catch (error) {
    if (error instanceof NotConfiguredError) return Response.json({ error: "billing is not configured" }, { status: 503 });
    throw error;
  }
  const raw = await request.text();
  const result = await handleStripeWebhook(raw, request.headers.get("stripe-signature"), deps);
  return Response.json({ outcome: result.outcome }, { status: result.status });
}

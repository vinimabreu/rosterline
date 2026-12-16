import Stripe from "stripe";
import type pg from "pg";
import { createPool } from "../db/pool.ts";
import { PgBillingStore } from "../db/billing-store.ts";
import { stripeGateway } from "./gateway.ts";
import type { WebhookDeps } from "./webhook.ts";

export class NotConfiguredError extends Error {
  override name = "NotConfiguredError";
}

let cached: { key: string; deps: WebhookDeps } | null = null;
// Each delivery holds a connection while it waits on the customer lock and the Stripe
// read, so webhooks get their own small pool and a burst cannot starve user requests.
let pool: { url: string; pool: pg.Pool } | null = null;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new NotConfiguredError(`${name} is not set`);
  return value;
}

/** Builds the webhook dependencies from the environment, once per configuration. */
export function webhookDepsFromEnv(env: NodeJS.ProcessEnv = process.env): WebhookDeps {
  const secretKey = required(env, "STRIPE_SECRET_KEY");
  const secret = required(env, "STRIPE_WEBHOOK_SECRET");
  const databaseUrl = required(env, "DATABASE_URL");
  const livemode = secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_");
  const key = `${secretKey}|${secret}|${databaseUrl}`;
  if (cached?.key === key) return cached.deps;
  if (pool?.url !== databaseUrl) {
    void pool?.pool.end();
    pool = { url: databaseUrl, pool: createPool(databaseUrl, 4) };
  }
  const deps: WebhookDeps = {
    // The Postgres store holds a transaction open during this read, so it gets a firm timeout.
    gateway: stripeGateway(new Stripe(secretKey, { maxNetworkRetries: 1, timeout: 8_000, appInfo: { name: "rosterline" } })),
    store: new PgBillingStore(pool.pool),
    secret,
    livemode,
    now: Date.now,
  };
  cached = { key, deps };
  return deps;
}

/** Closes the webhook's pool; for tests and shutdown. */
export async function closeWebhookPool(): Promise<void> {
  const current = pool;
  pool = null;
  cached = null;
  await current?.pool.end();
}

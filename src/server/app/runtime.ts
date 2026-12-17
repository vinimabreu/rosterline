import Stripe from "stripe";
import type pg from "pg";
import { requestOrigin } from "../auth/http.ts";
import { createPool } from "../db/pool.ts";
import { stripeBillingLinks, type BillingLinks } from "./billing.ts";
import { AppError } from "./errors.ts";
import { isCalendarDate, weekStartOf, type LocalDate } from "../rules/time.ts";

let pool: { url: string; pool: pg.Pool } | null = null;

/** One pool per DATABASE_URL, created on first use. */
export function appPool(env: Record<string, string | undefined> = process.env): pg.Pool {
  const url = env.DATABASE_URL;
  if (!url) throw new AppError("not_configured", "the database is not configured");
  if (pool?.url !== url) {
    void pool?.pool.end();
    pool = { url, pool: createPool(url) };
  }
  return pool.pool;
}

/** Ends the shared pool (shutdown and tests). */
export async function closeAppPool(): Promise<void> {
  const current = pool;
  pool = null;
  await current?.pool.end();
}

let links: { key: string; links: BillingLinks } | null = null;
let override: BillingLinks | null = null;

/** Tests replace the Stripe calls; nothing else should. */
export function setBillingLinksForTests(fake: BillingLinks | null): void {
  override = fake;
}

export function billingLinks(env: Record<string, string | undefined> = process.env): BillingLinks {
  if (override) return override;
  const key = env.STRIPE_SECRET_KEY;
  if (!key) throw new AppError("not_configured", "billing is not configured");
  if (links?.key !== key) {
    links = { key, links: stripeBillingLinks(new Stripe(key, { maxNetworkRetries: 2, timeout: 10_000 })) };
  }
  return links.links;
}

/**
 * The public origin used in links the app hands out (Stripe return pages, invites).
 * In production it must be configured: a Host header is the client's to choose, and
 * a redirect built from it could send people elsewhere.
 */
export function appOrigin(request: Request, env: Record<string, string | undefined> = process.env): string {
  if (env.APP_ORIGIN) return env.APP_ORIGIN;
  if (env.NODE_ENV === "production") throw new AppError("not_configured", "APP_ORIGIN is not set");
  return requestOrigin(request, undefined) ?? new URL(request.url).origin;
}

/**
 * A demo frozen on one week (ROSTERLINE_DEMO_WEEK=YYYY-MM-DD): the Monday of that week, which
 * the schedule opens on and "this week" means for a staff member's own shifts. Null otherwise.
 */
export function demoWeekStart(env: Record<string, string | undefined> = process.env): LocalDate | null {
  const week = env.ROSTERLINE_DEMO_WEEK;
  return week !== undefined && isCalendarDate(week) ? weekStartOf(week) : null;
}

/**
 * The instant "now" stands for in a staff member's list: noon UTC on the demo Monday, which is
 * that Monday in every zone from UTC-11 to UTC+11. Undefined without a demo week (the clock).
 */
export function demoNow(env: Record<string, string | undefined> = process.env): number | undefined {
  const week = demoWeekStart(env);
  return week === null ? undefined : Date.parse(`${week}T12:00:00Z`);
}

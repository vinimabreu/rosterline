import Stripe from "stripe";
import { PLAN_CATALOG } from "./plans.ts";
import { ensurePortalConfiguration } from "./portal.ts";
import { assertTestKey } from "./seed.ts";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set (run with --env-file=.env)");
  process.exit(2);
}
assertTestKey(key);
const outcome = await ensurePortalConfiguration(new Stripe(key, { maxNetworkRetries: 2 }), PLAN_CATALOG);
console.log(JSON.stringify(outcome));
if (outcome.result === "missing_prices") process.exit(1);

import Stripe from "stripe";
import { PLAN_CATALOG } from "./plans.ts";
import { assertTestKey, seedPlans } from "./seed.ts";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set (run with --env-file=.env)");
  process.exit(2);
}
assertTestKey(key);
const stripe = new Stripe(key, { maxNetworkRetries: 2 });
const outcomes = await seedPlans(stripe, PLAN_CATALOG);
for (const o of outcomes) console.log(JSON.stringify(o));
if (outcomes.some((o) => o.result === "mismatch")) process.exit(1);

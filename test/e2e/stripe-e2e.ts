// Manual end-to-end helper against a Stripe TEST-mode account. Not part of npm test.
// Usage: node --env-file=.env test/e2e/stripe-e2e.ts <start ORG_ID BASE_URL | advance DAYS | fail-card | cancel | show>
// State (object ids only) is kept in the file named by E2E_STATE.
import { readFile, writeFile } from "node:fs/promises";
import Stripe from "stripe";
import { activePriceId, checkoutSessionParams } from "../../src/server/billing/checkout.ts";
import { assertTestKey } from "../../src/server/billing/seed.ts";

interface State {
  clock: string;
  customer: string;
  session: string;
  subscription?: string;
}

const key = process.env.STRIPE_SECRET_KEY ?? "";
assertTestKey(key);
const statePath = process.env.E2E_STATE;
if (!statePath) throw new Error("E2E_STATE is not set");
const stripe = new Stripe(key, { maxNetworkRetries: 2 });
const [command, ...args] = process.argv.slice(2);

const load = async (): Promise<State> => JSON.parse(await readFile(statePath, "utf8")) as State;
const save = (s: State) => writeFile(statePath, JSON.stringify(s, null, 2), { mode: 0o600 });

async function waitForClock(id: string): Promise<Stripe.TestHelpers.TestClock> {
  for (let i = 0; i < 90; i += 1) {
    const clock = await stripe.testHelpers.testClocks.retrieve(id);
    if (clock.status === "ready") return clock;
    if (clock.status === "internal_failure") throw new Error("test clock failed");
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("test clock did not settle in 3 minutes");
}

async function subscriptionOf(s: State): Promise<Stripe.Subscription> {
  if (s.subscription) return stripe.subscriptions.retrieve(s.subscription);
  const list = await stripe.subscriptions.list({ customer: s.customer, status: "all", limit: 1 });
  const sub = list.data[0];
  if (!sub) throw new Error("the customer has no subscription yet");
  await save({ ...s, subscription: sub.id });
  return sub;
}

const summary = (sub: Stripe.Subscription) => ({
  subscription: sub.id,
  status: sub.status,
  lookupKey: sub.items.data[0]?.price.lookup_key,
  trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
  periodEnd: sub.items.data[0] ? new Date(sub.items.data[0].current_period_end * 1000).toISOString() : null,
});

switch (command) {
  case "start": {
    const [orgId, baseUrl] = args;
    if (!orgId || !baseUrl) throw new Error("start needs ORG_ID BASE_URL");
    const clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000), name: "rosterline e2e" });
    const customer = await stripe.customers.create({
      name: "Harbor Street Kitchens",
      email: "owner@harbor-street.example",
      test_clock: clock.id,
      metadata: { app: "rosterline", purpose: "e2e" },
    });
    const session = await stripe.checkout.sessions.create(
      checkoutSessionParams({
        orgId,
        priceId: await activePriceId(stripe, "starter_monthly"),
        customerId: customer.id,
        successUrl: `${baseUrl}/?checkout=success`,
        cancelUrl: `${baseUrl}/?checkout=cancel`,
      }),
    );
    await save({ clock: clock.id, customer: customer.id, session: session.id });
    console.log(JSON.stringify({ clock: clock.id, customer: customer.id, session: session.id, url: session.url }));
    break;
  }
  case "advance": {
    const days = Number(args[0]);
    const s = await load();
    const before = await waitForClock(s.clock);
    await stripe.testHelpers.testClocks.advance(s.clock, { frozen_time: before.frozen_time + Math.round(days * 86_400) });
    const after = await waitForClock(s.clock);
    console.log(JSON.stringify({ clockTime: new Date(after.frozen_time * 1000).toISOString(), ...summary(await subscriptionOf(s)) }));
    break;
  }
  case "fail-card": {
    const s = await load();
    const sub = await subscriptionOf(s);
    const pm = await stripe.paymentMethods.attach("pm_card_chargeCustomerFail", { customer: s.customer });
    await stripe.subscriptions.update(sub.id, { default_payment_method: pm.id });
    console.log(JSON.stringify({ defaultPaymentMethod: "card that is declined on charge", ...summary(await subscriptionOf(s)) }));
    break;
  }
  case "cancel": {
    const s = await load();
    const sub = await subscriptionOf(s);
    console.log(JSON.stringify(summary(await stripe.subscriptions.cancel(sub.id))));
    break;
  }
  case "show": {
    console.log(JSON.stringify(summary(await subscriptionOf(await load()))));
    break;
  }
  default:
    throw new Error(`unknown command ${command}`);
}

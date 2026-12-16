import { test } from "node:test";
import assert from "node:assert/strict";
import type Stripe from "stripe";
import { stripeBillingLinks } from "../../src/server/app/billing.ts";
import { AppError } from "../../src/server/app/errors.ts";
import { PLAN_CATALOG } from "../../src/server/billing/plans.ts";
import { ensurePortalConfiguration, PORTAL_METADATA, type PortalStripe } from "../../src/server/billing/portal.ts";

type Config = { id: string; metadata: Record<string, string>; is_default: boolean };

function fakeStripe(o: { configs: Config[]; pageSize?: number; prices?: Array<{ id: string; lookup_key: string; product: string }> }) {
  const calls: Array<[string, unknown]> = [];
  const pageSize = o.pageSize ?? 100;
  const prices = o.prices ?? [
    { id: "price_s", lookup_key: "starter_monthly", product: "prod_starter" },
    { id: "price_p", lookup_key: "pro_monthly", product: "prod_pro" },
  ];
  const stripe = {
    prices: {
      list: async (params: { lookup_keys: string[] }) => {
        calls.push(["prices.list", params]);
        return { data: prices.filter((p) => params.lookup_keys.includes(p.lookup_key)), has_more: false };
      },
    },
    billingPortal: {
      configurations: {
        list: async (params: { starting_after?: string }) => {
          calls.push(["configurations.list", params]);
          const start = params.starting_after ? o.configs.findIndex((c) => c.id === params.starting_after) + 1 : 0;
          return { data: o.configs.slice(start, start + pageSize), has_more: start + pageSize < o.configs.length };
        },
        create: async (params: unknown) => {
          calls.push(["configurations.create", params]);
          return { id: "bpc_new", is_default: false };
        },
        update: async (id: string, params: unknown) => {
          calls.push(["configurations.update", { id, params }]);
          return { id, is_default: false };
        },
      },
      sessions: {
        create: async (params: unknown) => {
          calls.push(["sessions.create", params]);
          return { url: "https://billing.stripe.test/s/1" };
        },
      },
    },
  };
  return { stripe: stripe as unknown as PortalStripe & Stripe, calls, names: () => calls.map(([n]) => n) };
}

const others: Config[] = [
  { id: "bpc_default", metadata: {}, is_default: true },
  { id: "bpc_other_app", metadata: { app: "something-else" }, is_default: false },
];

test("the portal setup creates its own configuration and leaves the account default alone", async () => {
  const f = fakeStripe({ configs: others });
  assert.deepEqual(await ensurePortalConfiguration(f.stripe, PLAN_CATALOG), { result: "created", id: "bpc_new", isDefault: false });
  assert.deepEqual(f.names(), ["prices.list", "configurations.list", "configurations.create"]);
  const params = f.calls[2]?.[1] as Stripe.BillingPortal.ConfigurationCreateParams;
  assert.deepEqual(params.metadata, { ...PORTAL_METADATA });
  assert.deepEqual(params.features.subscription_pause, { enabled: false }, "a paused plan would freeze the organization");
  assert.deepEqual(params.features.subscription_cancel, { enabled: true, mode: "at_period_end", proration_behavior: "none" });
  assert.deepEqual(params.features.subscription_update?.products, [
    { product: "prod_starter", prices: ["price_s"] },
    { product: "prod_pro", prices: ["price_p"] },
  ]);
});

test("a second run finds the app's configuration, on any page, and updates only that one", async () => {
  const ours: Config = { id: "bpc_ours", metadata: { ...PORTAL_METADATA }, is_default: false };
  const f = fakeStripe({ configs: [...others, ours], pageSize: 2 });
  assert.deepEqual(await ensurePortalConfiguration(f.stripe, PLAN_CATALOG), { result: "updated", id: "bpc_ours", isDefault: false });
  assert.deepEqual(f.names(), ["prices.list", "configurations.list", "configurations.list", "configurations.update"]);
  assert.equal((f.calls[3]?.[1] as { id: string }).id, "bpc_ours");
});

test("without the plan prices the setup stops before touching any configuration", async () => {
  const f = fakeStripe({ configs: others, prices: [{ id: "price_s", lookup_key: "starter_monthly", product: "prod_starter" }] });
  assert.deepEqual(await ensurePortalConfiguration(f.stripe, PLAN_CATALOG), { result: "missing_prices", missing: ["pro_monthly"] });
  assert.deepEqual(f.names(), ["prices.list"]);
});

test("portal sessions always name the app's configuration, looked up once", async () => {
  const f = fakeStripe({ configs: [...others, { id: "bpc_ours", metadata: { ...PORTAL_METADATA }, is_default: false }] });
  const links = stripeBillingLinks(f.stripe);
  assert.equal(await links.portalUrl("cus_1", "https://app.example/billing"), "https://billing.stripe.test/s/1");
  await links.portalUrl("cus_2", "https://app.example/billing");
  assert.deepEqual(f.names(), ["configurations.list", "sessions.create", "sessions.create"]);
  assert.deepEqual(f.calls[1]?.[1], { customer: "cus_1", return_url: "https://app.example/billing", configuration: "bpc_ours" });
});

test("with no configuration of its own the portal refuses, and looks again next time", async () => {
  const f = fakeStripe({ configs: others });
  const links = stripeBillingLinks(f.stripe);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(links.portalUrl("cus_1", "https://app.example/billing"), (e: AppError) => e.code === "not_configured");
  }
  assert.deepEqual(f.names(), ["configurations.list", "configurations.list"], "no session is opened on the account default");
});

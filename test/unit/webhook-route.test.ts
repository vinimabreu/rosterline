import { test } from "node:test";
import assert from "node:assert/strict";
import { POST } from "../../src/app/api/stripe/webhook/route.ts";
import { eventPayload, newSecret, sign } from "../support/stripe.ts";

const post = (body: string, signature?: string) =>
  POST(
    new Request("http://localhost/api/stripe/webhook", {
      method: "POST",
      body,
      headers: signature ? { "stripe-signature": signature } : {},
    }),
  );

test("without configuration the route answers 503 and touches nothing", async () => {
  const saved = { ...process.env };
  delete process.env.STRIPE_SECRET_KEY;
  try {
    const r = await post("{}", "t=1,v1=x");
    assert.equal(r.status, 503);
  } finally {
    process.env = saved;
  }
});

test("the route verifies the exact bytes it received", async () => {
  const saved = { ...process.env };
  const secret = newSecret();
  Object.assign(process.env, {
    STRIPE_SECRET_KEY: "sk_test_not_a_real_key",
    STRIPE_WEBHOOK_SECRET: secret,
    DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
  });
  try {
    const payload = eventPayload("customer.created", { id: "cus_1", object: "customer" }, { id: "evt_route" });
    const header = sign(payload, secret, Math.floor(Date.now() / 1000));
    assert.deepEqual([(await post(payload)).status], [400]);
    const reformatted = JSON.stringify(JSON.parse(payload), null, 2);
    assert.equal((await post(reformatted, header)).status, 400);
    const ok = await post(payload, header);
    assert.deepEqual([ok.status, await ok.json()], [200, { outcome: "ignored" }]);
  } finally {
    process.env = saved;
  }
});

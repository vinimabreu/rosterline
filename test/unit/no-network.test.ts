import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import Stripe from "stripe";

const guarded = (globalThis as Record<symbol, unknown>)[Symbol.for("rosterline.no-network")] === true;

test("the test run blocks every connection that leaves this machine", { skip: !guarded && "run through npm test" }, async () => {
  // 192.0.2.1 is TEST-NET-1, reserved for documentation: nothing answers there anyway.
  assert.throws(() => net.connect({ host: "192.0.2.1", port: 443 }), /network access blocked/);
  assert.throws(() => net.connect(443, "192.0.2.1"), /network access blocked/);
  assert.throws(() => new net.Socket().connect({ host: "example.com", port: 80 }), /network access blocked/);
  await assert.rejects(fetch("https://api.stripe.com/v1/subscriptions"), /network access blocked/);
  const stripe = new Stripe("sk_test_not_a_real_key", { maxNetworkRetries: 0 });
  await assert.rejects(stripe.subscriptions.retrieve("sub_x"), (error: { type?: string; detail?: { message?: string } }) => {
    assert.equal(error.type, "StripeConnectionError");
    assert.match(error.detail?.message ?? "", /network access blocked in tests: api\.stripe\.com/);
    return true;
  });
});

test("connections to this machine still work under the guard", { skip: !guarded && "run through npm test" }, async () => {
  const server = net.createServer((socket) => socket.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  const reply = await new Promise<string>((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let data = "";
    socket.on("data", (chunk) => (data += chunk));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
  server.close();
  assert.equal(reply, "ok");
});

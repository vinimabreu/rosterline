import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { burnPasswordCheck, checkPasswordRules, hashPassword, verifyPassword } from "../../src/server/auth/password.ts";
import { hashToken, inviteToken, newToken, parseInviteToken } from "../../src/server/auth/tokens.ts";
import { clearedSessionCookie, readCookie, sameOrigin, sessionCookie, SESSION_COOKIE } from "../../src/server/auth/http.ts";
import { AppError, fromShiftWrite } from "../../src/server/app/errors.ts";
import { readJson, route } from "../../src/server/app/http.ts";
import { appOrigin } from "../../src/server/app/runtime.ts";
import { POST as webhookPost } from "../../src/app/api/stripe/webhook/route.ts";
import { eventPayload, newSecret, sign } from "../support/stripe.ts";

process.env.ROSTERLINE_SCRYPT_LOG_N = "10";
const ORG = "7a11fd4b-ea82-4ff9-8315-3a29357e4194";

test("a password hash carries its scrypt parameters and verifies only the right password", async () => {
  const hash = await hashPassword("correct horse battery");
  const parts = hash.split("$");
  assert.deepEqual([parts.length, parts[0], parts[1], parts[2], parts[3]], [6, "scrypt", "1024", "8", "1"]);
  assert.equal(await verifyPassword("correct horse battery", hash), true);
  assert.equal(await verifyPassword("correct horse batterY", hash), false);
  assert.notEqual(await hashPassword("correct horse battery"), hash, "a fresh salt every time");
});

test("a damaged or foreign hash never verifies and never throws", async () => {
  const hash = await hashPassword("correct horse battery");
  const parts = hash.split("$");
  for (const bad of [
    "",
    "bcrypt$10$abc",
    parts.slice(0, 5).join("$"),
    [...parts.slice(0, 5), "AAAA"].join("$"),
    ["scrypt", 2 ** 22, 8, 1, parts[4], parts[5]].join("$"),
    ["scrypt", "x", 8, 1, parts[4], parts[5]].join("$"),
  ]) {
    assert.equal(await verifyPassword("correct horse battery", bad), false, bad);
  }
});

test("password rules: at least 12 characters, at most 256 bytes", () => {
  assert.match(checkPasswordRules("short") ?? "", /at least 12/);
  assert.equal(checkPasswordRules("twelve chars"), null);
  assert.match(checkPasswordRules("é".repeat(129)) ?? "", /too long/);
});

test("an unknown email still pays for one password check", async () => {
  assert.equal(await burnPasswordCheck("whatever password"), false);
});

test("session tokens are 256 random bits and only their sha256 is stored", () => {
  const a = newToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newToken(), a);
  assert.match(hashToken(a), /^[0-9a-f]{64}$/);
  assert.equal(hashToken(a), hashToken(a));
});

test("an invite token names its organization and is refused when malformed", () => {
  const token = inviteToken(ORG);
  assert.deepEqual(parseInviteToken(token), { orgId: ORG, hash: hashToken(token) });
  const secret = token.slice(37);
  for (const bad of [
    secret,
    `${ORG.toUpperCase()}.${secret}`,
    `${ORG}.${secret.slice(1)}`,
    `${ORG}.${secret}x`,
    `${ORG}.${secret.slice(0, 42)}.`,
    `not-a-uuid-at-all-not-a-uuid-at-all.${secret}`,
  ]) {
    assert.equal(parseInviteToken(bad), null, bad);
  }
});

test("cookies: the session cookie is HttpOnly and SameSite=Lax, Secure only over https", () => {
  const plain = sessionCookie(new Request("http://localhost/"), "tok");
  assert.match(plain, new RegExp(`^${SESSION_COOKIE}=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=\\d+$`));
  assert.match(sessionCookie(new Request("https://app.example/"), "tok"), /; Secure$/);
  assert.match(sessionCookie(new Request("http://10.0.0.2/", { headers: { "x-forwarded-proto": "https" } }), "tok"), /; Secure$/);
  assert.match(clearedSessionCookie(new Request("http://localhost/")), /Max-Age=0/);
  const r = new Request("http://localhost/", { headers: { cookie: `a=1; ${SESSION_COOKIE}=abc%3D; b=2` } });
  assert.equal(readCookie(r, SESSION_COOKIE), "abc=");
  assert.equal(readCookie(r, "missing"), null);
});

test("the Origin check refuses cross-site writes and lets reads through", () => {
  // Next hands route handlers a request.url on localhost whatever host the browser used,
  // so the check reads the Host header; this mirrors that.
  const req = (method: string, origin?: string, host = "127.0.0.1:3920", extra: Record<string, string> = {}) =>
    new Request("http://localhost:3000/api/shifts", { method, headers: { host, ...extra, ...(origin === undefined ? {} : { origin }) } });
  assert.equal(sameOrigin(req("GET"), undefined), true);
  assert.equal(sameOrigin(req("POST"), undefined), false, "no Origin header");
  assert.equal(sameOrigin(req("POST", "null"), undefined), false);
  assert.equal(sameOrigin(req("POST", "https://evil.example"), undefined), false);
  assert.equal(sameOrigin(req("DELETE", "http://127.0.0.1:3920"), undefined), true);
  assert.equal(sameOrigin(req("DELETE", "http://localhost:3000"), undefined), false, "request.url is not the origin");
  assert.equal(sameOrigin(req("POST", "https://app.example", "app.example", { "x-forwarded-proto": "https" }), undefined), true, "behind a TLS proxy");
  assert.equal(sameOrigin(req("POST", "http://app.example", "app.example", { "x-forwarded-proto": "https" }), undefined), false, "scheme must match too");
  assert.equal(sameOrigin(req("PATCH", "http://127.0.0.1:3920"), "https://rosterline.example"), false, "APP_ORIGIN wins");
  assert.equal(sameOrigin(req("PUT", "https://rosterline.example"), "https://rosterline.example"), true);
});

test("links the app hands out need APP_ORIGIN in production", () => {
  const r = new Request("http://localhost:3000/api/invites", { headers: { host: "evil.example" } });
  assert.equal(appOrigin(r, { APP_ORIGIN: "https://rosterline.example", NODE_ENV: "production" }), "https://rosterline.example");
  assert.throws(() => appOrigin(r, { NODE_ENV: "production" }), (e: AppError) => e.code === "not_configured");
  assert.equal(appOrigin(r, { NODE_ENV: "development" }), "http://evil.example", "outside production the Host header is used");
});

test("route() answers 403 to a cross-site write before running the handler", async () => {
  let ran = false;
  const r = await route(new Request("http://localhost/api/x", { method: "POST", headers: { host: "localhost", origin: "https://evil.example" } }), async () => {
    ran = true;
    return new Response("ok");
  });
  assert.deepEqual([r.status, (await r.json()).error, ran], [403, "bad_origin", false]);
});

test("route() maps AppError to its status and hides other errors", async () => {
  const get = (fn: () => Promise<Response>) => route(new Request("http://localhost/api/x"), fn);
  const known = await get(async () => {
    throw new AppError("plan_required", "publishing needs an active plan or trial");
  });
  assert.deepEqual([known.status, (await known.json()).error], [402, "plan_required"]);
  const logged: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    const hidden = await get(async () => {
      throw new Error("password authentication failed for user rosterline_app");
    });
    const body = await hidden.json();
    assert.deepEqual([hidden.status, body.error], [500, "internal"]);
    assert.doesNotMatch(JSON.stringify(body), /password|rosterline_app/);
    assert.equal(logged.length, 1);
  } finally {
    console.error = original;
  }
});

test("readJson refuses non-JSON bodies and names each bad field", async () => {
  const schema = z.object({ plan: z.enum(["starter", "pro"]) });
  const send = (body: string, type = "application/json") =>
    readJson(new Request("http://localhost/", { method: "POST", body, headers: { "content-type": type } }), schema);
  await assert.rejects(send('{"plan":"pro"}', "text/plain"), (e: AppError) => e.code === "invalid_input");
  await assert.rejects(send("{nope"), (e: AppError) => e.code === "invalid_input" && /valid JSON/.test(e.message));
  await assert.rejects(send('{"plan":"enterprise"}'), (e: AppError) => (e.details as Array<{ path: string }>)[0]?.path === "plan");
  assert.deepEqual(await send('{"plan":"pro"}'), { plan: "pro" });
  // Postgres text cannot hold NUL; the body is refused before any query.
  await assert.rejects(send('{"plan":"pro","note":"a\\u0000b"}'), (e: AppError) => e.code === "invalid_input" && /NUL/.test(e.message));
});

test("the database's own refusals on shifts become app errors", () => {
  const map = (code: string) => {
    try {
      fromShiftWrite(Object.assign(new Error("x"), { code }));
    } catch (e) {
      return e instanceof AppError ? e.code : "rethrown";
    }
    return "none";
  };
  assert.deepEqual([map("23P01"), map("23514"), map("23503"), map("57014")], ["overlap", "invalid_bounds", "not_found", "rethrown"]);
});

test("the Stripe webhook is not behind the Origin check: its signature is the authentication", async () => {
  const saved = { ...process.env };
  const secret = newSecret();
  Object.assign(process.env, { STRIPE_SECRET_KEY: "sk_test_not_a_real_key", STRIPE_WEBHOOK_SECRET: secret, DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" });
  try {
    const payload = eventPayload("customer.created", { id: "cus_1", object: "customer" }, { id: "evt_origin" });
    const r = await webhookPost(
      new Request("http://localhost/api/stripe/webhook", {
        method: "POST",
        body: payload,
        headers: { "stripe-signature": sign(payload, secret, Math.floor(Date.now() / 1000)), origin: "https://hooks.stripe.example" },
      }),
    );
    assert.equal(r.status, 200);
  } finally {
    process.env = saved;
  }
});

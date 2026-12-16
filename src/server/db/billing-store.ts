import type pg from "pg";
import type { ApplyInput, ApplyResult, BillingStore, Snapshot, StoredSubscription } from "../billing/store.ts";
import { TERMINAL_STATUSES } from "../billing/store.ts";
import { setOrg, UUID_RE, withOrg } from "./pool.ts";

const ms = (d: Date | null) => (d === null ? null : d.getTime());
const date = (t: number | null) => (t === null ? null : new Date(t));

interface SubscriptionRow {
  org_id: string;
  stripe_subscription_id: string;
  stripe_customer_id: string;
  status: string;
  lookup_key: string | null;
  plan: "starter" | "pro" | null;
  current_period_end: Date | null;
  cancel_at_period_end: boolean;
  trial_end: Date | null;
  trial_will_end_notified_at: Date | null;
  state_fetched_at: Date;
}

/**
 * Applies one webhook event in a single transaction: customer link, subscription
 * snapshot and the stripe_events row commit together or not at all. The event row is
 * written last; if the id already exists the whole transaction rolls back, so a
 * repeated delivery changes nothing.
 */
export class PgBillingStore implements BillingStore {
  readonly #pool: pg.Pool;

  constructor(pool: pg.Pool) {
    this.#pool = pool;
  }

  async apply(input: ApplyInput): Promise<ApplyResult> {
    const client = await this.#pool.connect();
    try {
      await client.query("begin");
      // Events for one customer are applied one at a time, and the Stripe read happens
      // while the lock is held, so the later read is always the newer state. The
      // transaction stays open during that one read.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`stripe-customer:${input.customerId}`]);
      const snapshot = await input.load();
      const outcome = await this.#decide(client, input, snapshot);
      const inserted = await client.query(
        "insert into stripe_events (event_id, event_type, org_id, outcome) values ($1, $2, $3, $4) on conflict do nothing",
        [input.eventId, input.eventType, outcome.recordOrg, outcome.result],
      );
      if (inserted.rowCount === 0) {
        await client.query("rollback");
        return "duplicate";
      }
      await client.query("commit");
      return outcome.result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async #decide(
    client: pg.PoolClient,
    input: ApplyInput,
    { subscription: s, fetchedAt }: Snapshot,
  ): Promise<{ result: Exclude<ApplyResult, "duplicate">; recordOrg: string | null }> {
    if (s.customerId !== input.customerId) return { result: "conflict", recordOrg: null };
    const found = await client.query<{ org: string | null }>("select app.org_for_customer($1) as org", [input.customerId]);
    let orgId = found.rows[0]?.org ?? null;

    if (input.orgHint !== null) {
      if (!UUID_RE.test(input.orgHint)) return { result: "unmatched", recordOrg: null };
      if (orgId !== null && orgId !== input.orgHint) return { result: "conflict", recordOrg: null };
      if (orgId === null) {
        await setOrg(client, input.orgHint);
        const link = await client.query<{ r: string }>("select app.link_customer($1, $2) as r", [input.customerId, input.orgHint]);
        const r = link.rows[0]?.r;
        if (r === "unknown_org") return { result: "unmatched", recordOrg: null };
        if (r !== "linked" && r !== "already") return { result: "conflict", recordOrg: null };
        orgId = input.orgHint;
      }
    }
    if (orgId === null) return { result: "unmatched", recordOrg: null };

    await setOrg(client, orgId);
    const current = await client.query<Pick<SubscriptionRow, "stripe_subscription_id" | "status" | "state_fetched_at">>(
      "select stripe_subscription_id, status, state_fetched_at from subscriptions where org_id = $1 for update",
      [orgId],
    );
    const row = current.rows[0];
    if (row && row.state_fetched_at.getTime() > fetchedAt) return { result: "stale", recordOrg: orgId };
    if (row && row.stripe_subscription_id !== s.id && !TERMINAL_STATUSES.has(row.status)) {
      return { result: "conflict", recordOrg: orgId };
    }

    const upsert = await client.query(
      `insert into subscriptions (org_id, stripe_subscription_id, stripe_customer_id, status, lookup_key, plan,
         current_period_end, cancel_at_period_end, trial_end, trial_will_end_notified_at, state_fetched_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (org_id) do update set
         stripe_subscription_id = excluded.stripe_subscription_id,
         stripe_customer_id = excluded.stripe_customer_id,
         status = excluded.status,
         lookup_key = excluded.lookup_key,
         plan = excluded.plan,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = excluded.cancel_at_period_end,
         trial_end = excluded.trial_end,
         trial_will_end_notified_at = coalesce(excluded.trial_will_end_notified_at, subscriptions.trial_will_end_notified_at),
         state_fetched_at = excluded.state_fetched_at,
         updated_at = now()
       where subscriptions.state_fetched_at <= excluded.state_fetched_at`,
      [
        orgId,
        s.id,
        s.customerId,
        s.status,
        s.lookupKey,
        s.plan,
        date(s.currentPeriodEnd),
        s.cancelAtPeriodEnd,
        date(s.trialEnd),
        input.trialWillEnd ? new Date(fetchedAt) : null,
        new Date(fetchedAt),
      ],
    );
    return { result: upsert.rowCount === 1 ? "applied" : "stale", recordOrg: orgId };
  }

  async readSubscription(orgId: string): Promise<StoredSubscription | null> {
    return withOrg(this.#pool, orgId, async (client) => {
      const { rows } = await client.query<SubscriptionRow>("select * from subscriptions where org_id = $1", [orgId]);
      const r = rows[0];
      if (!r) return null;
      return {
        orgId: r.org_id,
        id: r.stripe_subscription_id,
        customerId: r.stripe_customer_id,
        status: r.status,
        lookupKey: r.lookup_key,
        plan: r.plan,
        currentPeriodEnd: ms(r.current_period_end),
        cancelAtPeriodEnd: r.cancel_at_period_end,
        trialEnd: ms(r.trial_end),
        trialWillEndNotifiedAt: ms(r.trial_will_end_notified_at),
        fetchedAt: r.state_fetched_at.getTime(),
      };
    });
  }
}

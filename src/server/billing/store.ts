import type { SubscriptionState } from "./gateway.ts";

/** A subscription as read from Stripe, with the moment it was read. */
export interface Snapshot {
  subscription: SubscriptionState;
  fetchedAt: number;
}

export interface ApplyInput {
  eventId: string;
  eventType: string;
  customerId: string;
  /** Organization named by the app's own Checkout Session (client_reference_id). */
  orgHint: string | null;
  trialWillEnd: boolean;
  /**
   * Reads the subscription from Stripe. Stores call it while they hold the lock for
   * this customer, so two reads for one customer never overlap and the later read
   * is always the newer state.
   */
  load: () => Promise<Snapshot>;
}

/**
 * applied: the event was recorded and the subscription row now holds this snapshot.
 * stale: recorded, but a newer snapshot was already stored.
 * duplicate: this event id was processed before; nothing changed.
 * unmatched: no organization owns this customer yet; recorded so it is not retried.
 * conflict: recorded, nothing linked or stored (customer of another organization, a
 *   second live subscription, or a subscription that belongs to another customer).
 */
export type ApplyResult = "applied" | "stale" | "duplicate" | "unmatched" | "conflict";

export interface BillingStore {
  apply(input: ApplyInput): Promise<ApplyResult>;
}

/** A subscription in one of these states can be replaced by a new one for the same organization. */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["canceled", "incomplete_expired"]);

export interface StoredSubscription extends SubscriptionState {
  orgId: string;
  fetchedAt: number;
  trialWillEndNotifiedAt: number | null;
}

/** In-memory store with the same contract as the Postgres one, for unit tests. */
export class MemoryBillingStore implements BillingStore {
  readonly events = new Map<string, { type: string; orgId: string | null; outcome: ApplyResult }>();
  readonly customers = new Map<string, string>();
  readonly subscriptions = new Map<string, StoredSubscription>();
  readonly organizations: Set<string>;
  readonly #locks = new Map<string, Promise<void>>();

  constructor(organizations: Iterable<string>) {
    this.organizations = new Set(organizations);
  }

  async #withCustomerLock<T>(customerId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(customerId) ?? Promise.resolve();
    let release!: () => void;
    const mine = previous.then(() => new Promise<void>((resolve) => (release = resolve)));
    this.#locks.set(customerId, mine);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.#locks.get(customerId) === mine) this.#locks.delete(customerId);
    }
  }

  apply(input: ApplyInput): Promise<ApplyResult> {
    return this.#withCustomerLock(input.customerId, async () => {
      if (this.events.has(input.eventId)) return "duplicate";
      const { subscription, fetchedAt } = await input.load();
      const record = (orgId: string | null, outcome: ApplyResult) => {
        this.events.set(input.eventId, { type: input.eventType, orgId, outcome });
        return outcome;
      };
      if (subscription.customerId !== input.customerId) return record(null, "conflict");

      let orgId = this.customers.get(input.customerId) ?? null;
      if (input.orgHint !== null) {
        if (orgId !== null && orgId !== input.orgHint) return record(null, "conflict");
        if (orgId === null) {
          if (!this.organizations.has(input.orgHint)) return record(null, "unmatched");
          if ([...this.customers.values()].includes(input.orgHint)) return record(null, "conflict");
          this.customers.set(input.customerId, input.orgHint);
          orgId = input.orgHint;
        }
      }
      if (orgId === null) return record(null, "unmatched");

      const current = this.subscriptions.get(orgId);
      if (current && current.fetchedAt > fetchedAt) return record(orgId, "stale");
      if (current && current.id !== subscription.id && !TERMINAL_STATUSES.has(current.status)) {
        // A second live subscription for one organization is refused, not merged.
        return record(orgId, "conflict");
      }
      this.subscriptions.set(orgId, {
        ...subscription,
        orgId,
        fetchedAt,
        trialWillEndNotifiedAt: input.trialWillEnd ? fetchedAt : (current?.trialWillEndNotifiedAt ?? null),
      });
      return record(orgId, "applied");
    });
  }
}

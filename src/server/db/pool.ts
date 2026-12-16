import pg from "pg";

export type Queryable = Pick<pg.ClientBase, "query">;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function createPool(connectionString: string, max = 10): pg.Pool {
  const pool = new pg.Pool({ connectionString, max, application_name: "rosterline" });
  // An idle client dropped by the server (restart, failover) must not crash the process.
  pool.on("error", (error) => console.error("idle database client failed:", error.message));
  return pool;
}

/** Sets the organization for the current transaction only. */
export async function setOrg(client: Queryable, orgId: string): Promise<void> {
  if (!UUID_RE.test(orgId)) throw new TypeError("organization id must be a lowercase uuid");
  await client.query("select set_config('app.org_id', $1, true)", [orgId]);
}

/** Sets the signed-in user for the current transaction only. */
export async function setUser(client: Queryable, userId: string): Promise<void> {
  if (!UUID_RE.test(userId)) throw new TypeError("user id must be a lowercase uuid");
  await client.query("select set_config('app.user_id', $1, true)", [userId]);
}

/** Runs fn in a transaction; nothing set inside it survives on the pooled connection. */
export async function inTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Runs fn in a transaction scoped to one organization. The setting is transaction
 * local, so the pooled connection carries nothing over to its next user.
 */
export async function withOrg<T>(pool: pg.Pool, orgId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(orgId)) throw new TypeError("organization id must be a lowercase uuid");
  const client = await pool.connect();
  try {
    await client.query("begin");
    await setOrg(client, orgId);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

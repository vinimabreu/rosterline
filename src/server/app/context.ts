import type pg from "pg";
import { hashToken } from "../auth/tokens.ts";
import { inTransaction, setOrg, setUser } from "../db/pool.ts";
import { AppError } from "./errors.ts";

export type Role = "owner" | "manager" | "staff";

export interface RequestContext {
  userId: string;
  orgId: string;
  role: Role;
  personId: string | null;
  displayName: string;
}

/**
 * Resolves the session and runs fn in one transaction scoped to its organization and
 * user. The membership is read again on every request, so a removed member is out
 * immediately even with a live session.
 */
export async function withSession<T>(
  pool: pg.Pool,
  token: string | null,
  fn: (ctx: RequestContext, client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  if (!token || token.length > 100) throw new AppError("unauthenticated", "sign in first");
  return inTransaction(pool, async (client) => {
    const session = await client.query<{ user_id: string; org_id: string; display_name: string }>(
      "select user_id, org_id, display_name from app.session_lookup($1)",
      [hashToken(token)],
    );
    const s = session.rows[0];
    if (!s) throw new AppError("unauthenticated", "sign in first");
    await setOrg(client, s.org_id);
    await setUser(client, s.user_id);
    const member = await client.query<{ role: Role; person_id: string | null }>(
      "select role, person_id from memberships where org_id = $1 and user_id = $2",
      [s.org_id, s.user_id],
    );
    const m = member.rows[0];
    if (!m) throw new AppError("unauthenticated", "sign in first");
    return fn({ userId: s.user_id, orgId: s.org_id, role: m.role, personId: m.person_id, displayName: s.display_name }, client);
  });
}

export function requireRole(ctx: RequestContext, ...roles: Role[]): void {
  if (!roles.includes(ctx.role)) throw new AppError("forbidden", "your role cannot do this");
}

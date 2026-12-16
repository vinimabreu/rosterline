import { randomUUID } from "node:crypto";
import type pg from "pg";
import { z } from "zod";
import { burnPasswordCheck, checkPasswordRules, hashPassword, verifyPassword } from "../auth/password.ts";
import { hashToken, inviteToken, newToken, parseInviteToken } from "../auth/tokens.ts";
import { SESSION_TTL_DAYS } from "../auth/http.ts";
import { inTransaction, setOrg, setUser } from "../db/pool.ts";
import { requireRole, type RequestContext, type Role } from "./context.ts";
import { AppError } from "./errors.ts";

const TTL = `${SESSION_TTL_DAYS} days`;
const INVITE_TTL = "7 days";

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz.includes("/") || tz === "UTC";
  } catch {
    return false;
  }
}

const email = z.string().trim().toLowerCase().pipe(z.email());
const name = z.string().trim().min(1).max(120);
const password = z.string().superRefine((value, issue) => {
  const problem = checkPasswordRules(value);
  if (problem) issue.addIssue({ code: "custom", message: problem });
});

export const SignUpInput = z.object({
  orgName: name,
  timeZone: z.string().refine(validTimeZone, "unknown time zone"),
  name,
  email,
  password,
});
export const LoginInput = z.object({ email, password: z.string().max(1024), orgId: z.uuid().optional() });
export const InviteInput = z.object({ role: z.enum(["manager", "staff"]), personId: z.uuid().optional() });
export const AcceptInviteInput = z.object({ token: z.string().max(200), name, email, password });

export interface SessionResult {
  token: string;
  orgId: string;
  userId: string;
}

async function openSession(client: pg.PoolClient, orgId: string, userId: string): Promise<string> {
  await setOrg(client, orgId);
  const token = newToken();
  const created = await client.query<{ ok: boolean }>("select app.create_session($1, $2, $3::interval) as ok", [hashToken(token), userId, TTL]);
  if (!created.rows[0]?.ok) throw new AppError("forbidden", "you are not a member of this organization");
  return token;
}

/** A new restaurant group with its owner, default policy and a first session. */
export async function signUp(pool: pg.Pool, input: z.infer<typeof SignUpInput>): Promise<SessionResult> {
  const passwordHash = await hashPassword(input.password);
  return inTransaction(pool, async (client) => {
    const orgId = randomUUID();
    await setOrg(client, orgId);
    await client.query("insert into organizations (id, name, time_zone) values ($1, $2, $3)", [orgId, input.orgName, input.timeZone]);
    await client.query("insert into org_policies (org_id) values ($1)", [orgId]);
    const created = await client.query<{ id: string | null }>("select app.create_user($1, $2, $3) as id", [input.email, input.name, passwordHash]);
    const userId = created.rows[0]?.id;
    if (!userId) throw new AppError("email_taken", "an account with this email already exists; sign in instead");
    await client.query("insert into memberships (org_id, user_id, role) values ($1, $2, 'owner')", [orgId, userId]);
    return { token: await openSession(client, orgId, userId), orgId, userId };
  });
}

const BAD_LOGIN = () => new AppError("unauthenticated", "email or password is wrong");

export async function login(
  pool: pg.Pool,
  input: z.infer<typeof LoginInput>,
): Promise<SessionResult & { orgs: Array<{ orgId: string; name: string; role: Role }> }> {
  const found = await pool.query<{ user_id: string; password_hash: string }>("select user_id, password_hash from app.login_lookup($1)", [input.email]);
  const user = found.rows[0];
  if (!user) {
    await burnPasswordCheck(input.password);
    throw BAD_LOGIN();
  }
  if (!(await verifyPassword(input.password, user.password_hash))) throw BAD_LOGIN();
  return inTransaction(pool, async (client) => {
    await setUser(client, user.user_id);
    const { rows } = await client.query<{ org_id: string; name: string; role: Role }>(
      `select m.org_id, o.name, m.role from memberships m join organizations o on o.id = m.org_id
        where m.user_id = $1 order by m.created_at, o.name`,
      [user.user_id],
    );
    const orgs = rows.map((r) => ({ orgId: r.org_id, name: r.name, role: r.role }));
    const chosen = input.orgId ? orgs.find((o) => o.orgId === input.orgId) : orgs[0];
    if (!chosen) throw new AppError("forbidden", "this account has no access to that organization");
    return { token: await openSession(client, chosen.orgId, user.user_id), orgId: chosen.orgId, userId: user.user_id, orgs };
  });
}

export async function logout(pool: pg.Pool, token: string | null): Promise<void> {
  if (token) await pool.query("select app.delete_session($1)", [hashToken(token)]);
}

/** Returns the invite link token once; only its hash is stored. */
export async function createInvite(ctx: RequestContext, client: pg.PoolClient, input: z.infer<typeof InviteInput>): Promise<string> {
  requireRole(ctx, "owner", "manager");
  if (ctx.role === "manager" && input.role !== "staff") throw new AppError("forbidden", "managers can only invite staff");
  const token = inviteToken(ctx.orgId);
  try {
    await client.query(
      `insert into invites (token_hash, org_id, role, person_id, created_by, expires_at)
       values ($1, $2, $3, $4, $5, now() + $6::interval)`,
      [hashToken(token), ctx.orgId, input.role, input.personId ?? null, ctx.userId, INVITE_TTL],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23503") throw new AppError("not_found", "unknown person");
    throw error;
  }
  return token;
}

/**
 * Accepts a single-use invite. A new email creates an account; an existing email must
 * prove its password, and the organization is added to that account.
 */
export async function acceptInvite(pool: pg.Pool, input: z.infer<typeof AcceptInviteInput>): Promise<SessionResult> {
  const parsed = parseInviteToken(input.token);
  if (!parsed) throw new AppError("invite_invalid", "this invite link is not valid");
  // A link that cannot be used is refused before any password work, so a made-up link
  // neither burns scrypt time nor tells whether an email has an account.
  const usable = await inTransaction(pool, async (client) => {
    await setOrg(client, parsed.orgId);
    const r = await client.query("select 1 from invites where token_hash = $1 and used_at is null and expires_at > now()", [parsed.hash]);
    return (r.rowCount ?? 0) > 0;
  });
  if (!usable) throw new AppError("invite_invalid", "this invite link was already used or has expired");
  const found = await pool.query<{ user_id: string; password_hash: string }>("select user_id, password_hash from app.login_lookup($1)", [input.email]);
  const existing = found.rows[0];
  if (existing && !(await verifyPassword(input.password, existing.password_hash))) throw BAD_LOGIN();
  const newHash = existing ? null : await hashPassword(input.password);

  return inTransaction(pool, async (client) => {
    await setOrg(client, parsed.orgId);
    const invite = await client.query<{ role: Role; person_id: string | null; usable: boolean }>(
      "select role, person_id, (used_at is null and expires_at > now()) as usable from invites where token_hash = $1 for update",
      [parsed.hash],
    );
    const row = invite.rows[0];
    if (!row || !row.usable) throw new AppError("invite_invalid", "this invite link was already used or has expired");
    let userId = existing?.user_id ?? null;
    if (!userId) {
      const created = await client.query<{ id: string | null }>("select app.create_user($1, $2, $3) as id", [input.email, input.name, newHash]);
      userId = created.rows[0]?.id ?? null;
      if (!userId) throw new AppError("email_taken", "an account with this email was just created; sign in and open the link again");
    }
    try {
      await client.query("insert into memberships (org_id, user_id, role, person_id) values ($1, $2, $3, $4)", [parsed.orgId, userId, row.role, row.person_id]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new AppError("conflict", "you are already a member, or that person is linked to another account");
      throw error;
    }
    await client.query("update invites set used_at = now(), used_by = $2 where token_hash = $1 and used_at is null", [parsed.hash, userId]);
    return { token: await openSession(client, parsed.orgId, userId), orgId: parsed.orgId, userId };
  });
}

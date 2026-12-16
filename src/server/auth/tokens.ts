import { createHash, randomBytes } from "node:crypto";
import { UUID_RE } from "../db/pool.ts";

/** 256 random bits, url-safe. Only its hash is stored. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Invite links name their organization so the invite can be found under RLS. */
export function inviteToken(orgId: string): string {
  return `${orgId}.${newToken()}`;
}

export function parseInviteToken(token: string): { orgId: string; hash: string } | null {
  const dot = token.indexOf(".");
  const orgId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (dot !== 36 || !UUID_RE.test(orgId) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  return { orgId, hash: hashToken(token) };
}

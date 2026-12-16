import { cookies } from "next/headers.js";
import { SESSION_COOKIE } from "../../server/auth/http.ts";

/** The session cookie of the current request, for server components only. */
export async function currentToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

/** A single string from a search param that may repeat. */
export const oneParam = (value: string | string[] | undefined): string | undefined => (typeof value === "string" ? value : undefined);

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

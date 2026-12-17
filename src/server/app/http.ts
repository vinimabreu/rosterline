import type { z } from "zod";
import { readCookie, SESSION_COOKIE, sameOrigin } from "../auth/http.ts";
import { AppError } from "./errors.ts";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export const sessionToken = (request: Request) => readCookie(request, SESSION_COOKIE);

/**
 * Wraps a cookie-authenticated route: refuses cross-site writes, then turns AppError
 * into its status and code. Anything else is logged and answered as a plain 500.
 */
export async function route(request: Request, fn: () => Promise<Response>): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: "bad_origin", message: "cross-site request refused" }, 403);
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.code, message: error.message, details: error.details }, error.status);
    console.error("unhandled error in", new URL(request.url).pathname, error);
    return json({ error: "internal", message: "something went wrong" }, 500);
  }
}

export async function readJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) throw new AppError("invalid_input", "send JSON");
  let body: unknown;
  let nul = false;
  try {
    // Postgres text cannot hold a NUL character; refused here, it is a 400 on every route
    // instead of a database error.
    body = JSON.parse(await request.text(), (_key, value: unknown) => {
      if (typeof value === "string" && value.includes("\u0000")) nul = true;
      return value;
    });
  } catch {
    throw new AppError("invalid_input", "the body is not valid JSON");
  }
  if (nul) throw new AppError("invalid_input", "text cannot contain a NUL character");
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new AppError("invalid_input", "some fields are missing or wrong", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  return parsed.data;
}

export function readQuery<S extends z.ZodType>(request: Request, schema: S): z.infer<S> {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new AppError("invalid_input", "some query parameters are missing or wrong", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  return parsed.data;
}

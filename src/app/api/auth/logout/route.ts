import { clearedSessionCookie } from "../../../../server/auth/http.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { json, route, sessionToken } from "../../../../server/app/http.ts";
import { logout } from "../../../../server/app/identity.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    await logout(appPool(), sessionToken(request));
    return json({ ok: true }, 200, { "set-cookie": clearedSessionCookie(request) });
  });
}

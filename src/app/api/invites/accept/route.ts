import { sessionCookie } from "../../../../server/auth/http.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { json, readJson, route } from "../../../../server/app/http.ts";
import { AcceptInviteInput, acceptInvite } from "../../../../server/app/identity.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const session = await acceptInvite(appPool(), await readJson(request, AcceptInviteInput));
    return json({ orgId: session.orgId }, 200, { "set-cookie": sessionCookie(request, session.token) });
  });
}

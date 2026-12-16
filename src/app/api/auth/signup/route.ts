import { sessionCookie } from "../../../../server/auth/http.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { json, readJson, route } from "../../../../server/app/http.ts";
import { SignUpInput, signUp } from "../../../../server/app/identity.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, SignUpInput);
    const session = await signUp(appPool(), input);
    return json({ orgId: session.orgId, userId: session.userId }, 201, { "set-cookie": sessionCookie(request, session.token) });
  });
}

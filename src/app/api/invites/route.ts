import { withSession } from "../../../server/app/context.ts";
import { appOrigin, appPool } from "../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../server/app/http.ts";
import { InviteInput, createInvite } from "../../../server/app/identity.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The link is shown once to the person who created it; only its hash is stored. */
export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, InviteInput);
    const token = await withSession(appPool(), sessionToken(request), (ctx, client) => createInvite(ctx, client, input));
    return json({ link: `${appOrigin(request)}/invite#${token}` }, 201);
  });
}

import { withSession } from "../../../server/app/context.ts";
import { appPool, demoNow } from "../../../server/app/runtime.ts";
import { json, route, sessionToken } from "../../../server/app/http.ts";
import { myShifts } from "../../../server/app/schedule.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return route(request, async () => json(await withSession(appPool(), sessionToken(request), (ctx, client) => myShifts(ctx, client, demoNow()))));
}

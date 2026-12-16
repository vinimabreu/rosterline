import { withSession } from "../../../server/app/context.ts";
import { appPool } from "../../../server/app/runtime.ts";
import { json, readQuery, route, sessionToken } from "../../../server/app/http.ts";
import { WeekQuery, weekView } from "../../../server/app/schedule.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return route(request, async () => {
    const query = readQuery(request, WeekQuery);
    return json(await withSession(appPool(), sessionToken(request), (ctx, client) => weekView(ctx, client, query)));
  });
}

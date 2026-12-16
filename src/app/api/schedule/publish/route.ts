import { withSession } from "../../../../server/app/context.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../../server/app/http.ts";
import { PublishInput, publishWeek } from "../../../../server/app/schedule.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, PublishInput);
    return json(await withSession(appPool(), sessionToken(request), (ctx, client) => publishWeek(ctx, client, input)), 201);
  });
}

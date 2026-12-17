import { withSession } from "../../../../server/app/context.ts";
import { download, exportWeek } from "../../../../server/app/exports.ts";
import { readQuery, route, sessionToken } from "../../../../server/app/http.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { WeekQuery } from "../../../../server/app/schedule.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET ?locationId=&weekStart= : the week as a CSV download. */
export function GET(request: Request): Promise<Response> {
  return route(request, async () => {
    const query = readQuery(request, WeekQuery);
    return download(await withSession(appPool(), sessionToken(request), (ctx, client) => exportWeek(ctx, client, query, "csv")));
  });
}

import { withSession } from "../../../server/app/context.ts";
import { CoverageInput, setCoverage } from "../../../server/app/directory.ts";
import { appPool } from "../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function PUT(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, CoverageInput);
    return json(await withSession(appPool(), sessionToken(request), (ctx, client) => setCoverage(ctx, client, input)));
  });
}

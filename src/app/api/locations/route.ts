import { withSession } from "../../../server/app/context.ts";
import { LocationInput, createLocation } from "../../../server/app/directory.ts";
import { appPool } from "../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, LocationInput);
    return json(await withSession(appPool(), sessionToken(request), (ctx, client) => createLocation(ctx, client, input)), 201);
  });
}

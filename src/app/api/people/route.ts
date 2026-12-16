import { withSession } from "../../../server/app/context.ts";
import { PersonInput, createPerson, listPeople } from "../../../server/app/directory.ts";
import { appPool } from "../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return route(request, async () => json({ people: await withSession(appPool(), sessionToken(request), (ctx, client) => listPeople(ctx, client)) }));
}

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, PersonInput);
    return json(await withSession(appPool(), sessionToken(request), (ctx, client) => createPerson(ctx, client, input)), 201);
  });
}

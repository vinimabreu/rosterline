import { ask, AskInput } from "../../../server/app/assistant.ts";
import { json, readJson, route, sessionToken } from "../../../server/app/http.ts";
import { appPool } from "../../../server/app/runtime.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST { locationId, weekStart, question }: an answer checked against that week, or the schedule's own summary. */
export function POST(request: Request): Promise<Response> {
  return route(request, async () => json(await ask(appPool(), sessionToken(request), await readJson(request, AskInput))));
}

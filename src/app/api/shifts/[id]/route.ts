import { z } from "zod";
import { withSession } from "../../../../server/app/context.ts";
import { AppError } from "../../../../server/app/errors.ts";
import { appPool } from "../../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../../server/app/http.ts";
import { ShiftInput, deleteShift, updateShift } from "../../../../server/app/schedule.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

async function shiftId(context: Params): Promise<string> {
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) throw new AppError("not_found", "unknown shift");
  return id;
}

export function PATCH(request: Request, context: Params): Promise<Response> {
  return route(request, async () => {
    const id = await shiftId(context);
    const input = await readJson(request, ShiftInput);
    await withSession(appPool(), sessionToken(request), (ctx, client) => updateShift(ctx, client, id, input));
    return json({ ok: true });
  });
}

export function DELETE(request: Request, context: Params): Promise<Response> {
  return route(request, async () => {
    const id = await shiftId(context);
    await withSession(appPool(), sessionToken(request), (ctx, client) => deleteShift(ctx, client, id));
    return json({ ok: true });
  });
}

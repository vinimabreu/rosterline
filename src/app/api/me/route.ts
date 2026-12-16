import { withSession } from "../../../server/app/context.ts";
import { currentEntitlement } from "../../../server/app/entitlement.ts";
import { appPool } from "../../../server/app/runtime.ts";
import { json, route, sessionToken } from "../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return route(request, () =>
    withSession(appPool(), sessionToken(request), async (ctx, client) => {
      const org = await client.query<{ name: string; time_zone: string }>("select name, time_zone from organizations where id = $1", [ctx.orgId]);
      const locations = await client.query<{ id: string; name: string }>("select id, name from locations order by name");
      return json({
        user: { id: ctx.userId, name: ctx.displayName },
        org: { id: ctx.orgId, name: org.rows[0]?.name, timeZone: org.rows[0]?.time_zone },
        role: ctx.role,
        personId: ctx.personId,
        locations: locations.rows,
        entitlement: await currentEntitlement(client),
      });
    }),
  );
}

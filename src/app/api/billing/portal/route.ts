import { openPortal } from "../../../../server/app/billing.ts";
import { appOrigin, appPool, billingLinks } from "../../../../server/app/runtime.ts";
import { json, route, sessionToken } from "../../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const links = billingLinks();
    return json(await openPortal(appPool(), sessionToken(request), links, appOrigin(request)));
  });
}

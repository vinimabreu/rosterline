import { CheckoutInput, startCheckout } from "../../../../server/app/billing.ts";
import { appOrigin, appPool, billingLinks } from "../../../../server/app/runtime.ts";
import { json, readJson, route, sessionToken } from "../../../../server/app/http.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return route(request, async () => {
    const input = await readJson(request, CheckoutInput);
    const links = billingLinks();
    return json(await startCheckout(appPool(), sessionToken(request), links, input, appOrigin(request)));
  });
}

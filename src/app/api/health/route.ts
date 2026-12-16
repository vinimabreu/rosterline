import { weekStartOf } from "../../../server/rules/time.ts";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json({ ok: true, weekStart: weekStartOf("2026-12-24") });
}
